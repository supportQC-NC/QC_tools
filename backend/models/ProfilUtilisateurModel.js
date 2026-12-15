// backend/models/ProfilUtilisateurModel.js
//
// PROFIL TYPE de permissions (16/12/2026, demande client — « créer un user est
// très long ») : un MODÈLE nommé (« Magasinier », « Réception », « Bureau »…)
// qui porte un rôle et une grille de modules pré-cochée. À la création (ou la
// configuration) d'un utilisateur, appliquer un profil PRÉ-REMPLIT le
// formulaire — rien de plus : l'enregistrement passe par les gardes
// habituelles (assertGrantWithinScope, canAssignRole…), le profil ne change
// NI la logique de connexion NI les contrôles de droits, et l'utilisateur
// final reçoit un document Permission ordinaire.
//
// Les SOCIÉTÉS ne font volontairement pas partie du profil : elles varient
// d'une personne à l'autre (et le périmètre de l'acteur les borne déjà).
//
// `modules` est un objet libre { cle: { read, write, delete } } — le
// contrôleur le SANITISE contre backend/config/adminModules.js à l'écriture,
// le schéma n'a donc pas à dupliquer la liste des modules (le registre des
// permissions a déjà trois copies à maintenir, pas besoin d'une quatrième).

import mongoose from "mongoose";

const profilUtilisateurSchema = new mongoose.Schema(
  {
    nom: { type: String, required: true, trim: true, unique: true },
    description: { type: String, default: "", trim: true },
    // Rôle PROPOSÉ par le profil — appliqué seulement si l'acteur peut
    // l'attribuer (miroir client assignableRoles + garde serveur existante).
    role: {
      type: String,
      enum: ["user", "responsable", "admin"],
      default: "user",
    },
    allModules: { type: Boolean, default: false },
    // { cle: { read: Bool, write: Bool, delete: Bool } } — clés validées
    // contre le registre à l'écriture, entrées toutes-fausses retirées.
    modules: { type: mongoose.Schema.Types.Mixed, default: {} },
    // Traçabilité légère : qui a créé / retouché le modèle.
    creeParNom: { type: String, default: "" },
    majParNom: { type: String, default: "" },
  },
  { timestamps: true },
);

const ProfilUtilisateur = mongoose.model(
  "ProfilUtilisateur",
  profilUtilisateurSchema,
);

export default ProfilUtilisateur;
