// backend/models/TicketInfodisModel.js
//
// TICKET D'INTERVENTION INFODIS (prestataire d'administration réseau du
// groupe) — demande client du 18/12/2026.
//
// Cycle de vie :
//   nouveau   : créé par un utilisateur habilité ; un email part chez Infodis
//               (mode test par défaut, cf. TicketInfodisConfigModel).
//   planifie  : Infodis (compte prestataire dans l'app) a confirmé une date
//               d'intervention — le créateur est prévenu par email.
//   archive   : l'intervention est faite ; le créateur ou un admin saisit le
//               temps passé, ce qui ARCHIVE le ticket automatiquement.
//   annule    : ticket retiré avant intervention (créateur ou admin).
//
// Deux publics, deux modules de permission :
//   - ticket_infodis        : les utilisateurs internes (write = créer/clôturer,
//                             read = consulter TOUS les tickets — le réseau est
//                             commun, pas de scoping société sur la lecture) ;
//   - ticket_infodis_presta : le COMPTE INFODIS uniquement — il voit les
//                             tickets non archivés de toutes les sociétés,
//                             confirme les dates et commente. Rien d'autre.
//
// `demandeur` est un TEXTE LIBRE : la personne qui a signalé le problème n'a
// pas forcément de compte dans l'outil (caissière, magasinier…) et peut être
// différente de `createur` (le compte qui a saisi le ticket).

import mongoose from "mongoose";

export const TICKET_STATUTS = ["nouveau", "planifie", "archive", "annule"];
export const TICKET_PRIORITES = ["basse", "normale", "urgente"];

// Pièce jointe (photo / capture d'écran), stockée dans GridFS — même forme que
// les documents de tâches (TaskModel.taskDocumentSchema).
const pieceJointeSchema = new mongoose.Schema(
  {
    fileId: { type: mongoose.Schema.Types.ObjectId, required: true }, // ref GridFS
    fileName: { type: String, required: true },
    mimeType: { type: String, default: "application/octet-stream" },
    size: { type: Number, default: 0 },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);

// Fil d'échange sur le ticket, visible des deux côtés (interne + Infodis).
// `parPrestataire` évite un populate pour distinguer les bulles à l'affichage.
const commentaireSchema = new mongoose.Schema(
  {
    auteur: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    auteurNom: { type: String, default: "" },
    parPrestataire: { type: Boolean, default: false },
    texte: { type: String, required: true, trim: true },
  },
  { timestamps: true },
);

const ticketInfodisSchema = new mongoose.Schema(
  {
    // Numéro lisible, repris dans l'objet de l'email : INF-2026-0001.
    numero: { type: String, required: true, unique: true },

    // Société/site concerné — OBLIGATOIRE (Infodis doit savoir où intervenir).
    // Le droit de CRÉER n'est pas scopé société : un ticket peut viser
    // n'importe quelle société du groupe (le réseau est commun).
    entreprise: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Entreprise",
      required: true,
    },

    titre: { type: String, required: [true, "Titre requis"], trim: true },
    description: { type: String, default: "" },
    priorite: {
      type: String,
      enum: TICKET_PRIORITES,
      default: "normale",
    },
    // Libellé pris dans TicketInfodisConfig.categories au moment de la
    // création — stocké en clair : la liste peut évoluer sans réécrire les
    // tickets existants.
    categorie: { type: String, default: "" },

    // Qui a SIGNALÉ le problème (texte libre, peut ne pas avoir de compte).
    demandeur: { type: String, default: "", trim: true },

    // Le compte qui a saisi le ticket.
    createur: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    statut: { type: String, enum: TICKET_STATUTS, default: "nouveau" },

    // ── Planification (posée par le compte Infodis, ou en interne si la date
    //    arrive par téléphone) ─────────────────────────────────────────────
    dateIntervention: { type: Date, default: null },
    planifiePar: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    planifieLe: { type: Date, default: null },

    // ── Clôture (créateur ou admin) : saisir le temps ARCHIVE le ticket ───
    tempsMinutes: { type: Number, default: null },
    // Contrat d'heures débité par cette intervention (posé à la clôture =
    // le contrat ACTIF du moment). Null = clôturé avant tout contrat.
    contrat: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "ContratInfodis",
      default: null,
    },
    cloturePar: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    clotureLe: { type: Date, default: null },
    // Technicien d'Infodis qui est intervenu (saisi à la clôture, libellé
    // pris dans TicketInfodisConfig.intervenants).
    intervenant: { type: String, default: "", trim: true },

    // ── Annulation ────────────────────────────────────────────────────────
    annulePar: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    annuleLe: { type: Date, default: null },

    piecesJointes: { type: [pieceJointeSchema], default: [] },
    commentaires: { type: [commentaireSchema], default: [] },

    // JOURNAL DES REPORTS : chaque fois qu'une date d'intervention DÉJÀ posée
    // est modifiée, l'ancienne et la nouvelle sont consignées ici. C'est
    // l'argument contractuel face au prestataire (« 40 % de vos interventions
    // ont été reportées ce mois-ci ») — l'email seul n'en gardait pas trace.
    replanifications: {
      type: [
        new mongoose.Schema(
          {
            de: { type: Date, required: true },
            a: { type: Date, required: true },
            par: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
            parPrestataire: { type: Boolean, default: false },
            le: { type: Date, default: Date.now },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    // Relances automatiques du scheduler (ticket resté « à planifier ») —
    // trace opposable : combien de fois Infodis a été relancé, et quand.
    relances: {
      type: [
        new mongoose.Schema(
          {
            envoyeLe: { type: Date, default: Date.now },
            destinataires: { type: [String], default: [] },
            testMode: { type: Boolean, default: false },
            erreur: { type: String, default: "" },
          },
          { _id: false },
        ),
      ],
      default: [],
    },

    // Trace de l'email de création envoyé à Infodis (diagnostic).
    emailCreation: {
      envoyeLe: { type: Date, default: null },
      destinataires: { type: [String], default: [] },
      testMode: { type: Boolean, default: false },
      erreur: { type: String, default: "" },
    },
  },
  { timestamps: true },
);

// Listes : les écrans trient par création décroissante et filtrent par statut.
ticketInfodisSchema.index({ statut: 1, createdAt: -1 });
ticketInfodisSchema.index({ entreprise: 1, createdAt: -1 });

const TicketInfodis = mongoose.model("TicketInfodis", ticketInfodisSchema);

// ── Compteur de numérotation ─────────────────────────────────────────────────
// Un document par année, incrément ATOMIQUE ($inc + upsert) : deux créations
// simultanées ne peuvent pas produire le même numéro.
const compteurSchema = new mongoose.Schema({
  annee: { type: Number, required: true, unique: true },
  seq: { type: Number, default: 0 },
});

export const TicketInfodisCompteur = mongoose.model(
  "TicketInfodisCompteur",
  compteurSchema,
);

/** Réserve le prochain numéro de ticket : INF-<année>-<seq sur 4 chiffres>. */
export const prochainNumeroTicket = async () => {
  const annee = new Date().getFullYear();
  const doc = await TicketInfodisCompteur.findOneAndUpdate(
    { annee },
    { $inc: { seq: 1 } },
    { new: true, upsert: true },
  );
  return `INF-${annee}-${String(doc.seq).padStart(4, "0")}`;
};

export default TicketInfodis;
