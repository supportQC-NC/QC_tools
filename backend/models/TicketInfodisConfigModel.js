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
