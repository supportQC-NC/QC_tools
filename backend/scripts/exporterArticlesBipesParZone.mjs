// backend/scripts/exporterArticlesBipesParZone.mjs
//
// EXPORT EXCEL « tous les articles bipés à l'inventaire par zone » (demande
// client du 17/12/2026) : pour CHAQUE article compté, sa fiche catalogue
// (désignation, fournisseur, référence, les cinq gisements GISM1..GISM5 et
// PLACE) et TOUS les gisements OÙ IL A ÉTÉ BIPÉ, avec la quantité comptée
// dans chacun.
//
//   node backend/scripts/exporterArticlesBipesParZone.mjs [options]
//
//   --societe <nomDossierDBF>   défaut « qc »
//   --session <id>              défaut : la session active du snapshot (ou la
//                               plus récente en mode --mongo)
//   --mongo                     lire les LigneBipage DIRECTEMENT dans Mongo
//                               au lieu du snapshot hors ligne (à lancer
//                               depuis un poste dont le MONGO_URI est celui
//                               de la PRODUCTION — le poste d'impression)
//   --sortie <chemin>           défaut : <racine du dépôt>/Articles_bipes_
//                               par_zone_<TRIG>_<nom de l'inventaire>.xlsx
//
// ── Deux sources possibles, même résultat ────────────────────────────────
// Par défaut on lit le SNAPSHOT déposé par l'agent d'impression
// (`localisationOfflineExportService`, <partage STOCK>/localisation_offline/
// <societe>/<sessionId>.json.gz) : c'est la seule image des bipages de
// production accessible depuis un poste de dev, mais elle a l'âge de son
// dernier tour d'export (`exporteAt`, rappelé dans l'onglet « Informations »
// du classeur — ne jamais le retirer, sans lui on ne sait plus de quand
// datent les chiffres). `--mongo` lit la collection LigneBipage en direct.
//
// ⚠️ Lecture seule de bout en bout : aucune écriture DBF, aucune écriture
// Mongo. Les quantités gardent leurs DÉCIMALES (articles au mètre) et les
// lignes de « déduction » leurs valeurs NÉGATIVES.

import "./_dnsFix.mjs";
import "../loadEnv.js";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { fileURLToPath } from "url";
import mongoose from "mongoose";
import ExcelJS from "exceljs";
import connectDB from "../config/db.js";
import Entreprise from "../models/EntrepriseModel.js";
import articleCacheService from "../services/articleService.js";
import fournissCacheService from "../services/fournissCacheService.js";
import {
  buildIndexRayons,
  lookupRayon,
} from "../services/dictionnaireRayonsService.js";
import { config } from "../services/ficheControleService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE_DEPOT = path.resolve(__dirname, "..", "..");

// ── Arguments ────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (nom, defaut = "") => {
  const i = argv.indexOf(`--${nom}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : defaut;
};
const societe = opt("societe", "qc");
const sessionDemandee = opt("session", "");
const viaMongo = argv.includes("--mongo");
const sortieDemandee = opt("sortie", "");

const log = (...a) => console.log(...a);

// ── Source 1 : snapshot hors ligne ───────────────────────────────────────
const racineSnapshots = () =>
  (process.env.LOCALISATION_OFFLINE_DIR || "").trim() ||
  path.join(config.sharePath, "localisation_offline");

const lireSnapshot = () => {
  const dossier = path.join(racineSnapshots(), societe);
  const cheminIndex = path.join(dossier, "index.json");
  if (!fs.existsSync(cheminIndex))
    throw new Error(
      `Aucun snapshot pour « ${societe} » (${cheminIndex} introuvable). ` +
        `Relancer l'export depuis le poste d'impression, ou utiliser --mongo.`,
    );
  const index = JSON.parse(fs.readFileSync(cheminIndex, "utf8"));
  const sessions = index.sessions || [];
  const choisie = sessionDemandee
    ? sessions.find((s) => String(s.id) === sessionDemandee)
    : sessions.find((s) => s.statut === "actif") || sessions[0];
  if (!choisie) throw new Error(`Session introuvable dans ${cheminIndex}.`);
  const fichier = path.join(dossier, choisie.fichier);
  log(`Snapshot : ${fichier}`);
  const brut = zlib.gunzipSync(fs.readFileSync(fichier)).toString("utf8");
  const snap = JSON.parse(brut);
  return {
    session: { ...snap.session, _id: snap.session?._id || choisie.id },
    lignes: snap.lignes || [],
    exporteAt: snap.exporteAt || index.exporteAt || "",
    resume: choisie,
  };
};

// ── Source 2 : Mongo en direct ───────────────────────────────────────────
const lireMongo = async (entreprise) => {
  const { default: InventaireZoneSession } = await import(
    "../models/InventaireZoneSessionModel.js"
  );
  const { default: LigneBipage } = await import(
    "../models/LigneBipageModel.js"
  );
  const filtre = { entreprise: entreprise._id };
  if (sessionDemandee) filtre._id = sessionDemandee;
  const session = await InventaireZoneSession.findOne(filtre)
    .sort(sessionDemandee ? {} : { createdAt: -1 })
    .select("nom statut createdAt archivedAt zones")
    .lean();
  if (!session) throw new Error("Aucune session d'inventaire trouvée.");
  const lignes = await LigneBipage.find({ session: session._id })
    .select(
      "zoneCode zoneType nart gencod eanArticle designation qteScan source modeImport",
    )
    .lean();
  return {
    session,
    lignes,
    exporteAt: new Date().toISOString(),
    resume: { nbLignes: lignes.length },
  };
};

// ── Programme ────────────────────────────────────────────────────────────
await connectDB();
const entreprise = await Entreprise.findOne({ nomDossierDBF: societe });
if (!entreprise) throw new Error(`Société « ${societe} » inconnue.`);
const trigramme = String(entreprise.trigramme || societe).toUpperCase();
log(`Société : ${trigramme} (${societe})`);

const source = viaMongo ? await lireMongo(entreprise) : lireSnapshot();
const { session, lignes, exporteAt } = source;
log(
  `Inventaire : « ${session.nom || "(sans nom)"} » [${session.statut}] — ` +
    `${lignes.length} ligne(s) bipée(s)`,
);

// Libellé d'une zone : le snapshot de la session fait foi (il fige le
// référentiel au moment de l'init), le dictionnaire des rayons ne sert que de
// repli — une zone ajoutée après coup ou la pseudo-zone CONTROLE n'y sont pas.
const libellesZone = new Map();
for (const z of session.zones || []) {
  const lib = String(z.libelle || "").trim();
  if (lib)
    libellesZone.set(
      `${String(z.code || "")
        .trim()
        .toUpperCase()}|${String(z.type || "")
        .trim()
        .toUpperCase()}`,
      lib,
    );
}
let indexRayons = null;
try {
  ({ index: indexRayons } = await buildIndexRayons(entreprise));
} catch {
  indexRayons = null;
}
const libelleZone = (code, type) => {
  const exact = libellesZone.get(
    `${String(code || "")
      .trim()
      .toUpperCase()}|${String(type || "")
      .trim()
      .toUpperCase()}`,
  );
  if (exact) return exact;
  const r = indexRayons ? lookupRayon(indexRayons, code, type) : null;
  return r ? String(r.libelle || "").trim() : "";
};

// Cache articles : la clé d'agrégation est le NART RÉSOLU (lookupNart tolère
// les zéros de tête — l'ERP mélange « 12345 » et « 012345 »), sinon le même
// article sortirait sur deux lignes.
log("Chargement du catalogue articles…");
await articleCacheService.preload(entreprise).catch(() => {});
const acache = await articleCacheService.getArticles(entreprise);
log(`Catalogue : ${acache.records.length} article(s)`);

const canonNart = (code) => {
  const brut = String(code || "")
    .trim()
    .toUpperCase();
  if (!brut) return "";
  const idx = articleCacheService.lookupNart(acache, brut);
  return idx !== undefined
    ? String(acache.records[idx].NART || "")
        .trim()
        .toUpperCase()
    : brut;
};

// ── Agrégation : article -> zones bipées ─────────────────────────────────
const articles = new Map();
let ignorees = 0;
for (const l of lignes) {
  const brut = String(l.nart || l.eanArticle || "")
    .trim()
    .toUpperCase();
  if (!brut) {
    ignorees += 1;
    continue;
  }
  const cle = canonNart(brut);
  let a = articles.get(cle);
  if (!a) {
    a = {
      cle,
      codeBrut: String(l.nart || l.eanArticle || "").trim(),
      designationBipage: "",
      qteTotale: 0,
      nbLignes: 0,
      zones: new Map(),
      sources: new Set(),
    };
    articles.set(cle, a);
  }
  const qte = Number(l.qteScan) || 0;
  a.qteTotale += qte;
  a.nbLignes += 1;
  if (!a.designationBipage && l.designation) a.designationBipage = l.designation;
  a.sources.add(String(l.source || "dat"));
  const code = String(l.zoneCode || "").trim();
  const type = String(l.zoneType || "").trim();
  const cleZone = `${code.toUpperCase()}|${type.toUpperCase()}`;
  let z = a.zones.get(cleZone);
  if (!z) {
    z = { code, type, qte: 0, nbLignes: 0 };
    a.zones.set(cleZone, z);
  }
  z.qte += qte;
  z.nbLignes += 1;
}
log(
  `Articles distincts bipés : ${articles.size}` +
    (ignorees ? ` (${ignorees} ligne(s) sans code ignorée(s))` : ""),
);

// ── Fiche catalogue + nom du fournisseur ─────────────────────────────────
const nomsFourn = new Map();
const nomFournisseur = async (code) => {
  const c = String(code || "").trim();
  if (!c || c === "0") return "";
  if (nomsFourn.has(c)) return nomsFourn.get(c);
  let nom = "";
  try {
    const f = await fournissCacheService.findByFourn(entreprise, c);
    if (f) nom = String(f.NOM || "").trim();
  } catch {
    nom = "";
  }
  nomsFourn.set(c, nom);
  return nom;
};

const txt = (v) => String(v ?? "").trim();
const rows = [];
for (const a of articles.values()) {
  const idx = articleCacheService.lookupNart(acache, a.cle);
  const rec = idx !== undefined ? acache.records[idx] : null;
  const fourn = rec
    ? txt(
        rec.FOURNISS !== undefined && rec.FOURNISS !== null
          ? rec.FOURNISS
          : rec.FOURN,
      )
    : "";
  rows.push({
    ...a,
    trouve: !!rec,
    nart: rec ? txt(rec.NART) : a.codeBrut,
    design: rec ? txt(rec.DESIGN) : a.designationBipage,
    design2: rec ? txt(rec.DESIGN2) : "",
    gencod: rec ? txt(rec.GENCOD) : "",
    refer: rec ? txt(rec.REFER) : "",
    groupe: rec ? txt(rec.GROUPE) : "",
    fourn,
    // eslint-disable-next-line no-await-in-loop
    fournNom: await nomFournisseur(fourn),
    gism1: rec ? txt(rec.GISM1) : "",
    gism2: rec ? txt(rec.GISM2) : "",
    gism3: rec ? txt(rec.GISM3) : "",
    gism4: rec ? txt(rec.GISM4) : "",
    gism5: rec ? txt(rec.GISM5) : "",
    place: rec ? txt(rec.PLACE) : "",
    gendoubl: rec ? txt(rec.GENDOUBL) : "",
    stock: rec ? articleCacheService.calculateStockTotal(rec) : null,
    s1: rec ? Number(rec.S1) || 0 : null,
    s2: rec ? Number(rec.S2) || 0 : null,
  });
}
rows.sort((a, b) => a.nart.localeCompare(b.nart, "fr", { numeric: true }));

// Ordre des gisements bipés : MAGASIN d'abord, DOCK ensuite, le reste après —
// l'ordre dans lequel on va physiquement vérifier (même règle que la feuille
// d'écarts). À emplacement égal, l'ordre de parcours du code.
const rangEmplacement = (type) => {
  const t = txt(type).toUpperCase();
  return t === "MAGASIN" ? 0 : t === "DOCK" ? 1 : 2;
};
const zonesTriees = (a) =>
  [...a.zones.values()].sort(
    (x, y) =>
      rangEmplacement(x.type) - rangEmplacement(y.type) ||
      x.code.localeCompare(y.code, "fr", { numeric: true }),
  );

// ── Classeur ─────────────────────────────────────────────────────────────
const slug =
  txt(session.nom)
    .replace(/[^\w-]+/g, "_")
    .replace(/^_|_$/g, "") || "inventaire";
const sortie =
  sortieDemandee ||
  path.join(RACINE_DEPOT, `Articles_bipes_par_zone_${trigramme}_${slug}.xlsx`);

const COL_ARTICLE = [
  { header: "NART", key: "nart", width: 10 },
  { header: "DESIGN", key: "design", width: 44 },
  { header: "DESIGN2", key: "design2", width: 24 },
  { header: "FOURN", key: "fourn", width: 8 },
  { header: "FOURNISSEUR NOM", key: "fournNom", width: 28 },
  { header: "REFER", key: "refer", width: 16 },
  { header: "GENCOD", key: "gencod", width: 16 },
  { header: "GROUPE", key: "groupe", width: 10 },
  { header: "GISM1 (magasin)", key: "gism1", width: 12 },
  { header: "GISM2 (dock)", key: "gism2", width: 12 },
  { header: "GISM3", key: "gism3", width: 10 },
  { header: "GISM4", key: "gism4", width: 10 },
  { header: "GISM5", key: "gism5", width: 10 },
  { header: "PLACE", key: "place", width: 10 },
  { header: "STOCK TOTAL", key: "stock", width: 13 },
  { header: "S1", key: "s1", width: 10 },
  { header: "S2", key: "s2", width: 10 },
];

const wb = new ExcelJS.stream.xlsx.WorkbookWriter({
  filename: sortie,
  useStyles: true,
});

const styleEntete = (ws) => {
  const r = ws.getRow(1);
  r.font = { bold: true, color: { argb: "00FFFFFF" } };
  r.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "00305496" } };
  r.alignment = { vertical: "middle", wrapText: true };
  r.height = 28;
  r.commit();
};

// Onglet 1 — une ligne par ARTICLE × GISEMENT BIPÉ (le détail demandé).
const wsDetail = wb.addWorksheet("Articles x zones bipees", {
  views: [{ state: "frozen", xSplit: 2, ySplit: 1 }],
});
wsDetail.columns = [
  ...COL_ARTICLE,
  { header: "EMPLACEMENT BIPÉ", key: "zType", width: 16 },
  { header: "ZONE BIPÉE (code)", key: "zCode", width: 16 },
  { header: "ZONE BIPÉE (libellé)", key: "zLib", width: 34 },
  { header: "QTÉ BIPÉE DANS LA ZONE", key: "zQte", width: 14 },
  { header: "NB LIGNES BIPÉES", key: "zLignes", width: 12 },
  { header: "NB ZONES DE L'ARTICLE", key: "nbZones", width: 12 },
  { header: "QTÉ BIPÉE TOTALE", key: "qteTotale", width: 14 },
  { header: "ARTICLE AU CATALOGUE", key: "trouve", width: 12 },
];
styleEntete(wsDetail);
let nbDetail = 0;
for (const a of rows) {
  const zones = zonesTriees(a);
  for (const z of zones) {
    wsDetail
      .addRow({
        ...a,
        zType: z.type,
        zCode: z.code,
        zLib: libelleZone(z.code, z.type),
        zQte: z.qte,
        zLignes: z.nbLignes,
        nbZones: zones.length,
        qteTotale: a.qteTotale,
        trouve: a.trouve ? "oui" : "NON",
      })
      .commit();
    nbDetail += 1;
  }
}
wsDetail.autoFilter = {
  from: "A1",
  to: { row: 1, column: wsDetail.columns.length },
};
wsDetail.commit();

// Onglet 2 — une ligne par ARTICLE, tous ses gisements bipés en une cellule.
const wsSynthese = wb.addWorksheet("Synthese par article", {
  views: [{ state: "frozen", xSplit: 2, ySplit: 1 }],
});
wsSynthese.columns = [
  ...COL_ARTICLE,
  { header: "NB ZONES BIPÉES", key: "nbZones", width: 12 },
  { header: "QTÉ BIPÉE TOTALE", key: "qteTotale", width: 14 },
  { header: "NB LIGNES BIPÉES", key: "nbLignes", width: 12 },
  { header: "GISEMENTS OÙ L'ARTICLE A ÉTÉ BIPÉ", key: "liste", width: 80 },
  { header: "SOURCES", key: "sources", width: 22 },
  { header: "GENDOUBL (renvoi)", key: "gendoubl", width: 16 },
  { header: "ARTICLE AU CATALOGUE", key: "trouve", width: 12 },
];
styleEntete(wsSynthese);
for (const a of rows) {
  const zones = zonesTriees(a);
  wsSynthese
    .addRow({
      ...a,
      nbZones: zones.length,
      qteTotale: a.qteTotale,
      nbLignes: a.nbLignes,
      liste: zones
        .map((z) => {
          const lib = libelleZone(z.code, z.type);
          return `${z.type ? `${z.type} ` : ""}${z.code}${
            lib ? ` — ${lib}` : ""
          } (${z.qte})`;
        })
        .join(" ; "),
      sources: [...a.sources].sort().join(", "),
      trouve: a.trouve ? "oui" : "NON",
    })
    .commit();
}
wsSynthese.autoFilter = {
  from: "A1",
  to: { row: 1, column: wsSynthese.columns.length },
};
wsSynthese.commit();

// Onglet 3 — provenance des chiffres : sans lui on ne sait plus de quand
// datent les bipages (le snapshot a l'âge de son dernier tour d'export).
const wsInfos = wb.addWorksheet("Informations");
wsInfos.columns = [
  { header: "Information", key: "k", width: 42 },
  { header: "Valeur", key: "v", width: 70 },
];
styleEntete(wsInfos);
const dateFr = (v) => (v ? new Date(v).toLocaleString("fr-FR") : "");
const infos = [
  ["Société", `${trigramme} (${societe})`],
  ["Inventaire", session.nom || "(sans nom)"],
  ["Statut de l'inventaire", session.statut || ""],
  ["Identifiant de session", String(session._id || "")],
  ["Début de l'inventaire", dateFr(session.createdAt)],
  [
    "Source des bipages",
    viaMongo
      ? "MongoDB (lecture directe)"
      : "Snapshot hors ligne déposé par l'agent d'impression",
  ],
  ["Arrêté des bipages (date de l'export source)", dateFr(exporteAt)],
  ["Dernière ligne bipée connue", dateFr(source.resume?.derniereEcriture)],
  ["Lignes de bipage lues", lignes.length],
  ["Lignes sans code (ignorées)", ignorees],
  ["Articles distincts bipés", articles.size],
  ["Articles absents du catalogue", rows.filter((r) => !r.trouve).length],
  ["Lignes de l'onglet « Articles x zones bipees »", nbDetail],
  [
    "Fiche catalogue (article.dbf)",
    `${acache.records.length} articles, lus le ${new Date().toLocaleString("fr-FR")}`,
  ],
  ["Classeur généré le", new Date().toLocaleString("fr-FR")],
];
for (const [k, v] of infos) wsInfos.addRow({ k, v }).commit();
wsInfos.commit();

await wb.commit();
log(`\nClasseur écrit : ${sortie}`);
log(`  onglet « Articles x zones bipees » : ${nbDetail} ligne(s)`);
log(`  onglet « Synthese par article »    : ${rows.length} article(s)`);
await mongoose.connection.close();
