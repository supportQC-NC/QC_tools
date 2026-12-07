// backend/models/InventaireCollecteModel.js
import mongoose from "mongoose";

/**
 * Collecte d'inventaire "terrain" = un agent qui compte UNE zone.
 *
 * Parcours :
 *   1. l'agent bipe l'EAN principal d'une zone  → on identifie la zone
 *   2. il bipe les articles (code-barres ou NART) + quantité
 *   3. quand la zone est terminée, on dépose un fichier .DAT
 *      (stock.dat <codeZone>) dans le dossier de la session active.
 *
 * Une collecte est rattachée à une entreprise, un utilisateur et une zone.
 * On garde l'historique : après dépôt, status passe de "en_cours" à "exporte".
 */
const ligneCollecteSchema = new mongoose.Schema({
  nart: {
    type: String,
    required: true,
  },
  gencod: {
    type: String,
    default: "",
  },
  // ⚠️ Le code EXACTEMENT tel que la douchette l'a envoyé, avant toute
  // résolution. Distinct de `gencod`, qui est le code-barres du CATALOGUE :
  // l'ERP écrit le même code sous plusieurs formes (UPC-A « 088381121774 » /
  // EAN-13 « 0088381121774 »), et `findByCode` rapproche les deux. Sans ce
  // champ, la colonne CODE de la fiche de contrôle affichait le NART résolu
  // — le contrôleur ne pouvait pas vérifier ce qui avait réellement été bipé
  // (demande client du 09/11/2026). N'entre PAS dans le .dat Stock XL, qui
  // reste sur le NART.
  codeScanne: {
    type: String,
    default: "",
  },
  designation: {
    type: String,
    default: "",
  },
  quantite: {
    type: Number,
    required: true,
    min: 0,
  },
  // MISE À 0 D'UNE LIGNE (écran Danger, 08/12/2026) : la quantité est ramenée
  // à 0 et la valeur d'origine conservée ici — RÉVERSIBLE ligne à ligne,
  // contrairement à la suppression. null = ligne jamais mise à 0. Distinct de
  // `miseAZero` de la collecte (qui joue sur TOUTES ses lignes sans toucher
  // aux quantités).
  quantiteOrigine: {
    type: Number,
    default: null,
  },
  isUnknown: {
    type: Boolean,
    default: false,
  },
  isRenvoi: {
    type: Boolean,
    default: false,
  },
  articleOriginal: {
    type: Object,
    default: null,
  },
  scannedAt: {
    type: Date,
    default: Date.now,
  },
});

const inventaireCollecteSchema = new mongoose.Schema(
  {
    entreprise: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Entreprise",
      required: true,
    },
    nomDossierDBF: {
      type: String,
      required: true,
    },
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },

    // Session d'inventaire active au moment de la création (sert à connaître
    // le dossier de dépôt). Peut rester null : l'agent peut travailler dès que
    // des zones existent, même sans session initialisée par un admin.
    session: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventaireZoneSession",
      default: null,
    },
    sessionNom: {
      type: String,
      default: "",
    },

    // Zone (snapshot des infos utiles à l'affichage et au nom de fichier)
    zoneCode: {
      type: String,
      required: true,
      trim: true,
    },
    zoneLibelle: {
      type: String,
      default: "",
    },
    zoneType: {
      type: String,
      default: "",
    },
    eanPrincipal: {
      type: String,
      default: "",
    },

    status: {
      type: String,
      enum: ["en_cours", "exporte"],
      default: "en_cours",
    },

    // ── RE-BIPAGE D'UNE ZONE DÉJÀ BIPÉE ─────────────────────────
    // Une zone peut être re-bipée : l'agent a oublié des références, un second
    // agent vient « biper la suite » (demande client du 10/11/2026). On ne
    // touche PAS à la collecte déjà déposée — l'historique et le crédit du
    // travail par agent doivent rester intacts : la reprise crée une collecte
    // de PLUS, marquée ici, et le .DAT déposé est le CUMUL de toutes les
    // collectes de la zone (voir services/inventaireCumulService.js).
    estComplement: {
      type: Boolean,
      default: false,
    },
    // Première collecte de la zone que celle-ci complète (traçabilité).
    complementDe: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "InventaireCollecte",
      default: null,
    },

    // « Recommencer la zone » (écran Détail des bipages) = table rase : les
    // collectes de la zone sont marquées ANNULÉES plutôt que supprimées (le
    // suivi bipage garde la trace du travail fait). Elles sont exclues du cumul
    // et du récap des écarts — sans ce drapeau, un re-bipage après
    // « Recommencer » ferait ressusciter les lignes jetées.
    annulee: {
      type: Boolean,
      default: false,
    },
    annuleeAt: {
      type: Date,
      default: null,
    },
    annuleePar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // MISE À 0 d'un bipage (écran Suivi bipage, demande client du 01/12/2026) :
    // ses lignes restent dans le détail des bipages et la feuille d'écarts,
    // mais comptent pour une quantité NULLE — le cas de l'agent qui a re-bipé
    // par erreur une zone déjà comptée. RÉVERSIBLE : les quantités d'origine
    // de `lignes[]` ne sont jamais touchées, seul ce drapeau joue (appliqué
    // par fusionnerLignesCollectes et par le calcul d'écarts).
    miseAZero: {
      type: Boolean,
      default: false,
    },
    miseAZeroAt: {
      type: Date,
      default: null,
    },
    miseAZeroPar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },

    // Identifiant CLIENT d'un dépôt HORS LIGNE (généré par le collecteur) :
    // un même fichier local renvoyé deux fois (retry réseau) ne crée pas de
    // seconde collecte. Vide pour les collectes en ligne classiques.
    offlineId: {
      type: String,
      default: "",
    },

    // DERNIERS bipId TRAITÉS (03/12/2026) : chaque bip envoyé par l'app porte
    // un identifiant unique — quand la RÉPONSE se perd (wifi faible, timeout),
    // l'app renvoie le MÊME bipId et le serveur reconnaît un bip déjà compté
    // au lieu de l'additionner une seconde fois. Fenêtre glissante (les 100
    // derniers suffisent largement : le re-envoi suit l'échec de quelques
    // secondes à quelques minutes). Vide pour les versions d'app sans bipId.
    derniersBipIds: {
      type: [String],
      default: [],
    },

    // COMPTEUR DE RÉVISION (07/12/2026, phase 06 BIS) : incrémenté par TOUTE
    // écriture des lignes (bip, correction PUT, suppression DELETE). C'est le
    // détecteur de divergence du mode « réponse compacte » de l'app : deux
    // corrections qui se COMPENSENT laissent totalArticles/totalQuantite
    // inchangés — seuls indicateurs dont dispose l'app — alors que les lignes
    // ont changé (démontré au banc, rapport PHASE_06 BIS §1). ⚠️ `__v` ne peut
    // pas jouer ce rôle : Mongoose ne le bumpe que sur les écritures de
    // TABLEAU ($push/$pull), pas sur `ligne.quantite = …` + save(). Aucune
    // migration : les documents antérieurs n'ont pas le champ ($inc le crée),
    // et l'app retombe sur le contrôle par totaux tant qu'elle n'a pas reçu
    // une première valeur.
    revision: {
      type: Number,
      default: 0,
    },

    lignes: [ligneCollecteSchema],

    totalArticles: {
      type: Number,
      default: 0,
    },
    totalQuantite: {
      type: Number,
      default: 0,
    },

    // Dépôt du fichier .DAT
    fichierExport: {
      type: String,
      default: "",
    },
    cheminExport: {
      type: String,
      default: "",
    },
    modeExport: {
      type: String,
      // "session" (dev, dossierDat surveillé) | "annee" (repli dev) |
      // "entite" (prod, dépôt dans cheminExportInventaire de l'entité).
      enum: ["", "session", "annee", "entite"],
      default: "",
    },
    exportedAt: {
      type: Date,
      default: null,
    },

    // ── Observations (écran « Suivi bipage ») ────────────────────────────
    // Deux champs VOLONTAIREMENT distincts : le mot de l'agent est une trace
    // terrain qu'un superviseur ne doit pas pouvoir écraser en éditant la
    // sienne depuis le web.
    //
    // Saisie par l'agent sur le collecteur, au moment du dépôt (facultative).
    observationAgent: {
      type: String,
      default: "",
      trim: true,
    },
    // Saisie depuis l'interface web, après coup, par le suivi.
    observation: {
      type: String,
      default: "",
      trim: true,
    },
    observationPar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    observationAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

// Reprise rapide d'une collecte en cours (agent + entreprise + zone)
inventaireCollecteSchema.index({
  entreprise: 1,
  user: 1,
  zoneCode: 1,
  status: 1,
});
inventaireCollecteSchema.index({ nomDossierDBF: 1 });
// Cumul d'une zone (re-bipage) : toutes les collectes déposées d'une zone dans
// une session, quel que soit l'agent.
inventaireCollecteSchema.index({
  session: 1,
  zoneCode: 1,
  zoneType: 1,
  status: 1,
});
// Dédoublonnage des dépôts hors ligne (retry réseau du même fichier local).
inventaireCollecteSchema.index(
  { entreprise: 1, offlineId: 1 },
  { partialFilterExpression: { offlineId: { $gt: "" } } },
);

// Recalcul des totaux (nb d'articles distincts + nb d'unités)
inventaireCollecteSchema.methods.calculerTotaux = function () {
  this.totalArticles = this.lignes.length;
  this.totalQuantite = this.lignes.reduce((sum, l) => sum + l.quantite, 0);
};

const InventaireCollecte = mongoose.model(
  "InventaireCollecte",
  inventaireCollecteSchema,
);

export default InventaireCollecte;