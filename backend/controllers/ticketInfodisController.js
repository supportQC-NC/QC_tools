// backend/controllers/ticketInfodisController.js
//
// Tickets d'intervention Infodis — deux publics, deux familles de routes :
//   /api/tickets-infodis/*        : utilisateurs internes (module ticket_infodis)
//   /api/tickets-infodis/presta/* : le compte Infodis (module ticket_infodis_presta)
//
// ⚠️ AUCUN scoping société sur ces routes (exception assumée, comme la liste
// des agents d'inventaire) : le réseau est commun à tout le groupe — un
// lecteur du module voit tous les tickets, Infodis voit tous les sites. La
// société du ticket est une INFORMATION (où intervenir), pas un périmètre.

import asyncHandler from "../middleware/asyncHandler.js";
import TicketInfodis, {
  prochainNumeroTicket,
  TICKET_PRIORITES,
} from "../models/TicketInfodisModel.js";
import { getTicketInfodisConfig } from "../models/TicketInfodisConfigModel.js";
import ContratInfodis from "../models/ContratInfodisModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import User from "../models/UserModel.js";
import {
  uploadBufferToGridFS,
  deleteFromGridFS,
  openDownloadStream,
} from "../utils/gridfsBucket.js";
import { TICKETS_INFODIS_BUCKET } from "../config/ticketsInfodis.js";
import {
  envoyerTicketAInfodis,
  notifierPlanification,
} from "../services/ticketInfodisEmailService.js";

const POPULATE = [
  { path: "entreprise", select: "trigramme nomComplet" },
  { path: "createur", select: "name email" },
  { path: "planifiePar", select: "name" },
  { path: "cloturePar", select: "name" },
  { path: "annulePar", select: "name" },
];

// multer renvoie les noms de fichiers en latin1 quand le navigateur les envoie
// en UTF-8 (même décodage que les documents de tâches).
const decodeNom = (nom) => {
  try {
    return Buffer.from(nom, "latin1").toString("utf8");
  } catch {
    return nom;
  }
};

const estAdmin = (user) => user?.role === "admin";
const estCreateurOuAdmin = (user, ticket) =>
  estAdmin(user) || String(ticket.createur?._id || ticket.createur) === String(user._id);

// ════════════════════════════ CÔTÉ INTERNE ════════════════════════════════

// @desc    Liste des tickets (filtres ?statut= &entrepriseId= ; archivés inclus
//          seulement sur demande explicite ?archives=1)
// @route   GET /api/tickets-infodis
// @access  module ticket_infodis (read)
const listerTickets = asyncHandler(async (req, res) => {
  const { statut, entrepriseId, archives } = req.query;
  const filtre = {};
  if (statut) filtre.statut = statut;
  else if (archives !== "1") filtre.statut = { $in: ["nouveau", "planifie"] };
  if (entrepriseId) filtre.entreprise = entrepriseId;

  const tickets = await TicketInfodis.find(filtre)
    .sort({ createdAt: -1 })
    .limit(500)
    .populate(POPULATE)
    .lean();
  res.json(tickets);
});

// @desc    Créer un ticket (+ pièces jointes) et l'envoyer à Infodis
// @route   POST /api/tickets-infodis   (multipart : champs + fichiers[])
// @access  module ticket_infodis (write)
const creerTicket = asyncHandler(async (req, res) => {
  const { entrepriseId, titre, description, priorite, categorie, demandeur } =
    req.body;

  if (!titre?.trim()) {
    res.status(400);
    throw new Error("Titre requis");
  }
  const entreprise = await Entreprise.findById(entrepriseId).select(
    "trigramme nomComplet",
  );
  if (!entreprise) {
    res.status(400);
    throw new Error("Société concernée requise");
  }

  // Pièces jointes -> GridFS (bucket dédié).
  const piecesJointes = [];
  for (const f of req.files || []) {
    const fileName = decodeNom(f.originalname);
    const fileId = await uploadBufferToGridFS(
      f.buffer,
      fileName,
      f.mimetype || "application/octet-stream",
      TICKETS_INFODIS_BUCKET,
    );
    piecesJointes.push({
      fileId,
      fileName,
      mimeType: f.mimetype || "application/octet-stream",
      size: f.size || f.buffer.length || 0,
      uploadedBy: req.user._id,
    });
  }

  const ticket = await TicketInfodis.create({
    numero: await prochainNumeroTicket(),
    entreprise: entreprise._id,
    titre: titre.trim(),
    description: description || "",
    priorite: TICKET_PRIORITES.includes(priorite) ? priorite : "normale",
    categorie: categorie || "",
    demandeur: demandeur || "",
    createur: req.user._id,
    piecesJointes,
  });

  // Email à Infodis (mode test par défaut). Un échec ne bloque pas la
  // création : la trace est stockée et affichée sur le ticket.
  const config = await getTicketInfodisConfig();
  ticket.emailCreation = await envoyerTicketAInfodis(ticket, entreprise, config);
  await ticket.save();

  res.status(201).json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    Détail d'un ticket
// @route   GET /api/tickets-infodis/:id
// @access  module ticket_infodis (read)
const getTicket = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id)
    .populate(POPULATE)
    .lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  res.json(ticket);
});

// @desc    Commenter un ticket (côté interne)
// @route   POST /api/tickets-infodis/:id/commentaires
// @access  module ticket_infodis (write)
const commenterTicket = asyncHandler(async (req, res) => {
  const texte = String(req.body.texte || "").trim();
  if (!texte) {
    res.status(400);
    throw new Error("Commentaire vide");
  }
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  ticket.commentaires.push({
    auteur: req.user._id,
    auteurNom: req.user.name || "",
    parPrestataire: false,
    texte,
  });
  await ticket.save();
  res.status(201).json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    Saisir/corriger la date d'intervention CÔTÉ INTERNE (quand Infodis
//          confirme par téléphone plutôt que via son accès)
// @route   PATCH /api/tickets-infodis/:id/date
// @access  module ticket_infodis (write)
const planifierTicketInterne = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  await appliquerPlanification(ticket, req.body.dateIntervention, req.user, res);
});

// Cœur partagé interne/presta de la confirmation de date.
const appliquerPlanification = async (ticket, dateBrute, user, res) => {
  if (!["nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Ticket clôturé : date non modifiable");
  }
  const date = new Date(dateBrute);
  if (!dateBrute || Number.isNaN(date.getTime())) {
    res.status(400);
    throw new Error("Date d'intervention invalide");
  }
  ticket.dateIntervention = date;
  ticket.statut = "planifie";
  ticket.planifiePar = user._id;
  ticket.planifieLe = new Date();
  await ticket.save();

  // Prévenir le créateur (sauf s'il vient de la saisir lui-même).
  if (String(ticket.createur) !== String(user._id)) {
    const [createur, entreprise] = await Promise.all([
      User.findById(ticket.createur).select("name email").lean(),
      Entreprise.findById(ticket.entreprise).select("trigramme nomComplet").lean(),
    ]);
    await notifierPlanification(ticket, entreprise, createur);
  }
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
};

// @desc    Clôturer : saisir le temps d'intervention -> ARCHIVE le ticket
// @route   PATCH /api/tickets-infodis/:id/cloture   { tempsMinutes }
// @access  module ticket_infodis (write) — créateur du ticket ou admin
const cloturerTicket = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (!estCreateurOuAdmin(req.user, ticket)) {
    res.status(403);
    throw new Error("Seul le créateur du ticket ou un admin peut le clôturer");
  }
  if (!["nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Ticket déjà clôturé");
  }
  const temps = Number(req.body.tempsMinutes);
  if (!Number.isFinite(temps) || temps <= 0) {
    res.status(400);
    throw new Error("Temps d'intervention requis (en minutes)");
  }
  ticket.tempsMinutes = Math.round(temps);
  ticket.statut = "archive";
  ticket.cloturePar = req.user._id;
  ticket.clotureLe = new Date();
  // Débit du CONTRAT D'HEURES actif : le ticket garde la référence pour
  // toujours (l'historique des tranches de 50 h reste exact même après
  // renouvellement). Clôturé sans contrat ouvert -> comptabilisé « hors
  // contrat », rattrapable à la création du premier contrat.
  const contratActif = await ContratInfodis.findOne({ actif: true }).select("_id");
  if (contratActif) ticket.contrat = contratActif._id;
  await ticket.save();
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// ════════════════════════════ CONTRAT D'HEURES ═════════════════════════════
// Infodis vend des tranches de 50 h renouvelables : le compteur dit où en est
// la tranche courante, l'historique dit en combien de temps chaque tranche a
// été consommée. Visible des utilisateurs qui peuvent créer des tickets.

// @desc    Contrats + consommation (minutes par contrat, tickets hors contrat)
// @route   GET /api/tickets-infodis/contrats
// @access  module ticket_infodis (write — le compteur est réservé aux
//          demandeurs, décision client du 18/12/2026)
const getContrats = asyncHandler(async (_req, res) => {
  const [contrats, conso] = await Promise.all([
    ContratInfodis.find().sort({ debutLe: 1 }).lean(),
    TicketInfodis.aggregate([
      { $match: { statut: "archive", tempsMinutes: { $gt: 0 } } },
      {
        $group: {
          _id: "$contrat",
          minutes: { $sum: "$tempsMinutes" },
          nbTickets: { $sum: 1 },
        },
      },
    ]),
  ]);
  const parContrat = new Map(conso.map((c) => [String(c._id), c]));
  const horsContrat = parContrat.get("null") || { minutes: 0, nbTickets: 0 };

  res.json({
    contrats: contrats.map((c) => {
      const d = parContrat.get(String(c._id)) || { minutes: 0, nbTickets: 0 };
      return {
        ...c,
        consommeMinutes: d.minutes + (c.ajustementMinutes || 0),
        nbTickets: d.nbTickets,
      };
    }),
    horsContrat: { minutes: horsContrat.minutes, nbTickets: horsContrat.nbTickets },
  });
});

// @desc    Ouvrir / renouveler le contrat : clôt la tranche courante et en
//          ouvre une neuve. À la toute première ouverture, les tickets déjà
//          archivés sans contrat sont rattachés à la nouvelle tranche.
// @route   POST /api/tickets-infodis/contrats   { heuresTotal?, note? }
// @access  admin
const renouvelerContrat = asyncHandler(async (req, res) => {
  const premier = (await ContratInfodis.countDocuments()) === 0;

  await ContratInfodis.updateMany(
    { actif: true },
    { $set: { actif: false, clotureLe: new Date() } },
  );

  const heures = Number(req.body.heuresTotal);
  const contrat = await ContratInfodis.create({
    heuresTotal: Number.isFinite(heures) && heures > 0 ? heures : 50,
    note: String(req.body.note || ""),
  });

  if (premier) {
    await TicketInfodis.updateMany(
      { statut: "archive", contrat: null },
      { $set: { contrat: contrat._id } },
    );
  }
  res.status(201).json(contrat);
});

// @desc    Corriger un contrat (heures de la tranche, ajustement manuel pour
//          coller au relevé Infodis, date d'ouverture, note)
// @route   PUT /api/tickets-infodis/contrats/:id
// @access  admin
const updateContrat = asyncHandler(async (req, res) => {
  const contrat = await ContratInfodis.findById(req.params.id);
  if (!contrat) {
    res.status(404);
    throw new Error("Contrat introuvable");
  }
  if (req.body.heuresTotal !== undefined) {
    const h = Number(req.body.heuresTotal);
    if (!Number.isFinite(h) || h <= 0) {
      res.status(400);
      throw new Error("Nombre d'heures invalide");
    }
    contrat.heuresTotal = h;
  }
  if (req.body.ajustementMinutes !== undefined) {
    const m = Number(req.body.ajustementMinutes);
    if (!Number.isFinite(m)) {
      res.status(400);
      throw new Error("Ajustement invalide");
    }
    contrat.ajustementMinutes = Math.round(m);
  }
  if (req.body.debutLe !== undefined) {
    const d = new Date(req.body.debutLe);
    if (Number.isNaN(d.getTime())) {
      res.status(400);
      throw new Error("Date d'ouverture invalide");
    }
    contrat.debutLe = d;
  }
  if (req.body.note !== undefined) contrat.note = String(req.body.note);
  await contrat.save();
  res.json(contrat);
});

// @desc    Annuler un ticket (avant intervention)
// @route   PATCH /api/tickets-infodis/:id/annuler
// @access  module ticket_infodis (write) — créateur ou admin
const annulerTicket = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (!estCreateurOuAdmin(req.user, ticket)) {
    res.status(403);
    throw new Error("Seul le créateur du ticket ou un admin peut l'annuler");
  }
  if (!["nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Ticket déjà clôturé");
  }
  ticket.statut = "annule";
  ticket.annulePar = req.user._id;
  ticket.annuleLe = new Date();
  await ticket.save();
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    Supprimer un ticket ANNULÉ ou ARCHIVÉ (ménage) + ses PJ GridFS
// @route   DELETE /api/tickets-infodis/:id
// @access  module ticket_infodis (delete) — admin dans les faits
const supprimerTicket = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (!["archive", "annule"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Seul un ticket archivé ou annulé peut être supprimé");
  }
  for (const pj of ticket.piecesJointes || []) {
    await deleteFromGridFS(pj.fileId, TICKETS_INFODIS_BUCKET);
  }
  await TicketInfodis.deleteOne({ _id: ticket._id });
  res.json({ message: "Ticket supprimé" });
});

// ── Pièces jointes ───────────────────────────────────────────────────────────

const streamerPieceJointe = (ticket, docId, res) => {
  const pj = (ticket.piecesJointes || []).find(
    (d) => d._id.toString() === docId,
  );
  if (!pj) {
    res.status(404);
    throw new Error("Pièce jointe introuvable");
  }
  res.setHeader("Content-Type", pj.mimeType || "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="${encodeURIComponent(pj.fileName)}"`,
  );
  openDownloadStream(pj.fileId, TICKETS_INFODIS_BUCKET).pipe(res);
};

// @desc    Afficher / télécharger une pièce jointe
// @route   GET /api/tickets-infodis/:id/documents/:docId
// @access  module ticket_infodis (read)
const telechargerPieceJointe = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id).lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  streamerPieceJointe(ticket, req.params.docId, res);
});

// ── Configuration (admin) ────────────────────────────────────────────────────

// @desc    Lire la configuration du module
// @route   GET /api/tickets-infodis/config
// @access  admin
const getConfig = asyncHandler(async (_req, res) => {
  res.json(await getTicketInfodisConfig());
});

const nettoieEmails = (liste) =>
  [...new Set((Array.isArray(liste) ? liste : []).map((e) => String(e).trim()).filter(Boolean))];

// @desc    Modifier la configuration (adresses Infodis, mode test, catégories)
// @route   PUT /api/tickets-infodis/config
// @access  admin
const updateConfig = asyncHandler(async (req, res) => {
  const cfg = await getTicketInfodisConfig();
  if (req.body.emailsInfodis !== undefined) {
    cfg.emailsInfodis = nettoieEmails(req.body.emailsInfodis);
  }
  if (req.body.testEmails !== undefined) {
    cfg.testEmails = nettoieEmails(req.body.testEmails);
  }
  if (req.body.testMode !== undefined) cfg.testMode = !!req.body.testMode;
  if (req.body.categories !== undefined) {
    cfg.categories = (Array.isArray(req.body.categories) ? req.body.categories : [])
      .map((c) => String(c).trim())
      .filter(Boolean);
  }
  await cfg.save();
  res.json(cfg);
});

// @desc    Catégories + sociétés pour le formulaire de création (tout lecteur)
// @route   GET /api/tickets-infodis/referentiel
// @access  module ticket_infodis (read)
const getReferentiel = asyncHandler(async (_req, res) => {
  const [cfg, entreprises] = await Promise.all([
    getTicketInfodisConfig(),
    Entreprise.find({ isActive: true }).select("trigramme nomComplet").sort("trigramme").lean(),
  ]);
  res.json({
    categories: cfg.categories,
    testMode: cfg.testMode,
    entreprises,
  });
});

// ════════════════════════════ CÔTÉ INFODIS ════════════════════════════════
// Le compte prestataire ne voit que les tickets VIVANTS (nouveau / planifié) :
// les archivés et annulés sortent de sa vue.

const FILTRE_PRESTA = { statut: { $in: ["nouveau", "planifie"] } };

// @desc    Tickets en cours, toutes sociétés
// @route   GET /api/tickets-infodis/presta
// @access  module ticket_infodis_presta (read)
const listerTicketsPresta = asyncHandler(async (_req, res) => {
  // ⚠️ pas de .sort({ priorite: 1 }) : l'ordre ALPHABÉTIQUE mettrait les
  // urgents en dernier (basse < normale < urgente). L'écran trie par poids.
  const tickets = await TicketInfodis.find(FILTRE_PRESTA)
    .sort({ createdAt: -1 })
    .populate(POPULATE)
    .lean();
  res.json(tickets);
});

// @desc    Détail d'un ticket en cours
// @route   GET /api/tickets-infodis/presta/:id
// @access  module ticket_infodis_presta (read)
const getTicketPresta = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findOne({
    _id: req.params.id,
    ...FILTRE_PRESTA,
  })
    .populate(POPULATE)
    .lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  res.json(ticket);
});

// @desc    Confirmer la date d'intervention
// @route   PATCH /api/tickets-infodis/presta/:id/date
// @access  module ticket_infodis_presta (write)
const planifierTicketPresta = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findOne({
    _id: req.params.id,
    ...FILTRE_PRESTA,
  });
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  await appliquerPlanification(ticket, req.body.dateIntervention, req.user, res);
});

// @desc    Commenter (côté Infodis)
// @route   POST /api/tickets-infodis/presta/:id/commentaires
// @access  module ticket_infodis_presta (write)
const commenterTicketPresta = asyncHandler(async (req, res) => {
  const texte = String(req.body.texte || "").trim();
  if (!texte) {
    res.status(400);
    throw new Error("Commentaire vide");
  }
  const ticket = await TicketInfodis.findOne({
    _id: req.params.id,
    ...FILTRE_PRESTA,
  });
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  ticket.commentaires.push({
    auteur: req.user._id,
    auteurNom: req.user.name || "Infodis",
    parPrestataire: true,
    texte,
  });
  await ticket.save();
  res
    .status(201)
    .json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    Pièce jointe (côté Infodis, tickets vivants seulement)
// @route   GET /api/tickets-infodis/presta/:id/documents/:docId
// @access  module ticket_infodis_presta (read)
const telechargerPieceJointePresta = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findOne({
    _id: req.params.id,
    ...FILTRE_PRESTA,
  }).lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  streamerPieceJointe(ticket, req.params.docId, res);
});

export {
  listerTickets,
  creerTicket,
  getTicket,
  commenterTicket,
  planifierTicketInterne,
  cloturerTicket,
  annulerTicket,
  supprimerTicket,
  telechargerPieceJointe,
  getConfig,
  updateConfig,
  getReferentiel,
  getContrats,
  renouvelerContrat,
  updateContrat,
  listerTicketsPresta,
  getTicketPresta,
  planifierTicketPresta,
  commenterTicketPresta,
  telechargerPieceJointePresta,
};
