// backend/routes/localisationKiosqueRoutes.js
//
// KIOSQUE Localisation inventaire — accès SANS AUTHENTIFICATION, en LECTURE
// SEULE (demande client du 15/12/2026) : les postes du magasin ouvrent le
// navigateur sur /localisation-kiosque et l'écran est prêt à scanner, sans
// compte ni connexion. Précédents de routes publiques dans l'app :
// /api/mediatheque/public/:slug et GET /api/app-release/current.
//
// Garde-fous :
//  - UNE SEULE société est servie (KIOSQUE_NOMS_DOSSIER — QC seulement,
//    décision client) : toute autre société est refusée, même avec un id
//    valide ;
//  - uniquement les LECTURES du module (inventaires, recherche, suggestions,
//    plan) — JAMAIS le renommage ni aucune autre écriture : ne pas ajouter
//    de route d'écriture ici sans décision explicite ;
//  - mêmes contrôleurs que les routes authentifiées
//    (localisationInventaireController) : le middleware `kiosque` pose
//    req.entreprise comme le ferait checkEntrepriseAccess, et vérifie que
//    :entrepriseId est bien la société du kiosque.
//
// ⚠️ Pas de protect → pas de req.masqueDbf : les droits « champ par champ »
// ne s'appliquent pas ici. Acceptable parce que ces réponses ne portent que
// code / désignation / zones de bipage — aucun prix, aucun client.

import express from "express";
import asyncHandler from "../middleware/asyncHandler.js";
import { getEntrepriseCachee } from "../services/permissionCacheService.js";
import {
  getInventaires,
  getEmplacements,
  rechercher,
  getSuggestions,
  getPlan,
} from "../controllers/localisationInventaireController.js";
import { getArticlePhoto } from "../controllers/photoController.js";

// Sociétés servies par le kiosque, par nomDossierDBF. Constante de code,
// comme FENETRE_JOURS_DEFAUT des listes de réappro : pas de variable d'env.
const KIOSQUE_NOMS_DOSSIER = ["qc"];

const router = express.Router();

// Charge la société du kiosque et la pose en req.entreprise (ce que les
// contrôleurs attendent de checkEntrepriseAccess). Sur les routes paramétrées,
// :entrepriseId doit désigner une société du kiosque — un id d'une AUTRE
// société, même réel, est refusé.
const kiosque = asyncHandler(async (req, res, next) => {
  let entreprise = null;
  for (const nomDossierDBF of KIOSQUE_NOMS_DOSSIER) {
    const e = await getEntrepriseCachee({ nomDossierDBF });
    if (!e || !e.isActive) continue;
    if (
      !req.params.entrepriseId ||
      String(req.params.entrepriseId) === String(e._id)
    ) {
      entreprise = e;
      break;
    }
  }
  if (!entreprise) {
    res.status(403);
    throw new Error("Société non servie par le kiosque.");
  }
  req.entreprise = entreprise;
  // Marque la requête pour le compteur d'usage (source "kiosque").
  req.estKiosque = true;
  next();
});

// La société du kiosque : le strict nécessaire à l'écran (id pour les routes,
// trigramme pour le plan magasin SVG, nom pour l'affichage).
router.get(
  "/entreprise",
  kiosque,
  asyncHandler(async (req, res) => {
    const { _id, trigramme, nomComplet } = req.entreprise;
    res.json({ _id, trigramme, nomComplet });
  }),
);

// Photo d'un article (15/12/2026) : même contrôleur que /api/photos (qui est
// derrière protect), la société étant IMPOSÉE par le kiosque — on ne sert
// jamais les photos d'une autre société. Lecture seule, cache HTTP 1 h.
router.get("/photo/:nart", kiosque, (req, res, next) => {
  req.params.trigramme = req.entreprise.trigramme;
  return getArticlePhoto(req, res, next);
});

// Mêmes formes d'URL que /api/localisation-inventaire (lectures seulement) :
// l'écran web réutilise les mêmes requêtes en changeant juste la base.
// ⚠️ La route /stats (compteur d'usage) n'est PAS exposée ici : c'est un
// écran de pilotage, pas une donnée de comptoir.
router.get("/:entrepriseId/inventaires", kiosque, getInventaires);
router.get(
  "/:entrepriseId/inventaires/:sessionId/emplacements",
  kiosque,
  getEmplacements,
);
router.get(
  "/:entrepriseId/inventaires/:sessionId/recherche",
  kiosque,
  rechercher,
);
router.get(
  "/:entrepriseId/inventaires/:sessionId/suggestions",
  kiosque,
  getSuggestions,
);
router.get("/:entrepriseId/inventaires/:sessionId/plan", kiosque, getPlan);

export default router;
