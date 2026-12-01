// backend/controllers/userControlleur.js
import mongoose from "mongoose";
import asyncHandler from "../middleware/asyncHandler.js";
import jwt from "jsonwebtoken";
import User from "../models/UserModel.js";
import Permission from "../models/PermissionModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import { estCodeCommercial } from "../middleware/commercialAccess.js";
import generateToken from "../utils/generateToken.js";
import sendEmail from "../utils/sendEmail.js";
import crypto from "crypto";
import {
  uploadBufferToGridFS,
  deleteFromGridFS,
  findGridFSFile,
  openDownloadStream,
} from "../utils/gridfsBucket.js";
import Team from "../models/TeamModel.js";
import {
  getManageableUserScope,
  canManageUser,
  getCompanyDirectoryScope,
  assertGrantWithinScope,
  canAssignRole,
  isSuperAdmin,
  canAccessTeam,
  getAccessibleEntreprises,
} from "../middleware/accessControl.js";
import {
  genererListePDF,
  genererCartesPDF,
  nomAffiche as nomBadge,
} from "../services/badgeUtilisateurService.js";
import { invaliderPermission } from "../services/permissionCacheService.js";

// Périmètre EFFECTIF de l'acteur pour l'atténuation des permissions accordées.
// Un admin (rôle) possède TOUS les modules (cohérent avec checkModuleAccess) ;
// son périmètre reste borné par ses SOCIÉTÉS. Un responsable est pris tel quel.
const buildActorScope = (actorPerm, role) => {
  if (role === "admin") {
    return {
      allModules: true,
      allEntreprises: !!actorPerm?.allEntreprises,
      entreprises: actorPerm?.entreprises || [],
      modules: actorPerm?.modules || {},
    };
  }
  return (
    actorPerm || {
      allModules: false,
      allEntreprises: false,
      entreprises: [],
      modules: {},
    }
  );
};

// ── PROFIL COMMERCIAL ────────────────────────────────────────────────────────
// Normalise `permissions.commercial` ({ actif, codes:[{entreprise, code}] }).
// Règles :
//   - un code n'est retenu que si la SOCIÉTÉ est dans le périmètre accordé à
//     l'utilisateur cible (sinon la ligne est orpheline et n'ouvrirait rien) ;
//   - un acteur non super-admin ne peut rattacher que SES propres sociétés ;
//   - le code doit être déclaré COMMERCIAL dans le dictionnaire de la société
//     (onglet « Vendeurs » de la fiche entreprise) : un code REPRES peut aussi
//     désigner une caisse ou un vendeur magasin, qui n'ont pas d'espace ;
//   - les doublons (même société + même code) sont fusionnés.
const sanitizeCommercial = async (
  commercial,
  { entreprisesCible, allCible, actorScope, superA },
) => {
  if (!commercial) return null;
  const actif = !!commercial.actif;
  const cibleSet = allCible
    ? null
    : new Set((entreprisesCible || []).map((e) => String(e)));
  const acteurSet =
    superA || actorScope?.allEntreprises
      ? null
      : new Set((actorScope?.entreprises || []).map((e) => String(e)));

  // Lignes recevables sur le seul critère du périmètre.
  const vues = new Set();
  const retenues = [];
  for (const ligne of commercial.codes || []) {
    const ent = ligne?.entreprise ? String(ligne.entreprise) : "";
    const code = String(ligne?.code ?? "").trim();
    if (!ent || !code) continue;
    if (cibleSet && !cibleSet.has(ent)) continue;
    if (acteurSet && !acteurSet.has(ent)) continue;
    const cle = `${ent}::${code}`;
    if (vues.has(cle)) continue;
    vues.add(cle);
    retenues.push({ entreprise: ent, code });
  }
  if (!retenues.length) return { actif, codes: [] };

  // Contrôle contre le dictionnaire des codes REPRES de chaque société.
  const entreprises = await Entreprise.find({
    _id: { $in: [...new Set(retenues.map((l) => l.entreprise))] },
  }).select("vendeurs");
  const parId = new Map(entreprises.map((e) => [e._id.toString(), e]));

  const codes = retenues.filter((l) =>
    estCodeCommercial(parId.get(l.entreprise), l.code),
  );
  return { actif, codes };
};

// Accès accordés D'OFFICE à un commercial (cahier des charges §3) : la recherche
// d'articles. Le reste de son espace (dashboard, portefeuille, proformas,
// réservations, commandes spéciales, alertes) est porté par /api/commercial,
// gaté par le profil lui-même et non par un module.
//
// ⚠️ Uniquement à l'ACTIVATION du profil (création, ou passage inactif -> actif).
// Ensuite l'administrateur reste libre de retirer ce module, comme d'en accorder
// n'importe quel autre : un commercial n'est pas enfermé dans un jeu de droits.
const appliquerAccesCommercial = (modules, commercial, dejaCommercial = false) => {
  if (!commercial?.actif || dejaCommercial) return modules;
  const m = modules ? { ...modules } : {};
  m.stock = { ...(m.stock || {}), read: true };
  return m;
};

// ── PERMISSIONS DANS LES RÉPONSES DE CONNEXION / PROFIL ─────────────────────
// L'app collecteur (QcApp) n'a pas d'équivalent de getAccessibleEntreprises :
// elle lit `permissions.entreprises` TEL QUEL pour proposer les sociétés au
// choix. Pour un compte « toutes entreprises » (permission.allEntreprises, ou
// admin hérité SANS document Permission), cette liste est VIDE — le drapeau
// remplace la liste — et le collecteur affichait « aucune entreprise
// disponible » alors que le web, qui passe par le middleware, voyait tout
// (constaté en prod le 02/12/2026, compte achat@quincaillerie.nc).
// On MATÉRIALISE donc la liste complète dans ces réponses. Le drapeau
// `allEntreprises` reste vrai : tout ce que le web teste (estSuperAdminClient,
// SuperAdminRoute, menuConfig) regarde le drapeau AVANT la liste. Ne concerne
// QUE login / login-badge / profil — les écrans d'administration (getUsers,
// getUserById) continuent de recevoir le document Permission brut, sinon la
// fiche d'un super-admin afficherait toutes les sociétés cochées.
const permissionsPourReponse = async (user) => {
  const permissions = await Permission.findOne({ user: user._id }).populate(
    "entreprises",
    "nomDossierDBF trigramme nomComplet",
  );
  const toutes = permissions
    ? permissions.allEntreprises === true
    : user.role === "admin";
  if (!toutes) return permissions || null;

  const entreprises = await Entreprise.find({})
    .select("nomDossierDBF trigramme nomComplet")
    .sort({ nomComplet: 1 })
    .lean();
  // Admin hérité sans document Permission : objet synthétique équivalent —
  // le web accepte aussi `!permissions` comme super-admin, mais l'app a
  // besoin d'un objet qui porte la liste.
  const base = permissions
    ? permissions.toObject()
    : { allEntreprises: true, allModules: true, modules: {} };
  return { ...base, entreprises };
};

// @desc    Auth user & get token
// @route   POST /api/users/login
// @access  Public
const authUser = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const user = await User.findOne({ email }).select("+password");

  if (!user || !user.isActive) {
    res.status(401);
    throw new Error("Email ou mot de passe invalide");
  }

  const isMatch = await user.comparePassword(password);

  if (!isMatch) {
    res.status(401);
    throw new Error("Email ou mot de passe invalide");
  }

  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });

  // Liste des sociétés matérialisée pour les comptes « toutes entreprises »
  // (voir permissionsPourReponse) : l'app collecteur la lit telle quelle.
  const permissions = await permissionsPourReponse(user);

  generateToken(res, user._id);

  res.json({
    _id: user._id,
    email: user.email,
    nom: user.nom,
    prenom: user.prenom,
    role: user.role,
    photo: user.photo || null,
    photoUpdatedAt: user.photoUpdatedAt || null,
    permissions,
  });
});

// @desc    Connexion par BADGE + code PIN (web et collecteur). Le bip du badge
//          (EAN-13 du compte) identifie la personne, le PIN la prouve : le
//          badge seul ne suffit JAMAIS — il est déterministe (dérivé de l'_id)
//          et la feuille de poste imprime ceux de tout le monde. Un compte
//          sans PIN défini n'a pas la connexion par badge.
// @route   POST /api/users/login-badge
// @access  Public (limité en débit — loginRateLimit)
const authUserBadge = asyncHandler(async (req, res) => {
  const codeBarre = String(req.body?.codeBarre || "").replace(/\D/g, "");
  const pin = String(req.body?.pin || "").trim();

  if (codeBarre.length !== 13 || !pin) {
    res.status(400);
    throw new Error("Badge (13 chiffres) et code PIN requis");
  }

  const user = await User.findOne({ codeBarre }).select("+pinBadge");

  if (!user || !user.isActive) {
    res.status(401);
    throw new Error("Badge inconnu ou code PIN invalide");
  }

  // Message distinct VOULU : sur le terrain, un agent sans PIN verrait sinon
  // « PIN invalide » et retaperait en boucle. Ne révèle que l'état d'une
  // option du compte, pas un secret.
  if (!user.pinBadge) {
    res.status(401);
    throw new Error(
      "La connexion par badge n'est pas activée pour ce compte : définissez un code PIN (profil, ou via un administrateur).",
    );
  }

  const isMatch = await user.comparePinBadge(pin);
  if (!isMatch) {
    res.status(401);
    throw new Error("Badge inconnu ou code PIN invalide");
  }

  user.lastLogin = new Date();
  await user.save({ validateBeforeSave: false });

  // Même matérialisation que /login (comptes « toutes entreprises »).
  const permissions = await permissionsPourReponse(user);

  generateToken(res, user._id);

  // Même forme de réponse que /login : les deux fronts la consomment pareil.
  res.json({
    _id: user._id,
    email: user.email,
    nom: user.nom,
    prenom: user.prenom,
    role: user.role,
    photo: user.photo || null,
    photoUpdatedAt: user.photoUpdatedAt || null,
    permissions,
  });
});

// @desc    Logout user / clear cookie
// @route   POST /api/users/logout
// @access  Public (doit fonctionner même avec un token expiré)
const logoutUser = asyncHandler(async (req, res) => {
  // Mêmes options qu'à la pose (generateToken.js), sinon le navigateur
  // n'écrase pas le cookie existant.
  res.cookie("token", "", {
    httpOnly: true,
    secure: process.env.NODE_ENV !== "development",
    sameSite: "strict",
    expires: new Date(0),
  });

  res.status(200).json({ message: "Déconnexion réussie" });
});

// @desc    Get user profile
// @route   GET /api/users/profile
// @access  Private
const getUserProfile = asyncHandler(async (req, res) => {
  // `+pinBadge` : uniquement pour le booléen `aPinBadge` (le hachage ne sort
  // jamais). `codeBarre` manquait à la réponse : la carte « Mon badge » du
  // profil ne s'affichait jamais (corrigé au passage, 16/11/2026).
  const user = await User.findById(req.user._id).select("+pinBadge");

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  // Même matérialisation que /login : l'app recharge le profil au démarrage.
  const permissions = await permissionsPourReponse(user);

  res.json({
    _id: user._id,
    email: user.email,
    nom: user.nom,
    prenom: user.prenom,
    role: user.role,
    isActive: user.isActive,
    lastLogin: user.lastLogin,
    photo: user.photo || null,
    photoUpdatedAt: user.photoUpdatedAt || null,
    codeBarre: user.codeBarre || "",
    aPinBadge: !!user.pinBadge,
    permissions: permissions || null,
  });
});

// @desc    Émet un JWT pour l'authentification Socket.IO (app mobile, qui ne peut
//          pas relire le cookie httpOnly). Le mobile le passe dans handshake.auth.
// @route   POST /api/users/socket-token
// @access  Privé (cookie)
const getSocketToken = asyncHandler(async (req, res) => {
  const token = jwt.sign(
    { userId: req.user._id },
    process.env.JWT_SECRET,
    { expiresIn: "24h" },
  );
  res.json({ token });
});

// ---------------------------------------------------------------------------
// PHOTO DE PROFIL (bucket GridFS "avatars")
// ---------------------------------------------------------------------------
const AVATARS_BUCKET = "avatars";

// @desc    Uploader/remplacer sa photo de profil
// @route   POST /api/users/profile/photo   (multipart, champ "photo")
// @access  Privé
const uploadProfilePhoto = asyncHandler(async (req, res) => {
  if (!req.file) {
    res.status(400);
    throw new Error("Aucune image fournie");
  }
  if (!(req.file.mimetype || "").startsWith("image/")) {
    res.status(400);
    throw new Error("Le fichier doit être une image");
  }
  const user = await User.findById(req.user._id);
  if (user.photo) await deleteFromGridFS(user.photo, AVATARS_BUCKET);

  const fileId = await uploadBufferToGridFS(
    req.file.buffer,
    `avatar-${user._id}`,
    req.file.mimetype,
    AVATARS_BUCKET,
  );
  user.photo = fileId;
  user.photoUpdatedAt = new Date();
  await user.save();

  res.json({ photo: user.photo, photoUpdatedAt: user.photoUpdatedAt });
});

// @desc    Supprimer sa photo de profil
// @route   DELETE /api/users/profile/photo
// @access  Privé
const deleteProfilePhoto = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (user.photo) {
    await deleteFromGridFS(user.photo, AVATARS_BUCKET);
    user.photo = null;
    user.photoUpdatedAt = new Date();
    await user.save();
  }
  res.json({ ok: true });
});

// @desc    Servir la photo de profil d'un user (image)
// @route   GET /api/users/:id/photo
// @access  Privé
const getUserPhoto = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).select("photo");
  if (!user || !user.photo) {
    res.status(404);
    throw new Error("Pas de photo");
  }
  const gf = await findGridFSFile(user.photo, AVATARS_BUCKET);
  if (!gf) {
    res.status(404);
    throw new Error("Photo absente du stockage");
  }
  res.setHeader("Content-Type", gf.contentType || "image/jpeg");
  if (gf.length) res.setHeader("Content-Length", gf.length);
  res.setHeader("Cache-Control", "private, max-age=3600");
  const stream = openDownloadStream(user.photo, AVATARS_BUCKET);
  stream.on("error", () => {
    if (!res.headersSent) res.status(500);
    res.end();
  });
  stream.pipe(res);
});

// @desc    Update user profile (self)
// @route   PUT /api/users/profile
// @access  Private
const updateUserProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  user.nom = req.body.nom || user.nom;
  user.prenom = req.body.prenom || user.prenom;
  user.email = req.body.email || user.email;

  if (req.body.password) {
    user.password = req.body.password;
  }

  const updatedUser = await user.save();

  res.json({
    _id: updatedUser._id,
    email: updatedUser.email,
    nom: updatedUser.nom,
    prenom: updatedUser.prenom,
    role: updatedUser.role,
    photo: updatedUser.photo || null,
    photoUpdatedAt: updatedUser.photoUpdatedAt || null,
  });
});

// @desc    Changer son propre mot de passe (vérifie le mot de passe actuel)
// @route   PUT /api/users/profile/password
// @access  Private
const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  if (!currentPassword || !newPassword) {
    res.status(400);
    throw new Error("Mot de passe actuel et nouveau mot de passe requis");
  }
  if (String(newPassword).length < 6) {
    res.status(400);
    throw new Error("Le nouveau mot de passe doit contenir au moins 6 caractères");
  }
  if (currentPassword === newPassword) {
    res.status(400);
    throw new Error("Le nouveau mot de passe doit être différent de l'actuel");
  }

  // password a select:false -> il faut le récupérer explicitement.
  const user = await User.findById(req.user._id).select("+password");
  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  const ok = await user.comparePassword(currentPassword);
  if (!ok) {
    res.status(401);
    throw new Error("Le mot de passe actuel est incorrect");
  }

  user.password = newPassword; // haché par le hook pre('save')
  await user.save();

  res.json({ ok: true, message: "Mot de passe modifié avec succès" });
});

// @desc    Définir / changer / retirer SON code PIN badge. Le mot de passe
//          actuel est exigé (même règle que le changement de mot de passe) :
//          une session restée ouverte ne doit pas suffire à s'octroyer une
//          connexion par badge durable. PIN vide = connexion par badge
//          désactivée pour le compte.
// @route   PUT /api/users/profile/pin-badge
// @access  Private
const setPinBadge = asyncHandler(async (req, res) => {
  const { currentPassword } = req.body;
  const pin = String(req.body?.pin ?? "").trim();

  if (!currentPassword) {
    res.status(400);
    throw new Error("Mot de passe actuel requis");
  }
  if (pin && !/^\d{4,6}$/.test(pin)) {
    res.status(400);
    throw new Error("Le code PIN doit faire 4 à 6 chiffres");
  }

  const user = await User.findById(req.user._id).select("+password");
  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  const ok = await user.comparePassword(currentPassword);
  if (!ok) {
    res.status(401);
    throw new Error("Le mot de passe actuel est incorrect");
  }

  user.pinBadge = pin || null; // haché par le hook pre('save') si non vide
  await user.save({ validateBeforeSave: false });

  res.json({
    ok: true,
    aPinBadge: !!pin,
    message: pin
      ? "Code PIN enregistré : la connexion par badge est active."
      : "Code PIN retiré : la connexion par badge est désactivée.",
  });
});

// @desc    Forgot password
// @route   POST /api/users/forgot-password
// @access  Public
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  const user = await User.findOne({ email });

  if (!user) {
    return res.json({
      message:
        "Si cet email existe, un lien de réinitialisation a été envoyé.",
    });
  }

  const resetToken = user.getResetPasswordToken();
  await user.save({ validateBeforeSave: false });

  const resetUrl = `${process.env.FRONTEND_URL}/reset-password/${resetToken}`;

  try {
    await sendEmail({
      module: "comptes",
      email: user.email,
      subject: "🔐 Réinitialisation de votre mot de passe",
      html: generateResetEmail({
        prenom: user.prenom,
        nom: user.nom,
        resetUrl,
      }),
    });

    res.json({
      message:
        "Si cet email existe, un lien de réinitialisation a été envoyé.",
    });
  } catch (error) {
    user.resetPasswordToken = null;
    user.resetPasswordExpire = null;
    await user.save({ validateBeforeSave: false });

    res.status(500);
    throw new Error("Erreur lors de l'envoi de l'email, réessayez plus tard.");
  }
});

// @desc    Reset password via token
// @route   PUT /api/users/reset-password/:token
// @access  Public
const resetPassword = asyncHandler(async (req, res) => {
  const hashedToken = crypto
    .createHash("sha256")
    .update(req.params.token)
    .digest("hex");

  const user = await User.findOne({
    resetPasswordToken: hashedToken,
    resetPasswordExpire: { $gt: Date.now() },
  });

  if (!user) {
    res.status(400);
    throw new Error("Token invalide ou expiré");
  }

  user.password = req.body.password;
  user.resetPasswordToken = null;
  user.resetPasswordExpire = null;
  await user.save();

  res.json({ message: "Mot de passe réinitialisé avec succès" });
});

// =============================================
// ADMIN ONLY
// =============================================

// @desc    Create new user (Admin only)
// @route   POST /api/users
// @access  Private/Admin
const createUser = asyncHandler(async (req, res) => {
  const { email, password, nom, prenom, role, permissions, equipes } = req.body;

  const userExists = await User.findOne({ email });

  if (userExists) {
    res.status(400);
    throw new Error("Cet email est déjà utilisé");
  }

  const targetRole = role || "user";

  // ── Hiérarchie : l'acteur peut-il attribuer ce rôle ? ─────────────────────
  // (super-admin : tout ; admin scopé : responsable/user ; responsable : user)
  if (!(await canAssignRole(req.user, targetRole))) {
    res.status(403);
    throw new Error("Vous ne pouvez pas attribuer ce rôle.");
  }

  // ── Hiérarchie : atténuation des permissions demandées (sauf super-admin) ──
  // Un acteur ne peut accorder que ce qu'il possède lui-même (modules × actions
  // × sociétés). Le super-admin n'est pas contraint (comportement historique).
  const superA = await isSuperAdmin(req.user);
  if (permissions && !superA) {
    const actorPerm = await Permission.findOne({ user: req.user._id });
    const check = assertGrantWithinScope(
      buildActorScope(actorPerm, req.user.role),
      permissions,
    );
    if (!check.ok) {
      res.status(403);
      throw new Error(check.message);
    }
  }

  // ── Rattachement d'ÉQUIPE à la création (optionnel) ───────────────────────
  // Un responsable (ou un admin) peut créer un compte directement DANS une de
  // ses équipes : chaque équipe demandée doit être gérable par l'acteur
  // (canAccessTeam : son équipe pour un responsable, ses sociétés pour un admin).
  const equipeIds = [...new Set((equipes || []).map(String))];
  const equipesValides = [];
  for (const teamId of equipeIds) {
    const team = await Team.findById(teamId);
    if (!team) {
      res.status(404);
      throw new Error("Équipe non trouvée");
    }
    if (!(await canAccessTeam(req.user, team))) {
      res.status(403);
      throw new Error("Équipe hors de votre périmètre");
    }
    equipesValides.push(team);
  }

  // Code PIN badge à la création (optionnel) : l'admin crée le compte, imprime
  // le badge et remet le PIN — même règle de format que partout (4-6 chiffres).
  const pinBadgeDemande = String(req.body?.pinBadge ?? "").trim();
  if (pinBadgeDemande && !/^\d{4,6}$/.test(pinBadgeDemande)) {
    res.status(400);
    throw new Error("Le code PIN badge doit faire 4 à 6 chiffres");
  }

  const user = await User.create({
    email,
    password,
    nom,
    prenom,
    role: targetRole,
    createdBy: req.user._id,
    ...(pinBadgeDemande && { pinBadge: pinBadgeDemande }),
  });

  // Un compte ADMIN est super-admin par défaut (accès à toutes les entreprises +
  // tous les modules), sauf si l'UI restreint explicitement son périmètre.
  const isAdminRole = targetRole === "admin";

  // La société de chaque équipe de rattachement est accordée d'office : un
  // membre d'équipe sans sa société serait invisible du périmètre société de
  // son responsable et ne verrait pas les données de l'équipe. Ces sociétés
  // sont par construction dans le périmètre de l'acteur (canAccessTeam).
  const entreprisesEquipes = equipesValides.map((t) => String(t.entreprise));
  const unionEntreprises = (base = []) => [
    ...new Set([...base.map(String), ...entreprisesEquipes]),
  ];

  if (permissions) {
    const actorPerm = await Permission.findOne({ user: req.user._id });
    const commercial = await sanitizeCommercial(permissions.commercial, {
      entreprisesCible: permissions.entreprises,
      allCible: permissions.allEntreprises === true || isAdminRole,
      actorScope: buildActorScope(actorPerm, req.user.role),
      superA,
    });
    await Permission.create({
      user: user._id,
      entreprises: unionEntreprises(permissions.entreprises || []),
      modules: appliquerAccesCommercial(permissions.modules || {}, commercial),
      // analyse / commerciauxScope : réservés au super-admin (sinon ignorés,
      // pour empêcher toute injection/escalade par un acteur non super-admin).
      analyse: superA ? permissions.analyse || {} : {},
      commerciauxScope: superA ? permissions.commerciauxScope || {} : {},
      // Profil commercial : ne donne accès qu'à SES propres données, dans SES
      // sociétés -> modifiable par tout acteur habilité à gérer l'utilisateur.
      commercial: commercial || { actif: false, codes: [] },
      allEntreprises:
        permissions.allEntreprises !== undefined
          ? permissions.allEntreprises
          : isAdminRole,
      allModules:
        permissions.allModules !== undefined
          ? permissions.allModules
          : isAdminRole,
    });
  } else {
    await Permission.create({
      user: user._id,
      entreprises: unionEntreprises(),
      modules: {},
      analyse: {},
      commerciauxScope: {},
      commercial: { actif: false, codes: [] },
      allEntreprises: isAdminRole,
      allModules: isAdminRole,
    });
  }
  // Cache d'accès : le nouveau compte ne doit pas retomber sur un
  // « pas de Permission » resté en cache.
  invaliderPermission(user._id);

  // Rattachement effectif aux équipes demandées (après la Permission, pour que
  // le nouveau membre arrive complet dans les salons/compteurs d'équipe).
  if (equipesValides.length) {
    await Team.updateMany(
      { _id: { $in: equipesValides.map((t) => t._id) } },
      { $addToSet: { membres: user._id } },
    );
  }

  try {
    await sendEmail({
      module: "comptes",
      email: user.email,
      subject: "✦ Votre compte a été créé",
      html: generateWelcomeEmail({
        nom: user.nom,
        prenom: user.prenom,
        email: user.email,
        password,
        role: user.role,
      }),
    });
  } catch (error) {
    console.error("Erreur envoi email de bienvenue:", error.message);
  }

  const userPermissions = await Permission.findOne({ user: user._id }).populate(
    "entreprises",
    "nomDossierDBF trigramme nomComplet",
  );

  res.status(201).json({
    _id: user._id,
    email: user.email,
    nom: user.nom,
    prenom: user.prenom,
    role: user.role,
    isActive: user.isActive,
    permissions: userPermissions,
  });
});

// @desc    Get all users
// @route   GET /api/users
// @access  Private/Admin
const getUsers = asyncHandler(async (req, res) => {
  // Périmètre hiérarchique : super-admin -> tous ; admin scopé -> users de ses
  // sociétés ; responsable -> membres de ses équipes + users qu'il a créés.
  const scope = await getManageableUserScope(req.user);
  const filter = scope.all ? {} : { _id: { $in: scope.userIds } };

  const users = await User.find(filter)
    .select("-password")
    .populate("createdBy", "nom prenom email")
    .sort({ createdAt: -1 });

  const usersWithPermissions = await Promise.all(
    users.map(async (user) => {
      const permissions = await Permission.findOne({ user: user._id }).populate(
        "entreprises",
        "nomDossierDBF trigramme nomComplet",
      );
      return {
        ...user.toObject(),
        permissions: permissions || null,
      };
    }),
  );

  res.json(usersWithPermissions);
});

// @desc    Liste ALLÉGÉE des utilisateurs du périmètre de l'acteur, pour le choix
//          des membres d'une équipe. Même périmètre que getUsers (société) mais
//          projection minimale (nom/prenom/email/role + trigrammes) — pas de
//          populate lourd des permissions.
// @route   GET /api/users/assignable
// @access  Admin / Responsable
const getAssignableUsers = asyncHandler(async (req, res) => {
  const scope = await getManageableUserScope(req.user);
  const filter = scope.all ? {} : { _id: { $in: scope.userIds } };

  const users = await User.find(filter)
    .select("nom prenom email role isActive photo photoUpdatedAt")
    .sort({ nom: 1, prenom: 1 });

  // Trigrammes des sociétés de chaque user (aide au choix en multi-sociétés).
  const perms = await Permission.find({
    user: { $in: users.map((u) => u._id) },
  })
    .select("user entreprises")
    .populate("entreprises", "trigramme");

  const entMap = new Map();
  for (const p of perms) {
    entMap.set(
      p.user.toString(),
      (p.entreprises || []).map((e) => e.trigramme).filter(Boolean),
    );
  }

  res.json(
    users.map((u) => ({
      ...u.toObject(),
      entreprises: entMap.get(u._id.toString()) || [],
    })),
  );
});

// @desc    ANNUAIRE : collègues des sociétés de l'acteur (pour créer une
//          discussion). Accessible à TOUT utilisateur connecté (découplé de la
//          gestion). Exclut soi-même et les comptes désactivés.
// @route   GET /api/users/directory
// @access  Privé
const getDirectoryUsers = asyncHandler(async (req, res) => {
  const scope = await getCompanyDirectoryScope(req.user);
  const filter = scope.all
    ? { isActive: true, _id: { $ne: req.user._id } }
    : { isActive: true, _id: { $in: scope.userIds, $ne: req.user._id } };

  const users = await User.find(filter)
    .select("nom prenom email role photo photoUpdatedAt")
    .sort({ nom: 1, prenom: 1 });

  const perms = await Permission.find({
    user: { $in: users.map((u) => u._id) },
  })
    .select("user entreprises")
    .populate("entreprises", "trigramme");

  const entMap = new Map();
  for (const p of perms) {
    entMap.set(
      p.user.toString(),
      (p.entreprises || []).map((e) => e.trigramme).filter(Boolean),
    );
  }

  res.json(
    users.map((u) => ({
      ...u.toObject(),
      entreprises: entMap.get(u._id.toString()) || [],
    })),
  );
});

// @desc    Get user by ID
// @route   GET /api/users/:id
// @access  Private/Admin
const getUserById = asyncHandler(async (req, res) => {
  // Périmètre hiérarchique : interdit de consulter un user hors de son scope.
  if (!(await canManageUser(req.user, req.params.id))) {
    res.status(403);
    throw new Error("Utilisateur hors de votre périmètre");
  }

  // `+pinBadge` : uniquement pour en dériver le booléen `aPinBadge` (l'écran
  // d'édition affiche « PIN défini » / « non défini ») — le hachage ne sort
  // jamais de la réponse.
  const user = await User.findById(req.params.id)
    .select("-password +pinBadge")
    .populate("createdBy", "nom prenom email");

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  const permissions = await Permission.findOne({ user: user._id }).populate(
    "entreprises",
    "nomDossierDBF trigramme nomComplet",
  );

  const obj = user.toObject();
  delete obj.pinBadge;

  res.json({
    ...obj,
    aPinBadge: !!user.pinBadge,
    permissions: permissions || null,
  });
});

// @desc    Update user
// @route   PUT /api/users/:id
// @access  Private/Admin
const updateUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  // ── Hiérarchie : la cible doit être dans le périmètre de l'acteur ─────────
  if (!(await canManageUser(req.user, user._id))) {
    res.status(403);
    throw new Error("Utilisateur hors de votre périmètre");
  }

  // ── Hiérarchie : changement de rôle contrôlé ─────────────────────────────
  // On ne vérifie que si le rôle change réellement (sinon un PUT « normal »
  // renvoyant le rôle courant resterait autorisé).
  if (req.body.role && req.body.role !== user.role) {
    if (!(await canAssignRole(req.user, req.body.role))) {
      res.status(403);
      throw new Error("Vous ne pouvez pas attribuer ce rôle.");
    }
  }

  // ── Hiérarchie : atténuation des permissions demandées (sauf super-admin) ──
  const superA = await isSuperAdmin(req.user);
  if (req.body.permissions && !superA) {
    const actorPerm = await Permission.findOne({ user: req.user._id });
    const check = assertGrantWithinScope(
      buildActorScope(actorPerm, req.user.role),
      req.body.permissions,
    );
    if (!check.ok) {
      res.status(403);
      throw new Error(check.message);
    }
  }

  user.nom = req.body.nom || user.nom;
  user.prenom = req.body.prenom || user.prenom;
  user.email = req.body.email || user.email;
  user.role = req.body.role || user.role;
  user.isActive = req.body.isActive ?? user.isActive;

  if (req.body.password) {
    user.password = req.body.password;
  }

  // Code PIN badge : absent du corps = non touché ; "" = retiré (connexion par
  // badge désactivée) ; 4-6 chiffres = défini (haché par le hook pre-save).
  // C'est le canal de DISTRIBUTION normal : l'admin crée le compte, imprime le
  // badge et remet le PIN à l'agent.
  if (req.body.pinBadge !== undefined) {
    const pin = String(req.body.pinBadge ?? "").trim();
    if (pin && !/^\d{4,6}$/.test(pin)) {
      res.status(400);
      throw new Error("Le code PIN badge doit faire 4 à 6 chiffres");
    }
    user.pinBadge = pin || null;
  }

  const updatedUser = await user.save();

  if (req.body.permissions) {
    const p = req.body.permissions;
    const isAdminRole = updatedUser.role === "admin";
    // Profil commercial : normalisé et borné aux sociétés du couple acteur/cible.
    // Absent du corps -> champ NON touché (on ne perd pas le profil existant).
    const actorPerm = await Permission.findOne({ user: req.user._id });
    const permCible = await Permission.findOne({ user: user._id }).select(
      "commercial",
    );
    const dejaCommercial = !!permCible?.commercial?.actif;
    const commercial =
      p.commercial === undefined
        ? undefined
        : await sanitizeCommercial(p.commercial, {
            entreprisesCible: p.entreprises,
            allCible: p.allEntreprises === true || isAdminRole,
            actorScope: buildActorScope(actorPerm, req.user.role),
            superA,
          });
    const update = {
      entreprises: p.entreprises || [],
      modules:
        commercial === undefined
          ? p.modules
          : appliquerAccesCommercial(p.modules, commercial, dejaCommercial),
      allEntreprises:
        p.allEntreprises !== undefined ? p.allEntreprises : isAdminRole,
      allModules: p.allModules !== undefined ? p.allModules : isAdminRole,
    };
    if (commercial !== undefined) update.commercial = commercial;
    // analyse / commerciauxScope : modifiables uniquement par un super-admin.
    // Sinon on NE touche pas à ces champs (valeurs existantes préservées).
    if (superA) {
      update.analyse = p.analyse || {};
      update.commerciauxScope = p.commerciauxScope || {};
    }
    await Permission.findOneAndUpdate({ user: user._id }, update, {
      new: true,
      upsert: true,
    });
    // Le cache d'accès doit voir le changement IMMÉDIATEMENT (un droit retiré
    // ne doit pas survivre au TTL de 60 s quand l'écriture passe par ici).
    invaliderPermission(user._id);
  }

  const permissions = await Permission.findOne({ user: user._id }).populate(
    "entreprises",
    "nomDossierDBF trigramme nomComplet",
  );

  res.json({
    _id: updatedUser._id,
    email: updatedUser.email,
    nom: updatedUser.nom,
    prenom: updatedUser.prenom,
    role: updatedUser.role,
    isActive: updatedUser.isActive,
    permissions: permissions || null,
  });
});

// @desc    Delete user
// @route   DELETE /api/users/:id
// @access  Private/Admin
const deleteUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  // Hiérarchie : la cible doit être dans le périmètre de l'acteur.
  if (!(await canManageUser(req.user, user._id))) {
    res.status(403);
    throw new Error("Utilisateur hors de votre périmètre");
  }

  if (
    user.role === "admin" &&
    req.user._id.toString() !== user._id.toString()
  ) {
    res.status(400);
    throw new Error("Impossible de supprimer un autre administrateur");
  }

  await Permission.deleteOne({ user: user._id });
  invaliderPermission(user._id);
  await User.deleteOne({ _id: user._id });

  res.json({ message: "Utilisateur supprimé" });
});

// @desc    Toggle user active status
// @route   PATCH /api/users/:id/toggle-active
// @access  Private/Admin
const toggleUserActive = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error("Utilisateur non trouvé");
  }

  // Hiérarchie : la cible doit être dans le périmètre de l'acteur.
  if (!(await canManageUser(req.user, user._id))) {
    res.status(403);
    throw new Error("Utilisateur hors de votre périmètre");
  }

  user.isActive = !user.isActive;
  await user.save();

  res.json({
    _id: user._id,
    isActive: user.isActive,
    message: user.isActive ? "Utilisateur activé" : "Utilisateur désactivé",
  });
});

// =============================================
// EMAIL TEMPLATES
// =============================================

const generateWelcomeEmail = ({ nom, prenom, email, password, role }) => `
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>Bienvenue</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Syne:wght@400;600;700;800&family=DM+Sans:ital,wght@0,300;0,400;0,500;1,300&display=swap');
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background-color: #080810; font-family: 'DM Sans', sans-serif; color: #e2e8f0; padding: 48px 16px; -webkit-font-smoothing: antialiased; }
    .wrapper { max-width: 580px; margin: 0 auto; }
    .pre-header { text-align: center; margin-bottom: 24px; }
    .pre-header span { font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #4a5568; font-family: 'Syne', sans-serif; font-weight: 600; }
    .header { background: linear-gradient(160deg, #0f0f23 0%, #131330 40%, #0f1f40 100%); border-radius: 24px 24px 0 0; padding: 56px 48px 48px; text-align: center; position: relative; overflow: hidden; border: 1px solid #1e2035; border-bottom: none; }
    .header-glow-1 { position: absolute; top: -80px; right: -80px; width: 280px; height: 280px; background: radial-gradient(circle, rgba(99,179,237,0.12) 0%, transparent 65%); border-radius: 50%; pointer-events: none; }
    .header-glow-2 { position: absolute; bottom: -60px; left: -60px; width: 220px; height: 220px; background: radial-gradient(circle, rgba(167,139,250,0.10) 0%, transparent 65%); border-radius: 50%; pointer-events: none; }
    .logo-wrap { position: relative; z-index: 1; margin-bottom: 28px; }
    .logo-outer { display: inline-block; padding: 3px; border-radius: 20px; background: linear-gradient(135deg, #63b3ed, #a78bfa, #ed64a6); }
    .logo-inner { display: inline-flex; align-items: center; justify-content: center; width: 68px; height: 68px; background: #0f0f23; border-radius: 18px; font-family: 'Syne', sans-serif; font-size: 30px; font-weight: 800; color: #fff; }
    .header-tag { display: inline-block; background: rgba(99,179,237,0.1); border: 1px solid rgba(99,179,237,0.25); color: #63b3ed; font-family: 'Syne', sans-serif; font-size: 10px; font-weight: 700; letter-spacing: 2.5px; text-transform: uppercase; padding: 5px 14px; border-radius: 20px; margin-bottom: 16px; position: relative; z-index: 1; }
    .header h1 { font-family: 'Syne', sans-serif; font-size: 30px; font-weight: 800; color: #ffffff; letter-spacing: -1px; line-height: 1.2; position: relative; z-index: 1; }
    .header h1 span { background: linear-gradient(90deg, #63b3ed, #a78bfa); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
    .header-sub { font-size: 14px; color: #718096; margin-top: 10px; font-weight: 300; position: relative; z-index: 1; line-height: 1.6; }
    .divider-bar { height: 1px; background: linear-gradient(90deg, transparent, #63b3ed 30%, #a78bfa 70%, transparent); opacity: 0.4; }
    .body { background: #0c0c18; padding: 44px 48px; border: 1px solid #1e2035; border-top: none; border-bottom: none; }
    .greeting { font-family: 'Syne', sans-serif; font-size: 22px; font-weight: 700; color: #ffffff; margin-bottom: 14px; }
    .intro { font-size: 14px; color: #718096; line-height: 1.8; margin-bottom: 36px; }
    .section-label { display: flex; align-items: center; gap: 10px; margin-bottom: 16px; }
    .section-label span { font-family: 'Syne', sans-serif; font-size: 10px; font-weight: 700; letter-spacing: 2.5px; text-transform: uppercase; color: #4a5568; }
    .section-label::after { content: ''; flex: 1; height: 1px; background: #1e2035; }
    .card { background: #0f0f1e; border: 1px solid #1e2035; border-radius: 20px; overflow: hidden; margin-bottom: 24px; }
    .card-header { padding: 18px 24px; background: linear-gradient(90deg, rgba(99,179,237,0.06), rgba(167,139,250,0.06)); border-bottom: 1px solid #1e2035; display: flex; align-items: center; gap: 10px; }
    .card-header-dot { width: 8px; height: 8px; border-radius: 50%; background: linear-gradient(135deg, #63b3ed, #a78bfa); }
    .card-header span { font-family: 'Syne', sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 1px; color: #a0aec0; text-transform: uppercase; }
    .credential-row { display: flex; align-items: center; justify-content: space-between; padding: 18px 24px; border-bottom: 1px solid #13131f; gap: 16px; }
    .credential-row:last-child { border-bottom: none; }
    .cred-left { display: flex; align-items: center; gap: 12px; flex-shrink: 0; }
    .cred-icon-wrap { width: 34px; height: 34px; border-radius: 10px; background: #131325; border: 1px solid #1e2035; display: flex; align-items: center; justify-content: center; font-size: 15px; }
    .cred-label { font-size: 12px; color: #4a5568; font-weight: 500; }
    .cred-value { font-family: 'Syne', sans-serif; font-size: 14px; font-weight: 600; color: #cbd5e0; text-align: right; word-break: break-all; }
    .cred-value.password-val { font-family: 'Courier New', monospace; background: linear-gradient(135deg, rgba(237,100,166,0.1), rgba(167,139,250,0.1)); border: 1px solid rgba(237,100,166,0.2); padding: 8px 14px; border-radius: 10px; font-size: 15px; color: #f9a8d4; letter-spacing: 2px; font-weight: 700; }
    .role-badge { display: inline-flex; align-items: center; gap: 6px; padding: 6px 14px; border-radius: 20px; font-size: 12px; font-weight: 700; font-family: 'Syne', sans-serif; letter-spacing: 0.5px; }
    .role-dot { width: 6px; height: 6px; border-radius: 50%; }
    .role-admin { background: rgba(237,100,166,0.12); color: #f9a8d4; border: 1px solid rgba(237,100,166,0.25); }
    .role-admin .role-dot { background: #ed64a6; }
    .role-user { background: rgba(99,179,237,0.12); color: #90cdf4; border: 1px solid rgba(99,179,237,0.25); }
    .role-user .role-dot { background: #63b3ed; }
    .warning { display: flex; gap: 14px; align-items: flex-start; background: linear-gradient(135deg, rgba(251,191,36,0.05), rgba(245,158,11,0.08)); border: 1px solid rgba(251,191,36,0.18); border-radius: 16px; padding: 18px 20px; margin-bottom: 32px; }
    .warning-icon { font-size: 20px; flex-shrink: 0; margin-top: 1px; }
    .warning-content p { font-size: 13px; color: #fbbf24; line-height: 1.7; }
    .warning-content strong { font-weight: 600; color: #fcd34d; }
    .btn-wrap { text-align: center; margin-bottom: 8px; }
    .btn-outer { display: inline-block; padding: 2px; border-radius: 14px; background: linear-gradient(135deg, #63b3ed, #a78bfa, #ed64a6); }
    .btn { display: inline-block; background: #0c0c18; color: #ffffff !important; text-decoration: none; font-family: 'Syne', sans-serif; font-size: 15px; font-weight: 700; padding: 16px 44px; border-radius: 12px; letter-spacing: 0.3px; }
    .footer { background: #080810; border: 1px solid #1e2035; border-top: none; border-radius: 0 0 24px 24px; padding: 32px 48px; text-align: center; }
    .footer-divider { height: 1px; background: #13131f; margin-bottom: 24px; }
    .footer-logo { font-family: 'Syne', sans-serif; font-size: 13px; font-weight: 800; color: #2d3748; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 10px; }
    .footer p { font-size: 12px; color: #2d3748; line-height: 1.8; }
    .footer strong { color: #4a5568; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="pre-header"><span>Notification de création de compte</span></div>
    <div class="header">
      <div class="header-glow-1"></div>
      <div class="header-glow-2"></div>
      <div class="logo-wrap">
        <div class="logo-outer"><div class="logo-inner">K</div></div>
      </div>
      <div class="header-tag">Nouveau compte</div>
      <h1>Bienvenue sur la<br/><span>plateforme</span></h1>
      <p class="header-sub">Un administrateur vient de créer votre accès.<br/>Vos identifiants sont disponibles ci-dessous.</p>
    </div>
    <div class="divider-bar"></div>
    <div class="body">
      <p class="greeting">Bonjour ${prenom} ${nom} 👋</p>
      <p class="intro">Votre compte a été configuré avec succès. Vous pouvez dès maintenant accéder à la plateforme en utilisant les identifiants ci-dessous. Pour votre sécurité, nous vous conseillons de modifier votre mot de passe lors de votre première connexion.</p>
      <div class="section-label"><span>Vos identifiants de connexion</span></div>
      <div class="card">
        <div class="card-header"><div class="card-header-dot"></div><span>Informations du compte</span></div>
        <div class="credential-row">
          <div class="cred-left"><div class="cred-icon-wrap">👤</div><span class="cred-label">Nom complet</span></div>
          <span class="cred-value">${prenom} ${nom}</span>
        </div>
        <div class="credential-row">
          <div class="cred-left"><div class="cred-icon-wrap">✉️</div><span class="cred-label">Adresse email</span></div>
          <span class="cred-value">${email}</span>
        </div>
        <div class="credential-row">
          <div class="cred-left"><div class="cred-icon-wrap">🔑</div><span class="cred-label">Mot de passe</span></div>
          <span class="cred-value password-val">${password}</span>
        </div>
        <div class="credential-row">
          <div class="cred-left"><div class="cred-icon-wrap">🛡️</div><span class="cred-label">Rôle attribué</span></div>
          <span class="role-badge ${role === "admin" ? "role-admin" : "role-user"}">
            <span class="role-dot"></span>
            ${role === "admin" ? "Administrateur" : "Utilisateur"}
          </span>
        </div>
      </div>
      <div class="warning">
        <span class="warning-icon">⚠️</span>
        <div class="warning-content">
          <p><strong>Changez votre mot de passe</strong> dès votre première connexion. Ne partagez jamais ces informations avec qui que ce soit.</p>
        </div>
      </div>
      <div class="btn-wrap">
        <div class="btn-outer">
          <a href="${process.env.FRONTEND_URL || "https://robot-nc.com"}" class="btn">Accéder à la plateforme →</a>
        
        </div>
      </div>
    </div>
    <div class="footer">
      <div class="footer-divider"></div>
      <div class="footer-logo">${process.env.SMTP_FROM_NAME || "Krysto"}</div>
      <p>Cet email a été envoyé automatiquement suite à la création de votre compte.<br/><strong>Ne répondez pas à cet email.</strong></p>
    </div>
  </div>
</body>
</html>
`;

const generateResetEmail = ({ prenom, nom, resetUrl }) => `
<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0"/>
  <title>Réinitialisation mot de passe</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Syne:wght@400;600;700;800&family=DM+Sans:wght@300;400;500&display=swap');
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { background-color: #080810; font-family: 'DM Sans', sans-serif; color: #e2e8f0; padding: 48px 16px; -webkit-font-smoothing: antialiased; }
    .wrapper { max-width: 580px; margin: 0 auto; }
    .pre-header { text-align: center; margin-bottom: 24px; }
    .pre-header span { font-size: 11px; letter-spacing: 3px; text-transform: uppercase; color: #4a5568; font-family: 'Syne', sans-serif; font-weight: 600; }
    .header { background: linear-gradient(160deg, #1a0f0f 0%, #2d1515 40%, #1a0f20 100%); border-radius: 24px 24px 0 0; padding: 56px 48px 48px; text-align: center; position: relative; overflow: hidden; border: 1px solid #2d1e2e; border-bottom: none; }
    .header-glow { position: absolute; top: -60px; left: 50%; transform: translateX(-50%); width: 300px; height: 200px; background: radial-gradient(ellipse, rgba(237,100,166,0.15) 0%, transparent 65%); pointer-events: none; }
    .logo-wrap { position: relative; z-index: 1; margin-bottom: 28px; }
    .logo-outer { display: inline-block; padding: 3px; border-radius: 20px; background: linear-gradient(135deg, #f97316, #ed64a6); }
    .logo-inner { display: inline-flex; align-items: center; justify-content: center; width: 68px; height: 68px; background: #1a0f0f; border-radius: 18px; font-size: 32px; }
    .header-tag { display: inline-block; background: rgba(237,100,166,0.1); border: 1px solid rgba(237,100,166,0.25); color: #ed64a6; font-family: 'Syne', sans-serif; font-size: 10px; font-weight: 700; letter-spacing: 2.5px; text-transform: uppercase; padding: 5px 14px; border-radius: 20px; margin-bottom: 16px; position: relative; z-index: 1; }
    .header h1 { font-family: 'Syne', sans-serif; font-size: 28px; font-weight: 800; color: #ffffff; letter-spacing: -1px; line-height: 1.2; position: relative; z-index: 1; }
    .header h1 span { background: linear-gradient(90deg, #f97316, #ed64a6); -webkit-background-clip: text; -webkit-text-fill-color: transparent; background-clip: text; }
    .header-sub { font-size: 14px; color: #718096; margin-top: 10px; font-weight: 300; position: relative; z-index: 1; line-height: 1.6; }
    .divider-bar { height: 1px; background: linear-gradient(90deg, transparent, #f97316 30%, #ed64a6 70%, transparent); opacity: 0.4; }
    .body { background: #0c0c18; padding: 44px 48px; border: 1px solid #2d1e2e; border-top: none; border-bottom: none; }
    .greeting { font-family: 'Syne', sans-serif; font-size: 20px; font-weight: 700; color: #ffffff; margin-bottom: 14px; }
    .intro { font-size: 14px; color: #718096; line-height: 1.8; margin-bottom: 36px; }
    .info-box { background: rgba(237,100,166,0.05); border: 1px solid rgba(237,100,166,0.15); border-radius: 16px; padding: 20px 24px; margin-bottom: 32px; display: flex; gap: 14px; align-items: flex-start; }
    .info-icon { font-size: 22px; flex-shrink: 0; }
    .info-text { font-size: 13px; color: #a0aec0; line-height: 1.7; }
    .info-text strong { color: #ed64a6; font-weight: 600; }
    .btn-wrap { text-align: center; margin-bottom: 28px; }
    .btn-outer { display: inline-block; padding: 2px; border-radius: 14px; background: linear-gradient(135deg, #f97316, #ed64a6); }
    .btn { display: inline-block; background: #0c0c18; color: #ffffff !important; text-decoration: none; font-family: 'Syne', sans-serif; font-size: 15px; font-weight: 700; padding: 16px 44px; border-radius: 12px; letter-spacing: 0.3px; }
    .link-fallback { text-align: center; margin-bottom: 8px; }
    .link-fallback p { font-size: 11px; color: #4a5568; margin-bottom: 8px; }
    .link-fallback a { font-size: 11px; color: #718096; word-break: break-all; text-decoration: underline; }
    .warning { display: flex; gap: 12px; align-items: flex-start; background: rgba(251,191,36,0.05); border: 1px solid rgba(251,191,36,0.15); border-radius: 12px; padding: 16px; margin-top: 24px; }
    .warning-icon { font-size: 16px; flex-shrink: 0; }
    .warning p { font-size: 12px; color: #92400e; line-height: 1.6; }
    .footer { background: #080810; border: 1px solid #2d1e2e; border-top: none; border-radius: 0 0 24px 24px; padding: 32px 48px; text-align: center; }
    .footer-divider { height: 1px; background: #13131f; margin-bottom: 24px; }
    .footer-logo { font-family: 'Syne', sans-serif; font-size: 13px; font-weight: 800; color: #2d3748; letter-spacing: 1px; text-transform: uppercase; margin-bottom: 10px; }
    .footer p { font-size: 12px; color: #2d3748; line-height: 1.8; }
    .footer strong { color: #4a5568; }
  </style>
</head>
<body>
  <div class="wrapper">
    <div class="pre-header"><span>Sécurité du compte</span></div>
    <div class="header">
      <div class="header-glow"></div>
      <div class="logo-wrap">
        <div class="logo-outer"><div class="logo-inner">🔐</div></div>
      </div>
      <div class="header-tag">Réinitialisation</div>
      <h1>Nouveau<br/><span>mot de passe</span></h1>
      <p class="header-sub">Une demande de réinitialisation a été effectuée.<br/>Le lien est valable <strong style="color:#ed64a6">30 minutes</strong>.</p>
    </div>
    <div class="divider-bar"></div>
    <div class="body">
      <p class="greeting">Bonjour ${prenom} ${nom} 👋</p>
      <p class="intro">Vous avez demandé la réinitialisation de votre mot de passe. Cliquez sur le bouton ci-dessous pour en définir un nouveau. Si vous n'êtes pas à l'origine de cette demande, ignorez cet email.</p>
      <div class="info-box">
        <span class="info-icon">⏱️</span>
        <div class="info-text">Ce lien est <strong>valable 30 minutes</strong> seulement. Passé ce délai, vous devrez faire une nouvelle demande depuis la page de connexion.</div>
      </div>
      <div class="btn-wrap">
        <div class="btn-outer">
          <a href="${resetUrl}" class="btn">Réinitialiser mon mot de passe →</a>
        </div>
      </div>
      <div class="link-fallback">
        <p>Si le bouton ne fonctionne pas, copiez ce lien dans votre navigateur :</p>
        <a href="${resetUrl}">${resetUrl}</a>
      </div>
      <div class="warning">
        <span class="warning-icon">⚠️</span>
        <p>Si vous n'avez pas demandé cette réinitialisation, contactez immédiatement votre administrateur.</p>
      </div>
    </div>
    <div class="footer">
      <div class="footer-divider"></div>
      <div class="footer-logo">${process.env.SMTP_FROM_NAME || "Krysto"}</div>
      <p>Cet email a été envoyé automatiquement.<br/><strong>Ne répondez pas à cet email.</strong></p>
    </div>
  </div>
</body>
</html>
`;


// ===========================================================================
// BADGES UTILISATEURS (code-barres EAN-13)
// ===========================================================================

/**
 * @desc    Attribue un code-barres aux comptes qui n'en ont pas encore.
 *          Opération de RATTRAPAGE, à passer une fois : les comptes créés
 *          depuis reçoivent le leur automatiquement (hook du modèle).
 *          Idempotente — relancée, elle ne touche à rien.
 *          ⚠️ On enregistre via `save()` et non `updateOne()` : c'est le hook
 *          du modèle qui génère le code, et un update direct le contournerait.
 * @route   POST /api/users/badges/generer
 * @access  Private/Admin (module users_admin, write)
 */
/**
 * Restreint un lot de comptes à ceux qui ont ACCÈS à une société donnée.
 *
 * Même règle que `getAccessibleEntreprises` (middleware/accessControl) :
 * `allEntreprises`, ou la société listée dans `permission.entreprises` ; un
 * ADMIN hérité SANS document `Permission` est super-admin, donc a accès.
 * On ne peut pas appeler ce helper-là ici : il ferait une requête `Permission`
 * par compte, alors qu'une seule suffit pour tout le lot.
 *
 * @param {Array} users        comptes déjà bornés au périmètre géré
 * @param {string} entrepriseId société visée (ObjectId en chaîne)
 * @returns {Promise<Array>} le sous-ensemble ayant accès
 */
const filtrerParAccesEntreprise = async (users, entrepriseId) => {
  const cible = String(entrepriseId);
  const permissions = await Permission.find({
    user: { $in: users.map((u) => u._id) },
  })
    .select("user allEntreprises entreprises")
    .lean();
  const parUser = new Map(permissions.map((p) => [String(p.user), p]));

  return users.filter((u) => {
    const perm = parUser.get(String(u._id));
    if (!perm) return u.role === "admin"; // admin hérité = super-admin
    if (perm.allEntreprises) return true;
    return (perm.entreprises || []).some((e) => String(e) === cible);
  });
};

/**
 * Société demandée en query, ou null pour « toutes les sociétés du périmètre ».
 * Refuse (403) une société hors du périmètre de l'acteur : les deux routes
 * badges ne sont pas montées derrière `checkEntrepriseAccess` (elles ne portent
 * pas `:entrepriseId`), et sans ce contrôle le filtre répondrait « qui a accès
 * à telle société » pour une société qu'on ne gère pas.
 */
const societeDemandee = async (req, res) => {
  const v = String(req.query.entreprise || "").trim();
  if (!mongoose.isValidObjectId(v)) return null;

  const perimetre = await getAccessibleEntreprises(req.user);
  if (!perimetre.all && !perimetre.ids.includes(v)) {
    res.status(403);
    throw new Error("Société hors de votre périmètre.");
  }
  return v;
};

const genererBadgesManquants = asyncHandler(async (req, res) => {
  // Périmètre hiérarchique : on ne régularise que les comptes qu'on gère.
  const scope = await getManageableUserScope(req.user);
  const filtre = scope.all ? {} : { _id: { $in: scope.userIds } };

  let sansCode = await User.find({
    ...filtre,
    $or: [{ codeBarre: { $exists: false } }, { codeBarre: "" }, { codeBarre: null }],
  });

  // Société choisie dans le menu déroulant de l'écran : on ne régularise que
  // les comptes qui y ont accès. L'écran travaille entièrement dans ce
  // périmètre (liste, compteur « sans badge », PDF) — attribuer en silence des
  // badges à des comptes qu'il n'affiche pas serait incompréhensible.
  const societe = await societeDemandee(req, res);
  if (societe) sansCode = await filtrerParAccesEntreprise(sansCode, societe);

  let generes = 0;
  const echecs = [];
  for (const u of sansCode) {
    try {
      await u.save(); // le hook pre-save pose le code-barres
      generes += 1;
    } catch (err) {
      // Collision d'index (astronomiquement improbable) ou compte invalide :
      // on ne bloque pas le lot pour un compte, on le signale.
      echecs.push({ id: String(u._id), email: u.email, motif: err.message });
    }
  }

  res.json({
    examines: sansCode.length,
    generes,
    echecs,
    message: generes
      ? `${generes} badge(s) attribué(s).`
      : societe
        ? "Tous les comptes de cette société ont déjà un badge."
        : "Tous les comptes gérés ont déjà un badge.",
  });
});

/**
 * @desc    Retrouve un utilisateur par son code-barres de badge.
 *          Sert au scan : le poste bipe le badge au lieu de chercher la
 *          personne dans une liste.
 * @route   GET /api/users/badges/:code
 * @access  Private (tout compte connecté : la réponse ne porte que l'identité)
 */
const getUserParBadge = asyncHandler(async (req, res) => {
  const code = String(req.params.code || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Code-barres requis");
  }

  const user = await User.findOne({ codeBarre: code }).select(
    "nom prenom email isActive",
  );
  if (!user) {
    res.status(404);
    throw new Error("Badge inconnu");
  }
  if (!user.isActive) {
    res.status(400);
    throw new Error(`${nomBadge(user)} : compte désactivé.`);
  }

  res.json({
    _id: user._id,
    nom: user.nom,
    prenom: user.prenom,
    email: user.email,
    nomComplet: nomBadge(user),
  });
});

/**
 * @desc    PDF des badges.
 *          `format=liste`  : feuille de poste, un agent par ligne ;
 *          `format=cartes` : badges à découper (format carte bancaire).
 *          `tri=nom|entreprise` ; `ids=a,b,c` pour n'imprimer qu'une sélection.
 * @route   GET /api/users/badges/pdf
 * @access  Private/Admin (module users_admin, read)
 */
const exporterBadgesPdf = asyncHandler(async (req, res) => {
  const format = req.query.format === "cartes" ? "cartes" : "liste";
  const tri = req.query.tri === "entreprise" ? "entreprise" : "nom";

  const scope = await getManageableUserScope(req.user);
  const filtre = scope.all ? {} : { _id: { $in: scope.userIds } };

  // Sélection explicite : on RESTREINT le périmètre géré, on ne l'élargit pas.
  const ids = String(req.query.ids || "")
    .split(",")
    .map((v) => v.trim())
    .filter((v) => mongoose.isValidObjectId(v));
  if (ids.length) filtre._id = { $in: ids.map((v) => new mongoose.Types.ObjectId(v)) };

  // Un compte désactivé n'a rien à faire sur une feuille d'inventaire.
  if (req.query.inactifs !== "1") filtre.isActive = true;

  let users = await User.find(filtre)
    // `role` sert au filtre par société (admin hérité sans Permission).
    .select("nom prenom email codeBarre role")
    .lean();

  // SOCIÉTÉ choisie dans le menu déroulant de l'écran : seuls les comptes qui y
  // ont accès sont imprimés. Le filtre est appliqué CÔTÉ SERVEUR et pas
  // seulement par la liste d'`ids` du client : sans sélection explicite,
  // l'export portait tout le périmètre géré, donc tout le monde.
  const societe = await societeDemandee(req, res);
  if (societe) users = await filtrerParAccesEntreprise(users, societe);

  // ⚠️ Sans code-barres, une carte sort vide et devient indétectable une fois
  // découpée : on écarte ces comptes du document plutôt que d'imprimer du vide.
  const prets = users.filter((u) => String(u.codeBarre || "").trim());
  if (prets.length === 0) {
    res.status(400);
    throw new Error(
      societe
        ? "Aucun compte avec badge pour cette société. Vérifiez le filtre, ou lancez « Attribuer les badges manquants »."
        : "Aucun compte avec badge dans cette sélection. Lancez d'abord « Attribuer les badges manquants ».",
    );
  }

  const parNom = (a, b) =>
    nomBadge(a).localeCompare(nomBadge(b), "fr", { sensitivity: "base" });

  const nomFichier =
    format === "cartes" ? "badges_utilisateurs.pdf" : "liste_badges.pdf";
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${nomFichier}"`);

  if (format === "cartes") {
    // Les cartes sont toujours triées par nom : on les découpe et on les
    // distribue, le regroupement par société n'y apporte rien.
    const doc = genererCartesPDF({ utilisateurs: prets.sort(parNom) });
    doc.pipe(res);
    return;
  }

  let groupes;
  if (tri === "entreprise") {
    // La société vient des permissions : un même compte peut en avoir
    // plusieurs, il apparaît alors dans chaque groupe — c'est voulu, la feuille
    // de poste d'un magasin doit porter tous ceux qui peuvent y travailler.
    const perms = await Permission.find({
      user: { $in: prets.map((u) => u._id) },
    })
      .populate("entreprises", "trigramme nomComplet")
      .lean();
    const parUser = new Map(perms.map((p) => [String(p.user), p]));

    const buckets = new Map();
    const ajouter = (cle, libelle, u) => {
      if (!buckets.has(cle)) buckets.set(cle, { titre: libelle, utilisateurs: [] });
      buckets.get(cle).utilisateurs.push(u);
    };
    for (const u of prets) {
      const perm = parUser.get(String(u._id));
      const ents = perm?.entreprises || [];
      if (perm?.allEntreprises) ajouter("~toutes", "Toutes sociétés", u);
      else if (ents.length === 0) ajouter("~sans", "Sans société", u);
      else
        for (const e of ents) {
          ajouter(
            String(e._id),
            `${e.trigramme || ""} — ${e.nomComplet || ""}`.trim(),
            u,
          );
        }
    }
    groupes = [...buckets.values()]
      .map((g) => ({ ...g, utilisateurs: g.utilisateurs.sort(parNom) }))
      .sort((a, b) => a.titre.localeCompare(b.titre, "fr"));
  } else {
    groupes = [{ titre: "", utilisateurs: prets.sort(parNom) }];
  }

  const doc = genererListePDF({
    titre: "Badges utilisateurs",
    sousTitre:
      "Bipez le badge de l'agent pour le désigner (coupon d'inventaire, etc.).",
    groupes,
  });
  doc.pipe(res);
});

export {
  authUser,
  authUserBadge,
  setPinBadge,
  genererBadgesManquants,
  getUserParBadge,
  exporterBadgesPdf,
  logoutUser,
  getUserProfile,
  getSocketToken,
  updateUserProfile,
  changePassword,
  forgotPassword,
  resetPassword,
  createUser,
  getUsers,
  getAssignableUsers,
  getDirectoryUsers,
  uploadProfilePhoto,
  deleteProfilePhoto,
  getUserPhoto,
  getUserById,
  updateUser,
  deleteUser,
  toggleUserActive,
};