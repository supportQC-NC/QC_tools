// backend/services/ticketInfodisScheduler.js
//
// RELANCE AUTOMATIQUE des tickets Infodis restés « à planifier » : un ticket
// `nouveau` sans date d'intervention confirmée depuis `relanceJours` jours
// (TicketInfodisConfig, défaut 3, 0 = coupé) est renvoyé à Infodis avec un
// objet « Relance n°X ». La trace part dans `ticket.relances` — elle est
// visible sur le ticket et comptée dans l'export : c'est l'historique
// opposable au prestataire.
//
// Le rythme suit le même délai : une relance, puis une autre `relanceJours`
// plus tard si rien ne bouge, etc. Le MODE TEST du module s'applique (les
// relances vont aux adresses de test tant qu'il est actif).
//
// Tour horaire ; chaque tour relit la config (modifiable depuis l'écran sans
// redémarrage). Démarré par server.js — jamais par le print-agent.

import TicketInfodis from "../models/TicketInfodisModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import { getTicketInfodisConfig } from "../models/TicketInfodisConfigModel.js";
import { envoyerRelanceAInfodis } from "./ticketInfodisEmailService.js";

const INTERVALLE_MS = 60 * 60 * 1000; // 1 h
let timer = null;
let enCours = false;

export const relancerTicketsDormants = async () => {
  const config = await getTicketInfodisConfig();
  const jours = Number(config.relanceJours) || 0;
  if (jours <= 0) return { relances: 0, desactive: true };

  const limite = new Date(Date.now() - jours * 86400000);

  // Dormant = créé avant la limite ET dernière relance (ou création) avant la
  // limite. Le filtre fin se fait en JS : les volumes sont faibles.
  const candidats = await TicketInfodis.find({
    statut: "nouveau",
    createdAt: { $lte: limite },
  })
    .populate({ path: "entreprise", select: "trigramme nomComplet" })
    .limit(100);

  let envoyees = 0;
  for (const ticket of candidats) {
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

const tick = async () => {
  if (enCours) return; // un tour qui traîne ne doit pas se superposer
  enCours = true;
  try {
    const bilan = await relancerTicketsDormants();
    if (bilan.relances) {
      console.log(`[ticketInfodis] ${bilan.relances} relance(s) envoyée(s) à Infodis`);
    }
  } catch (e) {
    console.warn(`[ticketInfodis] tour de relance en échec : ${e.message}`);
  } finally {
    enCours = false;
  }
};

export const startTicketInfodisScheduler = () => {
  if (timer) return;
  // Premier tour différé : laisser Mongo et le reste du démarrage respirer.
  setTimeout(tick, 2 * 60 * 1000);
  timer = setInterval(tick, INTERVALLE_MS);
  console.log("⏰ Scheduler relances Tickets Infodis démarré (tour horaire)");
};

export default startTicketInfodisScheduler;
