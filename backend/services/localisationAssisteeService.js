// backend/services/localisationAssisteeService.js
//
// Aides DBF de la LOCALISATION INVENTAIRE — extraites de
// localisationInventaireController le 15/12/2026 (qui les importe : aucun
// comportement ne change). Extraction motivée par le poste Localisation HORS
// LIGNE : tout ici ne dépend QUE des caches DBF (articles, fournisseurs,
// dictionnaire des rayons) — jamais de Mongo — et peut donc être embarqué
// dans l'application de poste. Ne rien ajouter ici qui importe un modèle
// mongoose ou un service à état Mongo.

import articleCacheService from "./articleService.js";
// Même résolution que partout (zéros de tête, renvois GENDOUBL suivis vers la
// fiche active) — module pur, jamais recopié.
import { resoudreArticleActif } from "./resolutionArticleService.js";
import { buildIndexRayons, lookupRayon } from "./dictionnaireRayonsService.js";
import fournissCacheService from "./fournissCacheService.js";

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
export const ficheArticle = async (entreprise, code) => {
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

// ── Recherche PAR FOURNISSEUR (09/12/2026) ──
// « Tous les articles de LEGRAND bipés dans l'inventaire » : la saisie est
// comparée au NOM des fournisseurs (partiel, ≥ 3 caractères) ou à leur CODE
// (chiffres courts, ≤ 3 — au-delà c'est un NART/gencod, pas un code FOURN).
// Renvoie Map<NART, nom du fournisseur> des articles de ces fournisseurs,
// que le service ajoute à son $or. BEST-EFFORT : null si le DBF est
// inaccessible, les suggestions classiques vivent sans.
const NB_FOURNISSEURS_MAX = 6;
const NB_NARTS_FOURN_MAX = 3000;
export const nartsParFournisseur = async (entreprise, q) => {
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

// Budget de temps des résolutions DBF (perf, 15/12/2026) : elles sont
// BEST-EFFORT par contrat (null = suggestions classiques), mais un cache DBF
// froid pouvait suspendre la frappe de TOUS les postes pendant son
// chargement. Au-delà du budget on répond sans — le chargement continue en
// arrière-plan et la frappe suivante en profite.
export const BUDGET_FOURNISSEUR_MS = 1200;
export const avecBudget = (promesse, ms) =>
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
export const NB_SUGGESTIONS_CATALOGUE = 6;
export const suggestionsCatalogue = async (entreprise, q) => {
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
// Quand la recherche stricte ne donne RIEN de pertinent, on tente de corriger
// chaque mot vers le vocabulaire réel du catalogue (les tokens de l'index
// textuel de articleService) : « electrik » → « electrique ». Distance de
// Levenshtein bornée (1 pour les mots courts, 2 au-delà), candidats réduits
// aux tokens de même initiale et de longueur voisine — quelques millisecondes
// sur ~50 000 tokens. BEST-EFFORT : cache froid ou mot incorrigible → null.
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

export const corrigerSaisie = async (entreprise, q) => {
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

// Testeur « cet article a-t-il une photo ? » (vignettes des voisins et du
// contenu de rayon) : résout chaque NART dans le cache articles. À appeler
// derrière un try/catch appelant — le cache peut être indisponible.
export const construireTesteurFoto = async (entreprise) => {
  const cache = await articleCacheService.getArticles(entreprise);
  return (nart) => {
    if (!nart) return false;
    const idx = articleCacheService.lookupNart(cache, nart);
    if (idx === undefined) return false;
    const record = cache.records[idx];
    return String(record?.FOTO || "").trim().toUpperCase() === "F";
  };
};
