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
import LocalisationRecherche from "../models/LocalisationRechercheModel.js";

// Charge une session en vérifiant qu'elle appartient bien à la société de la
// route — sans ce contrôle, un id de session d'une AUTRE société passerait.
// `select` (perf, 15/12/2026) : le document complet porte les 600+ zones du
// snapshot (centaines de Ko) et il était rechargé À CHAQUE frappe des
// suggestions — chaque appelant ne demande plus que ce qu'il lit.
const chargerSession = async (req, res, select) => {
  const session = await InventaireZoneSession.findOne(
    {
      _id: req.params.sessionId,
      entreprise: req.params.entrepriseId,
    },
    select,
  ).lean();
  if (!session) {
    res.status(404);
    throw new Error("Inventaire introuvable pour cette société.");
  }
  return session;
};

// Projections par usage. ⚠️ Chaque `zones.*` lu par le service doit figurer
// ici : un champ absent sortirait silencieusement vide (libellé, phase…).
const SELECT_ZONES_LIBELLES = "nom statut zones.code zones.type zones.libelle";
const SELECT_PLAN =
  "zones.code zones.type zones.libelle zones.neutralisee zones.bipage.fait zones.controle.fait";
const SELECT_EMPLACEMENTS = "zones.type zones.neutralisee";

// GET /api/localisation-inventaire/:entrepriseId/inventaires
export const getInventaires = asyncHandler(async (req, res) => {
  res.json(await listerInventaires(req.params.entrepriseId));
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/emplacements
export const getEmplacements = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res, SELECT_EMPLACEMENTS);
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
      // L'article a une photo (convention ERP : FOTO === "F") — l'écran
      // n'interroge /api/photos que si c'est le cas, pour éviter les 404.
      foto: String(record.FOTO || "").trim().toUpperCase() === "F",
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
  const session = await chargerSession(req, res, SELECT_ZONES_LIBELLES);
  const [resultat, fiche] = await Promise.all([
    rechercherArticle({
      session,
      code,
      emplacement: String(req.query.emplacement || "").trim(),
    }),
    ficheArticle(req.entreprise, code),
  ]);

  // ── Compteur d'usage (15/12/2026) : une ligne par recherche, en
  // fire-and-forget — jamais bloquant pour la réponse du comptoir. Les codes
  // INTROUVABLES comptent aussi : ce sont les candidats à une meilleure
  // signalétique. `req.estKiosque` est posé par le routeur kiosque.
  const premier = resultat.occurrences?.[0] || null;
  LocalisationRecherche.create({
    entreprise: req.entreprise._id,
    session: session._id,
    code,
    nart: premier?.nart || fiche?.nart || "",
    designation: premier?.designation || fiche?.designation || "",
    trouve: !!resultat.occurrences?.length,
    ficheSeule: !resultat.occurrences?.length && !!fiche,
    nbZones: resultat.totalParZone?.length || 0,
    zones: (resultat.totalParZone || []).map((z) => z.zoneCode),
    source: req.estKiosque ? "kiosque" : "web",
  }).catch(() => {
    /* le compteur ne doit jamais faire échouer une recherche */
  });

  res.json({
    session: { _id: session._id, nom: session.nom, statut: session.statut },
    code,
    fiche,
    ...resultat,
  });
});

// GET /api/localisation-inventaire/:entrepriseId/stats?jours=30
// COMPTEUR D'USAGE (écran admin seulement — le kiosque ne l'expose pas) :
// volumes, articles les plus cherchés, zones les plus demandées et codes
// introuvables, sur une fenêtre glissante (30 jours par défaut, 365 max).
export const getStats = asyncHandler(async (req, res) => {
  const jours = Math.min(
    Math.max(parseInt(req.query.jours, 10) || 30, 1),
    365,
  );
  const depuis = new Date(Date.now() - jours * 24 * 60 * 60 * 1000);
  const filtre = {
    entreprise: req.entreprise._id,
    createdAt: { $gte: depuis },
  };

  const [volumes, topArticles, topZones, introuvables] = await Promise.all([
    LocalisationRecherche.aggregate([
      { $match: filtre },
      {
        $group: {
          _id: "$source",
          total: { $sum: 1 },
          trouves: { $sum: { $cond: ["$trouve", 1, 0] } },
          fichesSeules: { $sum: { $cond: ["$ficheSeule", 1, 0] } },
        },
      },
    ]),
    LocalisationRecherche.aggregate([
      { $match: { ...filtre, nart: { $ne: "" } } },
      {
        $group: {
          _id: "$nart",
          designation: { $max: "$designation" },
          nb: { $sum: 1 },
        },
      },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
    LocalisationRecherche.aggregate([
      { $match: filtre },
      { $unwind: "$zones" },
      { $group: { _id: "$zones", nb: { $sum: 1 } } },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
    // Codes qui n'ont rien donné (ni bipage ni fiche) : étiquette illisible,
    // code hors catalogue, douchette fatiguée… à regarder de près.
    LocalisationRecherche.aggregate([
      { $match: { ...filtre, trouve: false, ficheSeule: false } },
      { $group: { _id: "$code", nb: { $sum: 1 } } },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
  ]);

  const parSource = { web: null, kiosque: null };
  let total = 0;
  let trouves = 0;
  let fichesSeules = 0;
  for (const v of volumes) {
    parSource[v._id] = { total: v.total, trouves: v.trouves };
    total += v.total;
    trouves += v.trouves;
    fichesSeules += v.fichesSeules;
  }

  res.json({
    jours,
    depuis,
    total,
    trouves,
    fichesSeules,
    introuvablesNb: total - trouves - fichesSeules,
    parSource,
    topArticles: topArticles.map((a) => ({
      nart: a._id,
      designation: a.designation || "",
      nb: a.nb,
    })),
    topZones: topZones.map((z) => ({ zoneCode: z._id, nb: z.nb })),
    topIntrouvables: introuvables.map((c) => ({ code: c._id, nb: c.nb })),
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

// Budget de temps de la résolution fournisseur (perf, 15/12/2026) : elle est
// BEST-EFFORT par contrat (null = suggestions classiques), mais un cache DBF
// froid (fournisseurs ou articles) pouvait suspendre la frappe de TOUS les
// postes pendant son chargement. Au-delà du budget on répond sans elle — le
// chargement continue en arrière-plan et la frappe suivante en profite.
const BUDGET_FOURNISSEUR_MS = 1200;
const avecBudget = (promesse, ms) =>
  Promise.race([
    promesse,
    new Promise((resoudre) => setTimeout(() => resoudre(null), ms)),
  ]);

// ── Suggestions CATALOGUE (15/12/2026, demande client) ──
// Jusqu'ici la barre ne proposait que les articles BIPÉS : un article jamais
// bipé n'était trouvable que par son code exact. On interroge AUSSI le cache
// articles (index textuel inversé de articleService.search — celui de la
// recherche de stock) et on complète la liste avec les articles du catalogue
// absents des bipages, marqués `catalogue: true` : les choisir lance la
// localisation, qui répond alors par le gisement de la fiche ERP.
// BEST-EFFORT comme la recherche fournisseur : cache DBF froid ou partage
// injoignable → null, les suggestions bipées vivent sans.
const NB_SUGGESTIONS_CATALOGUE = 6;
const suggestionsCatalogue = async (entreprise, q) => {
  try {
    const { articles } = await articleCacheService.search(entreprise, q, {
      // Large : l'index matche par PRÉFIXE de token (« marteau » sort aussi
      // « MART LAIT ») et dans l'ordre du fichier — on repêche large puis on
      // classe ci-dessous, sinon les vrais « MARTEAU » restent derrière.
      limit: NB_SUGGESTIONS_CATALOGUE * 10,
    });
    // Priorité aux désignations qui contiennent les MOTS ENTIERS saisis,
    // puis celles qui ont du stock — à saisie égale, c'est l'article qu'on
    // a le plus de chances d'avoir en main.
    const mots = q
      .toUpperCase()
      .split(/\s+/)
      .filter((m) => m.length >= 2);
    const score = (r) => {
      const design = String(r.DESIGN || "").toUpperCase();
      const tousMots = mots.length && mots.every((m) => design.includes(m));
      const stock = articleCacheService.calculateStockTotal(r);
      return (tousMots ? 0 : 2) + (stock > 0 ? 0 : 1);
    };
    return (articles || [])
      // Fiches renvoyées exclues : proposer un code que l'ERP n'utilise
      // plus n'a pas de sens (même règle que les listes de bipage).
      .filter((r) => !String(r.GENDOUBL || "").trim())
      .map((r) => ({ r, s: score(r) }))
      .sort((a, b) => a.s - b.s)
      .slice(0, NB_SUGGESTIONS_CATALOGUE)
      .map(({ r }) => ({
        nart: String(r.NART || "").trim(),
        gencod: String(r.GENCOD || "").trim(),
        designation: String(r.DESIGN || "").trim(),
        stock: articleCacheService.calculateStockTotal(r),
      }));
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
  // Session réduite à son _id : seul champ lu par suggererArticles — le
  // document complet (600+ zones du snapshot) partait à CHAQUE frappe.
  const session = await chargerSession(req, res, "_id");
  const [nartsFournisseur, catalogue] = await Promise.all([
    avecBudget(nartsParFournisseur(req.entreprise, q), BUDGET_FOURNISSEUR_MS),
    avecBudget(suggestionsCatalogue(req.entreprise, q), BUDGET_FOURNISSEUR_MS),
  ]);
  const reponse = await suggererArticles({ session, q, nartsFournisseur });

  // Fusion : les articles BIPÉS d'abord (ils portent les zones), puis les
  // articles du catalogue que l'inventaire ne connaît pas — jamais de
  // doublon de NART entre les deux.
  if (catalogue?.length) {
    const dejaProposes = new Set(
      (reponse.suggestions || []).map((s) => String(s.nart).toUpperCase()),
    );
    for (const c of catalogue) {
      if (dejaProposes.has(String(c.nart).toUpperCase())) continue;
      reponse.suggestions.push({
        ...c,
        nbLignes: 0,
        totalQte: 0,
        nbZones: 0,
        zones: [],
        viaFournisseur: "",
        catalogue: true,
      });
    }
  }
  res.json(reponse);
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/plan
// Plan SCHÉMATIQUE de l'inventaire : emplacements → allées → zones, dans
// l'ordre de parcours, avec le nombre de lignes bipées par zone.
export const getPlan = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res, SELECT_PLAN);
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
  await chargerSession(req, res, "_id");
  await InventaireZoneSession.updateOne(
    { _id: req.params.sessionId, entreprise: req.params.entrepriseId },
    { $set: { nom } },
  );
  res.json({ message: "Inventaire renommé.", nom });
});
