// backend/services/ticketInfodisScheduler.js
//
// Deux tâches de fond du module Tickets Infodis, sur un tour HORAIRE :
//
// 1. RELANCE AUTOMATIQUE des tickets restés « à planifier », à une cadence
//    PAR PRIORITÉ (config.relanceJoursParPriorite — urgent 1 j, normal 3 j,
//    basse 7 j par défaut ; 0 = coupée pour cette priorité ; repli sur
//    l'historique config.relanceJours). L'email « Relance n°X » repart à
//    Infodis (mode test respecté) et la trace va dans `ticket.relances` —
//    l'historique opposable au prestataire. Le rythme suit le même délai
//    entre deux relances.
//
// 2. RÉCAP HEBDOMADAIRE : le lundi à partir de 7 h (heure du serveur), un
//    email de pilotage part à config.recapHebdoEmails (défaut n.leroux +
//    support) — tickets en cours / en retard, activité de la semaine, jauge
//    du contrat et projection d'épuisement. `recapHebdoDernierLe` (en base)
//    garantit UN envoi par semaine, même après redémarrage.
//
// Chaque tour relit la config (modifiable depuis l'écran sans redémarrage).
// Démarré par server.js — jamais par le print-agent.

import TicketInfodis from "../models/TicketInfodisModel.js";
import ContratInfodis from "../models/ContratInfodisModel.js";
import { getTicketInfodisConfig } from "../models/TicketInfodisConfigModel.js";
import {
  envoyerRelanceAInfodis,
  envoyerRecapHebdo,
} from "./ticketInfodisEmailService.js";

const INTERVALLE_MS = 60 * 60 * 1000; // 1 h
let timer = null;
let enCours = false;

/** Délai de relance (jours) applicable à un ticket — 0 = pas de relance. */
const delaiRelanceJours = (config, ticket) => {
  const parPriorite = config.relanceJoursParPriorite || {};
  const valeur = parPriorite[ticket.priorite];
  if (Number.isFinite(valeur)) return valeur;
  return Number(config.relanceJours) || 0;
};

export const relancerTicketsDormants = async (config) => {
  // Candidats : tous les « à planifier » (volumes faibles) — le délai exact
  // dépend de la priorité de chacun, le tri fin se fait en JS.
  const candidats = await TicketInfodis.find({ statut: "nouveau" })
    .populate({ path: "entreprise", select: "trigramme nomComplet" })
    .limit(200);

  let envoyees = 0;
  for (const ticket of candidats) {
    const jours = delaiRelanceJours(config, ticket);
    if (jours <= 0) continue;
    const limite = new Date(Date.now() - jours * 86400000);
    const derniere = ticket.relances?.length
      ? new Date(ticket.relances[ticket.relances.length - 1].envoyeLe)
      : new Date(ticket.createdAt);
    if (derniere > limite) continue;

    const trace = await envoyerRelanceAInfodis(
      ticket,
      ticket.entreprise,
      config,
      (ticket.relances?.length || 0) + 1,
    );
    ticket.relances.push(trace);
    await ticket.save();
    if (trace.envoyeLe) envoyees++;
  }
  return { relances: envoyees, examines: candidats.length };
};

/** Assemble et envoie le récap hebdo. Exporté pour pouvoir être testé en CLI. */
export const envoyerRecapHebdomadaire = async (config) => {
  const ilYaUneSemaine = new Date(Date.now() - 7 * 86400000);

  const [vivants, cloturesSemaine, creesSemaine, contratActif] =
    await Promise.all([
      TicketInfodis.find({ statut: { $in: ["nouveau", "planifie"] } })
        .sort({ createdAt: 1 })
        .populate({ path: "entreprise", select: "trigramme" })
        .lean(),
      TicketInfodis.find({
        statut: "archive",
        clotureLe: { $gte: ilYaUneSemaine },
      })
        .select("tempsMinutes")
        .lean(),
      TicketInfodis.countDocuments({ createdAt: { $gte: ilYaUneSemaine } }),
      ContratInfodis.findOne({ actif: true }).lean(),
    ]);

  const enRetard = vivants.filter(
    (t) =>
      t.statut === "planifie" &&
      t.dateIntervention &&
      new Date(t.dateIntervention) < new Date(),
  );
  const relancesSemaine = vivants.reduce(
    (n, t) =>
      n +
      (t.relances || []).filter((r) => new Date(r.envoyeLe) >= ilYaUneSemaine)
        .length,
    0,
  );

  // Jauge + projection : consommation moyenne par jour depuis l'ouverture de
  // la tranche -> date estimée d'épuisement (si le rythme n'est pas nul).
  let contrat = null;
  if (contratActif) {
    const [agg] = await TicketInfodis.aggregate([
      {
        $match: {
          statut: "archive",
          contrat: contratActif._id,
          tempsMinutes: { $gt: 0 },
        },
      },
      { $group: { _id: null, minutes: { $sum: "$tempsMinutes" } } },
    ]);
    const consomme = (agg?.minutes || 0) + (contratActif.ajustementMinutes || 0);
    const totalMinutes = (contratActif.heuresTotal || 50) * 60;
    const joursOuverts = Math.max(
      1,
      (Date.now() - new Date(contratActif.debutLe)) / 86400000,
    );
    const rythme = consomme / joursOuverts; // minutes consommées / jour
    const reste = totalMinutes - consomme;
    contrat = {
      heuresTotal: contratActif.heuresTotal,
      consommeMinutes: consomme,
      epuisementEstime:
        rythme > 0 && reste > 0
          ? new Date(Date.now() + (reste / rythme) * 86400000)
          : null,
    };
  }

  return envoyerRecapHebdo(
    {
      vivants,
      enRetard,
      semaine: {
        crees: creesSemaine,
        clotures: cloturesSemaine.length,
        minutesCloturees: cloturesSemaine.reduce(
          (n, t) => n + (t.tempsMinutes || 0),
          0,
        ),
        relances: relancesSemaine,
      },
      contrat,
    },
    config,
  );
};

const tick = async () => {
  if (enCours) return; // un tour qui traîne ne doit pas se superposer
  enCours = true;
  try {
    const config = await getTicketInfodisConfig();

    const bilan = await relancerTicketsDormants(config);
    if (bilan.relances) {
      console.log(
        `[ticketInfodis] ${bilan.relances} relance(s) envoyée(s) à Infodis`,
      );
    }

    // Récap du lundi (7 h-23 h heure serveur) — au plus un par semaine, même
    // si le process redémarre : la date du dernier envoi vit en base.
    const maintenant = new Date();
    const dernier = config.recapHebdoDernierLe
      ? new Date(config.recapHebdoDernierLe)
      : null;
    if (
      maintenant.getDay() === 1 &&
      maintenant.getHours() >= 7 &&
      (config.recapHebdoEmails || []).length &&
      (!dernier || maintenant - dernier > 6 * 86400000)
    ) {
      if (await envoyerRecapHebdomadaire(config)) {
        config.recapHebdoDernierLe = maintenant;
        await config.save();
        console.log("[ticketInfodis] récap hebdomadaire envoyé");
      }
    }
  } catch (e) {
    console.warn(`[ticketInfodis] tour du scheduler en échec : ${e.message}`);
  } finally {
    enCours = false;
  }
};

export const startTicketInfodisScheduler = () => {
  if (timer) return;
  // Premier tour différé : laisser Mongo et le reste du démarrage respirer.
  setTimeout(tick, 2 * 60 * 1000);
  timer = setInterval(tick, INTERVALLE_MS);
  console.log(
    "⏰ Scheduler Tickets Infodis démarré (relances par priorité + récap du lundi)",
  );
};

export default startTicketInfodisScheduler;
