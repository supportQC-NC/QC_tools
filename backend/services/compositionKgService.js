// backend/services/compositionKgService.js
//
// Module « Composition KG » : vérifie que les articles vendus AU POIDS sur une
// ou plusieurs proformas ont bien leur composition dans basecomp.dbf.
//
// basecomp.dbf (table de composition de l'ERP, FACULTATIVE par société) :
//   NART(C6)      = la référence COMPOSÉE — pour la vente au poids, la réf
//                   « KG » (celle dont la désignation commence par KG) ;
//   COMPOSANT(C6) = le NART RÉEL de l'article qui la compose ;
//   QTE(N11)      = le nombre d'articles par kg (pour une réf KG).
// Une réf composée peut avoir PLUSIEURS composants (kits) : on garde la liste.
//
// La vérification classe chaque ligne de proforma :
//   - "ref_kg"   : le NART de la ligne est une réf composée (NART de basecomp) ;
//   - "composant": le NART est le composant d'une ou plusieurs réfs composées ;
//   - "manquant" : le NART n'apparaît NULLE PART dans basecomp — c'est l'oubli
//                  que le module sert à détecter.
// Les lignes de commentaire des proformas (NART vide ou « ! ») sont ignorées.
import path from "path";
import fs from "fs";
import { DBFFile } from "dbffile";
import proformaCacheService from "./proformaCacheService.js";
import articleCacheService from "./articleService.js";

const TTL_MS = 5 * 60 * 1000;

const safeTrim = (v) => (v == null ? "" : String(v).trim());

class BasecompCacheService {
  constructor() {
    // nomDossierDBF -> { existe, records, byNart, byComposant, loadedAt, mtime, size }
    this.cache = new Map();
    this.loadingLocks = new Map();
  }

  _dbfPath(entreprise) {
    // cheminBase : getter du modèle (DBF_BASE_PATH en prod, UNC en dev).
    return path.join(
      entreprise.cheminBase,
      entreprise.nomDossierDBF,
      "basecomp.dbf",
    );
  }

  _isValid(entry, dbfPath) {
    if (!entry) return false;
    if (Date.now() - entry.loadedAt > TTL_MS) return false;
    try {
      const st = fs.statSync(dbfPath);
      // Un fichier apparu depuis le dernier passage invalide l'entrée « absent ».
      if (!entry.existe) return false;
      if (st.mtime.getTime() !== entry.mtime.getTime()) return false;
      if (st.size !== entry.size) return false;
    } catch {
      // Fichier absent : l'entrée « absent » reste valable le temps du TTL.
      return !entry.existe;
    }
    return true;
  }

  async getBasecomp(entreprise) {
    const key = entreprise.nomDossierDBF;
    const dbfPath = this._dbfPath(entreprise);

    const cached = this.cache.get(key);
    if (this._isValid(cached, dbfPath)) return cached;

    // Un seul chargement concurrent par société.
    if (this.loadingLocks.has(key)) {
      await this.loadingLocks.get(key);
      const now = this.cache.get(key);
      if (now) return now;
    }

    let resolveLock;
    const lock = new Promise((r) => {
      resolveLock = r;
    });
    this.loadingLocks.set(key, lock);

    try {
      if (!fs.existsSync(dbfPath)) {
        // basecomp.dbf est FACULTATIF : son absence n'est pas une erreur, le
        // module l'annonce à l'écran.
        const entry = { existe: false, loadedAt: Date.now() };
        this.cache.set(key, entry);
        return entry;
      }
      // readMode:"loose" : tolère les entêtes DBF legacy (champs dupliqués).
      const dbf = await DBFFile.open(dbfPath, { readMode: "loose" });
      const records = await dbf.readRecords();

      // Index exacts + repli « zéros de tête retirés » (le NART C(6) de l'ERP
      // mélange « 12345 » et « 012345 » — la forme exacte reste prioritaire).
      const byNart = new Map(); // ref composée -> [{ composant, qte }]
      const byComposant = new Map(); // composant -> [{ nartKg, qte }]
      for (const r of records) {
        const nart = safeTrim(r.NART);
        const composant = safeTrim(r.COMPOSANT);
        if (!nart || !composant) continue;
        const qte = Number(r.QTE) || 0;
        if (!byNart.has(nart)) byNart.set(nart, []);
        byNart.get(nart).push({ composant, qte });
        if (!byComposant.has(composant)) byComposant.set(composant, []);
        byComposant.get(composant).push({ nartKg: nart, qte });
      }

      const st = fs.statSync(dbfPath);
      const entry = {
        existe: true,
        records,
        byNart,
        byComposant,
        loadedAt: Date.now(),
        mtime: st.mtime,
        size: st.size,
      };
      this.cache.set(key, entry);
      console.log(
        `[CompositionKg] basecomp.dbf chargé pour ${key} : ${records.length} lignes, ${byNart.size} réfs composées, ${byComposant.size} composants`,
      );
      return entry;
    } finally {
      resolveLock();
      this.loadingLocks.delete(key);
    }
  }

  invalidate(nomDossierDBF) {
    this.cache.delete(nomDossierDBF);
  }
}

const basecompCache = new BasecompCacheService();

// Recherche tolérante aux zéros de tête : forme exacte d'abord, puis la forme
// débarrassée des zéros, puis la forme complétée (même règle que lookupNart).
const chercherMap = (map, nart) => {
  if (map.has(nart)) return map.get(nart);
  const sansZeros = nart.replace(/^0+/, "");
  if (sansZeros && sansZeros !== nart && map.has(sansZeros))
    return map.get(sansZeros);
  const avecZeros = nart.padStart(6, "0");
  if (avecZeros !== nart && map.has(avecZeros)) return map.get(avecZeros);
  return null;
};

// NUMFACT est un C(7) : « 306992 » saisi doit retrouver « 0306992 ».
const resoudreProforma = async (entreprise, saisie) => {
  const brut = safeTrim(saisie);
  const candidats = [brut];
  const digits = brut.replace(/\D/g, "");
  if (digits && digits !== brut) candidats.push(digits);
  if (digits) candidats.push(digits.padStart(7, "0"));
  const sansZeros = digits.replace(/^0+/, "");
  if (sansZeros) candidats.push(sansZeros);
  for (const c of [...new Set(candidats)]) {
    const p = await proformaCacheService.findByNumfact(entreprise, c);
    if (p) return p;
  }
  return null;
};

// Désignation d'une réf de basecomp, pour rendre les liens lisibles à l'écran.
const designationArticle = async (entreprise, nart) => {
  try {
    const a = await articleCacheService.findByNart(entreprise, nart);
    return a ? safeTrim(a.DESIGN) : "";
  } catch {
    return "";
  }
};

// ── Rapprochement INDICATIF des fiches jumelles (décision client 30/11/2026) ──
// La base articles porte des DOUBLONS sans renvoi GENDOUBL : le même produit
// sous plusieurs NART (« CHEV CLOU TF 8X120 UNITE (BTE 50) » = 530835,
// « …(BTE100) » = 530320), et basecomp ne couvre qu'UNE des fiches. La ligne
// reste MANQUANTE (c'est factuel), mais on signale la réf KG qui couvre une
// fiche JUMELLE — même désignation une fois le conditionnement « (BTE…) »
// retiré. Heuristique assumée : purement indicative, jamais un statut.
const cleJumelle = (design) => {
  const cle = String(design || "")
    .toUpperCase()
    .replace(/\(\s*BTE[^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  // Une clé trop courte rapprocherait n'importe quoi.
  return cle.length >= 10 ? cle : "";
};

// Index « désignation normalisée -> fiches couvertes par basecomp » (chaque
// composant avec ses réfs KG). Mémoïsé sur l'entrée de cache basecomp : il vit
// et meurt avec elle (TTL 5 min / mtime).
const getIndexJumelles = (entreprise, basecomp) => {
  if (!basecomp._indexJumelles) {
    basecomp._indexJumelles = (async () => {
      const index = new Map();
      for (const [composant, refs] of basecomp.byComposant) {
        const design = await designationArticle(entreprise, composant);
        const cle = cleJumelle(design);
        if (!cle) continue;
        if (!index.has(cle)) index.set(cle, []);
        index.get(cle).push({ composant, design, refs });
      }
      return index;
    })();
  }
  return basecomp._indexJumelles;
};

/**
 * Vérifie une liste de numéros de proforma contre basecomp.dbf.
 * @returns {Promise<{basecomp, proformas, lignes, manquants, introuvables}>}
 */
export const verifierProformas = async (entreprise, numfacts) => {
  const basecomp = await basecompCache.getBasecomp(entreprise);
  if (!basecomp.existe) {
    return {
      basecomp: { existe: false },
      proformas: [],
      lignes: [],
      manquants: [],
      introuvables: [],
    };
  }

  const proformas = [];
  const lignes = [];
  const introuvables = [];
  // Oublis DÉDUPLIQUÉS par NART (un même article peut sortir sur plusieurs
  // proformas) : c'est la liste que l'export Excel met en avant.
  const manquantsParNart = new Map();

  for (const saisie of numfacts) {
    const entete = await resoudreProforma(entreprise, saisie);
    if (!entete) {
      introuvables.push(safeTrim(saisie));
      continue;
    }
    const numfact = safeTrim(entete.NUMFACT);
    const detail = await proformaCacheService.getProdetByNumfact(
      entreprise,
      numfact,
    );
    const stats = { nbLignes: 0, refKg: 0, composant: 0, jumelle: 0, manquant: 0 };
    // Lignes commentaire de la proforma (NART vide ou contenant « ! ») : le
    // texte est dans DESIGN. Elles ne se vérifient pas, mais l'utilisateur
    // veut les lire — elles décrivent souvent le rayon ou une consigne.
    const commentaires = [];

    for (const l of detail) {
      if (l._isComment) {
        const txt = safeTrim(l.DESIGN);
        if (txt) commentaires.push(txt);
        continue;
      }
      const nart = safeTrim(l.NART);
      stats.nbLignes += 1;

      const art = l._articleInfo || null;
      const designation = safeTrim(art?.DESIGN) || safeTrim(l.DESIGN);
      const gencod = safeTrim(art?.GENCOD);

      const commeRef = chercherMap(basecomp.byNart, nart);
      const commeComposant = commeRef
        ? null
        : chercherMap(basecomp.byComposant, nart);

      let statut;
      let lien = [];
      if (commeRef) {
        statut = "ref_kg";
        stats.refKg += 1;
        lien = await Promise.all(
          commeRef.map(async (c) => ({
            nart: c.composant,
            qte: c.qte,
            designation: await designationArticle(entreprise, c.composant),
          })),
        );
      } else if (commeComposant) {
        statut = "composant";
        stats.composant += 1;
        lien = await Promise.all(
          commeComposant.map(async (c) => ({
            nart: c.nartKg,
            qte: c.qte,
            designation: await designationArticle(entreprise, c.nartKg),
          })),
        );
      } else {
        statut = "manquant";
      }

      // Réf KG POSSIBLE d'un manquant : une fiche JUMELLE (même désignation
      // sans le conditionnement) est couverte par basecomp. Statut à part
      // (« jumelle ») depuis le 30/11/2026 : les OUBLIS n'affichent plus que
      // les articles SANS AUCUNE correspondance KG.
      let refKgPossible = [];
      if (statut === "manquant") {
        const index = await getIndexJumelles(entreprise, basecomp);
        const jumelles = index.get(cleJumelle(designation)) || [];
        const vus = new Set();
        for (const j of jumelles) {
          if (j.composant === nart) continue;
          for (const r of j.refs) {
            if (vus.has(r.nartKg)) continue;
            vus.add(r.nartKg);
            refKgPossible.push({
              nartKg: r.nartKg,
              qte: r.qte,
              viaComposant: j.composant,
              viaDesignation: j.design,
            });
          }
        }
        if (refKgPossible.length) statut = "jumelle";
        stats[statut] += 1;
      }

      // NL = le numéro de ligne SUR la proforma (prodet.NL) : c'est lui que
      // l'utilisateur pointe sur le papier au moment de corriger.
      const nl = Number(l.NL) || null;

      if (statut === "manquant") {
        const cle = nart;
        if (!manquantsParNart.has(cle)) {
          manquantsParNart.set(cle, {
            nart,
            designation,
            gencod,
            proformas: [],
            qteTotale: 0,
          });
        }
        const m = manquantsParNart.get(cle);
        m.proformas.push({ numfact, nl });
        m.qteTotale += Number(l.QTE) || 0;
      }

      lignes.push({
        numfact,
        nl,
        nart,
        designation,
        gencod,
        qteProforma: Number(l.QTE) || 0,
        statut,
        lien,
        refKgPossible,
      });
    }

    proformas.push({
      numfact,
      nom: safeTrim(entete.NOM),
      // « Observation » de l'ERP = le champ TEXTE(C60) de l'entête (il n'y a
      // pas de champ OBSERV dans proforma.dbf).
      texte: safeTrim(entete.TEXTE),
      date: entete.DATFACT || null,
      etat: entete.ETAT ?? null,
      commentaires,
      ...stats,
    });
  }

  // ── Mode INVERSE : les articles qui ONT une réf KG mais n'ont PAS été
  // bipés sur ces proformas (demande client du 30/11/2026). Une réf KG de
  // basecomp = NART préfixé « K » (1 926 des 2 244 réfs composées chez QC,
  // désignation « KG … » ; le reste = kits type casserolier, hors sujet).
  // « Bipé » = le COMPOSANT ou sa réf KG figure sur l'une des proformas
  // (zéros de tête tolérés).
  const bipes = new Set();
  for (const l of lignes) {
    bipes.add(l.nart);
    const sansZeros = l.nart.replace(/^0+/, "");
    if (sansZeros) bipes.add(sansZeros);
    bipes.add(l.nart.padStart(6, "0"));
  }
  const estBipe = (nart) =>
    bipes.has(nart) ||
    bipes.has(nart.replace(/^0+/, "")) ||
    bipes.has(nart.padStart(6, "0"));

  const nonBipes = [];
  for (const [composant, refs] of basecomp.byComposant) {
    const refsKg = refs.filter((r) => /^K/i.test(r.nartKg));
    if (!refsKg.length) continue; // kit sans réf KG
    if (estBipe(composant) || refsKg.some((r) => estBipe(r.nartKg))) continue;
    let art = null;
    try {
      art = await articleCacheService.findByNart(entreprise, composant);
    } catch {
      art = null;
    }
    nonBipes.push({
      nart: composant,
      designation: safeTrim(art?.DESIGN),
      gencod: safeTrim(art?.GENCOD),
      // Gisements : où ALLER le biper (GISM1 = rayon magasin, GISM2 = dock).
      gism1: safeTrim(art?.GISM1),
      gism2: safeTrim(art?.GISM2),
      s1: art?.S1 ?? null,
      introuvable: !art,
      refsKg: refsKg.map((r) => ({ nartKg: r.nartKg, qte: r.qte })),
    });
  }
  nonBipes.sort((a, b) => a.nart.localeCompare(b.nart));

  return {
    basecomp: {
      existe: true,
      nbLignes: basecomp.records.length,
      nbRefsComposees: basecomp.byNart.size,
      nbComposants: basecomp.byComposant.size,
    },
    proformas,
    lignes,
    manquants: [...manquantsParNart.values()].sort((a, b) =>
      a.nart.localeCompare(b.nart),
    ),
    nonBipes,
    introuvables,
  };
};

/**
 * Lignes de la FICHE DE COMPTAGE (demande client du 30/11/2026) : une ligne
 * par article des proformas, dans l'ordre proforma puis NL.
 *  - article avec réf KG (ref_kg ou composant) → réf KG + articles/kg remplis,
 *    la case « Compte » est GRISÉE : l'agent PÈSE (case « Poids » à remplir) ;
 *  - sans correspondance (manquant, et jumelle — une piste n'est pas une
 *    composition) → réf vide, « X » dans Poids : l'agent COMPTE à l'unité.
 * Partagée par les exports Excel et PDF — un seul endroit décide.
 */
export const construireLignesComptage = (resultat) => {
  const entetesParProforma = new Map(
    (resultat.proformas || []).map((p) => [
      p.numfact,
      { client: p.nom || "", observ: p.texte || "" },
    ]),
  );
  return [...(resultat.lignes || [])]
    .sort(
      (a, b) =>
        a.numfact.localeCompare(b.numfact) || (a.nl || 0) - (b.nl || 0),
    )
    .map((l) => {
      const match = l.statut === "ref_kg" || l.statut === "composant";
      // ref_kg : la ligne EST la réf KG (lien = ses composants) ; composant :
      // le lien porte la réf KG. Dans les deux cas lien[0].qte = articles/kg.
      const premier = (l.lien || [])[0] || null;
      const entete = entetesParProforma.get(l.numfact) || {};
      return {
        numfact: l.numfact,
        client: entete.client || "",
        observ: entete.observ || "",
        nl: l.nl,
        nart: l.nart,
        designation: l.designation,
        refKg: match ? (l.statut === "ref_kg" ? l.nart : premier?.nart || "") : "",
        articlesParKg: match && premier ? Number(premier.qte) || 0 : null,
        match,
      };
    });
};

export default basecompCache;
