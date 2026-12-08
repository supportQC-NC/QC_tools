// backend/routes/articlesSansPhotoRoutes.js
//
// ARTICLES SANS PHOTO — liste par société des articles dont `article.FOTO`
// ≠ "F", avec export Excel. Module `articles_sans_photo_admin`, lecture seule.
import express from "express";
import {
  getArticlesSansPhoto,
  exportArticlesSansPhoto,
} from "../controllers/articlesSansPhotoController.js";
import { protect } from "../middleware/authMiddleware.js";
import {
  checkEntrepriseAccess,
  checkModuleAccess,
} from "../middleware/checkEntrepriseAccess.js";

const router = express.Router();

const read = [
  protect,
  checkModuleAccess("articles_sans_photo_admin", "read"),
  checkEntrepriseAccess,
];

router.get("/:nomDossierDBF", read, getArticlesSansPhoto);
router.get("/:nomDossierDBF/export", read, exportArticlesSansPhoto);

export default router;
