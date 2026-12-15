// poste-localisation/src/bipagesLocaux.mjs
//
// Les requêtes BIPAGES de la localisation inventaire, exécutées EN MÉMOIRE
// sur les SNAPSHOTS déposés par le serveur (voir
// backend/services/localisationOfflineExportService.js) — le poste n'a pas
// accès au Mongo cloud.
//
// ⚠️ MIROIR de backend/services/localisationInventaireService.js : mêmes
// constantes, mêmes formes de réponse, mêmes règles (variantes de codes,
// ordre de parcours, cap d'occurrences…). Toute évolution du service Mongo
// doit être reportée ici — les briques PURES (variantes, tri de parcours,
// allées, résolution de zone) sont importées du backend, jamais recopiées.

import fs from "fs";
import path from "path";
import zlib from "zlib";
import {
  variantesCodeBarres,
  variantesNart,
} from "../../backend/utils/codeBarres.js";
import { comparerCodeGisement } from "../../backend/utils/codeGisement.js";
import {
  cleAllee,
  resoudreZoneAllee,
} from "../../backend/services/zonesResolutionService.js";

// Mêmes constantes que le service Mongo.
const NB_VOISINS = 3;
const MAX_OCCURRENCES = 50;
const MAX_SUGGESTIONS = 12;
const MIN_CARACTERES_TEXTE = 2;
const MAX_LIGNES_RAYON = 400;

const INDEX_TTL_MS = 30 * 1000;

// ── Lecture des snapshots (cache mémoire + invalidation mtime) ──────────────
let cacheIndex = null; // { at, mtimeMs, data }
const cacheSessions = new Map(); // id -> { mtimeMs, data, parDat }

export const lireIndex = (dossierSnapshots) => {
  const fichier = path.join(dossierSnapshots, "index.json");
  let stat = null;
  try {
    stat = fs.statSync(fichier);
  } catch {
    return { sessions: [], erreur: "snapshots introuvables" };
  }
  if (
    cacheIndex &&
    Date.now() - cacheIndex.at < INDEX_TTL_MS &&
    cacheIndex.mtimeMs === stat.mtimeMs
  ) {
    return cacheIndex.data;
  }
  try {
    const data = JSON.parse(fs.readFileSync(fichier, "utf8"));
    cacheIndex = { at: Date.now(), mtimeMs: stat.mtimeMs, data };
    return data;
  } catch {
    return cacheIndex?.data || { sessions: [], erreur: "index illisible" };
  }
};

export const chargerSession = (dossierSnapshots, sessionId) => {
  const id = String(sessionId || "").replace(/[^a-f0-9]/gi, "");
  if (!id) return null;
  const fichier = path.join(dossierSnapshots, `${id}.json.gz`);
  let stat = null;
  try {
    stat = fs.statSync(fichier);
  } catch {
    return null;
  }
  const memo = cacheSessions.get(id);
  if (memo && memo.mtimeMs === stat.mtimeMs) return memo;

  const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(fichier)));
  // Index par .dat : la base des VOISINS de séquence (même dépôt de zone).
  const parDat = new Map();
  for (const l of data.lignes || []) {
    if (!parDat.has(l.datFileName)) parDat.set(l.datFileName, []);
    parDat.get(l.datFileName).push(l);
  }
  for (const liste of parDat.values()) {
    liste.sort((a, b) => (a.ordre || 0) - (b.ordre || 0));
  }
  // Zones au format attendu par resoudreZoneAllee / listerEmplacements
  // (le snapshot aplatit bipage.fait → bipageFait).
  const zonesSession = (data.session.zones || []).map((z) => ({
    ...z,
    bipage: { fait: !!z.bipageFait },
    controle: { fait: !!z.controleFait },
  }));
  const charge = {
    mtimeMs: stat.mtimeMs,
    session: { ...data.session, zones: zonesSession },
    lignes: data.lignes || [],
    parDat,
  };
  cacheSessions.set(id, charge);
  return charge;
};

// ── Mêmes sorties que le service Mongo ──────────────────────────────────────

export const listerInventaires = (dossierSnapshots) => {
  const index = lireIndex(dossierSnapshots);
  return (index.sessions || [])
    .map((s) => ({
      _id: s.id,
      nom: s.nom || "",
      statut: s.statut,
      createdAt: s.createdAt,
      archivedAt: s.archivedAt,
      totalZones: s.totalZones || 0,
      annee: s.annee,
      nbLignes: s.nbLignes || 0,
    }))
    .sort(
      (a, b) =>
        (a.statut === "actif" ? -1 : b.statut === "actif" ? 1 : 0) ||
        new Date(b.archivedAt || b.createdAt) -
          new Date(a.archivedAt || a.createdAt),
    );
};

export const listerEmplacements = (session) => {
  const compte = new Map();
  for (const z of session.zones || []) {
    if (z.neutralisee) continue;
    const t = String(z.type || "").trim() || "—";
    compte.set(t, (compte.get(t) || 0) + 1);
  }
  return [...compte.entries()]
    .map(([emplacement, nbZones]) => ({ emplacement, nbZones }))
    .sort((a, b) => a.emplacement.localeCompare(b.emplacement, "fr"));
};

const variantesRecherche = (code) => {
  const s = new Set();
  for (const v of variantesCodeBarres(code)) s.add(v);
  for (const v of variantesNart(code)) s.add(v);
  return [...s].filter(Boolean);
};

const echapperRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const ligneMatcheVariantes = (l, variantes) =>
  variantes.has(l.nart) ||
  variantes.has(l.gencod) ||
  variantes.has(l.codeScanne) ||
  variantes.has(l.eanArticle);

export const suggererArticles = ({ charge, q, nartsFournisseur }) => {
  const saisie = String(q || "").trim();
  if (!saisie) return { suggestions: [] };

  const variantes = new Set(variantesRecherche(saisie));
  const rxDebut = /^\d+$/.test(saisie)
    ? new RegExp(`^0*${echapperRegex(saisie)}`)
    : null;
  const mots =
    saisie.length >= MIN_CARACTERES_TEXTE
      ? saisie
          .toUpperCase()
          .split(/\s+/)
          .filter((m) => m.length >= 1)
      : [];
  const nartsF = nartsFournisseur
    ? new Set([...nartsFournisseur.keys()])
    : null;

  const matche = (l) => {
    if (variantes.size && ligneMatcheVariantes(l, variantes)) return true;
    if (rxDebut && (rxDebut.test(l.nart) || rxDebut.test(l.gencod)))
      return true;
    if (mots.length) {
      const design = String(l.designation || "").toUpperCase();
      if (mots.every((m) => design.includes(m))) return true;
    }
    if (nartsF && nartsF.has(String(l.nart).toUpperCase())) return true;
    return false;
  };

  // Groupement par NART — mêmes agrégats que le $group Mongo (cap 200).
  const groupes = new Map();
  for (const l of charge.lignes) {
    if (!matche(l)) continue;
    let g = groupes.get(l.nart);
    if (!g) {
      if (groupes.size >= 200) continue;
      g = {
        nart: l.nart,
        designation: "",
        gencod: "",
        nbLignes: 0,
        totalQte: 0,
        zones: new Map(),
      };
      groupes.set(l.nart, g);
    }
    if (l.designation > g.designation) g.designation = l.designation;
    if (l.gencod > g.gencod) g.gencod = l.gencod;
    g.nbLignes += 1;
    g.totalQte += Number(l.qteScan) || 0;
    g.zones.set(`${l.zoneCode}||${l.zoneType}`, {
      code: l.zoneCode,
      type: l.zoneType,
    });
  }

  const exactes = variantes;
  const saisieMaj = saisie.toUpperCase();
  const suggestions = [...groupes.values()]
    .map((g) => {
      let score = 3;
      if (exactes.has(g.nart) || exactes.has(g.gencod || "")) score = 0;
      else if (g.nart.startsWith(saisie.replace(/^0+/, ""))) score = 1;
      else if (g.designation.toUpperCase().startsWith(saisieMaj)) score = 2;
      const zones = [...g.zones.values()]
        .map((z) => ({
          zoneCode: z.code || "",
          zoneType: String(z.type || "").trim() || "—",
        }))
        .sort((a, b) => comparerCodeGisement(a.zoneCode, b.zoneCode));
      return {
        nart: g.nart,
        gencod: g.gencod || "",
        designation: g.designation || "",
        nbLignes: g.nbLignes,
        totalQte: Math.round((g.totalQte || 0) * 1000) / 1000,
        nbZones: zones.length,
        zones,
        score,
        viaFournisseur:
          nartsFournisseur?.get(String(g.nart).toUpperCase()) || "",
      };
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        b.nbZones - a.nbZones ||
        a.designation.localeCompare(b.designation, "fr"),
    );

  return {
    suggestions: suggestions.slice(0, MAX_SUGGESTIONS),
    tronque: suggestions.length > MAX_SUGGESTIONS,
  };
};

export const construirePlan = ({ charge }) => {
  const densite = new Map();
  for (const l of charge.lignes) {
    const cle = `${l.zoneCode}||${String(l.zoneType || "").trim()}`;
    const d = densite.get(cle) || {
      nbLignes: 0,
      totalQte: 0,
      dernierBipage: null,
    };
    d.nbLignes += 1;
    d.totalQte += Number(l.qteScan) || 0;
    if (!d.dernierBipage || l.createdAt > d.dernierBipage)
      d.dernierBipage = l.createdAt;
    densite.set(cle, d);
  }

  const parEmplacement = new Map();
  for (const z of charge.session.zones || []) {
    const type = String(z.type || "").trim() || "—";
    const allee = cleAllee(z.code);
    if (!parEmplacement.has(type)) parEmplacement.set(type, new Map());
    const allees = parEmplacement.get(type);
    if (!allees.has(allee)) allees.set(allee, []);
    const d = densite.get(`${z.code}||${String(z.type || "").trim()}`);
    allees.get(allee).push({
      zoneCode: z.code,
      zoneLibelle: z.libelle || "",
      zoneType: type,
      neutralisee: !!z.neutralisee,
      bipee: !!z.bipage?.fait,
      controlee: !!z.controle?.fait,
      nbLignes: d?.nbLignes || 0,
      totalQte: Math.round((d?.totalQte || 0) * 1000) / 1000,
      dernierBipage: d?.dernierBipage || null,
    });
  }

  const emplacements = [...parEmplacement.entries()]
    .map(([emplacement, allees]) => {
      const blocs = [...allees.entries()]
        .map(([allee, zones]) => ({
          allee,
          zones: zones.sort((a, b) =>
            comparerCodeGisement(a.zoneCode, b.zoneCode),
          ),
          nbZones: zones.length,
          nbBipees: zones.filter((z) => z.bipee && !z.neutralisee).length,
          nbLignes: zones.reduce((s, z) => s + z.nbLignes, 0),
        }))
        .sort((a, b) => comparerCodeGisement(a.allee, b.allee));
      return {
        emplacement,
        allees: blocs,
        nbZones: blocs.reduce((s, a) => s + a.nbZones, 0),
        nbLignes: blocs.reduce((s, a) => s + a.nbLignes, 0),
      };
    })
    .sort((a, b) => {
      const rang = (e) =>
        e === "MAGASIN" ? 0 : e === "DOCK" ? 1 : e === "—" ? 3 : 2;
      return (
        rang(a.emplacement) - rang(b.emplacement) ||
        a.emplacement.localeCompare(b.emplacement, "fr")
      );
    });

  return {
    emplacements,
    nbZones: emplacements.reduce((s, e) => s + e.nbZones, 0),
  };
};

export const rechercherArticle = ({ charge, code, emplacement }) => {
  const variantes = variantesRecherche(code);
  if (!variantes.length) {
    return { variantes: [], occurrences: [], totalParZone: [] };
  }
  const setVar = new Set(variantes);
  const filtreType =
    emplacement && emplacement !== "tous"
      ? emplacement === "—"
        ? ""
        : emplacement
      : null;

  const lignes = charge.lignes
    .filter(
      (l) =>
        ligneMatcheVariantes(l, setVar) &&
        (filtreType == null || l.zoneType === filtreType),
    )
    .sort(
      (a, b) =>
        a.zoneCode.localeCompare(b.zoneCode) ||
        a.zoneType.localeCompare(b.zoneType) ||
        a.datFileName.localeCompare(b.datFileName) ||
        (a.ordre || 0) - (b.ordre || 0),
    );

  const tronque = lignes.length > MAX_OCCURRENCES;
  const retenues = tronque ? lignes.slice(0, MAX_OCCURRENCES) : lignes;

  const libelleZone = new Map(
    (charge.session.zones || []).map((z) => [
      `${z.code}||${String(z.type || "").trim()}`,
      z.libelle || "",
    ]),
  );

  const occurrences = retenues.map((l) => {
    const sequence = charge.parDat.get(l.datFileName) || [];
    const voisins = sequence.filter(
      (v) => Math.abs((v.ordre || 0) - (l.ordre || 0)) <= NB_VOISINS,
    );
    return {
      ligneId: l.id,
      nart: l.nart,
      gencod: l.gencod,
      designation: l.designation,
      qteScan: l.qteScan,
      zoneCode: l.zoneCode,
      zoneType: String(l.zoneType || "").trim() || "—",
      zoneLibelle:
        libelleZone.get(`${l.zoneCode}||${String(l.zoneType || "").trim()}`) ||
        "",
      datFileName: l.datFileName,
      ordre: l.ordre,
      agentNom: l.agentNom || "",
      modeImport: l.modeImport,
      source: l.source || "dat",
      bipeAt: l.createdAt,
      voisins: voisins.map((v) => ({
        nart: v.nart,
        gencod: v.gencod,
        designation: v.designation,
        qteScan: v.qteScan,
        ordre: v.ordre,
        cible: v.id === l.id,
      })),
    };
  });

  const totaux = new Map();
  for (const o of occurrences) {
    const k = `${o.zoneCode}||${o.zoneType}`;
    const t = totaux.get(k) || {
      zoneCode: o.zoneCode,
      zoneType: o.zoneType,
      zoneLibelle: o.zoneLibelle,
      nbLignes: 0,
      totalQte: 0,
    };
    t.nbLignes += 1;
    t.totalQte += Number(o.qteScan) || 0;
    totaux.set(k, t);
  }

  const parParcours = (a, b) =>
    comparerCodeGisement(a.zoneCode, b.zoneCode) ||
    String(a.zoneType).localeCompare(String(b.zoneType), "fr");
  occurrences.sort(
    (a, b) => parParcours(a, b) || (a.ordre || 0) - (b.ordre || 0),
  );

  return {
    variantes,
    occurrences,
    totalParZone: [...totaux.values()].sort(parParcours),
    tronque,
  };
};

export const contenuRayon = ({ charge, saisie }) => {
  const zones = resoudreZoneAllee({
    session: charge.session,
    allee: null,
    code: saisie,
  });
  if (!zones.length) return [];

  const libelleZone = new Map(
    (charge.session.zones || []).map((z) => [
      `${z.code}||${String(z.type || "").trim()}`,
      z.libelle || "",
    ]),
  );

  return zones.map((z) => {
    const type = String(z.type || "").trim();
    const toutes = charge.lignes
      .filter((l) => l.zoneCode === z.code && l.zoneType === type)
      .sort(
        (a, b) =>
          a.datFileName.localeCompare(b.datFileName) ||
          (a.ordre || 0) - (b.ordre || 0),
      );
    const totalQte = toutes.reduce((s, l) => s + (Number(l.qteScan) || 0), 0);
    return {
      zoneCode: z.code,
      zoneType: type || "—",
      zoneLibelle: libelleZone.get(`${z.code}||${type}`) || z.libelle || "",
      nbLignes: toutes.length,
      totalQte: Math.round(totalQte * 1000) / 1000,
      tronque: toutes.length > MAX_LIGNES_RAYON,
      lignes: toutes.slice(0, MAX_LIGNES_RAYON).map((l) => ({
        ligneId: l.id,
        nart: l.nart,
        gencod: l.gencod,
        designation: l.designation,
        qteScan: l.qteScan,
        ordre: l.ordre,
        datFileName: l.datFileName,
        agentNom: l.agentNom || "",
        source: l.source || "dat",
        bipeAt: l.createdAt,
      })),
    };
  });
};
