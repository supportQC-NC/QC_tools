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
  contenuRayon,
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
// La recherche porte AUSSI les EAN de zone + neutralisee : la saisie peut être
// le QR d'une étiquette de rayon (recherche inverse, resoudreZoneAllee).
const SELECT_ZONES_LIBELLES =
  "nom statut zones.code zones.type zones.libelle zones.neutralisee " +
  "zones.eanPrincipal zones.eanPapillonnage zones.eanBipage zones.eanControle";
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

  // ── RECHERCHE INVERSE (15/12/2026) : la saisie ne correspond à aucun
  // article — c'est peut-être le QR d'une ÉTIQUETTE DE RAYON. On renvoie
  // alors le contenu compté de la zone, dans l'ordre de bipage. Jamais tenté
  // quand un article répond : les codes articles et les codes de zone ne se
  // recouvrent pas, inutile de payer la résolution.
  let rayons = [];
  if (!resultat.occurrences.length && !fiche) {
    rayons = await contenuRayon({ session, saisie: code });
  }

  // Vignettes photo des VOISINS de séquence et des lignes de rayon
  // (15/12/2026) : le drapeau FOTO vient du cache articles — BEST-EFFORT,
  // sans lui les listes vivent sans vignette. Le cache est déjà chaud ici :
  // ficheArticle vient de le solliciter.
  try {
    const cache = await articleCacheService.getArticles(req.entreprise);
    const aFoto = (nart) => {
      if (!nart) return false;
      const idx = articleCacheService.lookupNart(cache, nart);
      if (idx === undefined) return false;
      const record = cache.records[idx];
      return String(record?.FOTO || "").trim().toUpperCase() === "F";
    };
    for (const o of resultat.occurrences) {
      for (const v of o.voisins) v.foto = aFoto(v.nart);
    }
    for (const r of rayons) {
      for (const l of r.lignes) l.foto = aFoto(l.nart);
    }
  } catch {
    /* DBF inaccessible : pas de vignettes, rien d'autre ne change */
  }

  // ── Compteur d'usage (15/12/2026) : une ligne par recherche, en
  // fire-and-forget — jamais bloquant pour la réponse du comptoir. Les codes
  // INTROUVABLES comptent aussi : ce sont les candidats à une meilleure
  // signalétique. `req.estKiosque` est posé par le routeur kiosque.
  // ⚠️ Un bip d'ÉTIQUETTE DE RAYON n'est PAS compté : ce n'est pas une
  // recherche d'article, et il polluerait le « top introuvables ».
  const premier = resultat.occurrences?.[0] || null;
  if (!rayons.length) {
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
  }

  res.json({
    session: { _id: session._id, nom: session.nom, statut: session.statut },
    code,
    fiche,
    // Recherche inverse : contenu du ou des rayons résolus depuis la saisie
    // (vide quand la saisie est un article — le cas de loin le plus courant).
    rayons,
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
      .map(({ r, s }) => ({
        nart: String(r.NART || "").trim(),
        gencod: String(r.GENCOD || "").trim(),
        designation: String(r.DESIGN || "").trim(),
        stock: articleCacheService.calculateStockTotal(r),
        // Interne (retiré avant la réponse) : la désignation contient les
        // MOTS ENTIERS saisis — sert à juger la pertinence de la passe.
        motsEntiers: s < 2,
      }));
  } catch {
    return null;
  }
};

// ── TOLÉRANCE AUX FAUTES DE FRAPPE (15/12/2026) ──
// Quand la recherche stricte ne donne RIEN, on tente de corriger chaque mot
// vers le vocabulaire réel du catalogue (les tokens de l'index textuel de
// articleService) : « electrik » → « electrique ». Distance de Levenshtein
// bornée (1 pour les mots courts, 2 au-delà), candidats réduits aux tokens de
// même initiale et de longueur voisine — quelques millisecondes sur ~50 000
// tokens. BEST-EFFORT : cache froid ou aucun mot corrigeable → null.
const distanceLevenshtein = (a, b, max) => {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let mini = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        prev[j] + 1,
        cur[j - 1] + 1,
        prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (cur[j] < mini) mini = cur[j];
    }
    if (mini > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
};

const corrigerSaisie = async (entreprise, q) => {
  try {
    if (!/[a-zà-ÿ]/i.test(q)) return null; // un code n'a pas d'orthographe
    const cache = await articleCacheService.getArticles(entreprise);
    const mots = articleCacheService.tokenize(q);
    if (!mots.length) return null;

    // Un mot « connu » = un token exact, ou le DÉBUT d'un vrai mot du
    // catalogue (saisie en cours de frappe : « marte » pour « marteau »).
    // ⚠️ Volontairement PLUS STRICT que la recherche (qui accepte aussi
    // qu'un token soit un préfixe du mot saisi) : c'est précisément cette
    // règle-là qui accroche du bruit (« vizserie » réputé connu via un token
    // « vi ») et qui empêchait toute correction.
    const connu = (m) => {
      if (cache.searchIndex.has(m)) return true;
      for (const token of cache.searchIndex.keys()) {
        if (token.startsWith(m)) return true;
      }
      return false;
    };

    let unCorrige = false;
    const corriges = [];
    for (const mot of mots) {
      if (mot.length < 3 || connu(mot)) {
        corriges.push(mot);
        continue;
      }
      const max = mot.length <= 4 ? 1 : 2;
      let meilleur = null;
      let meilleureDist = max + 1;
      let meilleurePop = 0;
      for (const [token, indices] of cache.searchIndex) {
        if (token[0] !== mot[0]) continue;
        if (Math.abs(token.length - mot.length) > max) continue;
        const d = distanceLevenshtein(mot, token, max);
        if (
          d < meilleureDist ||
          (d === meilleureDist && indices.size > meilleurePop)
        ) {
          meilleur = token;
          meilleureDist = d;
          meilleurePop = indices.size;
        }
      }
      if (!meilleur || meilleureDist > max) return null; // mot irrécupérable
      corriges.push(meilleur);
      unCorrige = true;
    }
    return unCorrige ? corriges.join(" ") : null;
  } catch {
    return null;
  }
};

// Suggestions bipées + catalogue pour UNE saisie donnée (la stricte, puis la
// corrigée au besoin) : fusion sans doublon de NART, bipés d'abord — ils
// portent les zones. `pertinent` juge la passe : au moins un article BIPÉ, ou
// un article du catalogue dont la désignation contient les MOTS ENTIERS
// saisis — les simples accrochages de préfixe (« vizserie » qui matche un
// token « vi ») ne comptent pas, c'est eux qui masquaient la correction.
const assemblerSuggestions = async ({ session, entreprise, q }) => {
  const [nartsFournisseur, catalogue] = await Promise.all([
    avecBudget(nartsParFournisseur(entreprise, q), BUDGET_FOURNISSEUR_MS),
    avecBudget(suggestionsCatalogue(entreprise, q), BUDGET_FOURNISSEUR_MS),
  ]);
  const reponse = await suggererArticles({ session, q, nartsFournisseur });
  let pertinent = (reponse.suggestions || []).length > 0;
  if (catalogue?.length) {
    const dejaProposes = new Set(
      (reponse.suggestions || []).map((s) => String(s.nart).toUpperCase()),
    );
    for (const { motsEntiers, ...c } of catalogue) {
      if (motsEntiers) pertinent = true;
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
  return { reponse, pertinent };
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
  let { reponse, pertinent } = await assemblerSuggestions({
    session,
    entreprise: req.entreprise,
    q,
  });

  // Résultats FAIBLES (rien, ou que des accrochages de préfixe) ? On retente
  // avec la saisie CORRIGÉE — la réponse porte alors `corrige`, que l'écran
  // affiche (« Résultats pour "…" »). La passe stricte reste affichée telle
  // quelle si la correction ne fait pas mieux.
  if (!pertinent) {
    const corrige = await avecBudget(
      corrigerSaisie(req.entreprise, q),
      BUDGET_FOURNISSEUR_MS,
    );
    if (corrige && corrige !== q.toLowerCase()) {
      const seconde = await assemblerSuggestions({
        session,
        entreprise: req.entreprise,
        q: corrige,
      });
      if (seconde.pertinent) {
        seconde.reponse.corrige = corrige;
        reponse = seconde.reponse;
      }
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
