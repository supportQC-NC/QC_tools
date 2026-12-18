// backend/routes/ficheControleRoutes.js
import express from "express";
import {
  getFiches,
  scanMaintenant,
  statutSurveillance,
  demarrerSurveillance,
  arreterSurveillance,
  reimprimer,
  telechargerPdf,
  supprimerFiche,
  marquerImprimees,
  rechercheArticleFiches,
} from "../controllers/ficheControleController.js";
import { protect, admin } from "../middleware/authMiddleware.js";
import {
  checkEntrepriseAccess,
  checkModuleAccess,
} from "../middleware/checkEntrepriseAccess.js";
// Zone Danger ouverte aux ADMINS (18/12/2026) — plus de superAdmin ici.

const router = express.Router();

const canRead = checkModuleAccess("fiches_controle_admin", "read");
const canWrite = checkModuleAccess("fiches_controle_admin", "write");
// (canDelete supprimé le 07/12/2026 : la seule route delete appartient à
// l'écran « Danger » — admin depuis le 18/12/2026.)

// ----- Contrôle de la surveillance (global) -----
router.get("/watch/status", protect, canRead, statutSurveillance);
router.post("/watch/start", protect, canWrite, demarrerSurveillance);
router.post("/watch/stop", protect, canWrite, arreterSurveillance);

router.get("/:entrepriseId", protect, canRead, checkEntrepriseAccess, getFiches);

// Recherche par article (13/12/2026) : NART ou gencode → zones où l'article a
// été compté, pour retrouver ses fiches.
router.get("/:entrepriseId/recherche-article", protect, canRead, checkEntrepriseAccess, rechercheArticleFiches);

router.post("/:entrepriseId/scan", protect, canWrite, checkEntrepriseAccess, scanMaintenant);

// Marquer des fiches imprimées / à imprimer (rangement de l'écran).
router.post("/:entrepriseId/marquer-imprimees", protect, canWrite, checkEntrepriseAccess, marquerImprimees);

router.post("/:entrepriseId/:id/reprint", protect, canWrite, checkEntrepriseAccess, reimprimer);

router.get("/:entrepriseId/:id/pdf", protect, canRead, checkEntrepriseAccess, telechargerPdf);

// SUPER-admin seulement (07/12/2026, écran « Danger ») : la suppression
// d'une fiche (et de son PDF) ne doit pas pouvoir arriver par accident
// pendant un inventaire en cours. Le droit module "delete" ne suffit plus.
router.delete("/:entrepriseId/:id", protect, admin, checkEntrepriseAccess, supprimerFiche);

export default router;