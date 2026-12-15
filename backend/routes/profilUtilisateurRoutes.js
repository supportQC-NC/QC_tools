// backend/routes/profilUtilisateurRoutes.js
//
// PROFILS TYPES de permissions — modèles appliqués au formulaire utilisateur
// (voir ProfilUtilisateurModel). Lecture : admin/responsable (contrôlé dans le
// contrôleur, le rôle suffit — pas de module de permission : ce n'est pas un
// écran, juste un pré-remplissage) ; écriture : admin.

import express from "express";
import { protect, admin } from "../middleware/authMiddleware.js";
import {
  listerProfils,
  creerProfil,
  majProfil,
  supprimerProfil,
} from "../controllers/profilUtilisateurController.js";

const router = express.Router();

router.route("/").get(protect, listerProfils).post(protect, admin, creerProfil);
router
  .route("/:id")
  .put(protect, admin, majProfil)
  .delete(protect, admin, supprimerProfil);

export default router;
