// backend/models/TicketInfodisConfigModel.js
//
// Configuration du module Tickets Infodis — SINGLETON (scope "default"),
// éditée par un admin dans l'onglet Paramètres de l'écran des tickets.
//
// SÉCURITÉ : le MODE TEST est ACTIF par défaut (même règle que le module
// Envoi Cde Fournisseur) — tant qu'un admin ne l'a pas explicitement coupé,
// aucun email ne part chez Infodis : tout est redirigé vers les adresses de
// test (repli : support@quincaillerie.nc).

import mongoose from "mongoose";

export const CATEGORIES_DEFAUT = [
  "Réseau",
  "Poste de travail",
  "Imprimante",
  "Serveur",
  "Téléphonie",
  "Autre",
];

const ticketInfodisConfigSchema = new mongoose.Schema(
  {
    scope: { type: String, default: "default", unique: true },
    // Adresse(s) d'Infodis — modifiable sans redéploiement depuis l'onglet
    // Paramètres. Pré-remplie avec l'adresse donnée par le client le
    // 18/12/2026 ; tant que le MODE TEST est actif rien n'y part.
    emailsInfodis: { type: [String], default: ["infodis@canl.nc"] },
    // true => les emails de création sont redirigés vers testEmails.
    testMode: { type: Boolean, default: true },
    testEmails: { type: [String], default: [] },
    // Catégories de panne proposées à la création (éditables par l'admin).
    categories: { type: [String], default: CATEGORIES_DEFAUT },
    // Techniciens d'Infodis proposés à la clôture (« qui est intervenu ? »).
    intervenants: {
      type: [String],
      default: ["Christian", "Marc-Alexandre"],
    },
    // Destinataires INTERNES des alertes de consommation du contrat (80 % /
    // 100 %) — repli : les adresses de test puis support@. Ces alertes ne
    // passent PAS par le mode test : elles ne partent jamais chez Infodis.
    // Défaut : n.leroux (demande client du 18/12/2026), modifiable à l'écran.
    alerteContratEmails: {
      type: [String],
      default: ["n.leroux@quincaillerie.nc"],
    },
    // Relance automatique des tickets restés « à planifier » : nombre de
    // jours sans confirmation avant renvoi de l'email à Infodis (0 = coupé).
    // ⚠️ Champ HISTORIQUE, conservé comme repli : la cadence se règle
    // désormais PAR PRIORITÉ (un urgent sans date se relance à 24 h, une
    // demande basse peut attendre la semaine).
    relanceJours: { type: Number, default: 3 },
    relanceJoursParPriorite: {
      urgente: { type: Number, default: 1 },
      normale: { type: Number, default: 3 },
      basse: { type: Number, default: 7 },
    },
    // Récapitulatif HEBDOMADAIRE (lundi matin) : tickets en cours / en
    // retard, activité de la semaine, état de la jauge contrat. Liste vide =
    // coupé. Défaut : n.leroux + support (demande client du 18/12/2026).
    recapHebdoEmails: {
      type: [String],
      default: ["n.leroux@quincaillerie.nc", "support@quincaillerie.nc"],
    },
    // Dernier récap parti — le scheduler s'en sert pour n'envoyer qu'une fois
    // par semaine même s'il redémarre un lundi.
    recapHebdoDernierLe: { type: Date, default: null },
  },
  { timestamps: true },
);

const TicketInfodisConfig = mongoose.model(
  "TicketInfodisConfig",
  ticketInfodisConfigSchema,
);

/** Charge la config (créée avec ses valeurs sûres au premier accès). */
export const getTicketInfodisConfig = async () => {
  let cfg = await TicketInfodisConfig.findOne({ scope: "default" });
  if (!cfg) {
    cfg = await TicketInfodisConfig.create({ scope: "default" });
  }
  return cfg;
};

export default TicketInfodisConfig;
