// backend/routes/ticketInfodisRoutes.js
//
// Tickets d'intervention Infodis.
//
// ⚠️ Pas de checkEntrepriseAccess ici (exception assumée, documentée dans le
// contrôleur) : le réseau est commun au groupe, la société d'un ticket dit OÙ
// intervenir, pas QUI peut le voir. Deux modules distincts gardent les deux
// familles de routes :
//   - ticket_infodis        : utilisateurs internes ;
//   - ticket_infodis_presta : le compte Infodis UNIQUEMENT (accordé par
//     l'admin à ce seul compte — il ne voit que ces routes-là).

import express from "express";
import multer from "multer";
import { protect, admin } from "../middleware/authMiddleware.js";
import { checkModuleAccess } from "../middleware/checkEntrepriseAccess.js";
import { telechargerDossierTicket } from "../controllers/ticketInfodisDossierController.js";
import {
  getContrats,
  renouvelerContrat,
  updateContrat,
  exporterTickets,
  getStats,
  getResume,
  ajouterDocuments,
  ajouterDocumentsPresta,
  listerTickets,
  creerTicket,
  getTicket,
  commenterTicket,
  planifierTicketInterne,
  cloturerTicket,
  annulerTicket,
  listerMesDemandes,
  listerDemandesAValider,
  getDemande,
  validerDemande,
  refuserDemande,
  telechargerPieceJointeDemande,
  supprimerTicket,
  telechargerPieceJointe,
  getConfig,
  updateConfig,
  getReferentiel,
  listerTicketsPresta,
  getTicketPresta,
  planifierTicketPresta,
  commenterTicketPresta,
  telechargerPieceJointePresta,
} from "../controllers/ticketInfodisController.js";

const router = express.Router();

// Pièces jointes en mémoire -> GridFS. Images et PDF, 15 Mo par fichier,
// 8 fichiers max par ticket.
const uploadPj = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 8 },
  fileFilter: (_req, file, cb) => {
    const ok =
      /^image\//.test(file.mimetype) || file.mimetype === "application/pdf";
    cb(ok ? null : new Error("Seules les images et les PDF sont acceptés"), ok);
  },
}).array("fichiers", 8);

const read = [protect, checkModuleAccess("ticket_infodis", "read")];
const write = [protect, checkModuleAccess("ticket_infodis", "write")];
const del = [protect, checkModuleAccess("ticket_infodis", "delete")];
const prestaRead = [protect, checkModuleAccess("ticket_infodis_presta", "read")];
const prestaWrite = [protect, checkModuleAccess("ticket_infodis_presta", "write")];

// ── Côté Infodis (AVANT /:id : « presta » ne doit pas matcher un ObjectId) ──
router.get("/presta", ...prestaRead, listerTicketsPresta);
router.get("/presta/:id", ...prestaRead, getTicketPresta);
router.patch("/presta/:id/date", ...prestaWrite, planifierTicketPresta);
router.post("/presta/:id/commentaires", ...prestaWrite, commenterTicketPresta);
router.get(
  "/presta/:id/documents/:docId",
  ...prestaRead,
  telechargerPieceJointePresta,
);
router.post("/presta/:id/documents", ...prestaWrite, uploadPj, ajouterDocumentsPresta);

// ── DEMANDES d'intervention (tout utilisateur connecté) ─────────────────────
// Décision client du 21/12/2026 : tout le monde peut DEMANDER une intervention
// (pas besoin du module ticket_infodis), mais le ticket ne part chez Infodis
// qu'une fois VALIDÉ par un admin ou le responsable d'équipe du demandeur
// (gardes dans le contrôleur : estAutoValide / peutValiderTicket). Le compte
// prestataire Infodis est bloqué en amont par le verrou de `protect`.
// ⚠️ Déclarées AVANT /:id : « demandes » n'est pas un ObjectId.
router.post("/demandes", protect, uploadPj, creerTicket);
router.get("/demandes/mes", protect, listerMesDemandes);
router.get("/demandes/a-valider", protect, listerDemandesAValider);
// Référentiel du formulaire (catégories, sociétés) — même handler que le
// module, ouvert à tout utilisateur connecté : rien de sensible dedans.
router.get("/demandes/referentiel", protect, getReferentiel);
router.get("/demandes/:id", protect, getDemande);
router.patch("/demandes/:id/valider", protect, validerDemande);
router.patch("/demandes/:id/refuser", protect, refuserDemande);
// Le créateur annule sa propre demande (garde estCreateurOuAdmin du handler).
router.patch("/demandes/:id/annuler", protect, annulerTicket);
router.get(
  "/demandes/:id/documents/:docId",
  protect,
  telechargerPieceJointeDemande,
);

// ── Contrat d'heures (tranches de 50 h renouvelables) ───────────────────────
// Le compteur est réservé aux utilisateurs qui peuvent DEMANDER un ticket
// (write) — décision client du 18/12/2026 ; la gestion reste admin.
router.get("/contrats", ...write, getContrats);
router.post("/contrats", protect, admin, renouvelerContrat);
router.put("/contrats/:id", protect, admin, updateContrat);

// ── Export Excel et statistiques (lecteurs du module) ───────────────────────
// ⚠️ Déclarées AVANT /:id : « export » et « stats » ne sont pas des ObjectId.
router.get("/export", ...read, exporterTickets);
router.get("/stats", ...read, getStats);
router.get("/resume", ...read, getResume);
router.get("/:id/dossier", ...read, telechargerDossierTicket);

// ── Configuration (admin) et référentiel du formulaire ──────────────────────
router.get("/config", protect, admin, getConfig);
router.put("/config", protect, admin, updateConfig);
router.get("/referentiel", ...read, getReferentiel);

// ── Côté interne ─────────────────────────────────────────────────────────────
router.get("/", ...read, listerTickets);
router.post("/", ...write, uploadPj, creerTicket);
router.get("/:id", ...read, getTicket);
router.post("/:id/commentaires", ...write, commenterTicket);
router.patch("/:id/date", ...write, planifierTicketInterne);
router.patch("/:id/cloture", ...write, cloturerTicket);
router.patch("/:id/annuler", ...write, annulerTicket);
router.delete("/:id", ...del, supprimerTicket);
router.get("/:id/documents/:docId", ...read, telechargerPieceJointe);
router.post("/:id/documents", ...write, uploadPj, ajouterDocuments);

export default router;
