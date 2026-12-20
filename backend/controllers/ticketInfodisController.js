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
import Team from "../models/TeamModel.js";
import {
  uploadBufferToGridFS,
  deleteFromGridFS,
  openDownloadStream,
} from "../utils/gridfsBucket.js";
import { TICKETS_INFODIS_BUCKET } from "../config/ticketsInfodis.js";
import ExcelJS from "exceljs";
import { envoyerClasseur } from "../utils/envoyerClasseur.js";
import {
  envoyerTicketAInfodis,
  notifierPlanification,
  notifierCommentairePresta,
  envoyerAlerteContrat,
} from "../services/ticketInfodisEmailService.js";

// ⚠️ UserModel n'a PAS de champ `name` : il porte `prenom` + `nom` (bug
// constaté le 18/12 : « Créé par » vide sur l'export et l'écran).
const POPULATE = [
  { path: "entreprise", select: "trigramme nomComplet" },
  { path: "createur", select: "prenom nom email" },
  { path: "validePar", select: "prenom nom" },
  { path: "planifiePar", select: "prenom nom" },
  { path: "cloturePar", select: "prenom nom" },
  { path: "annulePar", select: "prenom nom" },
];

/** Nom affichable d'un utilisateur (prenom + nom). */
const nomUser = (u) =>
  [u?.prenom, u?.nom].filter(Boolean).join(" ").trim();

// multer renvoie les noms de fichiers en latin1 quand le navigateur les envoie
// en UTF-8 (même décodage que les documents de tâches).
const decodeNom = (nom) => {
  try {
    return Buffer.from(nom, "latin1").toString("utf8");
  } catch {
    return nom;
  }
};

// Temps réel : un événement GLOBAL rafraîchit les écrans ouverts (volumes
// faibles, pas de salon dédié), un événement CIBLÉ `user:<id>` alimente le
// créateur du ticket (date confirmée, réponse d'Infodis).
const emettreMaj = (req, ticket, type) => {
  const io = req.app.get("io");
  if (!io) return;
  io.emit("ticketInfodis:refresh", { ticketId: String(ticket._id), type });
  if (["planification", "commentaire-presta", "validation", "refus"].includes(type)) {
    io.to(`user:${String(ticket.createur?._id || ticket.createur)}`).emit(
      "ticketInfodis:notif",
      { ticketId: String(ticket._id), numero: ticket.numero, type },
    );
  }
};

const estAdmin = (user) => user?.role === "admin";
const estCreateurOuAdmin = (user, ticket) =>
  estAdmin(user) || String(ticket.createur?._id || ticket.createur) === String(user._id);

// ── Validation des DEMANDES (décision client du 21/12/2026) ──────────────────
// Tout utilisateur peut déposer une demande d'intervention, mais le ticket
// n'est ACTIF (et envoyé à Infodis) qu'une fois validé par un admin ou par le
// responsable d'une équipe dont le créateur est MEMBRE.

// Un admin ou un responsable n'a pas besoin de validation : ce qu'il crée part
// directement (il est son propre niveau de validation).
const estAutoValide = (user) =>
  user?.role === "admin" || user?.role === "responsable";

/** L'acteur peut-il valider/refuser CETTE demande ? */
const peutValiderTicket = async (user, ticket) => {
  if (estAdmin(user)) return true;
  if (user?.role !== "responsable") return false;
  const createurId = ticket.createur?._id || ticket.createur;
  const team = await Team.findOne({
    responsable: user._id,
    membres: createurId,
  }).select("_id");
  return !!team;
};

// Ids des responsables à prévenir quand une demande d'un de leurs membres
// arrive (notification socket best-effort).
const responsablesDuCreateur = async (createurId) => {
  const teams = await Team.find({ membres: createurId }).select("responsable");
  return [...new Set(teams.map((t) => String(t.responsable)).filter(Boolean))];
};

// ════════════════════════════ CÔTÉ INTERNE ════════════════════════════════

// @desc    Liste des tickets (filtres ?statut= &entrepriseId= ; archivés inclus
//          seulement sur demande explicite ?archives=1)
// @route   GET /api/tickets-infodis
// @access  module ticket_infodis (read)
const listerTickets = asyncHandler(async (req, res) => {
  const { statut, entrepriseId, archives } = req.query;
  const filtre = {};
  if (statut) filtre.statut = statut;
  else if (archives !== "1")
    filtre.statut = { $in: ["a_valider", "nouveau", "planifie"] };
  if (entrepriseId) filtre.entreprise = entrepriseId;

  const tickets = await TicketInfodis.find(filtre)
    .sort({ createdAt: -1 })
    .limit(500)
    .populate(POPULATE)
    .lean();
  res.json(tickets);
});

// @desc    Créer un ticket (+ pièces jointes). Créé par un admin/responsable :
//          il part tout de suite chez Infodis (statut `nouveau` + email).
//          Créé par tout autre utilisateur : DEMANDE en `a_valider` — l'email
//          ne partira qu'à la validation (validerDemande).
// @route   POST /api/tickets-infodis           (module ticket_infodis write)
//          POST /api/tickets-infodis/demandes  (tout utilisateur connecté)
//          (multipart : champs + fichiers[] — même handler, même règle)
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

  const autoValide = estAutoValide(req.user);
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
    statut: autoValide ? "nouveau" : "a_valider",
  });

  if (autoValide) {
    // Email à Infodis (mode test par défaut). Un échec ne bloque pas la
    // création : la trace est stockée et affichée sur le ticket.
    const config = await getTicketInfodisConfig();
    ticket.emailCreation = await envoyerTicketAInfodis(ticket, entreprise, config);
    await ticket.save();
    emettreMaj(req, ticket, "creation");
  } else {
    // Demande à valider : PAS d'email à Infodis. On prévient les responsables
    // des équipes du créateur (bandeau temps réel, best-effort).
    emettreMaj(req, ticket, "demande");
    const io = req.app.get("io");
    if (io) {
      for (const rid of await responsablesDuCreateur(req.user._id)) {
        io.to(`user:${rid}`).emit("ticketInfodis:notif", {
          ticketId: String(ticket._id),
          numero: ticket.numero,
          type: "demande",
        });
      }
    }
  }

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
    auteurNom: nomUser(req.user),
    parPrestataire: false,
    texte,
  });
  await ticket.save();
  emettreMaj(req, ticket, "commentaire");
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
  await appliquerPlanification(req, ticket, req.body.dateIntervention, res);
});

// Cœur partagé interne/presta de la confirmation de date.
const appliquerPlanification = async (req, ticket, dateBrute, res) => {
  const user = req.user;
  if (!["nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error(
      ticket.statut === "a_valider"
        ? "Demande en attente de validation : elle doit être validée avant d'être planifiée"
        : "Ticket clôturé : date non modifiable",
    );
  }
  const date = new Date(dateBrute);
  if (!dateBrute || Number.isNaN(date.getTime())) {
    res.status(400);
    throw new Error("Date d'intervention invalide");
  }
  // Un REPORT (date déjà posée, différente) se signale comme tel au créateur
  // — « replanifiée du X au Y » dit plus que « confirmée » (demande client).
  const ancienneDate =
    ticket.dateIntervention &&
    new Date(ticket.dateIntervention).getTime() !== date.getTime()
      ? ticket.dateIntervention
      : null;
  if (ancienneDate) {
    ticket.replanifications.push({
      de: ancienneDate,
      a: date,
      par: user._id,
      parPrestataire: !!req.estPrestataire,
    });
  }
  ticket.dateIntervention = date;
  ticket.statut = "planifie";
  ticket.planifiePar = user._id;
  ticket.planifieLe = new Date();
  await ticket.save();

  // Prévenir le créateur (sauf s'il vient de la saisir lui-même).
  if (String(ticket.createur) !== String(user._id)) {
    const [createur, entreprise] = await Promise.all([
      User.findById(ticket.createur).select("prenom nom email").lean(),
      Entreprise.findById(ticket.entreprise).select("trigramme nomComplet").lean(),
    ]);
    await notifierPlanification(ticket, entreprise, createur, ancienneDate);
  }
  emettreMaj(req, ticket, "planification");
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
  ticket.intervenant = String(req.body.intervenant || "").trim();
  ticket.statut = "archive";
  ticket.cloturePar = req.user._id;
  ticket.clotureLe = new Date();
  // Débit du CONTRAT D'HEURES actif : le ticket garde la référence pour
  // toujours (l'historique des tranches de 50 h reste exact même après
  // renouvellement). Clôturé sans contrat ouvert -> comptabilisé « hors
  // contrat », rattrapable à la création du premier contrat.
  const contratActif = await ContratInfodis.findOne({ actif: true });
  if (contratActif) ticket.contrat = contratActif._id;
  await ticket.save();
  emettreMaj(req, ticket, "cloture");

  // ALERTE DE CONSOMMATION : si cette clôture fait franchir 80 % ou 100 % de
  // la tranche, prévenir les admins — UNE alerte par seuil et par tranche
  // (drapeaux alerte80Le / alerte100Le sur le contrat). Best-effort.
  if (contratActif) {
    try {
      const [agg] = await TicketInfodis.aggregate([
        {
          $match: {
            statut: "archive",
            contrat: contratActif._id,
            tempsMinutes: { $gt: 0 },
          },
        },
        { $group: { _id: null, minutes: { $sum: "$tempsMinutes" } } },
      ]);
      const conso = (agg?.minutes || 0) + (contratActif.ajustementMinutes || 0);
      const total = (contratActif.heuresTotal || 50) * 60;
      const pct = total ? (conso / total) * 100 : 0;
      const config = await getTicketInfodisConfig();
      if (pct >= 100 && !contratActif.alerte100Le) {
        if (await envoyerAlerteContrat(contratActif, conso, 100, config)) {
          contratActif.alerte100Le = new Date();
          await contratActif.save();
        }
      } else if (pct >= 80 && !contratActif.alerte80Le) {
        if (await envoyerAlerteContrat(contratActif, conso, 80, config)) {
          contratActif.alerte80Le = new Date();
          await contratActif.save();
        }
      }
    } catch (e) {
      console.warn(`[ticketInfodis] alerte contrat non évaluée : ${e.message}`);
    }
  }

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
  // Une demande encore à valider s'annule aussi (le demandeur se ravise).
  if (!["a_valider", "nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Ticket déjà clôturé");
  }
  ticket.statut = "annule";
  ticket.annulePar = req.user._id;
  ticket.annuleLe = new Date();
  await ticket.save();
  emettreMaj(req, ticket, "annulation");
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// ═══════════════════ DEMANDES (tout utilisateur connecté) ══════════════════
// Routes /api/tickets-infodis/demandes/* : l'espace du DEMANDEUR (pas besoin
// du module ticket_infodis) et des VALIDATEURS (admin / responsable d'équipe).
// ⚠️ Le compte prestataire Infodis n'y accède pas : le verrou prestataire de
// `protect` ne laisse passer que /api/tickets-infodis/presta*.

// @desc    Mes demandes / tickets (créés par moi), tous statuts
// @route   GET /api/tickets-infodis/demandes/mes
// @access  Privé
const listerMesDemandes = asyncHandler(async (req, res) => {
  const tickets = await TicketInfodis.find({ createur: req.user._id })
    .sort({ createdAt: -1 })
    .limit(200)
    .populate(POPULATE)
    .lean();
  res.json(tickets);
});

// @desc    Demandes en attente dans mon périmètre de validation
//          (admin : toutes ; responsable : celles des membres de ses équipes)
// @route   GET /api/tickets-infodis/demandes/a-valider
// @access  Admin ou responsable
const listerDemandesAValider = asyncHandler(async (req, res) => {
  if (!estAutoValide(req.user)) {
    res.status(403);
    throw new Error("Réservé aux administrateurs et responsables d'équipe");
  }
  const filtre = { statut: "a_valider" };
  if (!estAdmin(req.user)) {
    const teams = await Team.find({ responsable: req.user._id }).select(
      "membres",
    );
    const membres = [...new Set(teams.flatMap((t) => t.membres.map(String)))];
    filtre.createur = { $in: membres };
  }
  const tickets = await TicketInfodis.find(filtre)
    .sort({ createdAt: 1 }) // les plus anciennes d'abord : à traiter en premier
    .populate(POPULATE)
    .lean();
  res.json(tickets);
});

// @desc    Détail d'une demande (créateur, ou validateur de son périmètre)
// @route   GET /api/tickets-infodis/demandes/:id
// @access  Créateur / admin / responsable d'équipe du créateur
const getDemande = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id)
    .populate(POPULATE)
    .lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (
    !estCreateurOuAdmin(req.user, ticket) &&
    !(await peutValiderTicket(req.user, ticket))
  ) {
    res.status(403);
    throw new Error("Cette demande n'est pas dans votre périmètre");
  }
  res.json(ticket);
});

// @desc    VALIDER une demande : le ticket devient actif et part chez Infodis
// @route   PATCH /api/tickets-infodis/demandes/:id/valider
// @access  Admin ou responsable d'équipe du créateur
const validerDemande = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (ticket.statut !== "a_valider") {
    res.status(409);
    throw new Error("Cette demande n'est pas (ou plus) en attente de validation");
  }
  if (!(await peutValiderTicket(req.user, ticket))) {
    res.status(403);
    throw new Error(
      "Seul un admin ou le responsable d'équipe du demandeur peut valider",
    );
  }

  ticket.statut = "nouveau";
  ticket.validePar = req.user._id;
  ticket.valideLe = new Date();

  // C'est MAINTENANT que l'email part chez Infodis (mode test respecté) —
  // même service et même trace `emailCreation` qu'une création directe.
  const [entreprise, config] = await Promise.all([
    Entreprise.findById(ticket.entreprise).select("trigramme nomComplet"),
    getTicketInfodisConfig(),
  ]);
  ticket.emailCreation = await envoyerTicketAInfodis(ticket, entreprise, config);
  await ticket.save();

  emettreMaj(req, ticket, "validation");
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    REFUSER une demande : le ticket passe en annulé, avec le motif
// @route   PATCH /api/tickets-infodis/demandes/:id/refuser   { motif? }
// @access  Admin ou responsable d'équipe du créateur
const refuserDemande = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (ticket.statut !== "a_valider") {
    res.status(409);
    throw new Error("Cette demande n'est pas (ou plus) en attente de validation");
  }
  if (!(await peutValiderTicket(req.user, ticket))) {
    res.status(403);
    throw new Error(
      "Seul un admin ou le responsable d'équipe du demandeur peut refuser",
    );
  }

  ticket.statut = "annule";
  ticket.motifRefus = String(req.body.motif || "").trim();
  ticket.annulePar = req.user._id;
  ticket.annuleLe = new Date();
  await ticket.save();

  emettreMaj(req, ticket, "refus");
  res.json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
});

// @desc    Pièce jointe d'une demande (créateur ou validateur)
// @route   GET /api/tickets-infodis/demandes/:id/documents/:docId
// @access  Créateur / admin / responsable d'équipe du créateur
const telechargerPieceJointeDemande = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id).lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  if (
    !estCreateurOuAdmin(req.user, ticket) &&
    !(await peutValiderTicket(req.user, ticket))
  ) {
    res.status(403);
    throw new Error("Cette demande n'est pas dans votre périmètre");
  }
  streamerPieceJointe(ticket, req.params.docId, res);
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

// Ajout de pièces jointes APRÈS création (une photo demandée en cours
// d'échange, le rapport d'intervention d'Infodis…) — tickets vivants
// uniquement : un ticket archivé est un dossier clos.
const ajouterPiecesJointes = async (req, res, ticket, parPrestataire) => {
  if (!["a_valider", "nouveau", "planifie"].includes(ticket.statut)) {
    res.status(409);
    throw new Error("Ticket clôturé : pièces jointes figées");
  }
  const files = req.files || [];
  if (!files.length) {
    res.status(400);
    throw new Error("Aucun fichier fourni");
  }
  if ((ticket.piecesJointes || []).length + files.length > 16) {
    res.status(400);
    throw new Error("Trop de pièces jointes sur ce ticket (16 max)");
  }
  for (const f of files) {
    const fileName = decodeNom(f.originalname);
    const fileId = await uploadBufferToGridFS(
      f.buffer,
      fileName,
      f.mimetype || "application/octet-stream",
      TICKETS_INFODIS_BUCKET,
    );
    ticket.piecesJointes.push({
      fileId,
      fileName,
      mimeType: f.mimetype || "application/octet-stream",
      size: f.size || f.buffer.length || 0,
      uploadedBy: req.user._id,
    });
  }
  await ticket.save();
  emettreMaj(req, ticket, parPrestataire ? "pj-presta" : "pj");
  res.status(201).json(await TicketInfodis.findById(ticket._id).populate(POPULATE));
};

// @desc    Ajouter des pièces jointes à un ticket vivant (côté interne)
// @route   POST /api/tickets-infodis/:id/documents   (multipart fichiers[])
// @access  module ticket_infodis (write)
const ajouterDocuments = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id);
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  await ajouterPiecesJointes(req, res, ticket, false);
});

// @desc    Ajouter des pièces jointes (côté Infodis, tickets vivants)
// @route   POST /api/tickets-infodis/presta/:id/documents
// @access  module ticket_infodis_presta (write)
const ajouterDocumentsPresta = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findOne({
    _id: req.params.id,
    ...FILTRE_PRESTA,
  });
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }
  await ajouterPiecesJointes(req, res, ticket, true);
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
  if (req.body.alerteContratEmails !== undefined) {
    cfg.alerteContratEmails = nettoieEmails(req.body.alerteContratEmails);
  }
  if (req.body.relanceJours !== undefined) {
    const j = Number(req.body.relanceJours);
    cfg.relanceJours = Number.isFinite(j) && j >= 0 ? Math.round(j) : 3;
  }
  if (req.body.relanceJoursParPriorite !== undefined) {
    const entree = req.body.relanceJoursParPriorite || {};
    const borne = (v, defaut) => {
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : defaut;
    };
    cfg.relanceJoursParPriorite = {
      urgente: borne(entree.urgente, 1),
      normale: borne(entree.normale, 3),
      basse: borne(entree.basse, 7),
    };
  }
  if (req.body.recapHebdoEmails !== undefined) {
    cfg.recapHebdoEmails = nettoieEmails(req.body.recapHebdoEmails);
  }
  if (req.body.categories !== undefined) {
    cfg.categories = (Array.isArray(req.body.categories) ? req.body.categories : [])
      .map((c) => String(c).trim())
      .filter(Boolean);
  }
  if (req.body.intervenants !== undefined) {
    cfg.intervenants = (
      Array.isArray(req.body.intervenants) ? req.body.intervenants : []
    )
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
    intervenants: cfg.intervenants,
    testMode: cfg.testMode,
    entreprises,
  });
});

// ── Export Excel (relevé des interventions) ──────────────────────────────────

const LIBELLE_STATUT_EXPORT = {
  a_valider: "À valider",
  nouveau: "À planifier",
  planifie: "Planifié",
  archive: "Archivé",
  annule: "Annulé",
};

// @desc    Relevé Excel des tickets — tout l'historique, ou une seule tranche
//          (?contratId=) pour vérifier la facture d'Infodis.
// @route   GET /api/tickets-infodis/export[?contratId=]
// @access  module ticket_infodis (read)
const exporterTickets = asyncHandler(async (req, res) => {
  const filtre = {};
  let suffixe = "complet";
  if (req.query.contratId) {
    filtre.contrat = req.query.contratId;
    filtre.statut = "archive";
    suffixe = "contrat";
  }
  const tickets = await TicketInfodis.find(filtre)
    .sort({ createdAt: 1 })
    .populate(POPULATE)
    .lean();

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Tickets Infodis");
  ws.columns = [
    { header: "N°", key: "numero", width: 14 },
    { header: "Statut", key: "statut", width: 12 },
    { header: "Priorité", key: "priorite", width: 10 },
    { header: "Société", key: "societe", width: 10 },
    { header: "Catégorie", key: "categorie", width: 16 },
    { header: "Titre", key: "titre", width: 42 },
    { header: "Demandeur", key: "demandeur", width: 18 },
    { header: "Créé par", key: "createur", width: 18 },
    { header: "Intervenant Infodis", key: "intervenant", width: 18 },
    { header: "Créé le", key: "creeLe", width: 17 },
    { header: "Planifié le", key: "planifieLe", width: 17 },
    { header: "Intervention", key: "intervention", width: 17 },
    { header: "Clôturé le", key: "clotureLe", width: 17 },
    { header: "Temps (min)", key: "tempsMin", width: 12 },
    { header: "Temps (h)", key: "tempsH", width: 10 },
    { header: "Relances", key: "relances", width: 9 },
    { header: "Reports", key: "reports", width: 9 },
  ];
  ws.getRow(1).font = { bold: true };

  const d = (v) => (v ? new Date(v) : "");
  for (const t of tickets) {
    ws.addRow({
      numero: t.numero,
      statut: LIBELLE_STATUT_EXPORT[t.statut] || t.statut,
      priorite: t.priorite,
      societe: t.entreprise?.trigramme || "",
      categorie: t.categorie || "",
      titre: t.titre,
      demandeur: t.demandeur || "",
      createur: nomUser(t.createur),
      intervenant: t.intervenant || "",
      creeLe: d(t.createdAt),
      planifieLe: d(t.planifieLe),
      intervention: d(t.dateIntervention),
      clotureLe: d(t.clotureLe),
      tempsMin: t.tempsMinutes ?? "",
      tempsH: t.tempsMinutes ? Math.round((t.tempsMinutes / 60) * 100) / 100 : "",
      relances: (t.relances || []).length || "",
      reports: (t.replanifications || []).length || "",
    });
  }
  // Format date lisible sur les 4 colonnes de dates.
  for (const col of ["creeLe", "planifieLe", "intervention", "clotureLe"]) {
    ws.getColumn(col).numFmt = "dd/mm/yyyy hh:mm";
  }
  // Ligne de total du temps — c'est elle qu'on compare à la facture.
  const totalMin = tickets.reduce((n, t) => n + (t.tempsMinutes || 0), 0);
  const ligneTotal = ws.addRow({
    titre: "TOTAL",
    tempsMin: totalMin,
    tempsH: Math.round((totalMin / 60) * 100) / 100,
  });
  ligneTotal.font = { bold: true };
  ws.autoFilter = { from: "A1", to: "Q1" };
  ws.views = [{ state: "frozen", ySplit: 1 }];

  const horodatage = new Date().toISOString().slice(0, 10);
  await envoyerClasseur(
    req,
    res,
    wb,
    `tickets_infodis_${suffixe}_${horodatage}.xlsx`,
  );
});

// ── Statistiques de qualité de service ───────────────────────────────────────

// @desc    Délais moyens, répartition par catégorie / société / mois —
//          les chiffres qui permettent de discuter avec Infodis.
// @route   GET /api/tickets-infodis/stats
// @access  module ticket_infodis (read)
const getStats = asyncHandler(async (_req, res) => {
  const tickets = await TicketInfodis.find({ statut: { $ne: "annule" } })
    .select(
      "statut priorite categorie tempsMinutes createdAt planifieLe clotureLe entreprise relances intervenant replanifications",
    )
    .populate({ path: "entreprise", select: "trigramme" })
    .lean();

  const moyenne = (valeurs) =>
    valeurs.length
      ? valeurs.reduce((a, b) => a + b, 0) / valeurs.length
      : null;
  const heures = (ms) => (ms === null ? null : Math.round((ms / 3600000) * 10) / 10);

  const delaisPlanif = tickets
    .filter((t) => t.planifieLe)
    .map((t) => new Date(t.planifieLe) - new Date(t.createdAt));
  const delaisCloture = tickets
    .filter((t) => t.clotureLe && t.planifieLe)
    .map((t) => new Date(t.clotureLe) - new Date(t.planifieLe));
  const delaisTotal = tickets
    .filter((t) => t.clotureLe)
    .map((t) => new Date(t.clotureLe) - new Date(t.createdAt));

  const grouper = (cle) => {
    const map = new Map();
    for (const t of tickets) {
      const k = cle(t) || "—";
      const e = map.get(k) || { nb: 0, minutes: 0 };
      e.nb += 1;
      e.minutes += t.tempsMinutes || 0;
      map.set(k, e);
    }
    return [...map.entries()]
      .map(([libelle, v]) => ({ libelle, ...v }))
      .sort((a, b) => b.nb - a.nb);
  };

  // 12 derniers mois (créations + temps clôturé dans le mois de clôture).
  const parMois = [];
  const maintenant = new Date();
  for (let i = 11; i >= 0; i--) {
    const debut = new Date(maintenant.getFullYear(), maintenant.getMonth() - i, 1);
    const fin = new Date(maintenant.getFullYear(), maintenant.getMonth() - i + 1, 1);
    parMois.push({
      mois: debut.toLocaleDateString("fr-FR", { month: "short", year: "2-digit" }),
      nb: tickets.filter(
        (t) => new Date(t.createdAt) >= debut && new Date(t.createdAt) < fin,
      ).length,
      minutes: tickets
        .filter(
          (t) =>
            t.clotureLe && new Date(t.clotureLe) >= debut && new Date(t.clotureLe) < fin,
        )
        .reduce((n, t) => n + (t.tempsMinutes || 0), 0),
    });
  }

  res.json({
    totaux: {
      tickets: tickets.length,
      clotures: tickets.filter((t) => t.statut === "archive").length,
      minutes: tickets.reduce((n, t) => n + (t.tempsMinutes || 0), 0),
      relances: tickets.reduce((n, t) => n + (t.relances || []).length, 0),
      urgents: tickets.filter((t) => t.priorite === "urgente").length,
      // Reports : combien de fois Infodis (ou l'interne) a déplacé une date
      // déjà posée, et combien de tickets en ont subi au moins un.
      reports: tickets.reduce(
        (n, t) => n + (t.replanifications || []).length,
        0,
      ),
      ticketsReportes: tickets.filter(
        (t) => (t.replanifications || []).length > 0,
      ).length,
      ticketsPlanifiesUneFois: tickets.filter((t) => t.planifieLe).length,
    },
    delaisHeures: {
      creationPlanification: heures(moyenne(delaisPlanif)),
      planificationCloture: heures(moyenne(delaisCloture)),
      creationCloture: heures(moyenne(delaisTotal)),
    },
    parCategorie: grouper((t) => t.categorie),
    parSociete: grouper((t) => t.entreprise?.trigramme),
    // Seuls les tickets CLÔTURÉS ont un intervenant : la répartition se fait
    // sur eux (les vivants fausseraient la colonne « — »).
    parIntervenant: (() => {
      const map = new Map();
      for (const t of tickets) {
        if (t.statut !== "archive") continue;
        const k = t.intervenant || "Non renseigné";
        const e = map.get(k) || { nb: 0, minutes: 0 };
        e.nb += 1;
        e.minutes += t.tempsMinutes || 0;
        map.set(k, e);
      }
      return [...map.entries()]
        .map(([libelle, v]) => ({ libelle, ...v }))
        .sort((a, b) => b.nb - a.nb);
    })(),
    parMois,
  });
});

// ── Résumé pour la carte du tableau de bord d'accueil ────────────────────────

// @desc    Compteurs légers (tickets vivants + jauge) — une carte sur « / »
// @route   GET /api/tickets-infodis/resume
// @access  module ticket_infodis (read)
const getResume = asyncHandler(async (_req, res) => {
  const [vivants, contratActif] = await Promise.all([
    TicketInfodis.find({ statut: { $in: ["nouveau", "planifie"] } })
      .select("statut priorite dateIntervention")
      .lean(),
    ContratInfodis.findOne({ actif: true }).lean(),
  ]);

  let contrat = null;
  if (contratActif) {
    const [agg] = await TicketInfodis.aggregate([
      {
        $match: {
          statut: "archive",
          contrat: contratActif._id,
          tempsMinutes: { $gt: 0 },
        },
      },
      { $group: { _id: null, minutes: { $sum: "$tempsMinutes" } } },
    ]);
    contrat = {
      heuresTotal: contratActif.heuresTotal,
      consommeMinutes:
        (agg?.minutes || 0) + (contratActif.ajustementMinutes || 0),
    };
  }

  const maintenant = Date.now();
  res.json({
    aPlanifier: vivants.filter((t) => t.statut === "nouveau").length,
    planifies: vivants.filter((t) => t.statut === "planifie").length,
    urgents: vivants.filter((t) => t.priorite === "urgente").length,
    retards: vivants.filter(
      (t) =>
        t.statut === "planifie" &&
        t.dateIntervention &&
        new Date(t.dateIntervention).getTime() < maintenant,
    ).length,
    contrat,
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
  await appliquerPlanification(req, ticket, req.body.dateIntervention, res);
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
    auteurNom: nomUser(req.user) || "Infodis",
    parPrestataire: true,
    texte,
  });
  await ticket.save();

  // La réponse d'Infodis ne doit pas se perdre : email au créateur + signal
  // temps réel (le volume reste faible, pas de risque de spam).
  const [createur, entreprise] = await Promise.all([
    User.findById(ticket.createur).select("prenom nom email").lean(),
    Entreprise.findById(ticket.entreprise).select("trigramme nomComplet").lean(),
  ]);
  await notifierCommentairePresta(ticket, entreprise, createur, texte);
  emettreMaj(req, ticket, "commentaire-presta");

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
  getContrats,
  renouvelerContrat,
  updateContrat,
  exporterTickets,
  getStats,
  getResume,
  ajouterDocuments,
  ajouterDocumentsPresta,
  listerTicketsPresta,
  getTicketPresta,
  planifierTicketPresta,
  commenterTicketPresta,
  telechargerPieceJointePresta,
};
