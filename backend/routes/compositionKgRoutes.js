// backend/routes/compositionKgRoutes.js
import express from "express";
import {
  verifierCompositions,
  exportExcel,
  exportFicheComptage,
} from "../controllers/compositionKgController.js";
import { protect } from "../middleware/authMiddleware.js";
import {
  checkEntrepriseAccess,
  checkModuleAccess,
} from "../middleware/checkEntrepriseAccess.js";

const router = express.Router();

const canRead = checkModuleAccess("composition_kg", "read");

// Vérification des proformas contre basecomp.dbf (lecture seule).
router.get(
  "/:nomDossierDBF/verifier",
  protect,
  checkEntrepriseAccess,
  canRead,
  verifierCompositions,
);

// Export Excel : oubliés + détail + synthèse.
router.get(
  "/:nomDossierDBF/excel",
  protect,
  checkEntrepriseAccess,
  canRead,
  exportExcel,
);

// Fiche de comptage (peser / compter), au choix Excel ou PDF (?format=).
router.get(
  "/:nomDossierDBF/fiche-comptage",
  protect,
  checkEntrepriseAccess,
  canRead,
  exportFicheComptage,
);

export default router;
