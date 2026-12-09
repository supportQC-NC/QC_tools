// backend/controllers/localisationInventaireController.js
//
// Module LOCALISATION INVENTAIRE (Terrain) : retrouver un article en magasin
// grâce aux bipages d'un inventaire, actif ou archivé. La logique vit dans
// services/localisationInventaireService.js ; ici, validation et plomberie.

import asyncHandler from "../middleware/asyncHandler.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import {
  listerInventaires,
  listerEmplacements,
  rechercherArticle,
  suggererArticles,
  construirePlan,
} from "../services/localisationInventaireService.js";
import articleCacheService from "../services/articleService.js";
// Même résolution que partout (zéros de tête, renvois GENDOUBL suivis vers la
// fiche active) — exportée par le contrôleur bipage, jamais recopiée.
import { resoudreArticleActif } from "./bipageController.js";
import {
  buildIndexRayons,
  lookupRayon,
} from "../services/dictionnaireRayonsService.js";
import fournissCacheService from "../services/fournissCacheService.js";

// Charge une session en vérifiant qu'elle appartient bien à la société de la
// route — sans ce contrôle, un id de session d'une AUTRE société passerait.
const chargerSession = async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    _id: req.params.sessionId,
    entreprise: req.params.entrepriseId,
  }).lean();
  if (!session) {
    res.status(404);
    throw new Error("Inventaire introuvable pour cette société.");
  }
  return session;
};

// GET /api/localisation-inventaire/:entrepriseId/inventaires
export const getInventaires = asyncHandler(async (req, res) => {
  res.json(await listerInventaires(req.params.entrepriseId));
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/emplacements
export const getEmplacements = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res);
  res.json(listerEmplacements(session));
});

// ── FICHE ARTICLE ERP (09/12/2026, refonte « localiser vite ») ──
// Le gisement THÉORIQUE de la fiche article : GISM1 = rayon MAGASIN,
// GISM2 = DOCK, libellés résolus dans le dictionnaire des rayons sur le
// couple code + emplacement. Deux usages à l'écran :
//   - article JAMAIS BIPÉ dans l'inventaire → c'est LA réponse de repli
//     (avant, l'écran était une impasse : « n'a pas été bipé ») ;
//   - article bipé → la comparaison fiche vs comptage (un article bipé
//     ailleurs que son gisement de fiche est une info en soi).
// BEST-EFFORT : lit le cache articles (DBF live) — depuis le VPS sans accès
// aux bases, ou sur une saisie en texte libre, on renvoie simplement null et
// l'écran vit sans.
const ficheArticle = async (entreprise, code) => {
  try {
    const { record, renvoye } = await resoudreArticleActif(entreprise, code);
    if (!record) return null;
    const { index: rayons } = await buildIndexRayons(entreprise);
    const gism1 = String(record.GISM1 || "").trim();
    const gism2 = String(record.GISM2 || "").trim();
    return {
      nart: String(record.NART || "").trim(),
      designation: String(record.DESIGN || "").trim(),
      gencod: String(record.GENCOD || "").trim(),
      refer: String(record.REFER || "").trim(),
      renvoye: !!renvoye,
      gism1,
      rayonMagasin: lookupRayon(rayons, gism1, "MAGASIN")?.libelle || "",
      gism2,
      rayonDock: lookupRayon(rayons, gism2, "DOCK")?.libelle || "",
      stock: articleCacheService.calculateStockTotal(record),
      // Unités EN COMMANDE fournisseur (article.ENCDE) : stock à 0 mais du
      // réassort en route, c'est une réponse en soi au comptoir.
      encde: Number(record.ENCDE) || 0,
    };
  } catch {
    return null;
  }
};

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/recherche
//   ?code=<NART ou gencod>&emplacement=<type|tous>
export const rechercher = asyncHandler(async (req, res) => {
  const code = String(req.query.code || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Saisissez un code article (NART ou code-barres).");
  }
  const session = await chargerSession(req, res);
  const [resultat, fiche] = await Promise.all([
    rechercherArticle({
      session,
      code,
      emplacement: String(req.query.emplacement || "").trim(),
    }),
    ficheArticle(req.entreprise, code),
  ]);
  res.json({
    session: { _id: session._id, nom: session.nom, statut: session.statut },
    code,
    fiche,
    ...resultat,
  });
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/suggestions
//   ?q=<début de code OU mots de la désignation>
// Recherche ASSISTÉE : on ne sait pas toujours le code de l'article qu'on a en
// main. Renvoie des articles bipés dans CET inventaire, avec leurs zones.
// ── Recherche PAR FOURNISSEUR (09/12/2026) ──
// « Tous les articles de LEGRAND bipés dans l'inventaire » : la saisie est
// comparée au NOM des fournisseurs (partiel, ≥ 3 caractères) ou à leur CODE
// (chiffres courts, ≤ 3 — au-delà c'est un NART/gencod, pas un code FOURN).
// Renvoie Map<NART, nom du fournisseur> des articles de ces fournisseurs,
// que le service ajoute à son $or. BEST-EFFORT : null si le DBF est
// inaccessible, les suggestions classiques vivent sans.
const NB_FOURNISSEURS_MAX = 6;
const NB_NARTS_FOURN_MAX = 3000;
const nartsParFournisseur = async (entreprise, q) => {
  try {
    const saisie = String(q || "").trim();
    const estCode = /^\d{1,3}$/.test(saisie);
    if (saisie.length < 3 && !estCode) return null;
    const fcache = await fournissCacheService.getFournisseurs(entreprise);
    const qMaj = saisie.toUpperCase();
    const codeExact = estCode ? parseInt(saisie, 10) : null;
    const correspondants = (fcache.records || [])
      .filter((f) => {
        if (codeExact != null && parseInt(f.FOURN, 10) === codeExact)
          return true;
        return (
          saisie.length >= 3 &&
          String(f.NOM || "").trim().toUpperCase().includes(qMaj)
        );
      })
      .slice(0, NB_FOURNISSEURS_MAX);
    if (!correspondants.length) return null;

    const acache = await articleCacheService.getArticles(entreprise);
    const map = new Map();
    for (const f of correspondants) {
      const nom = String(f.NOM || "").trim();
      const idxs = acache.indexByFourn.get(parseInt(f.FOURN, 10)) || [];
      for (const i of idxs) {
        const nart = String(acache.records[i].NART || "")
          .trim()
          .toUpperCase();
        if (nart && !map.has(nart)) map.set(nart, nom);
        if (map.size >= NB_NARTS_FOURN_MAX) return map;
      }
    }
    return map.size ? map : null;
  } catch {
    return null;
  }
};

export const getSuggestions = asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) {
    res.json({ suggestions: [] });
    return;
  }
  const session = await chargerSession(req, res);
  const nartsFournisseur = await nartsParFournisseur(req.entreprise, q);
  res.json(await suggererArticles({ session, q, nartsFournisseur }));
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/plan
// Plan SCHÉMATIQUE de l'inventaire : emplacements → allées → zones, dans
// l'ordre de parcours, avec le nombre de lignes bipées par zone.
export const getPlan = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res);
  res.json(await construirePlan(session));
});

// PATCH /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/nom
// Renommer un inventaire (ex. « QC 2026 ») : le NOM d'affichage seulement —
// le slug du dossier (partage + FTP) ne bouge JAMAIS, c'est la clé de
// relecture des .dat et des fiches des inventaires passés.
export const renommerInventaire = asyncHandler(async (req, res) => {
  const nom = String(req.body?.nom || "").trim();
  if (!nom) {
    res.status(400);
    throw new Error("Le nom ne peut pas être vide.");
  }
  if (nom.length > 80) {
    res.status(400);
    throw new Error("Le nom est limité à 80 caractères.");
  }
  await chargerSession(req, res);
  await InventaireZoneSession.updateOne(
    { _id: req.params.sessionId, entreprise: req.params.entrepriseId },
    { $set: { nom } },
  );
  res.json({ message: "Inventaire renommé.", nom });
});
