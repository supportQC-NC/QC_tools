// backend/models/ContratInfodisModel.js
//
// CONTRAT D'HEURES INFODIS — le prestataire vend des tranches de 50 heures
// renouvelables. Chaque ticket CLÔTURÉ débite le contrat ACTIF de son temps
// d'intervention (TicketInfodis.contrat posé à la clôture) : le compteur
// montre où l'on en est de la tranche, et l'historique des contrats épuisés
// dit en combien de temps chaque tranche a été consommée.
//
// Il n'y a qu'UN contrat actif à la fois. Le renouvellement (admin) clôt le
// contrat courant et en ouvre un neuf — les tickets déjà rattachés ne bougent
// jamais : l'historique reste exact.
//
// `ajustementMinutes` : correction manuelle (+/-) pour les heures consommées
// HORS tickets (assistance téléphonique facturée, régularisation du relevé
// Infodis…) — le compteur doit pouvoir coller au décompte du prestataire.

import mongoose from "mongoose";

const contratInfodisSchema = new mongoose.Schema(
  {
    // Taille de la tranche, en heures (50 par défaut, modifiable par contrat).
    heuresTotal: { type: Number, default: 50 },
    debutLe: { type: Date, default: Date.now },
    // Posé au renouvellement : date de fin de consommation de la tranche.
    clotureLe: { type: Date, default: null },
    actif: { type: Boolean, default: true },
    ajustementMinutes: { type: Number, default: 0 },
    note: { type: String, default: "" },
    // Alertes de consommation déjà parties (80 % / 100 %) : posées à l'envoi,
    // jamais remises à zéro — une alerte par seuil et par tranche.
    alerte80Le: { type: Date, default: null },
    alerte100Le: { type: Date, default: null },
  },
  { timestamps: true },
);

contratInfodisSchema.index({ actif: 1 });
contratInfodisSchema.index({ debutLe: 1 });

const ContratInfodis = mongoose.model("ContratInfodis", contratInfodisSchema);

export default ContratInfodis;
