// backend/controllers/conversationController.js
//
// DISCUSSIONS de l'Espace équipe. La liste unifiée regroupe TROIS familles :
//   - « global »   : canal de toute l'entreprise (bleu) — toujours présent ;
//   - « team:<id> »: une discussion par équipe accessible (vert) — DÉRIVÉE des
//                     Team, visible par les MEMBRES (corrige la limite où seul
//                     le responsable voyait l'équipe) ;
//   - « conv:<id> »: discussions libres créées par les users (violet), 1:1 ou
//                     groupe — persistées via ConversationModel.
// Le code couleur est porté par le champ `type` renvoyé au front.

import asyncHandler from "../middleware/asyncHandler.js";
import Conversation from "../models/ConversationModel.js";
import Team from "../models/TeamModel.js";
import Message from "../models/MessageModel.js";
import RoomRead from "../models/RoomReadModel.js";
import User from "../models/UserModel.js";
import {
  isSuperAdmin,
  canChatWith,
  canAccessTeam,
} from "../middleware/accessControl.js";
import { canAccessRoom, roomRecipients } from "../utils/chatAccess.js";
import { isValidChatIcon } from "../config/chatIcons.js";
import {
  uploadBufferToGridFS,
  deleteFromGridFS,
  findGridFSFile,
  openDownloadStream,
} from "../utils/gridfsBucket.js";

const CHAT_FILES_BUCKET = "chatfiles";
const CONV_PHOTOS_BUCKET = "convphotos";

const isParticipant = (conv, userId) =>
  (conv.participants || []).some((p) => String(p) === String(userId));

// Visibilité d'une conversation : participant, OU — conversation d'ÉQUIPE —
// membre/responsable de l'équipe (même ajouté après la création).
// Portée "assignes" : participants SEULS (pas d'expansion d'équipe) — mêmes
// règles que canAccessConvChat (utils/chatAccess.js), à garder synchronisées.
const canSeeConv = async (conv, userId) => {
  if (isParticipant(conv, userId)) return true;
  if (!conv.equipe || conv.portee === "assignes") return false;
  const team = await Team.findById(conv.equipe).select("membres responsable");
  if (!team) return false;
  if (String(team.responsable) === String(userId)) return true;
  return (team.membres || []).some((m) => String(m) === String(userId));
};

const userLite = "nom prenom email photo photoUpdatedAt";

// Nudge temps réel : demande aux participants de rafraîchir leur liste de convs.
const notifyConvRefresh = (req, userIds) => {
  const io = req.app.get("io");
  if (!io) return;
  for (const uid of userIds) io.to(`user:${uid}`).emit("conv:refresh");
};

// @desc    Liste unifiée des discussions visibles par l'utilisateur
// @route   GET /api/conversations
// @access  Privé
const getConversations = asyncHandler(async (req, res) => {
  const user = req.user;
  const out = [];

  const superA = await isSuperAdmin(user);

  // 1) Canal général (bleu). Modération réservée au super-admin.
  out.push({
    room: "global",
    type: "global",
    nom: "Général",
    sub: "Toute l'entreprise",
    icone: "globe",
    membresCount: null,
    isModerator: superA,
  });

  // 2) Équipes (vert) — APPARTENANCE seulement (responsable OU membre), pour
  //    TOUS les rôles, admins et super-admins compris : décision client du
  //    26/10/2026, réaffirmée le 21/12/2026 — un admin ne voit pas les
  //    discussions des équipes dont il ne fait pas partie (celles qu'il crée
  //    l'incluent comme participant, il les voit donc toujours).
  const teamFilter = {
    $or: [{ responsable: user._id }, { membres: user._id }],
  };
  const teams = await Team.find(teamFilter)
    .populate("entreprise", "trigramme")
    .select("nom icone membres entreprise responsable");
  for (const t of teams) {
    const nb = (t.membres || []).length;
    out.push({
      room: `team:${t._id}`,
      type: "team",
      id: String(t._id),
      nom: t.nom,
      sub: `${nb} membre${nb > 1 ? "s" : ""}${
        t.entreprise?.trigramme ? ` · ${t.entreprise.trigramme}` : ""
      }`,
      icone: t.icone || "users",
      membresCount: nb,
      // Modérateur = responsable de l'équipe / admin de la société / super-admin.
      isModerator: await canAccessTeam(user, t),
    });
  }

  // 3) Discussions créées par les users (violet) — où je suis participant, OU
  //    rattachées à une de mes équipes (la visibilité d'une conversation
  //    d'équipe suit l'équipe : responsable + membres, admins de la société via
  //    le teamFilter ci-dessus).
  const teamIds = teams.map((t) => t._id);
  // Portée "assignes" : la conversation ne se voit QUE comme participant — on
  // l'exclut donc de la branche équipe ($ne matche aussi les documents
  // antérieurs au champ, qui n'ont pas de portee).
  const convs = await Conversation.find({
    $or: [
      { participants: user._id },
      { equipe: { $in: teamIds }, portee: { $ne: "assignes" } },
    ],
  })
    .populate("participants", userLite)
    .populate("equipe", "nom")
    .sort({ updatedAt: -1 });
  for (const c of convs) {
    let nom = c.nom;
    if (c.type === "direct") {
      const other = c.participants.find(
        (p) => String(p._id) !== String(user._id),
      );
      nom = other ? `${other.prenom} ${other.nom}` : "Discussion";
    }
    const isOwner = String(c.createdBy) === String(user._id);
    out.push({
      room: `conv:${c._id}`,
      type: c.type, // "direct" | "group"
      id: String(c._id),
      nom,
      sub:
        c.type === "direct"
          ? "Discussion privée"
          : c.equipe
            ? `Équipe ${c.equipe.nom}${
                c.portee === "assignes"
                  ? ` · ${c.participants.length} assigné${c.participants.length > 1 ? "s" : ""}`
                  : ""
              }`
            : `${c.participants.length} participants`,
      icone: c.icone || "chat",
      photo: c.photo || null,
      photoUpdatedAt: c.photoUpdatedAt || null,
      participants: c.participants.map((p) => ({
        _id: p._id,
        prenom: p.prenom,
        nom: p.nom,
        photo: p.photo || null,
        photoUpdatedAt: p.photoUpdatedAt || null,
      })),
      createdBy: String(c.createdBy),
      equipe: c.equipe ? { _id: String(c.equipe._id), nom: c.equipe.nom } : null,
      portee: c.equipe ? c.portee || "equipe" : null,
      isOwner,
      // Modérateur d'une conv = son créateur ; pour une conversation d'équipe,
      // le gestionnaire de l'équipe (responsable / admin société) modère aussi.
      isModerator:
        superA ||
        isOwner ||
        (c.equipe
          ? await canAccessTeam(user, await Team.findById(c.equipe._id))
          : false),
      membresCount: c.participants.length,
    });
  }

  // ── Enrichissement « rail façon messagerie » : dernier message + non-lus ──
  const rooms = out.map((o) => o.room);

  // Dernier message par salon (une seule agrégation).
  const lastAgg = await Message.aggregate([
    { $match: { room: { $in: rooms } } },
    { $sort: { createdAt: -1 } },
    {
      $group: {
        _id: "$room",
        texte: { $first: "$texte" },
        createdAt: { $first: "$createdAt" },
        auteur: { $first: "$auteur" },
        nbAtt: { $first: { $size: { $ifNull: ["$attachments", []] } } },
      },
    },
  ]);
  const lastByRoom = new Map(lastAgg.map((l) => [l._id, l]));

  // Prénoms des auteurs des derniers messages.
  const authorIds = [
    ...new Set(lastAgg.map((l) => String(l.auteur)).filter(Boolean)),
  ];
  const authors = await User.find({ _id: { $in: authorIds } })
    .select("prenom nom")
    .lean();
  const authorById = new Map(authors.map((a) => [String(a._id), a]));

  // Position de lecture par salon (RoomRead ; repli chatSeenAt pour « global »).
  const reads = await RoomRead.find({ user: user._id, room: { $in: rooms } })
    .select("room lastReadAt")
    .lean();
  const readByRoom = new Map(reads.map((r) => [r.room, r.lastReadAt]));
  const EPOCH = new Date(0);

  for (const o of out) {
    const lm = lastByRoom.get(o.room);
    if (lm) {
      const a = authorById.get(String(lm.auteur));
      o.lastMessage = {
        texte: lm.texte || (lm.nbAtt > 0 ? "📎 Pièce jointe" : ""),
        at: lm.createdAt,
        auteurPrenom: a?.prenom || "",
        mine: String(lm.auteur) === String(user._id),
      };
    }
    // Non-lus = messages arrivés après ma position de lecture, hors les miens.
    let threshold = readByRoom.get(o.room);
    if (!threshold) {
      threshold = o.room === "global" ? user.chatSeenAt || EPOCH : EPOCH;
    }
    o.unread = await Message.countDocuments({
      room: o.room,
      auteur: { $ne: user._id },
      createdAt: { $gt: threshold },
    });
  }

  res.json(out);
});

// @desc    Membres d'un salon (avec accès contrôlé) — pour le panneau
//          « Participants » et l'affichage en ligne / hors ligne.
// @route   GET /api/conversations/members?room=global|team:<id>|conv:<id>|task:<id>
// @access  Membre du salon
const getRoomMembers = asyncHandler(async (req, res) => {
  const room = String(req.query.room || "").trim();
  if (!room) {
    res.status(400);
    throw new Error("Paramètre room requis");
  }
  if (!(await canAccessRoom(req.user, room))) {
    res.status(403);
    throw new Error("Accès refusé à ce salon");
  }
  // roomRecipients renvoie les ids concernés : tous les users actifs (global),
  // membres+responsable (team), participants (conv), assignés+auteur (task).
  const ids = await roomRecipients(room);
  const users = await User.find({ _id: { $in: ids } })
    .select("nom prenom email photo photoUpdatedAt role lastSeenAt")
    .sort({ prenom: 1, nom: 1 })
    .lean();
  res.json(users);
});

// @desc    Créer une discussion (1:1 ou groupe)
// @route   POST /api/conversations
// @access  Privé
const createConversation = asyncHandler(async (req, res) => {
  const {
    participants = [],
    nom = "",
    icone = "chat",
    equipe = null,
  } = req.body;

  // ── Discussion rattachée à une ÉQUIPE (optionnel) ─────────────────────────
  // Réservée au GESTIONNAIRE de l'équipe (responsable / admin de la société).
  // Deux portées :
  //   - "equipe" (défaut)   : visible par le responsable + TOUS les membres,
  //     les participants explicites restent possibles en plus (invités) ;
  //   - "assignes"          : visible UNIQUEMENT par les participants — le
  //     responsable assigne des membres de son équipe, et peut les gérer
  //     ensuite (add/removeParticipants).
  let team = null;
  if (equipe) {
    team = await Team.findById(equipe);
    if (!team) {
      res.status(404);
      throw new Error("Équipe non trouvée");
    }
    if (!(await canAccessTeam(req.user, team))) {
      res.status(403);
      throw new Error("Équipe hors de votre périmètre");
    }
  }
  const portee = team && req.body.portee === "assignes" ? "assignes" : "equipe";

  // Appartenance à l'équipe (membre ou responsable) — sert à la portée
  // "assignes" ET à dispenser les membres du contrôle annuaire société
  // (une équipe peut être inter-sociétés : ses membres discutent déjà
  // ensemble dans le salon team:<id>).
  const estDansEquipe = (id) =>
    !!team &&
    (String(team.responsable) === String(id) ||
      (team.membres || []).some((m) => String(m) === String(id)));

  // Périmètre : chaque participant doit être dans le périmètre société de l'acteur.
  const ids = [...new Set(participants.map(String))].filter(
    (id) => id !== String(req.user._id),
  );
  if (ids.length === 0 && (!team || portee === "assignes")) {
    res.status(400);
    throw new Error(
      portee === "assignes"
        ? "Sélectionnez au moins un membre assigné"
        : "Sélectionnez au moins un participant",
    );
  }
  for (const id of ids) {
    // Portée "assignes" : les assignés sont forcément des membres de l'équipe
    // (c'est le contrat de la fonctionnalité — pas d'invités extérieurs).
    if (portee === "assignes" && !estDansEquipe(id)) {
      res.status(400);
      throw new Error(
        "Les membres assignés doivent appartenir à l'équipe choisie",
      );
    }
    // Périmètre CHAT (annuaire société), pas la gestion : tout user peut discuter
    // avec ses collègues de société. Les membres de l'équipe en sont dispensés.
    if (!estDansEquipe(id) && !(await canChatWith(req.user, id))) {
      res.status(403);
      throw new Error("Un des participants est hors de votre société");
    }
    const u = await User.findById(id).select("_id");
    if (!u) {
      res.status(404);
      throw new Error("Participant introuvable");
    }
  }

  const icon = isValidChatIcon(icone) ? icone : "chat";
  // Une discussion d'équipe est toujours un groupe (l'audience = l'équipe).
  const type = team || ids.length > 1 ? "group" : "direct";

  // Pour un 1:1, réutiliser la conversation existante si elle existe déjà.
  if (type === "direct") {
    const existing = await Conversation.findOne({
      type: "direct",
      participants: { $all: [req.user._id, ids[0]], $size: 2 },
    });
    if (existing) {
      return res.status(200).json({ _id: existing._id, room: `conv:${existing._id}` });
    }
  }

  const conv = await Conversation.create({
    type,
    nom: type === "group" ? (nom || "").trim() || (team ? team.nom : "") : "",
    icone: icon,
    participants: [req.user._id, ...ids],
    createdBy: req.user._id,
    equipe: team ? team._id : null,
    portee,
  });

  // Rafraîchir les participants explicites + toute l'équipe le cas échéant
  // (portée "assignes" : seuls les assignés sont concernés).
  const toNotify = new Set(ids);
  if (team && portee !== "assignes") {
    for (const m of [...(team.membres || []), team.responsable]) {
      if (m && String(m) !== String(req.user._id)) toNotify.add(String(m));
    }
  }
  notifyConvRefresh(req, [...toNotify]);
  res.status(201).json({ _id: conv._id, room: `conv:${conv._id}` });
});

// @desc    Supprimer une discussion (créateur / super-admin) — + ses messages
// @route   DELETE /api/conversations/:id
// @access  Créateur ou super-admin
const deleteConversation = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  const owner = String(conv.createdBy) === String(req.user._id);
  // Conversation d'équipe : le gestionnaire de l'équipe peut aussi la supprimer.
  let teamManager = false;
  if (!owner && conv.equipe) {
    const team = await Team.findById(conv.equipe);
    teamManager = team ? await canAccessTeam(req.user, team) : false;
  }
  if (!owner && !teamManager && !(await isSuperAdmin(req.user))) {
    res.status(403);
    throw new Error("Seul le créateur peut supprimer cette discussion");
  }

  // Nettoyer les messages du salon + leurs fichiers GridFS.
  const room = `conv:${conv._id}`;
  const msgs = await Message.find({ room }).select("attachments");
  await Promise.all(
    msgs.flatMap((m) =>
      (m.attachments || []).map((a) =>
        deleteFromGridFS(a.fileId, CHAT_FILES_BUCKET),
      ),
    ),
  );
  await Message.deleteMany({ room });

  // Destinataires AVANT suppression (inclut l'équipe pour une conv d'équipe).
  const participantIds = await roomRecipients(room);
  await Conversation.deleteOne({ _id: conv._id });

  notifyConvRefresh(req, participantIds);
  res.json({ message: "Discussion supprimée" });
});

// @desc    Quitter une discussion (participant non-créateur)
// @route   POST /api/conversations/:id/leave
// @access  Participant
const leaveConversation = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  // Une discussion d'équipe ne se quitte pas individuellement : en portée
  // "equipe" la visibilité suit l'équipe (comme le salon team:<id>) ; en portée
  // "assignes" c'est le gestionnaire qui assigne/retire les membres.
  if (conv.equipe) {
    res.status(400);
    throw new Error(
      "Cette discussion est rattachée à une équipe : seul son gestionnaire en gère les membres",
    );
  }
  const isParticipant = (conv.participants || []).some(
    (p) => String(p) === String(req.user._id),
  );
  if (!isParticipant) {
    res.status(403);
    throw new Error("Vous ne faites pas partie de cette discussion");
  }

  conv.participants = conv.participants.filter(
    (p) => String(p) !== String(req.user._id),
  );

  // Plus assez de monde => on supprime la conversation et ses messages.
  if (conv.participants.length < 2) {
    const room = `conv:${conv._id}`;
    const msgs = await Message.find({ room }).select("attachments");
    await Promise.all(
      msgs.flatMap((m) =>
        (m.attachments || []).map((a) =>
          deleteFromGridFS(a.fileId, CHAT_FILES_BUCKET),
        ),
      ),
    );
    await Message.deleteMany({ room });
    const participantIds = (conv.participants || []).map((p) => String(p));
    await Conversation.deleteOne({ _id: conv._id });
    notifyConvRefresh(req, participantIds);
  } else {
    await conv.save();
    notifyConvRefresh(req, conv.participants.map((p) => String(p)));
  }

  res.json({ message: "Vous avez quitté la discussion" });
});

// ── Gestion des PARTICIPANTS d'une discussion (après création) ──────────────
// Réservée au MODÉRATEUR : créateur, gestionnaire de l'équipe (conv d'équipe)
// ou super-admin. C'est le cœur de la portée "assignes" (le responsable gère
// qui voit la discussion), mais ça marche aussi pour un groupe libre.
const canManageConvParticipants = async (actor, conv) => {
  if (String(conv.createdBy) === String(actor._id)) return true;
  if (conv.equipe) {
    const team = await Team.findById(conv.equipe);
    if (team && (await canAccessTeam(actor, team))) return true;
  }
  return isSuperAdmin(actor);
};

// @desc    Ajouter des participants à une discussion existante
// @route   POST /api/conversations/:id/participants
// @access  Modérateur (créateur / gestionnaire d'équipe / super-admin)
const addParticipants = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  if (conv.type === "direct") {
    res.status(400);
    throw new Error("Une discussion 1:1 n'a pas de participants à gérer");
  }
  if (!(await canManageConvParticipants(req.user, conv))) {
    res.status(403);
    throw new Error("Seul le gestionnaire de la discussion peut faire cela");
  }

  const ids = [...new Set((req.body.userIds || []).map(String))].filter(
    (id) => !isParticipant(conv, id),
  );
  if (!ids.length) {
    res.status(400);
    throw new Error("Aucun participant à ajouter");
  }

  // Conv d'équipe en portée "assignes" : les ajoutés doivent être membres de
  // l'équipe (ou son responsable) — même contrat qu'à la création.
  let team = null;
  if (conv.equipe) team = await Team.findById(conv.equipe);
  const estDansEquipe = (id) =>
    !!team &&
    (String(team.responsable) === String(id) ||
      (team.membres || []).some((m) => String(m) === String(id)));

  for (const id of ids) {
    if (conv.portee === "assignes" && conv.equipe && !estDansEquipe(id)) {
      res.status(400);
      throw new Error(
        "Les membres assignés doivent appartenir à l'équipe de la discussion",
      );
    }
    if (!estDansEquipe(id) && !(await canChatWith(req.user, id))) {
      res.status(403);
      throw new Error("Un des participants est hors de votre société");
    }
    const u = await User.findById(id).select("_id");
    if (!u) {
      res.status(404);
      throw new Error("Participant introuvable");
    }
  }

  conv.participants.push(...ids);
  await conv.save();

  // Les nouveaux venus + les participants en place rafraîchissent leur rail.
  notifyConvRefresh(req, await roomRecipients(`conv:${conv._id}`));
  res.json({
    participants: conv.participants.map((p) => String(p)),
  });
});

// @desc    Retirer un participant d'une discussion
// @route   DELETE /api/conversations/:id/participants/:userId
// @access  Modérateur (créateur / gestionnaire d'équipe / super-admin)
const removeParticipant = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  if (conv.type === "direct") {
    res.status(400);
    throw new Error("Une discussion 1:1 n'a pas de participants à gérer");
  }
  if (!(await canManageConvParticipants(req.user, conv))) {
    res.status(403);
    throw new Error("Seul le gestionnaire de la discussion peut faire cela");
  }

  const { userId } = req.params;
  if (String(conv.createdBy) === String(userId)) {
    res.status(400);
    throw new Error("Le créateur de la discussion ne peut pas être retiré");
  }
  if (!isParticipant(conv, userId)) {
    res.status(400);
    throw new Error("Cet utilisateur n'est pas participant");
  }

  conv.participants = conv.participants.filter(
    (p) => String(p) !== String(userId),
  );
  await conv.save();

  // Le retiré doit aussi rafraîchir son rail (la discussion disparaît chez lui).
  const toNotify = new Set(await roomRecipients(`conv:${conv._id}`));
  toNotify.add(String(userId));
  notifyConvRefresh(req, [...toNotify]);
  res.json({
    participants: conv.participants.map((p) => String(p)),
  });
});

// @desc    Définir/remplacer la photo d'un groupe
// @route   POST /api/conversations/:id/photo   (multipart, champ "photo")
// @access  Participant (groupe uniquement)
const uploadConversationPhoto = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  if (conv.type !== "group") {
    res.status(400);
    throw new Error("Seuls les groupes ont une photo");
  }
  if (!(await canSeeConv(conv, req.user._id))) {
    res.status(403);
    throw new Error("Vous ne faites pas partie de ce groupe");
  }
  if (!req.file || !(req.file.mimetype || "").startsWith("image/")) {
    res.status(400);
    throw new Error("Une image est requise");
  }
  if (conv.photo) await deleteFromGridFS(conv.photo, CONV_PHOTOS_BUCKET);
  const fileId = await uploadBufferToGridFS(
    req.file.buffer,
    `conv-${conv._id}`,
    req.file.mimetype,
    CONV_PHOTOS_BUCKET,
  );
  conv.photo = fileId;
  conv.photoUpdatedAt = new Date();
  await conv.save();

  notifyConvRefresh(req, (conv.participants || []).map((p) => String(p)));
  res.json({ photo: conv.photo, photoUpdatedAt: conv.photoUpdatedAt });
});

// @desc    Servir la photo d'un groupe
// @route   GET /api/conversations/:id/photo
// @access  Participant
const getConversationPhoto = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id).select(
    "participants equipe portee photo",
  );
  if (!conv || !conv.photo || !(await canSeeConv(conv, req.user._id))) {
    res.status(404);
    throw new Error("Pas de photo");
  }
  const gf = await findGridFSFile(conv.photo, CONV_PHOTOS_BUCKET);
  if (!gf) {
    res.status(404);
    throw new Error("Photo absente du stockage");
  }
  res.setHeader("Content-Type", gf.contentType || "image/jpeg");
  if (gf.length) res.setHeader("Content-Length", gf.length);
  res.setHeader("Cache-Control", "private, max-age=3600");
  const stream = openDownloadStream(conv.photo, CONV_PHOTOS_BUCKET);
  stream.on("error", () => {
    if (!res.headersSent) res.status(500);
    res.end();
  });
  stream.pipe(res);
});

// @desc    Retirer la photo d'un groupe
// @route   DELETE /api/conversations/:id/photo
// @access  Participant
const deleteConversationPhoto = asyncHandler(async (req, res) => {
  const conv = await Conversation.findById(req.params.id);
  if (!conv) {
    res.status(404);
    throw new Error("Discussion introuvable");
  }
  if (!(await canSeeConv(conv, req.user._id))) {
    res.status(403);
    throw new Error("Vous ne faites pas partie de ce groupe");
  }
  if (conv.photo) {
    await deleteFromGridFS(conv.photo, CONV_PHOTOS_BUCKET);
    conv.photo = null;
    conv.photoUpdatedAt = new Date();
    await conv.save();
    notifyConvRefresh(req, (conv.participants || []).map((p) => String(p)));
  }
  res.json({ ok: true });
});

export {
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
};
