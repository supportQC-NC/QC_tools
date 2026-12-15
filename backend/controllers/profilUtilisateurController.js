// backend/controllers/profilUtilisateurController.js
//
// PROFILS TYPES de permissions (16/12/2026) : CRUD des modèles appliqués au
// formulaire de création/configuration d'utilisateur. Voir le commentaire du
// modèle — le profil ne fait que PRÉ-REMPLIR le formulaire côté client,
// l'enregistrement du compte passe par les gardes existantes : AUCUN contrôle
// d'accès n'est modifié par ce module.
//
// Droits :
//   - lecture  : admin OU responsable (ceux qui créent/configurent des
//     comptes) — un profil ne contient aucun secret, mais un simple user n'a
//     rien à en faire ;
//   - écriture : ADMIN seulement (les modèles sont partagés par tout le
//     monde, un responsable ne doit pas pouvoir les redéfinir).

import asyncHandler from "../middleware/asyncHandler.js";
import ProfilUtilisateur from "../models/ProfilUtilisateurModel.js";
import { PERMISSION_MODULES } from "../config/adminModules.js";

const nomUtilisateur = (u) =>
  `${u?.prenom || ""} ${u?.nom || ""}`.trim() || u?.email || "";

// Grille de modules SANITISÉE contre le registre : seules les clés connues
// passent, chaque action devient un booléen, les entrées toutes-fausses sont
// retirées (un profil ne stocke que ce qu'il accorde).
const sanitizeModules = (input) => {
  const propre = {};
  if (!input || typeof input !== "object") return propre;
  for (const { key } of PERMISSION_MODULES) {
    const src = input[key];
    if (!src || typeof src !== "object") continue;
    const entry = {
      read: !!src.read,
      write: !!src.write,
      delete: !!src.delete,
    };
    if (entry.read || entry.write || entry.delete) propre[key] = entry;
  }
  return propre;
};

const ROLES = ["user", "responsable", "admin"];

/**
 * @desc    Liste des profils types (triés par nom).
 * @route   GET /api/profils-utilisateur
 * @access  Private (admin ou responsable)
 */
const listerProfils = asyncHandler(async (req, res) => {
  if (req.user.role !== "admin" && req.user.role !== "responsable") {
    res.status(403);
    throw new Error("Réservé aux administrateurs et responsables.");
  }
  const profils = await ProfilUtilisateur.find({})
    .collation({ locale: "fr", strength: 1 })
    .sort({ nom: 1 })
    .lean();
  res.json({ profils });
});

/**
 * @desc    Créer un profil type.
 * @route   POST /api/profils-utilisateur
 * @body    { nom, description?, role?, allModules?, modules? }
 * @access  Private (admin)
 */
const creerProfil = asyncHandler(async (req, res) => {
  const nom = String(req.body.nom || "").trim();
  if (!nom) {
    res.status(400);
    throw new Error("Donnez un nom au profil type.");
  }
  const existe = await ProfilUtilisateur.findOne({ nom }).collation({
    locale: "fr",
    strength: 1,
  });
  if (existe) {
    res.status(400);
    throw new Error(`Un profil « ${existe.nom} » existe déjà.`);
  }
  const profil = await ProfilUtilisateur.create({
    nom,
    description: String(req.body.description || "").trim(),
    role: ROLES.includes(req.body.role) ? req.body.role : "user",
    allModules: !!req.body.allModules,
    modules: sanitizeModules(req.body.modules),
    creeParNom: nomUtilisateur(req.user),
  });
  res.status(201).json(profil);
});

/**
 * @desc    Mettre à jour un profil type (remplace sa grille).
 * @route   PUT /api/profils-utilisateur/:id
 * @access  Private (admin)
 */
const majProfil = asyncHandler(async (req, res) => {
  const profil = await ProfilUtilisateur.findById(req.params.id);
  if (!profil) {
    res.status(404);
    throw new Error("Profil introuvable.");
  }
  if (req.body.nom !== undefined) {
    const nom = String(req.body.nom || "").trim();
    if (!nom) {
      res.status(400);
      throw new Error("Le nom du profil ne peut pas être vide.");
    }
    const doublon = await ProfilUtilisateur.findOne({
      _id: { $ne: profil._id },
      nom,
    }).collation({ locale: "fr", strength: 1 });
    if (doublon) {
      res.status(400);
      throw new Error(`Un profil « ${doublon.nom} » existe déjà.`);
    }
    profil.nom = nom;
  }
  if (req.body.description !== undefined)
    profil.description = String(req.body.description || "").trim();
  if (ROLES.includes(req.body.role)) profil.role = req.body.role;
  if (req.body.allModules !== undefined)
    profil.allModules = !!req.body.allModules;
  if (req.body.modules !== undefined) {
    profil.modules = sanitizeModules(req.body.modules);
    profil.markModified("modules"); // champ Mixed
  }
  profil.majParNom = nomUtilisateur(req.user);
  const sauve = await profil.save();
  res.json(sauve);
});

/**
 * @desc    Supprimer un profil type. Sans effet sur les comptes déjà créés :
 *          le profil n'est qu'un modèle de formulaire, jamais une référence.
 * @route   DELETE /api/profils-utilisateur/:id
 * @access  Private (admin)
 */
const supprimerProfil = asyncHandler(async (req, res) => {
  const profil = await ProfilUtilisateur.findById(req.params.id);
  if (!profil) {
    res.status(404);
    throw new Error("Profil introuvable.");
  }
  await profil.deleteOne();
  res.json({ message: `Profil « ${profil.nom} » supprimé.` });
});

export { listerProfils, creerProfil, majProfil, supprimerProfil };
