// backend/routes/inventaireCollecteRoutes.js
import express from "express";
import {
  resoudreZone,
  getSessionActive,
  createCollecte,
  getCollectesEnCours,
  getCollecteById,
  scanArticleCollecte,
  addLigneCollecte,
  updateLigneCollecte,
  deleteLigneCollecte,
  exportCollecte,
  getRecapZones,
  getRecapZonePdf,
  deleteCollecte,
  getSuiviBipage,
  getZonesSansBipage,
  getAgentsInventaire,
  updateObservationCollecte,
  supprimerBipageCollecte,
  setMiseAZeroCollecte,
  getLignesBipageCollecte,
  lignesActionCollecte,
  deplacerComptageZone,
  getCatalogueOffline,
  depotHorsLigne,
} from "../controllers/inventaireCollecteController.js";
import { protect } from "../middleware/authMiddleware.js";
import {
  checkEntrepriseAccess,
  checkModuleAccess,
} from "../middleware/checkEntrepriseAccess.js";
import { superAdmin } from "../middleware/accessControl.js";

const router = express.Router();

// Routes littérales d'abord, puis routes paramétrées
router.route("/resoudre-zone").post(protect, resoudreZone);
// Porte d'entrée mobile : un inventaire est-il en cours ?
router.route("/session-active/:entrepriseId").get(protect, getSessionActive);
router.route("/en-cours/:entrepriseId").get(protect, getCollectesEnCours);
// Récap de la session active, regroupé par zone (avec écarts qté + XPF)
router.route("/recap-zones/:entrepriseId").get(protect, getRecapZones);
// PDF "fiche de contrôle" d'UNE zone (même moteur que les fiches de contrôle)
router.route("/recap-zones/:entrepriseId/pdf").get(protect, getRecapZonePdf);

// ─── Suivi bipage (écran web) ──────────────────────────────────────────────
// Contrairement au reste du routeur (appelé par le collecteur, `protect` seul),
// ces routes sont des routes d'ADMINISTRATION : elles sont gardées par le
// module « inventaire » et par l'accès société.
router
  .route("/suivi-bipage/:entrepriseId")
  .get(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "read"),
    getSuiviBipage,
  );
// Zones ACTIVES sans aucune ligne de bipage (diagnostic « reste à faire »).
router
  .route("/zones-sans-bipage/:entrepriseId")
  .get(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "read"),
    getZonesSansBipage,
  );
// Agents de l'inventaire (écran dédié) : synthèse par personne, collecteur +
// coupons détachables réunis.
router
  .route("/agents-inventaire/:entrepriseId")
  .get(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "read"),
    getAgentsInventaire,
  );
router
  .route("/suivi-bipage/:entrepriseId/:id/observation")
  .patch(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "write"),
    updateObservationCollecte,
  );
// Actions sur UN bipage depuis le suivi (inventaire ACTIF seulement) :
// suppression (lignes retirées du détail et des écarts, zone recomposée) et
// mise à 0 réversible (lignes conservées, quantités nulles).
router
  .route("/suivi-bipage/:entrepriseId/:id")
  .delete(
    // SUPER-admin seulement (07/12/2026, écran « Danger ») : supprimer un
    // bipage retire ses lignes du détail et des écarts et recompose la zone —
    // une suppression accidentelle fausserait l'inventaire en cours. La mise
    // à 0 (réversible) reste en write.
    protect,
    superAdmin,
    checkEntrepriseAccess,
    supprimerBipageCollecte,
  );
router
  .route("/suivi-bipage/:entrepriseId/:id/mise-a-zero")
  .patch(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "write"),
    setMiseAZeroCollecte,
  );
// Déplacer TOUT le comptage d'une zone vers une autre (écran Danger,
// 08/12/2026) : SUPER-admin — le comptage de la source est réétiqueté vers la
// cible (ajouté à la suite si elle en porte déjà), les deux zones recomposées.
// ⚠️ Route LITTÉRALE à 3 segments : déclarée avant les routes « :id ».
router
  .route("/suivi-bipage/:entrepriseId/deplacer-zone")
  .post(protect, superAdmin, checkEntrepriseAccess, deplacerComptageZone);
// Lignes d'un bipage (écran Danger : « dérouler » avant d'agir) — lecture.
router
  .route("/suivi-bipage/:entrepriseId/:id/lignes")
  .get(
    protect,
    checkEntrepriseAccess,
    checkModuleAccess("inventaire", "read"),
    getLignesBipageCollecte,
  );
// Action sur UNE PARTIE des lignes (supprimer / zero / retablir) : SUPER-admin
// seulement, comme la suppression du bipage entier — la zone est recomposée.
router
  .route("/suivi-bipage/:entrepriseId/:id/lignes-action")
  .post(protect, superAdmin, checkEntrepriseAccess, lignesActionCollecte);
// ─── Mode HORS LIGNE du collecteur ─────────────────────────────────────────
// Catalogue articles compact (image de la base, téléchargée avant de passer
// hors ligne) + dépôt différé des zones bipées sans réseau.
router
  .route("/catalogue-offline/:entrepriseId")
  .get(protect, getCatalogueOffline);
router.route("/depot-horsligne").post(protect, depotHorsLigne);

router.route("/").post(protect, createCollecte);

router.route("/:id").get(protect, getCollecteById).delete(protect, deleteCollecte);
router.route("/:id/scan").post(protect, scanArticleCollecte);
router.route("/:id/lignes").post(protect, addLigneCollecte);
router
  .route("/:id/lignes/:ligneId")
  .put(protect, updateLigneCollecte)
  .delete(protect, deleteLigneCollecte);
router.route("/:id/export").post(protect, exportCollecte);

export default router;