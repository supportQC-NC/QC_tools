// backend/models/LocalisationRechercheModel.js
//
// COMPTEUR D'USAGE de la localisation inventaire (15/12/2026) : une ligne par
// recherche ABOUTIE OU NON lancée depuis l'écran web ou le kiosque public.
// Sert l'onglet « Statistiques » de l'écran admin : articles les plus
// cherchés, zones les plus demandées, codes introuvables (candidats à une
// meilleure signalétique en rayon).
//
// Écrit en « fire-and-forget » par le contrôleur (jamais bloquant pour la
// réponse) ; lu par l'agrégation de getStats, TOUJOURS bornée par une fenêtre
// de dates — la collection grandit au fil des scans et n'est pas purgée.

import mongoose from "mongoose";

const localisationRechercheSchema = new mongoose.Schema(
  {
    entreprise: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Entreprise",
      required: true,
    },
    session: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventaireZoneSession",
      required: true,
    },
    // La saisie telle quelle (code douché ou texte), et l'article résolu.
    code: { type: String, default: "" },
    nart: { type: String, default: "" },
    designation: { type: String, default: "" },
    // trouve = bipé dans l'inventaire ; ficheSeule = pas bipé mais la fiche
    // ERP a répondu (gisement théorique) ; ni l'un ni l'autre = introuvable.
    trouve: { type: Boolean, default: false },
    ficheSeule: { type: Boolean, default: false },
    nbZones: { type: Number, default: 0 },
    // Codes des zones où l'article a été trouvé (pour le « top zones »).
    zones: { type: [String], default: [] },
    source: { type: String, enum: ["web", "kiosque"], default: "web" },
  },
  { timestamps: true },
);

// Les stats sont toujours « société + fenêtre de dates ».
localisationRechercheSchema.index({ entreprise: 1, createdAt: -1 });

const LocalisationRecherche = mongoose.model(
  "LocalisationRecherche",
  localisationRechercheSchema,
);

export default LocalisationRecherche;
