// backend/controllers/articlesSansPhotoController.js
//
// ARTICLES SANS PHOTO (module `articles_sans_photo_admin`, 09/12/2026).
// Pour chaque société : la liste des articles dont la fiche n'a PAS de photo
// — champ DBF `article.FOTO` ≠ "F" (même convention que le filtre « A une
// photo » de la recherche articles et que `_aPhoto` de l'API partenaire :
// F = photo présente). Sert à piloter les campagnes de prise de vue.
//
// Lecture seule, tout vient du cache articles (articleCacheService) — aucune
// ouverture DBF directe, aucune écriture. Le nom du fournisseur est résolu
// via fournissCacheService (un lookup par CODE distinct, pas par ligne).
//
// Deux sorties :
//   GET /:nomDossierDBF            → synthèse + liste PAGINÉE (l'écran) ;
//   GET /:nomDossierDBF/export     → classeur Excel COMPLET (NART, GENCOD,
//                                    DESIGN, STOCK, REFER, FOURN., FOURNISSEUR),
//                                    envoyé via envoyerClasseur (droits champ
//                                    par champ appliqués).

import asyncHandler from "../middleware/asyncHandler.js";
import articleCacheService from "../services/articleService.js";
import fournissCacheService from "../services/fournissCacheService.js";
import { envoyerClasseur } from "../utils/envoyerClasseur.js";

const safe = (v) => String(v ?? "").trim();

// Collecte des articles sans photo, triés par NART. `search` filtre sur
// NART / GENCOD / DESIGN / REFER (insensible à la casse).
// ⚠️ PÉRIMÈTRE : les NART commençant par « 00 » sont EXCLUS (demande client
// du 09/12/2026, précisée dans la foulée — « ne pas voir ces articles mais
// tous les autres ») : ils sont hors campagne photo. Les compteurs
// (totalArticles) portent sur ce même périmètre, pour que le % de couverture
// reste cohérent.
const collecterSansPhoto = async (entreprise, search = "") => {
  await articleCacheService.preload(entreprise).catch(() => {});
  const cache = await articleCacheService.getArticles(entreprise);
  const q = safe(search).toUpperCase();

  const lignes = [];
  let totalArticles = 0;
  for (const rec of cache.records) {
    const nart = safe(rec.NART);
    if (!nart || nart.startsWith("00")) continue;
    totalArticles += 1;
    // F = photo présente (convention ERP) : tout le reste est « sans photo ».
    if (safe(rec.FOTO).toUpperCase() === "F") continue;
    const ligne = {
      nart,
      gencod: safe(rec.GENCOD),
      design: safe(rec.DESIGN),
      stock: articleCacheService.calculateStockTotal(rec),
      refer: safe(rec.REFER),
      fourn: safe(rec.FOURN),
    };
    if (
      q &&
      ![ligne.nart, ligne.gencod, ligne.design, ligne.refer].some((v) =>
        v.toUpperCase().includes(q),
      )
    ) {
      continue;
    }
    lignes.push(ligne);
  }
  lignes.sort((a, b) => a.nart.localeCompare(b.nart, "fr", { numeric: true }));
  return { lignes, totalArticles };
};

// Nom du fournisseur par CODE — résolu une fois par code distinct.
const resoudreNomsFournisseurs = async (entreprise, lignes) => {
  const noms = new Map();
  for (const l of lignes) {
    if (!l.fourn || noms.has(l.fourn)) continue;
    let nom = "";
    try {
      // eslint-disable-next-line no-await-in-loop
      const f = await fournissCacheService.findByFourn(entreprise, l.fourn);
      if (f) nom = safe(f.NOM);
    } catch {
      nom = "";
    }
    noms.set(l.fourn, nom);
  }
  for (const l of lignes) l.fournNom = noms.get(l.fourn) || "";
};

// GET /api/articles-sans-photo/:nomDossierDBF?search=&page=&limit=
export const getArticlesSansPhoto = asyncHandler(async (req, res) => {
  const { lignes, totalArticles } = await collecterSansPhoto(
    req.entreprise,
    req.query.search,
  );

  const limit = Math.min(500, Math.max(20, Number(req.query.limit) || 100));
  const pages = Math.max(1, Math.ceil(lignes.length / limit));
  const page = Math.min(pages, Math.max(1, Number(req.query.page) || 1));
  const pageLignes = lignes.slice((page - 1) * limit, page * limit);
  await resoudreNomsFournisseurs(req.entreprise, pageLignes);

  res.json({
    totalArticles,
    totalSansPhoto: lignes.length,
    page,
    pages,
    limit,
    lignes: pageLignes,
  });
});

// GET /api/articles-sans-photo/:nomDossierDBF/export?search=
// Classeur COMPLET (pas de pagination) — les filtres de l'écran s'appliquent.
export const exportArticlesSansPhoto = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const { lignes, totalArticles } = await collecterSansPhoto(
    entreprise,
    req.query.search,
  );
  await resoudreNomsFournisseurs(entreprise, lignes);

  const ExcelMod = await import("exceljs").catch(() => {
    throw new Error("Module 'exceljs' introuvable. Lancez : npm i exceljs");
  });
  const ExcelJS = ExcelMod.default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Articles sans photo");

  const COLONNES = [
    { key: "nart", header: "NART", width: 12 },
    { key: "gencod", header: "GENCOD", width: 16 },
    { key: "design", header: "DESIGN", width: 45 },
    { key: "stock", header: "STOCK", width: 10 },
    { key: "refer", header: "REFER", width: 18 },
    { key: "fourn", header: "FOURN.", width: 9 },
    { key: "fournNom", header: "FOURNISSEUR", width: 30 },
  ];
  ws.columns = COLONNES.map(({ key, width }) => ({ key, width }));

  // Titre + date SANS fusion (autofiltre triable, même règle que l'export
  // brut des écarts) ; entêtes en ligne 4, figées.
  const tcell = ws.getCell(1, 1);
  tcell.value = `Articles sans photo — ${entreprise.nom || entreprise.trigramme || ""} (${lignes.length} sur ${totalArticles} articles)`;
  tcell.font = { bold: true, size: 13 };
  const dcell = ws.getCell(2, 1);
  dcell.value = `Généré le ${new Date().toLocaleString("fr-FR")}`;
  dcell.font = { size: 9, color: { argb: "FF666666" } };

  const LIGNE_ENTETES = 4;
  const hr = ws.getRow(LIGNE_ENTETES);
  COLONNES.forEach((c, i) => {
    const cell = hr.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF333333" },
    };
    cell.alignment = { horizontal: c.key === "stock" ? "right" : "left" };
  });

  let rownum = LIGNE_ENTETES + 1;
  for (const l of lignes) {
    const row = ws.getRow(rownum);
    row.getCell(1).value = l.nart;
    row.getCell(2).value = l.gencod;
    row.getCell(3).value = l.design;
    const sc = row.getCell(4);
    sc.value = l.stock;
    // Décimales affichées quand il y en a (articles au mètre), entiers
    // inchangés — jamais d'arrondi.
    sc.numFmt = "#,##0.###";
    row.getCell(5).value = l.refer;
    row.getCell(6).value = l.fourn;
    row.getCell(7).value = l.fournNom;
    rownum += 1;
  }

  ws.autoFilter = {
    from: { row: LIGNE_ENTETES, column: 1 },
    to: { row: Math.max(LIGNE_ENTETES, rownum - 1), column: COLONNES.length },
  };
  ws.views = [{ state: "frozen", ySplit: LIGNE_ENTETES }];

  const base = `articles_sans_photo_${safe(entreprise.trigramme || entreprise.nomDossierDBF).replace(/[^\w-]+/g, "_")}`;
  await envoyerClasseur(req, res, wb, `${base}.xlsx`, {
    "X-Lignes": lignes.length,
  });
});
