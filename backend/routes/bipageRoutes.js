// backend/routes/bipageRoutes.js
import express from "express";
import multer from "multer";
import {
  getBipages,
  getStatsZonesRetouchees,
  getStatsProformasZones,
  getDoublonsBipage,
  getDoublonsPdf,
  exportEcartsBipage,
  setEcartQteZone,
  purgerCorrectionsEcarts,
  getEcartsExclusions,
  setEcartsExclusions,
  getArtplusGroupes,
  updateBipage,
  ajouterLigneBipage,
  getContexteControle,
  resoudreArticleControle,
  ajouterLigneControle,
  ajouterLignesControle,
  getFiltresArticles,
  modifierLigneControle,
  supprimerLigneControle,
  ficheViergeControle,
  exportCsv,
  recommencerZone,
  setVerificationZone,
  setStockFige,
  genererDatIntegration,
  getGisementsEmplacement,
  listImportsBipage,
  supprimerImportsBipage,
  imprimerFicheImportsZone,
  ajouterLignesBipage,
  listProformasBipage,
  apercuImportProformas,
  importProformasBipage,
  ficheProformaImportee,
  modeleExcelBipage,
  apercuImportExcel,
  importExcelBipage,
} from "../controllers/bipageController.js";
import { protect } from "../middleware/authMiddleware.js";
import { superAdmin } from "../middleware/accessControl.js";
import {
  checkEntrepriseAccess,
  checkModuleAccess,
} from "../middleware/checkEntrepriseAccess.js";

const router = express.Router();

const canRead = checkModuleAccess("bipage", "read");
const canWrite = checkModuleAccess("bipage", "write");

// Les imports (Excel / proforma) sont pilotés depuis l'écran « Progression
// inventaire », qui relève du module `inventaire` : ces routes acceptent donc
// l'un OU l'autre droit. Le reste de l'écran « Détail des bipages » garde le
// droit `bipage` seul.
const canReadImport = checkModuleAccess(["inventaire", "bipage"], "read");
const canWriteImport = checkModuleAccess(["inventaire", "bipage"], "write");

// Upload Excel en mémoire (5 Mo max, 1 fichier).
const uploadExcel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
}).single("file");

// Routes littérales / spécifiques d'abord, puis paramétrées.
// Classement des zones les plus retouchees a la main, par emplacement.
// AVANT "/:entrepriseId" n'est pas necessaire (chemin plus long), mais on la
// garde avec les autres routes nommees pour la lisibilite.
router.get("/:entrepriseId/stats-zones", protect, canRead, checkEntrepriseAccess, getStatsZonesRetouchees);

// Proformas intégrées par zone (tableau de bord inventaire) — même double
// droit que les imports : l'écran relève du module `inventaire`.
router.get("/:entrepriseId/stats-proformas-zones", protect, canReadImport, checkEntrepriseAccess, getStatsProformasZones);

// Détection doublons : verdicts bipage-contre-bipage, séquences répétées et
// doublons isolés (refonte 08/12/2026).
router.get("/:entrepriseId/doublons", protect, canReadImport, checkEntrepriseAccess, getDoublonsBipage);
// Export PDF des doublons isolés (liste de contrôle à emporter en rayon).
router.get("/:entrepriseId/doublons/pdf", protect, canReadImport, checkEntrepriseAccess, getDoublonsPdf);

router.get("/:entrepriseId/export", protect, canRead, checkEntrepriseAccess, exportCsv);

// Feuille d'écarts (PDF / Excel, ou format=json pour le mode « Calcul des
// écarts » de l'écran) — MÊME document que l'inventaire proforma.
router.get("/:entrepriseId/ecarts", protect, canReadImport, checkEntrepriseAccess, exportEcartsBipage);

// Attributs artplus disponibles (groupe/famille/sous-famille) : conditionne
// les options « Regrouper par » de la feuille d'écarts.
router.get("/:entrepriseId/artplus-groupes", protect, canReadImport, checkEntrepriseAccess, getArtplusGroupes);
// Valeurs des filtres « par fiche article » (groupe / gisement Stock XL) des
// réglages de la feuille d'écarts (13/12/2026).
router.get("/:entrepriseId/filtres-articles", protect, canReadImport, checkEntrepriseAccess, getFiltresArticles);

// Correction du TOTAL bipé d'un article dans UN gisement, depuis le mode
// « Calcul des écarts » (la différence est appliquée à la ligne la plus
// récente du couple article × gisement).
router.put("/:entrepriseId/ecarts/qte", protect, canWrite, checkEntrepriseAccess, setEcartQteZone);

// Liste d'EXCLUSION de la feuille d'écarts (NART mémorisés sur l'inventaire +
// interrupteur) : lecture en double droit comme la feuille, écriture en droit
// bipage comme les corrections.
router.get("/:entrepriseId/ecarts/exclusions", protect, canReadImport, checkEntrepriseAccess, getEcartsExclusions);
router.put("/:entrepriseId/ecarts/exclusions", protect, canWrite, checkEntrepriseAccess, setEcartsExclusions);

// Purge de l'affichage « corrigé » sur la feuille d'écarts : les lignes
// corrigées (affichées même sous le seuil) redeviennent soumises aux filtres
// normaux. La trace de correction (modifie, valeurs d'origine) est conservée.
router.post("/:entrepriseId/ecarts/purger-corrections", protect, canWrite, checkEntrepriseAccess, purgerCorrectionsEcarts);

// « Recommencer la zone » = TABLE RASE d'une zone (lignes bipées, imports,
// statut imprimé, .DAT/PDF archivés) : SUPER-admin seulement depuis le
// 07/12/2026 (écran « Danger » — aucune suppression accidentelle ne doit
// pouvoir compromettre un inventaire en cours).
router.post("/:entrepriseId/recommencer", protect, superAdmin, checkEntrepriseAccess, recommencerZone);

// VÉRIFICATION CONTRÔLE : marquer/démarquer une zone « vérifiée » (étape
// manuelle après le contrôle, sans code-barres). Double droit comme le stock
// figé : l'étape relève du cycle d'inventaire mais se pilote depuis cet écran.
router.post("/:entrepriseId/zone-verification", protect, canWriteImport, checkEntrepriseAccess, setVerificationZone);

// Figer / défiger le stock (photo de la base article pour la feuille d'écarts).
// Même double-droit que la feuille d'écarts (l'action vit à côté d'elle).
router.post("/:entrepriseId/stock-fige", protect, canWriteImport, checkEntrepriseAccess, setStockFige);

// Fichiers .dat d'intégration Stock XL (un par dépôt S1..S5, ZIP téléchargé).
router.get("/:entrepriseId/integration-dat", protect, canReadImport, checkEntrepriseAccess, genererDatIntegration);


// Gisements d'un emplacement, lus dans la fiche article (zones proposées à
// l'import de proformas — indépendantes du référentiel et du bipage).
router.get("/:entrepriseId/gisements-emplacement", protect, canReadImport, checkEntrepriseAccess, getGisementsEmplacement);

// TOUS les imports (proformas / Excel) de l'inventaire actif, par document ×
// zone × mode — section « Imports » de l'écran Danger (la lecture reste en
// double droit : c'est la vue « quelle zone a reçu quoi »).
router.get("/:entrepriseId/imports", protect, canReadImport, checkEntrepriseAccess, listImportsBipage);
// SUPPRESSION d'imports (un document précis ou toute une zone) : SUPER-admin
// seulement, comme toutes les suppressions de l'écran Danger (07/12/2026).
router.delete("/:entrepriseId/imports", protect, superAdmin, checkEntrepriseAccess, supprimerImportsBipage);

// ─── Import depuis les proformas de l'ERP ─────────────────────────────────
router.get("/:entrepriseId/proformas", protect, canReadImport, checkEntrepriseAccess, listProformasBipage);
// Aperçu AVANT écriture : impact article par article + état des phases de la zone.
router.post("/:entrepriseId/proformas/apercu", protect, canReadImport, checkEntrepriseAccess, apercuImportProformas);
router.post("/:entrepriseId/import-proformas", protect, canWriteImport, checkEntrepriseAccess, importProformasBipage);
// Impression À LA DEMANDE de la fiche d'imports d'une zone (choix « Imprimer »
// proposé après l'import, 08/12/2026) : pose reprintRequested, l'agent local
// imprime au passage suivant.
router.post("/:entrepriseId/fiche-zone-imports/imprimer", protect, canWriteImport, checkEntrepriseAccess, imprimerFicheImportsZone);
// Fiche de contrôle PDF d'une proforma déjà importée (ouverte dans un onglet).
router.get("/:entrepriseId/proformas/:numfact/fiche-pdf", protect, canReadImport, checkEntrepriseAccess, ficheProformaImportee);

// ─── Import depuis un fichier Excel ───────────────────────────────────────
router.get("/:entrepriseId/modele-excel", protect, canReadImport, checkEntrepriseAccess, modeleExcelBipage);
// Aperçu sans écriture (13/12/2026) : le fichier est renvoyé une seconde fois
// à l'import réel après confirmation — même garde de lecture que l'aperçu
// proforma.
router.post("/:entrepriseId/import-excel/apercu", protect, canReadImport, checkEntrepriseAccess, uploadExcel, apercuImportExcel);
router.post("/:entrepriseId/import-excel", protect, canWriteImport, checkEntrepriseAccess, uploadExcel, importExcelBipage);

// ─── Ajout contrôle inventaire ────────────────────────────────────────────
// Formulaire dédié aux bipages OUBLIÉS découverts au contrôle : contexte
// (zones + emplacements de la session), résolution dynamique du code saisi,
// et création de la ligne (source "controle", zone facultative → CONTROLE).
router.get("/:entrepriseId/controle-contexte", protect, canRead, checkEntrepriseAccess, getContexteControle);
router.get("/:entrepriseId/resoudre-article", protect, canRead, checkEntrepriseAccess, resoudreArticleControle);
router.post("/:entrepriseId/ligne-controle", protect, canWrite, checkEntrepriseAccess, ajouterLigneControle);
// Ajout de PLUSIEURS bipages de contrôle d'un coup (13/12/2026) — mêmes
// règles que l'unitaire, lignes invalides renvoyées sans jeter le lot.
router.post("/:entrepriseId/lignes-controle", protect, canWrite, checkEntrepriseAccess, ajouterLignesControle);
// Correction / suppression d'un ajout de contrôle saisi par erreur — réservées
// aux lignes « source: controle » (PAS de marquage « corrigée » : voir le
// contrôleur).
router.put("/:entrepriseId/ligne-controle/:id", protect, canWrite, checkEntrepriseAccess, modifierLigneControle);
router.delete("/:entrepriseId/ligne-controle/:id", protect, canWrite, checkEntrepriseAccess, supprimerLigneControle);
// Fiche de saisie VIERGE (A4 paysage téléchargé) : à remplir au stylo en
// rayon avant la saisie dans l'écran.
router.get("/:entrepriseId/fiche-controle-vierge", protect, canRead, checkEntrepriseAccess, ficheViergeControle);

router.get("/:entrepriseId", protect, canRead, checkEntrepriseAccess, getBipages);

// Ajout d'une ligne A LA MAIN dans la zone filtree. La zone et l'emplacement
// ne sont pas saisis : ils viennent du filtre et sont verifies contre le
// snapshot de la session (voir le controleur).
router.post("/:entrepriseId/ligne", protect, canWrite, checkEntrepriseAccess, ajouterLigneBipage);
// Ajout de PLUSIEURS lignes d'un bloc (« NART / qté » par ligne, 08/12/2026) —
// mêmes règles et même garde que l'ajout unitaire.
router.post("/:entrepriseId/lignes", protect, canWrite, checkEntrepriseAccess, ajouterLignesBipage);

router.put("/:entrepriseId/:id", protect, canWrite, checkEntrepriseAccess, updateBipage);

export default router;