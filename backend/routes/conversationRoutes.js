// backend/routes/conversationRoutes.js
import express from "express";
import multer from "multer";
import {
  getConversations,
  getRoomMembers,
  createConversation,
  deleteConversation,
  leaveConversation,
  addParticipants,
  removeParticipant,
  uploadConversationPhoto,
  getConversationPhoto,
  deleteConversationPhoto,
} from "../controllers/conversationController.js";
import { protect } from "../middleware/authMiddleware.js";

const router = express.Router();

// Photo de groupe : image unique en mémoire → GridFS, 5 Mo max.
const uploadPhoto = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
}).single("photo");

router.use(protect);

router.route("/").get(getConversations).post(createConversation);
router.get("/members", getRoomMembers); // AVANT /:id
router.delete("/:id", deleteConversation);
router.post("/:id/leave", leaveConversation);
// Gestion des participants après création (modérateur : créateur /
// gestionnaire d'équipe) — cœur de la portée "assignes".
router.post("/:id/participants", addParticipants);
router.delete("/:id/participants/:userId", removeParticipant);
router
  .route("/:id/photo")
  .get(getConversationPhoto)
  .post(uploadPhoto, uploadConversationPhoto)
  .delete(deleteConversationPhoto);

export default router;
