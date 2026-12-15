// backend/models/LigneBipageModel.js
import mongoose from "mongoose";

/**
 * Une ligne bipée (issue d'un .DAT), stockée pour l'écran "Détail des bipages".
 * Éditable par l'admin : qteScan, nart, observation.
 * Champs dérivés (re-résolus si nart change) : designation, stock, found.
 */
const ligneBipageSchema = new mongoose.Schema(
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
    datFileName: { type: String, default: "" },
    zoneCode: { type: String, default: "", index: true },
    // Emplacement de la zone (MAGASIN / DOCK / …) : indispensable pour
    // distinguer deux zones portant le MÊME code à des emplacements différents.
    zoneType: { type: String, default: "", index: true },
    ordre: { type: Number, default: 0 },

    // Code tel qu'il figure dans la colonne CODE de la fiche de contrôle :
    // le GENCOD du catalogue, et seulement à défaut le code bipé.
    eanArticle: { type: String, default: "" },

    // CE QUI A ÉTÉ RÉELLEMENT BIPÉ par le collecteur, sans interprétation :
    // le code-barres s'il a douché une étiquette, le NART s'il l'a saisi à la
    // main. C'est la seule trace de ce qu'a fait l'agent — `eanArticle` et
    // `gencod` sont, eux, le résultat de la RÉSOLUTION dans le catalogue
    // (renvois GENDOUBL suivis compris), donc un autre code la plupart du temps.
    // Vide sur les lignes antérieures au champ : l'écran retombe alors sur
    // `eanArticle`, faute de mieux.
    codeScanne: { type: String, default: "" },

    // Éditables par l'admin
    qteScan: { type: Number, default: 0 },
    nart: { type: String, default: "" },
    observation: { type: String, default: "" },

    // Dérivés (article.DBF) — re-résolus dès que `nart` change.
    // ⚠️ `gencod` est le CODE-BARRES de l'article du catalogue ; à ne pas
    // confondre avec `eanArticle`, qui est le code BRUT scanné par le
    // collecteur (souvent un NART quand l'article n'a pas de code-barres).
    gencod: { type: String, default: "" },
    designation: { type: String, default: "" },
    stock: { type: Number, default: null },
    found: { type: Boolean, default: false },

    // ── Provenance de la ligne ────────────────────────────────────────────
    // "dat" : fichier déposé par le collecteur (cas historique) ;
    // "proforma" : intégrée depuis une proforma de l'ERP ;
    // "excel" : importée depuis un fichier Excel.
    // "manuel" : ligne AJOUTEE a la main depuis l'ecran, pour une zone deja
    // filtree (code + emplacement) — elle ne vient d'aucun fichier.
    // "controle" : ligne ajoutee depuis l'ecran « Ajout contrôle inventaire »
    // (bipage oublié découvert au CONTRÔLE, 18/11/2026) — zone facultative à
    // la saisie, repliée sur la pseudo-zone "CONTROLE". Provenance distincte
    // de "manuel" (demande client) : on doit pouvoir relire les ajouts de
    // contrôle séparément des reprises faites zone par zone.
    // "verification" : ligne issue du mode « MODIF BIPAGE » (ex-« point
    // rouge », renommé le 15/12/2026) du module verification_inventaire —
    // un scotch sans point rouge dont le code ne correspondait à aucun
    // bipage du rayon (ou pas à la bonne quantité : la ligne porte alors le
    // DELTA, le scotch fait foi).
    // "pointrouge" : ligne issue du NOUVEAU « POINT ROUGE » (15/12/2026) —
    // QR du rayon bipé puis article + quantité du scotch : l'article n'avait
    // été bipé NULLE PART dans ce rayon, la ligne porte LA quantité du
    // scotch (jamais un delta ; un article déjà bipé, même à une autre
    // quantité, n'écrit rien — possible doublon).
    // ⚠️ Ces deux sources n'alimentent NI les fiches de contrôle NI les .dat
    // de zones (décision client) : elles comptent dans les écarts et
    // l'intégration Stock XL seulement, et restent filtrables séparément.
    source: {
      type: String,
      enum: [
        "dat",
        "proforma",
        "excel",
        "manuel",
        "controle",
        "verification",
        "pointrouge",
      ],
      default: "dat",
    },
    // N° de proforma ou nom du fichier Excel d'origine.
    sourceRef: { type: String, default: "" },

    // Ligne issue d'un bipage d'AJOUT (collecte `estComplement` : zone
    // complétée après un premier dépôt, demande client du 02/12/2026).
    // Annotée « AJ » sur la fiche de contrôle, repérable/filtrable au Détail
    // des bipages et signalée sur la feuille d'écarts. Posée par le watcher et
    // par `recomposerZoneCollecteur` depuis le cumul des collectes.
    estAjout: { type: Boolean, default: false },

    // Mode de comptage :
    // "inventaire" : comptage normal, quantités positives ;
    // "deduction"  : quantités NÉGATIVES — les ventes réalisées dans une partie
    //                du magasin restée ouverte entre le début et la fin de
    //                l'inventaire, à retrancher du comptage.
    modeImport: {
      type: String,
      enum: ["inventaire", "deduction"],
      default: "inventaire",
    },

    // ---- Correction depuis l'ecran « Detail des bipages » ----------------
    // Une ligne corrigee a la main ne porte plus ce qu'a compte l'agent : on le
    // signale a l'ecran plutot que de laisser croire que tout vient du terrain.
    // Seuls le NART et la QUANTITE marquent la ligne : une observation ajoutee
    // ne change pas le comptage.
    modifie: { type: Boolean, default: false },
    modifieAt: { type: Date, default: null },
    modifiePar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    modifieParNom: { type: String, default: "" },
    // Valeurs d'ORIGINE, figees a la PREMIERE correction (et jamais reecrites
    // ensuite) : sans elles on sait qu'il y a eu correction, mais plus ce que
    // l'agent avait reellement compte. `null` = jamais corrige.
    qteScanOrigine: { type: Number, default: null },
    nartOrigine: { type: String, default: null },

    // ---- Purge de l'affichage « corrigé » (feuille d'écarts) -------------
    // Une ligne corrigée reste TOUJOURS visible dans le mode « Calcul des
    // écarts », même quand son écart repasse sous le seuil (demande client du
    // 17/11/2026) — jusqu'à ce que l'utilisateur la PURGE via le bouton de
    // l'écran. La purge ne touche JAMAIS la trace de correction (`modifie`,
    // valeurs d'origine) : elle cesse seulement de forcer l'affichage.
    correctionPurgee: { type: Boolean, default: false },
    correctionPurgeeAt: { type: Date, default: null },
    correctionPurgeeParNom: { type: String, default: "" },

    // Agent qui a bipé : code vendeur (REPRES pour une proforma, bloc du nom de
    // fichier pour un Excel) et son identité au moment de l'import. Le .DAT du
    // collecteur ne porte pas cette information : elle y reste vide.
    agentCode: { type: String, default: "" },
    agentNom: { type: String, default: "" },
  },
  { timestamps: true },
);

ligneBipageSchema.index({ session: 1, zoneCode: 1 });
ligneBipageSchema.index({ session: 1, datFileName: 1 });
// Couvre le GET de l'écran Détail des bipages : égalité sur `session` (et,
// en préfixe du tri, les filtres ?type= / ?zone=) puis le tri
// { zoneType, zoneCode, datFileName, ordre } — sans lui, Mongo triait TOUTES
// les lignes de la session en mémoire à chaque affichage et le limit(5000)
// ne bornait rien. Les écritures arrivent par rafales du watcher (quelques
// dizaines/centaines de lignes par dépôt de zone) : le coût d'entretien est
// négligeable. La recherche TEXTE du Détail des bipages (regex non ancrée)
// reste inindexable par nature — elle ne passe pas par ces index.
ligneBipageSchema.index({
  session: 1,
  zoneType: 1,
  zoneCode: 1,
  datFileName: 1,
  ordre: 1,
});
// Localisation inventaire (perf, 15/12/2026) : la recherche d'un code EXACT
// ($in de variantes sur nart/gencod/codeScanne/eanArticle) examinait TOUTES
// les lignes de la session (120 000 docs mesurés sur un jeu de test — l'index
// {session} seul ne filtre pas le code). Ces quatre index compostes, utilisés
// par le $or ENRACINÉ de rechercherArticle (chaque branche porte session),
// ramènent l'examen à quelques clés. Ils servent le poste de scan (douchette
// au comptoir) : chaque bip paie cette requête.
ligneBipageSchema.index({ session: 1, nart: 1 });
ligneBipageSchema.index({ session: 1, gencod: 1 });
ligneBipageSchema.index({ session: 1, codeScanne: 1 });
ligneBipageSchema.index({ session: 1, eanArticle: 1 });

const LigneBipage = mongoose.model("LigneBipage", ligneBipageSchema);

export default LigneBipage;