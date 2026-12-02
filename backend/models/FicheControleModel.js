// backend/models/FicheControleModel.js
import mongoose from "mongoose";

/**
 * Trace chaque fichier .DAT traité et la fiche de contrôle PDF générée.
 * Permet de détecter les .DAT "nouveaux" (non encore traités) et de
 * suivre l'état d'impression / d'archivage.
 */
const ficheControleSchema = new mongoose.Schema(
  {
    entreprise: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Entreprise",
      required: true,
      index: true,
    },
    session: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventaireZoneSession",
      required: true,
      index: true,
    },
    inventaireNom: { type: String, default: "" },
    // Slug du dossier de l'inventaire (unique/horodaté) : sert à retrouver le
    // PDF dans le bon dossier lors d'une réimpression (getInventaireDirs(slug)).
    inventaireSlug: { type: String, default: "" },

    // Fichier source
    datFileName: { type: String, required: true },
    datMtimeMs: { type: Number, default: 0 },
    datSize: { type: Number, default: 0 },

    // Zone (depuis le nom du fichier + fiche zone importée)
    zoneCode: { type: String, default: "" },
    zoneLibelle: { type: String, default: "" },
    zoneType: { type: String, default: "" },

    // « Bipé par » : le ou les agents qui ont réellement bipé la zone (cumul
    // des collectes, séparés par « / »). Figé ici pour que la REGÉNÉRATION du
    // PDF (assurerPdfFiche) ressorte le même en-tête que l'impression
    // d'origine. Vide sur les fiches antérieures au champ : on retombe alors
    // sur l'agentNom des LigneBipage.
    bipePar: { type: String, default: "" },

    // Marque de RÉÉDITION portée dans le titre du PDF (demande client du
    // 27/11/2026) : "" = première édition ; « RÉÉDITION (n) - AJOUT »
    // UNIQUEMENT quand une fiche déjà générée est remplacée parce que la zone
    // a été re-bipée EN AJOUT (collecte `estComplement` dans le cumul) —
    // jamais sur un simple retraitement du .DAT, ni sur « Recommencer la
    // zone » (table rase = nouvelle première édition). Figée ici pour que la
    // régénération à la volée (assurerPdfFiche) ressorte le même titre que
    // l'impression.
    reedition: { type: String, default: "" },
    // Le « (n) » du titre = le RANG de l'ajout (nombre de collectes
    // complément du cumul au moment de la génération) : 0 = pas de marque,
    // 1 = premier complément, 2 = deuxième… La chaîne `reedition` le porte
    // déjà cuit ; ce champ ne sert qu'au diagnostic.
    reeditionNum: { type: Number, default: 0 },

    // PDF généré
    pdfFileName: { type: String, default: "" },
    pdfPath: { type: String, default: "" },
    date: { type: Date, default: Date.now },

    // Impression / archivage
    printed: { type: Boolean, default: false },
    printedAt: { type: Date, default: null },
    printError: { type: String, default: "" },
    archived: { type: Boolean, default: false },

    // L'impression AUTOMATIQUE a été volontairement SAUTÉE (demande client du
    // 02/12/2026) : seule la PREMIÈRE édition sort d'office sur l'imprimante —
    // une fiche déjà éditée qui est retraitée (ajout de bipage, mise à 0 ou
    // suppression au Suivi bipage, .dat reposé) repasse simplement
    // « À imprimer » sur l'écran Fiches de contrôle. Distinct de `reedition`
    // (qui ne marque QUE les ajouts, décision du 27/11/2026) : une mise à 0
    // sans complément dans le cumul saute l'impression sans porter la marque.
    impressionAutoSautee: { type: Boolean, default: false },

    // Réimpression demandée depuis l'app web. Le VPS (Linux) ne peut pas
    // imprimer : il POSE ce drapeau ; c'est le watcher/agent local (là où sont
    // l'imprimante + le Rcommun) qui l'exécute puis le remet à false.
    reprintRequested: { type: Boolean, default: false },
    reprintRequestedAt: { type: Date, default: null },
    // Variante « AJOUTS SEULS » de la demande ci-dessus (demande client du
    // 02/12/2026) : l'agent imprime un PDF régénéré ne portant QUE les lignes
    // des bipages d'ajout (N° d'origine conservés), pas la fiche complète.
    reprintAjoutsSeuls: { type: Boolean, default: false },

    // Statistiques
    stats: {
      total: { type: Number, default: 0 },
      doublons: { type: Number, default: 0 },
      attention: { type: Number, default: 0 },
      excedent: { type: Number, default: 0 },
      nonTrouves: { type: Number, default: 0 },
      // Lignes issues d'un bipage d'AJOUT (zone complétée) : pilote les
      // boutons « ajouts seuls » de l'écran Fiches de contrôle.
      ajouts: { type: Number, default: 0 },
    },
  },
  { timestamps: true },
);

// Un .DAT n'est traité qu'une fois par session (sauf si le fichier change : géré par mtime/size)
ficheControleSchema.index({ session: 1, datFileName: 1 }, { unique: true });

const FicheControle = mongoose.model("FicheControle", ficheControleSchema);

export default FicheControle;