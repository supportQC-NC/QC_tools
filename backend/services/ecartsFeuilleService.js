// backend/services/ecartsFeuilleService.js
//
// CŒUR DE CALCUL DE LA FEUILLE D'ÉCARTS (source bipages) — extrait de
// `exportEcartsBipage` (bipageController) le 16/12/2026, demande client :
// le TABLEAU DE BORD et le BILAN DE CLÔTURE affichaient des écarts qui ne
// correspondaient pas aux feuilles d'écarts générées (leur calcul par zone —
// `ecartsZonesService` — compare la quantité bipée DE CHAQUE ZONE au stock
// TOTAL de l'article : un article compté au magasin ET au dock voyait son
// stock soustrait deux fois, d'où des manquants fantômes massifs ; il ignore
// aussi la photo de stock figé, les corrections des lignes, les exclusions et
// la résolution canonique du NART).
//
// Ce service est désormais LA référence : le PDF/Excel de la feuille, le mode
// « Calcul des écarts », la synthèse du tableau de bord et les totaux de tête
// du bilan passent tous par `calculerEcartsFeuille` — un seul calcul, mêmes
// chiffres partout.
//
// Règles portées (inchangées — voir l'historique dans bipageController) :
//   - cumul PAR ARTICLE toutes zones confondues, clé = NART RÉSOLU
//     (lookupNart : l'ERP mélange « 12345 » et « 012345 ») ;
//   - stock de référence = PHOTO FIGÉE quand elle est active, sinon le stock
//     live du cache articles ;
//   - périmètres comptes / stock complet (négatifs inclus) / non bipés, ou la
//     liste de NART saisie ;
//   - seuil 0 = l'écart de QUANTITÉ décide (un article sans PREV a toujours
//     diffval = 0) ; au-dessus, la valeur ;
//   - exclusions mémorisées de l'inventaire, corrections affichées sous le
//     seuil (sauf filtre de sens actif), repères D / XX / C / AJ.

import LigneBipage from "../models/LigneBipageModel.js";
import InventaireStockSnapshot from "../models/InventaireStockSnapshotModel.js";
import articleCacheService from "./articleService.js";
import fournissCacheService from "./fournissCacheService.js";
import { buildIndexRayons, lookupRayon } from "./dictionnaireRayonsService.js";

/**
 * Charge la PHOTO de stock d'une session (stock figé) sous forme de Map
 * NART (majuscules) -> stock photographié. Renvoie null si le stock n'est
 * pas figé. Un NART absent de la Map vaut stock 0 (seuls les stocks ≠ 0
 * sont photographiés).
 */
export const chargerStockFige = async (session) => {
  if (!session?.stockFige?.actif) return null;
  const blocs = await InventaireStockSnapshot.find({ session: session._id })
    .sort({ ordre: 1 })
    .lean();
  const map = new Map();
  for (const bloc of blocs) {
    for (let i = 0; i < bloc.narts.length; i++) {
      map.set(bloc.narts[i], bloc.stocks[i]);
    }
  }
  return map;
};

/**
 * Calcule les lignes de la feuille d'écarts d'une session — exactement le
 * calcul du document généré (PDF / Excel / mode « Calcul des écarts »).
 *
 * @param {Object}  entreprise  Document Entreprise.
 * @param {Object}  session     Session d'inventaire (porte stockFige et
 *                              ecartsExclusions) — pas forcément active : le
 *                              bilan de clôture passe la session qu'il archive.
 * @param {Object}  options
 * @param {Object}  [options.filtreLignes]   Filtre Mongo des LigneBipage
 *                  (celui de `buildFilter` côté écran) — défaut : toute la
 *                  session.
 * @param {string}  [options.perimetre]      comptes (défaut) | stock | nonbipes.
 * @param {number}  [options.seuil]          Seuil |écart| en XPF (défaut 0).
 * @param {Array}   [options.narts]          Mode « Liste de NART » : la liste
 *                  saisie (remplace le périmètre). null = pas de liste.
 * @param {string}  [options.groupeFiltre]   Filtre article.GROUPE (majuscules).
 * @param {string}  [options.gisementFiltre] Filtre GISM1/GISM2 (majuscules).
 * @param {string}  [options.anomalie]       "" | manquant | excedent |
 *                  multizone | inconnu.
 * @returns {Promise<{rows, rowsFiltres, fige, exclusionsActives}>}
 *          `rowsFiltres` = les lignes du document (avec diff, diffval, att,
 *          fourn, fournNom, zonesBipees [libellés résolus] et detail).
 */
export const calculerEcartsFeuille = async (entreprise, session, options = {}) => {
  const {
    filtreLignes = { session: session._id },
    perimetre = "comptes",
    seuil = 0,
    narts = null,
    groupeFiltre = "",
    gisementFiltre = "",
    anomalie = "",
  } = options;
  const toutLeStock = perimetre === "stock";
  const nonBipes = perimetre === "nonbipes";
  // « BIPÉS SEULS » (17/12/2026, demande client) : l'inverse exact de
  // « non bipés ». N'a de sens qu'en LISTE DE NART — hors liste, l'univers
  // « comptés » ne contient déjà que des articles bipés, les deux périmètres
  // y sont donc équivalents (et l'écran ne propose pas l'option).
  const bipesSeuls = perimetre === "bipes";
  const parListeNart = Array.isArray(narts);
  const nartsSaisis = parListeNart ? narts : [];

  // Comptage : mêmes filtres que la liste de l'écran (zone, emplacement,
  // recherche), pour que le document reflète ce que l'utilisateur regarde.
  const lignes = await LigneBipage.find(filtreLignes)
    .select(
      "nart eanArticle qteScan designation zoneCode zoneType ordre datFileName estAjout modifie modifieAt modifieParNom correctionPurgee source",
    )
    .lean();

  // Nombre de lignes de CHAQUE fiche de contrôle (datFileName) sur TOUTE la
  // session : sert au repère « ligne 12/125 » affiché à côté du gisement —
  // le contrôleur retrouve ainsi l'article sur la fiche papier sans la
  // parcourir. Compté hors filtres d'écran, le total est celui de la fiche.
  const taillesFiches = new Map();
  // Les lignes d'IMPORT (proforma/Excel) vivent sur LA fiche GROUPÉE de leur
  // zone (une par zone, numérotation continue depuis le 09/12/2026) : leur
  // « /Y » est le total d'import de la ZONE, pas celui de leur document.
  const taillesImportsZone = new Map();
  const estLigneImport = (l) =>
    l.source === "proforma" ||
    l.source === "excel" ||
    /^(?:deduction |excel |proforma )/.test(String(l.datFileName || ""));
  try {
    const comptes = await LigneBipage.aggregate([
      { $match: { session: session._id } },
      { $group: { _id: "$datFileName", n: { $sum: 1 } } },
    ]);
    for (const c of comptes) taillesFiches.set(String(c._id || ""), c.n);
    const comptesImports = await LigneBipage.aggregate([
      {
        $match: {
          session: session._id,
          $or: [
            { source: { $in: ["proforma", "excel"] } },
            {
              source: { $in: [null, ""] },
              datFileName: { $regex: /^(?:deduction |excel |proforma )/ },
            },
          ],
        },
      },
      { $group: { _id: { z: "$zoneCode", t: "$zoneType" }, n: { $sum: 1 } } },
    ]);
    for (const c of comptesImports)
      // ⚠️ MÊME format de clé que `cleZone` de la boucle (SIMPLE pipe).
      taillesImportsZone.set(
        `${String(c._id.z || "")}|${String(c._id.t || "").trim()}`,
        c.n,
      );
  } catch {
    /* repère absent, la feuille reste utilisable */
  }

  // ⚠️ Le cache articles doit être chargé AVANT le cumul : la clé d'agrégation
  // est le NART RÉSOLU (lookupNart), pas le NART brut de la ligne. Sans ça,
  // « 12345 » et « 012345 » (l'ERP mélange les deux écritures du même C(6),
  // cf. gencod-zeros-de-tete) formaient DEUX articles distincts sur la feuille,
  // et `univers.get(cle)` retombait sur `undefined` dès qu'une écriture non
  // canonique rencontrait sa fiche catalogue (clé réécrite en NART canonique).
  await articleCacheService.preload(entreprise).catch(() => {});
  const acache = await articleCacheService.getArticles(entreprise);

  // NART canonique : la forme exacte du catalogue quand l'article y est
  // (lookupNart tolère les zéros de tête), sinon le code brut majusculé —
  // ainsi un code bipé inconnu du catalogue reste raccroché à lui-même.
  const canonNart = (code) => {
    const brut = String(code || "").trim().toUpperCase();
    if (!brut) return "";
    const idx = articleCacheService.lookupNart(acache, brut);
    return idx !== undefined
      ? String(acache.records[idx].NART || "").trim().toUpperCase()
      : brut;
  };

  // Cumul par article. Clé = NART RÉSOLU, repli sur le code scanné : deux zones
  // (ou deux écritures « 12345 » / « 012345 ») qui comptent le même article
  // doivent s'additionner, pas se doubler.
  // ⚠️ PLUS AUCUNE FUSION dans le détail (demande client 12/12/2026, aligné
  // sur la fiche de contrôle) : `lignesBipees` garde UNE entrée PAR LigneBipage
  // — un article bipé deux fois dans le MÊME rayon sort en deux sous-lignes,
  // chacune avec sa quantité et son repère « ligne X/Y ». Seul le TOTAL de
  // l'article (`qte`) reste cumulé : l'écart se juge contre le stock.
  const compte = new Map();
  for (const l of lignes) {
    const brut = String(l.nart || l.eanArticle || "").trim().toUpperCase();
    if (!brut) continue;
    const cle = canonNart(brut);
    const cur = compte.get(cle) || {
      qte: 0,
      design: "",
      code: String(l.nart || l.eanArticle || "").trim(),
      zones: new Set(),
      lignesBipees: [],
    };
    cur.qte += Number(l.qteScan) || 0;
    if (!cur.design && l.designation) cur.design = l.designation;
    const typeZone = String(l.zoneType || "").trim();
    const cleZone = `${l.zoneCode}|${typeZone}`;
    cur.zones.add(cleZone);
    const ordreLigne = Number(l.ordre) || 0;
    cur.lignesBipees.push({
      // `ligneId` permet de corriger CETTE ligne précisément depuis l'écran
      // (le couple zone+article ne suffit plus : il peut porter N lignes).
      ligneId: String(l._id),
      code: String(l.zoneCode || "").trim(),
      type: typeZone,
      qte: Number(l.qteScan) || 0,
      // Repère « ligne X/Y » de la fiche de contrôle de CETTE ligne.
      ...(ordreLigne > 0 && {
        ligne: ordreLigne,
        lignesFiche: estLigneImport(l)
          ? taillesImportsZone.get(cleZone) || 0
          : taillesFiches.get(String(l.datFileName || "")) || 0,
      }),
      // Bipage d'AJOUT (zone complétée au collecteur) : mention « ajout ».
      ...(l.estAjout && { ajout: true }),
      // Ligne corrigée (non purgée) : mention « corrigée » + surlignage.
      ...(l.modifie && !l.correctionPurgee && { corrige: true }),
    });
    // Ligne CORRIGÉE (et pas encore purgée) : l'article restera affiché sur la
    // feuille même sous le seuil (demande client 17/11/2026). On retient la
    // correction la plus récente pour l'infobulle « corrigée par X ».
    if (l.estAjout) cur.ajout = true;
    if (l.modifie && !l.correctionPurgee) {
      cur.corrige = true;
      const at = l.modifieAt ? new Date(l.modifieAt) : null;
      if (!cur.corrigeAt || (at && at > cur.corrigeAt)) {
        cur.corrigeAt = at || cur.corrigeAt || null;
        if (l.modifieParNom) cur.corrigeParNom = l.modifieParNom;
      }
    }
    compte.set(cle, cur);
  }

  // STOCK FIGÉ : quand une photo existe, le stock théorique vient d'elle et
  // non du DBF réel (qui bouge pendant l'inventaire). Les métadonnées article
  // (désignation, fournisseur, prix de revient) restent lues en direct.
  const fige = await chargerStockFige(session);

  // EXCLUSIONS mémorisées (12/12/2026, demande client) : la liste de NART
  // enregistrée sur l'inventaire, quand son interrupteur est actif, retire ces
  // articles de la feuille QUELS QUE SOIENT les autres filtres — même corrigés
  // (l'exclusion prime sur l'affichage forcé), même en « Liste de NART ».
  // Résolution par lookupNart comme la liste de NART : saisie brute ET forme
  // canonique retenues (l'ERP mélange « 12345 » et « 012345 »).
  const exclusionsActives =
    !!session.ecartsExclusions?.actif &&
    Array.isArray(session.ecartsExclusions?.narts) &&
    session.ecartsExclusions.narts.length > 0;
  let exclus = null;
  if (exclusionsActives) {
    exclus = new Set();
    for (const code of session.ecartsExclusions.narts) {
      const brut = String(code || "").trim().toUpperCase();
      if (!brut) continue;
      exclus.add(brut);
      const idx = articleCacheService.lookupNart(acache, brut);
      if (idx !== undefined)
        exclus.add(
          String(acache.records[idx].NART || "").trim().toUpperCase(),
        );
    }
  }

  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const univers = new Map();
  const ajouterArticle = (rec) => {
    const nart = String(rec.NART || "").trim();
    if (!nart) return;
    const fourn =
      rec.FOURNISS !== undefined && rec.FOURNISS !== null
        ? String(rec.FOURNISS).trim()
        : String(rec.FOURN || "").trim();
    univers.set(nart.toUpperCase(), {
      // `cle` = la clé d'agrégation (NART résolu, repli code scanné) : c'est
      // elle que l'écran renvoie pour corriger une quantité par gisement.
      cle: nart.toUpperCase(),
      nart,
      design: String(rec.DESIGN || "").trim(),
      refer: String(rec.REFER || "").trim(),
      gencod: String(rec.GENCOD || "").trim(),
      fourn,
      stock: fige
        ? fige.get(nart.toUpperCase()) ?? 0
        : articleCacheService.calculateStockTotal(rec),
      // Stock figé actif : le document porte AUSSI le stock LIVE (celui qui
      // continue de bouger avec les ventes), en colonne INDICATIVE — la
      // référence du calcul d'écart reste la photo (demande client
      // 16/11/2026). Sans photo, pas de colonne (stockLive absent).
      ...(fige && {
        stockLive: articleCacheService.calculateStockTotal(rec),
      }),
      prev: num(rec.PREV),
      qte: 0,
      nonTrouve: false,
    });
  };

  // Liste de NART : le périmètre est LA LISTE SAISIE. Chaque code entre dans
  // l'univers même sans bipage (résolu par lookupNart) ; `clesListe` retient
  // la saisie brute ET le NART canonique pour raccrocher les comptages — y
  // compris un code inconnu du catalogue mais bipé tel quel.
  let clesListe = null;
  if (parListeNart) {
    clesListe = new Set();
    for (const code of nartsSaisis) {
      clesListe.add(code);
      const idx = articleCacheService.lookupNart(acache, code);
      if (idx !== undefined) {
        ajouterArticle(acache.records[idx]);
        clesListe.add(
          String(acache.records[idx].NART || "").trim().toUpperCase(),
        );
      }
    }
  }

  // L'univers « stock » ne se construit QUE hors liste de NART : en mode
  // liste, l'univers est la liste saisie (bloc ci-dessus) et le périmètre ne
  // fait que la filtrer. C'est ce qui rend « stock complet » équivalent à
  // « toute la liste » dans ce mode — l'écran n'y propose donc pas l'option.
  if ((toutLeStock || nonBipes) && !parListeNart) {
    if (fige) {
      // Périmètre « stock » figé = les articles qui avaient du stock AU MOMENT
      // de la photo (pas la liste réelle du cache : un article vendu depuis en
      // sortirait, un arrivage y entrerait — exactement ce qu'on fige).
      for (const nartFige of fige.keys()) {
        const idx = articleCacheService.lookupNart(acache, nartFige);
        if (idx !== undefined) ajouterArticle(acache.records[idx]);
        else
          univers.set(nartFige, {
            cle: nartFige,
            nart: nartFige,
            design: "(article disparu du fichier)",
            refer: "",
            gencod: "",
            fourn: "",
            stock: fige.get(nartFige) ?? 0,
            stockLive: 0,
            prev: 0,
            qte: 0,
            nonTrouve: true,
          });
      }
    } else {
      for (const idx of acache.articlesEnStock)
        ajouterArticle(acache.records[idx]);
      // ⚠️ `articlesEnStock` = stock total STRICTEMENT > 0 : les articles à
      // stock NÉGATIF (ERP survendu, ex. −3) en sont absents et ne sortaient
      // donc JAMAIS sur la feuille, même « stock complet » — alors que c'est un
      // écart bien réel à contrôler (12/12/2026). On balaie le catalogue pour
      // les rattraper (une passe, ~100 k fiches, périmètre déjà lourd).
      for (let idx = 0; idx < acache.records.length; idx++) {
        const rec = acache.records[idx];
        const nartCle = String(rec.NART || "").trim().toUpperCase();
        if (!nartCle || univers.has(nartCle)) continue;
        if (articleCacheService.calculateStockTotal(rec) < 0)
          ajouterArticle(rec);
      }
    }
  }

  for (const [cle, info] of compte) {
    // Périmètre « non bipés » : un article COMPTÉ sort de l'univers — ne
    // restent que les articles à stock jamais bipés. Les comptages ne sont
    // pas fusionnés (qté 0 partout, pas de repères D/C/AJ : rien n'a été
    // compté sur ce qui reste).
    // ⚠️ Ce retrait s'applique AUSSI en « Liste de NART » — et c'est voulu
    // (17/12/2026, demande client) : l'univers est alors la liste saisie, et
    // « non bipés » ne garde que les NART de cette liste que personne n'a
    // comptés. D'où la place de ce test AVANT le filtre `clesListe`.
    if (nonBipes) {
      univers.delete(cle);
      continue;
    }
    // Liste de NART : un article bipé hors liste n'entre pas sur la feuille.
    if (clesListe && !clesListe.has(cle)) continue;
    if (!univers.has(cle)) {
      // ⚠️ lookupNart, pas indexByNart : l'ERP mélange « 12345 » et « 012345 ».
      const idx = articleCacheService.lookupNart(acache, cle);
      if (idx !== undefined) ajouterArticle(acache.records[idx]);
      else
        univers.set(cle, {
          cle,
          nart: info.code,
          design: info.design,
          refer: "",
          gencod: "",
          fourn: "",
          stock: 0,
          ...(fige && { stockLive: 0 }),
          prev: 0,
          qte: 0,
          nonTrouve: true,
        });
    }
    const cible = univers.get(cle);
    cible.qte += info.qte;
    // « D » = article compté en PLUSIEURS LIGNES (demande client 12/12/2026,
    // même règle que la fiche de contrôle) : plusieurs zones OU plusieurs
    // séquences de bipage dans le même rayon — chaque ligne sort séparément,
    // le repère signale qu'il faut juger le TOTAL.
    cible.doublon = info.lignesBipees.length > 1;
    // Correction non purgée sur au moins une ligne : l'article reste AFFICHÉ
    // même sous le seuil — SAUF quand un filtre d'écarts (positifs/négatifs)
    // est actif, qui s'applique strictement (voir plus bas, 01/12/2026).
    if (info.corrige) {
      cible.corrige = true;
      cible.corrigeParNom = info.corrigeParNom || "";
      cible.corrigeAt = info.corrigeAt || null;
    }
    // Au moins une ligne de l'article vient d'un bipage d'AJOUT : repère AJ.
    if (info.ajout) cible.ajout = true;
    // Détail par LIGNE bipée, TOUJOURS renvoyé (même une seule) : le contrôleur
    // doit savoir où aller vérifier. Tri : gisement, emplacement, puis position
    // sur la fiche — deux lignes du même rayon restent côte à côte.
    cible.zonesBipees = [...info.lignesBipees].sort(
      (a, b) =>
        a.code.localeCompare(b.code, "fr", { numeric: true }) ||
        a.type.localeCompare(b.type, "fr") ||
        (a.ligne || 0) - (b.ligne || 0),
    );
  }

  // « BIPÉS SEULS » : l'inverse du retrait fait par « non bipés » ci-dessus —
  // on ne garde de l'univers que les articles qui portent AU MOINS UNE ligne
  // de bipage. Le test est `compte.has`, pas une quantité non nulle : un
  // article compté à 0 a bien été bipé (l'agent a validé zéro), et le faire
  // disparaître ici reviendrait à le ranger parmi les non bipés.
  if (bipesSeuls) {
    for (const cle of [...univers.keys()])
      if (!compte.has(cle)) univers.delete(cle);
  }

  const rows = [];
  for (const row of univers.values()) {
    // Article de la liste d'exclusion : JAMAIS sur la feuille (12/12/2026),
    // même corrigé, même au-dessus du seuil, même saisi en « Liste de NART ».
    if (exclus && exclus.has(row.cle)) continue;
    // Filtres par FICHE ARTICLE (groupe / gisement Stock XL) : voir plus haut.
    if (groupeFiltre || gisementFiltre) {
      const idx = articleCacheService.lookupNart(acache, row.nart);
      const rec = idx !== undefined ? acache.records[idx] : null;
      if (groupeFiltre) {
        const g = rec ? String(rec.GROUPE || "").trim().toUpperCase() : "";
        if (g !== groupeFiltre) continue;
      }
      if (gisementFiltre) {
        const g1 = rec ? String(rec.GISM1 || "").trim().toUpperCase() : "";
        const g2 = rec ? String(rec.GISM2 || "").trim().toUpperCase() : "";
        if (g1 !== gisementFiltre && g2 !== gisementFiltre) continue;
      }
    }
    // Écart arrondi à 3 décimales (articles au mètre) : sans l'arrondi, une
    // addition flottante (5,1 − 5,1 = 2e-16) faisait sortir des écarts
    // fantômes à seuil 0.
    const diff = Math.round((row.qte - row.stock) * 1000) / 1000;
    const diffval = Math.round(diff * row.prev);
    // Seuil = filtre sur la VALEUR de l'écart (XPF). ⚠️ Un article sans prix de
    // revient (PREV = 0) a toujours diffval = 0 : à seuil 0 (« tout »), on ne
    // doit pas l'écarter alors qu'il a un vrai écart de QUANTITÉ — sinon des
    // centaines d'articles bipés disparaissent de la feuille tout en figurant
    // au Détail des bipages (constaté client, 12/12/2026). À seuil 0 c'est donc
    // l'écart de quantité qui décide ; au-dessus, la valeur comme avant.
    // ⚠️ « LISTE DE NART » À SEUIL 0 : AUCUN retrait (17/12/2026, demande
    // client). L'utilisateur a DÉSIGNÉ ses références une par une ; un écart
    // nul n'est pas une raison de les faire disparaître — c'est au contraire
    // l'information qu'il vient chercher (« ces 25 articles, où en est-on ? »).
    // Constaté sur sa liste : 22 NART sur 25 étaient comptés PILE à leur
    // stock, la feuille n'en sortait que 3 et paraissait vide de la moitié de
    // la saisie. Un seuil EXPLICITE (> 0) reste respecté dans ce mode : c'est
    // alors une demande claire de filtrage sur la valeur.
    const sousSeuil =
      seuil === 0
        ? parListeNart
          ? false
          : diff === 0
        : Math.abs(diffval) <= seuil;
    // Un article CORRIGÉ (correction non purgée) reste affiché même quand son
    // écart repasse sous le seuil — c'est tout l'intérêt de la correction : on
    // doit voir que l'écart a été traité, pas le voir disparaître (demande
    // client 17/11/2026). Le bouton « Purger les corrections » lève ce forçage.
    // ⚠️ SAUF quand un filtre d'écarts est actif (demande client 01/12/2026) :
    // « Positifs avec seuil 10 000 » doit sortir UNIQUEMENT les positifs
    // au-dessus du seuil — les corrigées sous le seuil, à zéro ou du mauvais
    // signe sortaient quand même et noyaient la feuille.
    if (sousSeuil && !(row.corrige && !anomalie)) continue;
    const flags = [];
    if (row.doublon) flags.push("D");
    if (row.qte > row.stock) flags.push("XX");
    if (row.corrige) flags.push("C");
    // « AJ » en dernier : l'article comprend un bipage d'AJOUT (zone
    // complétée) — provenance, pas anomalie.
    if (row.ajout) flags.push("AJ");
    rows.push({ ...row, diff, diffval, att: flags.join(" ") });
  }

  // Filtre d'écarts (voir plus haut) — sur les lignes DÉJÀ calculées : le
  // seuil et le périmètre s'appliquent d'abord. STRICT depuis le 01/12/2026 :
  // les lignes corrigées ne passent plus au travers — un filtre « Positifs »
  // ne sort QUE des diff > 0, corrigées ou non.
  let rowsFiltres = rows;
  if (anomalie === "manquant") rowsFiltres = rows.filter((r) => r.diff < 0);
  else if (anomalie === "excedent")
    rowsFiltres = rows.filter((r) => r.diff > 0);
  else if (anomalie === "multizone")
    rowsFiltres = rows.filter((r) => r.doublon);
  else if (anomalie === "inconnu")
    rowsFiltres = rows.filter((r) => r.nonTrouve);

  // LIBELLÉ du rayon à côté de son code (demande client 12/12/2026) : « A_1 »
  // seul n'évoque rien au contrôleur qui part vérifier. Source : le snapshot de
  // l'inventaire d'abord (il couvre aussi les zones créées à la main), le
  // dictionnaire des rayons en repli (couple code + emplacement, comme la fiche
  // de préparation) — best-effort : un partage injoignable laisse les
  // sous-lignes sans libellé, il ne les retire pas.
  const libellesSnapshot = new Map();
  for (const z of session.zones || []) {
    const lib = String(z.libelle || "").trim();
    if (lib)
      libellesSnapshot.set(
        `${String(z.code || "").trim().toUpperCase()}|${String(z.type || "").trim()}`,
        lib,
      );
  }
  let indexRayons = null;
  try {
    ({ index: indexRayons } = await buildIndexRayons(entreprise));
  } catch {
    indexRayons = null;
  }
  const libelleRayon = (code, type) => {
    const exact = libellesSnapshot.get(
      `${String(code || "").trim().toUpperCase()}|${String(type || "").trim()}`,
    );
    if (exact) return exact;
    const rayon = indexRayons ? lookupRayon(indexRayons, code, type) : null;
    return rayon ? String(rayon.libelle || "").trim() : "";
  };

  // Sous-lignes « gisement » du DOCUMENT (PDF/Excel) : où l'article a été bipé
  // et pour combien — toujours, même un seul gisement (le contrôleur part de
  // cette feuille pour aller vérifier au rayon). Même mécanique `detail` que
  // les sous-lignes proforma de l'autre écran.
  // Ordre des sous-lignes de gisement (15/12/2026, demande client) : plus
  // l'ordre code/emplacement, mais MAGASIN d'abord, DOCK ensuite, puis les
  // autres emplacements — l'ordre dans lequel on va physiquement contrôler.
  // Tri STABLE : à emplacement égal, l'ordre de parcours (code) est conservé.
  const rangEmplacement = (type) => {
    const t = String(type || "").trim().toUpperCase();
    return t === "MAGASIN" ? 0 : t === "DOCK" ? 1 : 2;
  };
  for (const r of rowsFiltres) {
    if (Array.isArray(r.zonesBipees) && r.zonesBipees.length) {
      r.zonesBipees.sort(
        (a, b) => rangEmplacement(a.type) - rangEmplacement(b.type),
      );
      for (const z of r.zonesBipees) z.libelle = libelleRayon(z.code, z.type);
      r.detail = r.zonesBipees.map((z) => ({
        // « 12/125 » = position de l'article sur la fiche de contrôle bipage
        // de cette zone : le contrôleur va droit à la bonne ligne.
        // « ajout » = le gisement comprend un bipage d'AJOUT (zone complétée).
        // ⚠️ Pas de mot « Gisement » ni « ligne » (demande client du
        // 13/12/2026) : ils tronquaient le libellé du rayon sur le PDF.
        // EMPLACEMENT EN TÊTE (15/12/2026, correction client) :
        // « MAGASIN A_1 — Ventilateurs muraux · 4/3 » — l'agent lit d'abord
        // OÙ aller (magasin ou dock), puis le rayon.
        texte: `${z.type ? `${z.type} ` : ""}${z.code}${
          z.libelle ? ` — ${z.libelle}` : ""
        }${
          z.ligne ? ` · ${z.ligne}${z.lignesFiche ? `/${z.lignesFiche}` : ""}` : ""
        }${z.ajout ? " · ajout" : ""}`,
        numfact: "",
        qte: z.qte,
      }));
    }
  }

  // Nom du fournisseur (fourniss.dbf) — nécessaire au groupement fournisseur
  // comme à la colonne du document. Seules les lignes RETENUES sont résolues.
  const nomFournByCode = new Map();
  for (const r of rowsFiltres) {
    const code = String(r.fourn || "").trim();
    if (!code) {
      r.fournNom = "";
      continue;
    }
    if (!nomFournByCode.has(code)) {
      let nom = "";
      try {
        // eslint-disable-next-line no-await-in-loop
        const f = await fournissCacheService.findByFourn(entreprise, code);
        if (f) nom = String(f.NOM || "").trim();
      } catch {
        nom = "";
      }
      nomFournByCode.set(code, nom);
    }
    r.fournNom = nomFournByCode.get(code);
  }

  return { rows, rowsFiltres, fige, exclusionsActives };
};

/**
 * SYNTHÈSE des lignes de la feuille — alimente le tableau de bord
 * (`format=dashboard`) et les totaux de tête du bilan de clôture : les mêmes
 * chiffres que le document généré, agrégés.
 *
 * Attribution par ZONE : l'écart d'un article est GLOBAL (total bipé toutes
 * zones − stock) — il n'appartient à une zone que si l'article n'a été compté
 * QUE dans cette zone. Un article compté dans plusieurs zones part dans le
 * compartiment `multiZones` : le répartir arbitrairement ferait mentir le
 * classement des rayons. Σ(zones) + multiZones = totaux.
 */
export const synthetiserEcarts = (rowsFiltres) => {
  const rond = (v) => Math.round(v);
  const initial = () => ({
    nb: 0,
    nbManquants: 0,
    nbExcedents: 0,
    netXpf: 0,
    manquantsXpf: 0,
    excedentsXpf: 0,
    ampleurXpf: 0,
  });
  const cumuler = (e, r) => {
    e.nb += 1;
    if (r.diff < 0) e.nbManquants += 1;
    else if (r.diff > 0) e.nbExcedents += 1;
    if (r.diffval < 0) e.manquantsXpf += r.diffval;
    else e.excedentsXpf += r.diffval;
    e.netXpf += r.diffval;
    e.ampleurXpf += Math.abs(r.diffval);
  };
  const arrondir = (e) => {
    e.netXpf = rond(e.netXpf);
    e.manquantsXpf = rond(e.manquantsXpf);
    e.excedentsXpf = rond(e.excedentsXpf);
    e.ampleurXpf = rond(e.ampleurXpf);
    return e;
  };

  const totaux = { ...initial(), netUnites: 0 };
  const multiZones = initial();
  const parZone = new Map();
  const parFourn = new Map();

  for (const r of rowsFiltres) {
    cumuler(totaux, r);
    totaux.netUnites += r.diff;

    // ── Par fournisseur (code FOURN de la fiche article) ──
    const fk = String(r.fourn || "").trim() || "(sans fournisseur)";
    let f = parFourn.get(fk);
    if (!f) {
      f = { code: fk, nom: r.fournNom || "", ...initial() };
      parFourn.set(fk, f);
    }
    if (!f.nom && r.fournNom) f.nom = r.fournNom;
    cumuler(f, r);

    // ── Par zone : couples (code, emplacement) DISTINCTS de l'article ──
    const couples = new Map();
    for (const z of r.zonesBipees || []) {
      couples.set(`${z.code}|${z.type || ""}`, z);
    }
    if (couples.size === 1) {
      const z = couples.values().next().value;
      const cle = `${z.code}|${z.type || ""}`;
      let e = parZone.get(cle);
      if (!e) {
        e = {
          zoneCode: z.code,
          zoneType: z.type || "",
          libelle: z.libelle || "",
          ...initial(),
        };
        parZone.set(cle, e);
      }
      if (!e.libelle && z.libelle) e.libelle = z.libelle;
      cumuler(e, r);
    } else if (couples.size > 1) {
      cumuler(multiZones, r);
    } else {
      // Article du périmètre jamais bipé (stock complet / non bipés / liste
      // de NART) : pas de zone à créditer — un compartiment dédié, pour que
      // Σ(zones) + multiZones + nonBipes = totaux reste vrai.
      const cle = "|(non bipé)";
      let e = parZone.get(cle);
      if (!e) {
        e = {
          zoneCode: "(non bipé)",
          zoneType: "",
          libelle: "",
          ...initial(),
        };
        parZone.set(cle, e);
      }
      cumuler(e, r);
    }
  }

  totaux.netUnites = Math.round(totaux.netUnites * 1000) / 1000;
  const zones = [...parZone.values()]
    .map(arrondir)
    .sort((a, b) => b.ampleurXpf - a.ampleurXpf)
    .slice(0, 500);
  const fournisseurs = [...parFourn.values()]
    .map(arrondir)
    .sort((a, b) => b.ampleurXpf - a.ampleurXpf)
    .slice(0, 300);

  return {
    totaux: arrondir(totaux),
    zones,
    multiZones: arrondir(multiZones),
    fournisseurs,
  };
};

export default { chargerStockFige, calculerEcartsFeuille, synthetiserEcarts };
