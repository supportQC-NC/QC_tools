// backend/services/ecartsInventaireService.js
//
// FEUILLE D'ÉCARTS — générateur commun à deux écrans.
//
// L'« inventaire proforma » et le « détail des bipages » posent la même
// question : pour chaque article, quel écart entre la quantité comptée et le
// stock théorique, et combien ça pèse en francs. Seule la SOURCE du comptage
// diffère (lignes de proformas d'un côté, LigneBipage de la session de
// l'autre) ; le regroupement (famille / fournisseur), le seuil, la mise en page
// PDF et le classeur Excel sont identiques.
//
// Ce module porte donc la partie commune, extraite du contrôleur inventaire
// proforma le 09/09/2026. ⚠️ Toute évolution de mise en page vaut pour les DEUX
// écrans : c'est voulu, le client veut « exactement les mêmes fichiers ».
//
// L'appelant fournit des `rows` déjà calculées :
//   { nart, design, refer, gencod, fourn, fournNom, stock, qte, diff, diffval,
//     att, detail? }
import fs from "fs";

/** Formatage entier avec séparateur de milliers = espace simple (rendu PDF OK). */
export const fmtNum = (n) => {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const r = Math.round(n);
  const sign = r < 0 ? "-" : "";
  return sign + Math.abs(r).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
};

/**
 * QUANTITÉS (stock, qté, diff) : les décimales sont CONSERVÉES (3 max, virgule
 * française) — articles vendus au mètre, « 1,5 » ne doit pas sortir « 2 »
 * (constaté le 29/10/2026 sur la fiche de contrôle). Un entier s'affiche
 * exactement comme avec fmtNum ; les montants XPF restent sur fmtNum.
 */
export const fmtQteDoc = (n) => {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const r = Math.round(n * 1000) / 1000;
  const abs = Math.abs(r);
  const ent = Math.trunc(abs);
  const entStr = ent.toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  const frac = Math.round((abs - ent) * 1000) / 1000;
  const fracStr = frac ? String(frac).slice(1).replace(".", ",") : "";
  return (r < 0 ? "-" : "") + entStr + fracStr;
};

/** Dessine le document d'inventaire (PDF paysage, table groupée). */
export const dessinerDocInventaire = async ({
  titre,
  groupes,
  grandTotal,
  groupLabel,
  outPath,
  // Légende du repère ATT : surchargée par les écarts bipage (repère AJ en
  // plus) ; le défaut reste le texte historique de l'inventaire proforma.
  legende,
}) => {
  const mod = await import("pdfkit").catch(() => {
    throw new Error("Module 'pdfkit' introuvable. Lancez : npm i pdfkit");
  });
  const PDFDocument = mod.default;

  const margin = 24;
  // bufferPages : les pages restent en mémoire jusqu'au doc.end(), pour
  // pouvoir y repasser écrire « Page i / n » une fois le total connu —
  // même motif que la fiche de contrôle (ecrirePDF).
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin,
    bufferPages: true,
  });
  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  const left = margin;
  const pageRight = doc.page.width - margin;
  const pageBottom = doc.page.height - margin;

  // STOCK FIGÉ + STOCK LIVE (16/11/2026) : quand les lignes portent
  // `stockLive` (écarts bipage avec stock figé actif), la colonne STOCK
  // devient « STOCK FIGÉ » (la référence du calcul d'écart) et une colonne
  // indicative « STOCK LIVE » (le stock réel, qui continue de bouger avec les
  // ventes) s'intercale. DÉSIGNATION et FOURNISSEUR cèdent la largeur
  // nécessaire ; sans `stockLive` (écran proforma, bipage non figé), la mise
  // en page historique est inchangée.
  const avecLive = groupes.some((g) =>
    (g.rows || []).some((r) => r.stockLive !== undefined),
  );
  // DÉSIGNATION TOUJOURS ENTIÈRE (08/12/2026, demande client) : la colonne
  // est élargie (référence / fournisseur / diffval cèdent quelques points) et
  // le texte PASSE À LA LIGNE dans la cellule au lieu d'être tronqué — la
  // hauteur de ligne s'adapte (voir la boucle des lignes). GENCODE (66) tient
  // ses 13 chiffres en entier à cette taille de police.
  // TITRES D'EN-TÊTE SUR UNE SEULE LIGNE (13/12/2026, demande client) :
  // « FOURN. » et « QTÉ CONTRÔLÉE » sortaient coupés sur deux lignes — leurs
  // colonnes sont élargies (DÉSIGNATION cède la largeur : elle passe à la
  // ligne de toute façon, rien n'est perdu) et drawHeaderRow interdit le
  // retour à la ligne (police réduite au besoin pour les titres restants).
  const COLS = [
    { key: "nart", label: "NART", w: 40, align: "left" },
    { key: "att", label: "ATT", w: 26, align: "center" },
    { key: "design", label: "DÉSIGNATION", w: avecLive ? 174 : 210, align: "left" },
    { key: "refer", label: "RÉFÉRENCE", w: 62, align: "left" },
    { key: "gencod", label: "GENCODE", w: 66, align: "left" },
    { key: "fourn", label: "FOURN.", w: 36, align: "left" },
    { key: "fournNom", label: "FOURNISSEUR", w: avecLive ? 64 : 72, align: "left" },
    { key: "stock", label: avecLive ? "STOCK FIGÉ" : "STOCK", w: 44, align: "right" },
    ...(avecLive
      ? [{ key: "stockLive", label: "STOCK LIVE", w: 44, align: "right" }]
      : []),
    { key: "qte", label: "QTÉ", w: 44, align: "right" },
    { key: "diff", label: "DIFF", w: 46, align: "right" },
    { key: "diffval", label: "DIFF (XPF)", w: 72, align: "right" },
    { key: "ctl", label: "QTÉ CONTRÔLÉE", w: 74, align: "center" },
  ];
  const tableW = COLS.reduce((a, c) => a + c.w, 0);
  const tableRight = left + tableW;
  const ctlW = COLS[COLS.length - 1].w;
  const diffvalW = COLS.find((c) => c.key === "diffval").w;
  const diffvalX = tableRight - ctlW - diffvalW;

  const fit = (text, w) => {
    const s = text == null ? "" : String(text);
    if (doc.widthOfString(s) <= w - 4) return s;
    let t = s;
    while (t.length > 1 && doc.widthOfString(t + "…") > w - 4) t = t.slice(0, -1);
    return t + "…";
  };

  let y = margin;

  const drawHeaderRow = () => {
    const h = 16;
    let x = left;
    doc.rect(left, y, tableW, h).fillAndStroke("#333", "#333");
    doc.fillColor("#fff").font("Helvetica-Bold");
    COLS.forEach((c) => {
      // Jamais de retour à la ligne dans un titre : si le libellé ne tient
      // pas à 8 pt (« STOCK FIGÉ » / « STOCK LIVE » sur 44 pt), la police
      // descend par demi-points jusqu'à 6 pt — jamais de troncature.
      let size = 8;
      doc.fontSize(size);
      while (size > 6 && doc.widthOfString(c.label) > c.w - 4) {
        size -= 0.5;
        doc.fontSize(size);
      }
      doc.text(c.label, x + 2, y + 4, {
        width: c.w - 4,
        align: c.align,
        lineBreak: false,
      });
      x += c.w;
    });
    doc.fillColor("#000");
    y += h;
  };

  const ensureSpace = (need) => {
    if (y + need > pageBottom) {
      doc.addPage();
      y = margin;
      drawHeaderRow();
    }
  };

  // Titre
  doc.font("Helvetica-Bold").fontSize(13).fillColor("#000").text(titre, left, y);
  y += 18;
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor("#444")
    .text(`Généré le ${new Date().toLocaleString("fr-FR")}`, left, y);
  y += 14;
  doc.fillColor("#000");

  drawHeaderRow();

  let premierGroupe = true;
  for (const g of groupes) {
    // SAUT DE PAGE À CHAQUE GROUPE (12/12/2026, demande client) : quel que
    // soit le regroupement choisi (famille, fournisseur, groupe / famille /
    // sous-famille artplus — « (non classé) » compris), chaque groupe commence
    // sur une page neuve. Le premier reste sous le titre ; en mode « Liste de
    // NART » il n'y a qu'un groupe, donc aucun saut.
    if (!premierGroupe) {
      doc.addPage();
      y = margin;
      drawHeaderRow();
    }
    premierGroupe = false;

    // En-tête de groupe
    ensureSpace(16 + 13);
    doc.rect(left, y, tableW, 16).fillAndStroke("#d9d9d9", "#999");
    doc
      .fillColor("#000")
      .font("Helvetica-Bold")
      .fontSize(9)
      .text(
        `${groupLabel} ${g.key}${g.nom ? " — " + g.nom : ""} (${g.rows.length})`,
        left + 4,
        y + 4,
        {
          width: tableW - 8,
        },
      );
    y += 16;

    // Lignes
    for (const r of g.rows) {
      // DÉSIGNATION ENTIÈRE : hauteur de ligne calculée sur le texte réel
      // (2-3 lignes si besoin), plafonnée à 36 pt — au-delà, ellipse de
      // sécurité (jamais atteinte pour les 50 caractères de l'ERP).
      doc.font("Helvetica").fontSize(7.5);
      const designTexte = r.design == null ? "" : String(r.design);
      const designW = COLS.find((c) => c.key === "design").w - 4;
      const hDesign = doc.heightOfString(designTexte, { width: designW });
      const h = Math.max(13, Math.min(Math.ceil(hDesign) + 6, 36));
      ensureSpace(h);
      let x = left;
      doc.strokeColor("#ccc");
      COLS.forEach((c) => {
        doc.rect(x, y, c.w, h).stroke();
        let val = r[c.key];
        if (["stock", "stockLive", "qte", "diff", "diffval"].includes(c.key)) {
          const num = r[c.key];
          // diffval = XPF (entier) ; les quantités gardent leurs décimales.
          val = c.key === "diffval" ? fmtNum(num) : fmtQteDoc(num);
          doc.font("Helvetica").fontSize(7.5);
          if ((c.key === "diff" || c.key === "diffval") && Number.isFinite(num)) {
            doc.fillColor(num > 0 ? "#067d06" : num < 0 ? "#c00" : "#000");
          } else doc.fillColor("#000");
        } else if (c.key === "att" && val) {
          doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#c00");
        } else {
          doc.font("Helvetica").fontSize(7.5).fillColor("#000");
        }
        if (c.key === "design") {
          // Texte complet, multi-ligne — pas de fit().
          doc.text(designTexte, x + 2, y + 3, {
            width: c.w - 4,
            height: h - 5,
            align: c.align,
            ellipsis: true,
          });
        } else {
          doc.text(fit(val == null ? "" : String(val), c.w), x + 2, y + 3, {
            width: c.w - 4,
            align: c.align,
          });
        }
        x += c.w;
      });
      y += h;

      // Sous-lignes "bipé où / combien" (articles sur ≥ 2 proformas)
      if (Array.isArray(r.detail) && r.detail.length) {
        // Cellules DÉSIGNATION → STOCK fusionnées (13/12/2026, demande
        // client) : le texte du gisement (code + libellé du rayon + repère de
        // ligne) déborde sur les colonnes vides au lieu d'être tronqué à la
        // seule largeur de la désignation. Pas de « ↳ » : le glyphe n'existe
        // pas dans la police standard du PDF et sortait en « ! ».
        const iDesign = COLS.findIndex((c) => c.key === "design");
        const iQte = COLS.findIndex((c) => c.key === "qte");
        const wFusion = COLS.slice(iDesign, iQte).reduce((a, c) => a + c.w, 0);
        for (const d of r.detail) {
          const sh = 12;
          ensureSpace(sh);
          // Les sous-lignes proforma portent un numéro de document ; celles
          // des gisements bipés n'en ont pas — pas de parenthèses vides.
          const texte = `   ${d.texte ? d.texte + " " : ""}${
            d.numfact ? `(${d.numfact})` : ""
          }`.trimEnd();
          doc.save();
          doc.rect(left, y, tableW, sh).fill("#f4f1fb");
          doc.restore();
          let xs = left;
          doc.font("Helvetica-Oblique").fontSize(7).fillColor("#555");
          doc.strokeColor("#ddd");
          COLS.forEach((c, i) => {
            // Colonnes couvertes par la cellule fusionnée : pas de bordure
            // verticale, le texte de la désignation passe au-dessus.
            if (i > iDesign && i < iQte) {
              xs += c.w;
              return;
            }
            const w = i === iDesign ? wFusion : c.w;
            doc.rect(xs, y, w, sh).stroke();
            let val = "";
            if (i === iDesign) val = texte;
            else if (c.key === "qte")
              val = d.qte === "" || d.qte == null ? "" : fmtQteDoc(d.qte);
            doc.text(fit(val, w), xs + 2, y + 3, {
              width: w - 4,
              align: c.align,
            });
            xs += c.w;
          });
          y += sh;
        }
        doc.fillColor("#000");
      }
    }

    // Sous-total groupe
    ensureSpace(14);
    doc.rect(left, y, tableW, 14).fillAndStroke("#eee", "#999");
    doc
      .font("Helvetica-Bold")
      .fontSize(8)
      .fillColor("#000")
      .text(`Sous-total ${groupLabel} ${g.key}`, left + 4, y + 4, {
        width: tableW - 100,
      });
    doc
      .fillColor(g.subtotal > 0 ? "#067d06" : g.subtotal < 0 ? "#c00" : "#000")
      .text(
        `${g.subtotal > 0 ? "+" : ""}${fmtNum(g.subtotal)} XPF`,
        diffvalX,
        y + 4,
        { width: diffvalW, align: "right" },
      );
    y += 14;
  }

  // Total général
  ensureSpace(18);
  doc.rect(left, y, tableW, 18).fillAndStroke("#333", "#333");
  doc
    .font("Helvetica-Bold")
    .fontSize(9)
    .fillColor("#fff")
    .text("TOTAL GÉNÉRAL", left + 4, y + 5, { width: tableW - 110 });
  doc.text(
    `${grandTotal > 0 ? "+" : ""}${fmtNum(grandTotal)} XPF`,
    diffvalX,
    y + 5,
    { width: diffvalW, align: "right" },
  );
  y += 22;

  ensureSpace(14);
  doc
    .font("Helvetica")
    .fontSize(7)
    .fillColor("#555")
    .text(
      legende ||
        "ATT : D = doublon (NART présent ≥ 2 fois sur la même proforma) | XX = quantité excédentaire (qté > stock) | C = quantité corrigée après bipage",
      left,
      y,
      { width: tableW },
    );
  doc.fillColor("#000");

  // ---- Numérotation des pages (bas à droite, demande client du 13/12/2026) ----
  // « Page i / n » sur chaque page, total connu seulement à la fin grâce à
  // bufferPages — même mécanique que la fiche de contrôle.
  const pages = doc.bufferedPageRange();
  for (let i = pages.start; i < pages.start + pages.count; i += 1) {
    doc.switchToPage(i);
    // Écrire SOUS la marge basse sans déclencher l'ajout automatique d'une
    // page : pdfkit ajoute une page dès qu'un texte dépasse margins.bottom.
    const margeBasse = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.fillColor("#000").font("Helvetica").fontSize(8);
    doc.text(`Page ${i + 1} / ${pages.count}`, left, doc.page.height - 18, {
      width: pageRight - left,
      align: "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = margeBasse;
  }

  doc.end();
  await new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
};


/**
 * Regroupe les lignes d'écart par famille (2 premiers caractères du NART) ou
 * par fournisseur, avec sous-totaux et total général.
 * `ordre` : tri DANS chaque groupe — "nart" (historique, défaut) ou "design"
 * (désignation alphabétique, demande client du 16/11/2026 ; le NART départage
 * les désignations identiques pour un ordre stable).
 * @returns { groupes, grandTotal, groupLabel }
 */
// Regroupements ARTPLUS (17/11/2026, écarts bipage seulement) : l'appelant a
// pré-rempli `r.artplusKey` (valeur de l'attribut groupe/famille/ss-famille de
// l'article) — ce service n'ouvre jamais artplus lui-même.
const LABELS_ARTPLUS = {
  ap_groupe: "Groupe",
  ap_famille: "Famille",
  ap_sousfamille: "Sous-famille",
};

export const grouperEcarts = (rows, groupBy, ordre = "nart") => {
  const parFournisseur = groupBy === "fournisseur";
  // « Liste de NART » (écarts bipage, 04/12/2026) : les articles saisis par
  // l'utilisateur sortent dans UN SEUL groupe — la liste n'a pas de
  // sous-ensembles naturels, le tri interne (nart/design) suffit.
  const parListeNart = groupBy === "narts";
  const parArtplus = Object.prototype.hasOwnProperty.call(
    LABELS_ARTPLUS,
    groupBy,
  );
  const keyOf = (r) =>
    parListeNart
      ? "saisie"
      : parArtplus
        ? r.artplusKey || "(non classé)"
        : parFournisseur
          ? r.fourn || "—"
          : (r.nart || "").slice(0, 2) || "—";

  const groupsMap = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!groupsMap.has(k))
      groupsMap.set(k, {
        key: k,
        nom: parFournisseur ? r.fournNom || "" : "",
        rows: [],
        subtotal: 0,
      });
    const g = groupsMap.get(k);
    g.rows.push(r);
    g.subtotal += r.diffval;
  }

  const groupes = [...groupsMap.values()].sort((a, b) =>
    String(a.key).localeCompare(String(b.key), "fr", { numeric: true }),
  );
  const parNart = (a, b) => (a.nart || "").localeCompare(b.nart || "", "fr");
  const parDesign = (a, b) =>
    (a.design || "").localeCompare(b.design || "", "fr") || parNart(a, b);
  groupes.forEach((g) =>
    g.rows.sort(ordre === "design" ? parDesign : parNart),
  );

  return {
    groupes,
    grandTotal: rows.reduce((a, r) => a + r.diffval, 0),
    groupLabel: parListeNart
      ? "Liste de NART"
      : parArtplus
        ? LABELS_ARTPLUS[groupBy]
        : parFournisseur
          ? "Fournisseur"
          : "Famille",
  };
};

/**
 * SYNTHÈSE DES ÉCARTS PAR GROUPE (15/12/2026, demande client — « uniquement
 * le total de tous ces écarts ») : UNE LIGNE PAR GROUPE (fournisseur en
 * pratique), sans le détail article — nb d'articles en écart, quantités
 * manquantes / excédentaires cumulées, écart net en valeur XPF. Classement
 * par poids (|écart valeur| décroissant) : les fournisseurs qui pèsent le
 * plus sortent en premier. PDF A4 PORTRAIT, pagination « Page i / n ».
 */
export const dessinerSyntheseEcarts = async ({
  titre,
  groupes,
  groupLabel,
  grandTotal,
  outPath,
}) => {
  const mod = await import("pdfkit").catch(() => {
    throw new Error("Module 'pdfkit' introuvable. Lancez : npm i pdfkit");
  });
  const PDFDocument = mod.default;

  const margin = 24;
  const doc = new PDFDocument({ size: "A4", margin, bufferPages: true });
  const stream = fs.createWriteStream(outPath);
  doc.pipe(stream);

  const left = margin;
  const pageBottom = doc.page.height - margin;

  const COLS = [
    { key: "code", label: "CODE", w: 50, align: "left" },
    { key: "nom", label: (groupLabel || "GROUPE").toUpperCase(), w: 227, align: "left" },
    { key: "articles", label: "ARTICLES", w: 55, align: "right" },
    // Tiret ASCII : U+2212 n'existe pas dans la Helvetica de pdfkit.
    { key: "qteNeg", label: "QTÉ -", w: 60, align: "right" },
    { key: "qtePos", label: "QTÉ +", w: 60, align: "right" },
    { key: "valeur", label: "ÉCART (XPF)", w: 95, align: "right" },
  ];
  const tableW = COLS.reduce((a, c) => a + c.w, 0);

  const fit = (text, w) => {
    const s = text == null ? "" : String(text);
    if (doc.widthOfString(s) <= w - 4) return s;
    let t = s;
    while (t.length > 1 && doc.widthOfString(t + "…") > w - 4) t = t.slice(0, -1);
    return t + "…";
  };

  let y = margin;
  const drawHeaderRow = () => {
    const h = 16;
    let x = left;
    doc.rect(left, y, tableW, h).fillAndStroke("#333", "#333");
    doc.fillColor("#fff").font("Helvetica-Bold").fontSize(8);
    COLS.forEach((c) => {
      doc.text(c.label, x + 2, y + 4, {
        width: c.w - 4,
        align: c.align,
        lineBreak: false,
      });
      x += c.w;
    });
    doc.fillColor("#000");
    y += h;
  };
  const ensureSpace = (need) => {
    if (y + need > pageBottom) {
      doc.addPage();
      y = margin;
      drawHeaderRow();
    }
  };

  doc.font("Helvetica-Bold").fontSize(13).fillColor("#000").text(titre, left, y, {
    width: tableW,
  });
  y = doc.y + 4;
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor("#444")
    .text(`Généré le ${new Date().toLocaleString("fr-FR")}`, left, y);
  y += 14;
  doc.fillColor("#000");
  drawHeaderRow();

  // Une ligne par groupe : agrégats calculés ici (le détail reste aux rows).
  const lignes = groupes
    .map((g) => {
      let qteNeg = 0;
      let qtePos = 0;
      for (const r of g.rows || []) {
        const d = Number(r.diff) || 0;
        if (d < 0) qteNeg += d;
        else qtePos += d;
      }
      return {
        code: g.key,
        nom: g.nom || "",
        articles: (g.rows || []).length,
        qteNeg,
        qtePos,
        valeur: g.subtotal,
      };
    })
    .sort((a, b) => Math.abs(b.valeur) - Math.abs(a.valeur));

  const drawLigne = (l, { total = false } = {}) => {
    const h = 15;
    ensureSpace(h);
    if (total) doc.rect(left, y, tableW, h).fillAndStroke("#e8e8e8", "#999");
    else doc.rect(left, y, tableW, h).stroke("#ccc");
    doc
      .font(total ? "Helvetica-Bold" : "Helvetica")
      .fontSize(8)
      .fillColor("#000");
    let x = left;
    const valeurs = {
      code: l.code,
      nom: fit(l.nom, COLS[1].w),
      articles: fmtNum(l.articles),
      qteNeg: l.qteNeg ? fmtQteDoc(l.qteNeg) : "—",
      qtePos: l.qtePos ? `+${fmtQteDoc(l.qtePos)}` : "—",
      valeur: fmtNum(l.valeur),
    };
    COLS.forEach((c) => {
      doc.text(valeurs[c.key], x + 2, y + 4, {
        width: c.w - 4,
        align: c.align,
        lineBreak: false,
      });
      x += c.w;
    });
    y += h;
  };

  for (const l of lignes) drawLigne(l);
  drawLigne(
    {
      code: "",
      nom: `TOTAL (${lignes.length} ${String(groupLabel || "groupe").toLowerCase()}s)`,
      articles: lignes.reduce((a, l) => a + l.articles, 0),
      qteNeg: lignes.reduce((a, l) => a + l.qteNeg, 0),
      qtePos: lignes.reduce((a, l) => a + l.qtePos, 0),
      valeur: grandTotal,
    },
    { total: true },
  );

  // Pied de page « Page i / n » — même motif bufferPages que le document
  // détaillé. ⚠️ Écrire SOUS la marge basse sans déclencher l'ajout
  // automatique d'une page : pdfkit ajoute une page dès qu'un texte dépasse
  // margins.bottom — on l'abaisse le temps d'écrire.
  const plage = doc.bufferedPageRange();
  for (let i = plage.start; i < plage.start + plage.count; i++) {
    doc.switchToPage(i);
    const margeBasse = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .font("Helvetica")
      .fontSize(7)
      .fillColor("#666")
      .text(
        `Page ${i - plage.start + 1} / ${plage.count}`,
        left,
        doc.page.height - 18,
        { width: tableW, align: "right", lineBreak: false },
      );
    doc.page.margins.bottom = margeBasse;
  }
  doc.end();
  await new Promise((resolve, reject) => {
    stream.on("finish", resolve);
    stream.on("error", reject);
  });
};

/**
 * Classeur Excel de la feuille d'écarts. L'appelant l'envoie lui-même (via
 * `envoyerClasseur`, qui applique les droits « champ par champ »).
 */
export const construireClasseurEcarts = async ({
  titre,
  groupes,
  grandTotal,
  groupLabel,
}) => {
  const ExcelMod = await import("exceljs").catch(() => {
    throw new Error("Module 'exceljs' introuvable. Lancez : npm i exceljs");
  });
  const ExcelJS = ExcelMod.default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Inventaire");

  // Même règle que le PDF : la colonne « STOCK LIVE » n'existe que si les
  // lignes portent `stockLive` (écarts bipage avec stock figé actif) ; la
  // colonne STOCK s'intitule alors « STOCK FIGÉ ». Les indices de cellule
  // suivent la liste (plus aucun numéro en dur : insérer une colonne ne doit
  // jamais décaler silencieusement les autres).
  const avecLive = groupes.some((g) =>
    (g.rows || []).some((r) => r.stockLive !== undefined),
  );
  const COLONNES = [
    { key: "nart", header: "NART", width: 12 },
    { key: "att", header: "ATT", width: 7 },
    { key: "design", header: "DÉSIGNATION", width: 40 },
    { key: "refer", header: "RÉFÉRENCE", width: 16 },
    { key: "gencod", header: "GENCODE", width: 16 },
    { key: "fourn", header: "FOURN.", width: 8 },
    { key: "fournNom", header: "FOURNISSEUR", width: 28 },
    { key: "stock", header: avecLive ? "STOCK FIGÉ" : "STOCK", width: 10 },
    ...(avecLive
      ? [{ key: "stockLive", header: "STOCK LIVE", width: 10 }]
      : []),
    { key: "qte", header: "QTÉ", width: 10 },
    { key: "diff", header: "DIFF", width: 10 },
    { key: "diffval", header: "DIFF (XPF)", width: 16 },
    { key: "ctl", header: "QTÉ CONTRÔLÉE", width: 16 },
  ];
  const nbCols = COLONNES.length;
  // Indice de cellule (1-based) d'une colonne par sa clé.
  const col = (key) => COLONNES.findIndex((c) => c.key === key) + 1;

  ws.columns = COLONNES.map(({ key, width }) => ({ key, width }));

  ws.mergeCells(1, 1, 1, nbCols);
  const tcell = ws.getCell(1, 1);
  tcell.value = titre;
  tcell.font = { bold: true, size: 13 };
  const dcell = ws.getCell(2, 1);
  dcell.value = `Généré le ${new Date().toLocaleString("fr-FR")}`;
  dcell.font = { size: 9, color: { argb: "FF666666" } };

  const numFmt = "#,##0"; // montants XPF (diffval)
  // Quantités : décimales affichées quand il y en a (articles au mètre),
  // entiers inchangés.
  const numFmtQte = "#,##0.###";
  const fontColor = (v) =>
    v > 0
      ? { argb: "FF067D06" }
      : v < 0
        ? { argb: "FFCC0000" }
        : { argb: "FF000000" };

  let rownum = 4;
  const hr = ws.getRow(rownum);
  COLONNES.forEach((c, i) => {
    const cell = hr.getCell(i + 1);
    cell.value = c.header;
    cell.font = { bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF333333" },
    };
    cell.alignment = { horizontal: i + 1 >= col("stock") ? "right" : "left" };
  });
  rownum++;

  for (const g of groupes) {
    ws.mergeCells(rownum, 1, rownum, nbCols);
    const gc = ws.getCell(rownum, 1);
    gc.value = `${groupLabel} ${g.key}${g.nom ? " — " + g.nom : ""} (${g.rows.length})`;
    gc.font = { bold: true };
    gc.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFD9D9D9" },
    };
    rownum++;

    for (const r of g.rows) {
      const row = ws.getRow(rownum);
      row.getCell(col("nart")).value = r.nart;
      const ac = row.getCell(col("att"));
      ac.value = r.att;
      if (r.att)
        ac.font = { bold: true, color: { argb: "FFCC0000" } };
      ac.alignment = { horizontal: "center" };
      row.getCell(col("design")).value = r.design;
      row.getCell(col("refer")).value = r.refer;
      row.getCell(col("gencod")).value = r.gencod;
      row.getCell(col("fourn")).value = r.fourn;
      row.getCell(col("fournNom")).value = r.fournNom;
      const sc = row.getCell(col("stock"));
      sc.value = r.stock;
      sc.numFmt = numFmtQte;
      if (avecLive) {
        const lc = row.getCell(col("stockLive"));
        lc.value = r.stockLive;
        lc.numFmt = numFmtQte;
      }
      const qc = row.getCell(col("qte"));
      qc.value = r.qte;
      qc.numFmt = numFmtQte;
      const dc = row.getCell(col("diff"));
      dc.value = r.diff;
      dc.numFmt = numFmtQte;
      dc.font = { color: fontColor(r.diff) };
      const vc = row.getCell(col("diffval"));
      vc.value = r.diffval;
      vc.numFmt = numFmt;
      vc.font = { color: fontColor(r.diffval) };
      rownum++;

      if (Array.isArray(r.detail) && r.detail.length) {
        for (const d of r.detail) {
          const dr = ws.getRow(rownum);
          dr.getCell(col("design")).value =
            `   ↳ ${d.texte ? d.texte + " " : ""}${d.numfact ? `(${d.numfact})` : ""}`.trimEnd();
          const dq = dr.getCell(col("qte"));
          dq.value = d.qte;
          dq.numFmt = numFmtQte;
          for (let i = 1; i <= nbCols; i++) {
            dr.getCell(i).font = {
              italic: true,
              size: 9,
              color: { argb: "FF666666" },
            };
            dr.getCell(i).fill = {
              type: "pattern",
              pattern: "solid",
              fgColor: { argb: "FFF4F1FB" },
            };
          }
          rownum++;
        }
      }
    }

    const sr = ws.getRow(rownum);
    sr.getCell(1).value = `Sous-total ${groupLabel} ${g.key}`;
    for (let i = 1; i <= nbCols; i++) {
      sr.getCell(i).fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFEFEFEF" },
      };
      sr.getCell(i).font = { bold: true };
    }
    const stc = sr.getCell(col("diffval"));
    stc.value = g.subtotal;
    stc.numFmt = numFmt;
    stc.font = { bold: true, color: fontColor(g.subtotal) };
    rownum++;
  }

  const tr = ws.getRow(rownum);
  tr.getCell(1).value = "TOTAL GÉNÉRAL";
  for (let i = 1; i <= nbCols; i++) {
    tr.getCell(i).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF333333" },
    };
    tr.getCell(i).font = { bold: true, color: { argb: "FFFFFFFF" } };
  }
  const gtc = tr.getCell(col("diffval"));
  gtc.value = grandTotal;
  gtc.numFmt = numFmt;


  return wb;
};

/**
 * Classeur Excel BRUT de la feuille d'écarts (demande client du 09/12/2026) :
 * les MÊMES articles que la feuille groupée (mêmes filtres, même calcul), mais
 * à plat — UNE LIGNE PAR LIGNE BIPÉE (12/12/2026 : plus aucune fusion, même un
 * article bipé deux fois dans le même rayon sort en deux lignes), sans cellule
 * fusionnée, sans bandeau de groupe ni sous-total, avec autofiltre sur les
 * entêtes : l'utilisateur trie et filtre lui-même dans Excel.
 *
 * QTÉ = quantité de CETTE ligne de bipage ; QTÉ TOTALE = toutes lignes
 * confondues. STOCK, DIFF et DIFF (XPF) sont ceux de l'ARTICLE, répétés sur
 * chacune de ses lignes (le stock ERP n'existe pas par gisement) : sommer DIFF
 * dans Excel compterait donc un article multi-lignes plusieurs fois — la
 * colonne QTÉ TOTALE est là pour lever l'ambiguïté. Un article du périmètre
 * jamais bipé (périmètre « stock complet », liste de NART) sort en une ligne
 * sans gisement.
 */
export const construireClasseurEcartsBrut = async ({
  titre,
  rows,
  ordre = "design",
}) => {
  const ExcelMod = await import("exceljs").catch(() => {
    throw new Error("Module 'exceljs' introuvable. Lancez : npm i exceljs");
  });
  const ExcelJS = ExcelMod.default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Écarts (brut)");

  // Mêmes règles de colonnes que le classeur groupé : STOCK LIVE n'existe que
  // si les lignes la portent (stock figé actif), et aucun indice en dur.
  const avecLive = rows.some((r) => r.stockLive !== undefined);
  const COLONNES = [
    // OCCURRENCES = nombre de lignes de l'article sur CE classeur (= nombre de
    // lignes bipées, zones ET répétitions dans un même rayon confondues, 1
    // sinon), répété sur chacune : trié sur une autre colonne, chaque ligne
    // dit toujours « cet article existe N fois ».
    { key: "occurrences", header: "OCCURRENCES", width: 13 },
    { key: "nart", header: "NART", width: 12 },
    { key: "att", header: "ATT", width: 7 },
    { key: "design", header: "DÉSIGNATION", width: 40 },
    { key: "refer", header: "RÉFÉRENCE", width: 16 },
    { key: "gencod", header: "GENCODE", width: 16 },
    { key: "fourn", header: "FOURN.", width: 8 },
    { key: "fournNom", header: "FOURNISSEUR", width: 28 },
    { key: "stock", header: avecLive ? "STOCK FIGÉ" : "STOCK", width: 10 },
    ...(avecLive
      ? [{ key: "stockLive", header: "STOCK LIVE", width: 10 }]
      : []),
    { key: "qte", header: "QTÉ", width: 10 },
    { key: "qteTotale", header: "QTÉ TOTALE", width: 11 },
    { key: "diff", header: "DIFF", width: 10 },
    { key: "diffval", header: "DIFF (XPF)", width: 16 },
    { key: "gisement", header: "GISEMENT", width: 12 },
    // Libellé du rayon (dictionnaire des rayons, demande client 12/12/2026) :
    // le code seul n'évoque rien au contrôleur. Fourni par l'appelant sur
    // zonesBipees[].libelle — vide si inconnu, la colonne reste.
    { key: "rayon", header: "RAYON", width: 26 },
    { key: "emplacement", header: "EMPLACEMENT", width: 13 },
    { key: "ctl", header: "QTÉ CONTRÔLÉE", width: 16 },
  ];
  const nbCols = COLONNES.length;
  const col = (key) => COLONNES.findIndex((c) => c.key === key) + 1;
  ws.columns = COLONNES.map(({ key, width }) => ({ key, width }));

  // Titre et date SANS fusion de cellules (le texte déborde, c'est voulu) :
  // une fusion casserait le tri par autofiltre chez certains lecteurs Excel.
  const tcell = ws.getCell(1, 1);
  tcell.value = titre;
  tcell.font = { bold: true, size: 13 };
  const dcell = ws.getCell(2, 1);
  dcell.value = `Généré le ${new Date().toLocaleString("fr-FR")}`;
  dcell.font = { size: 9, color: { argb: "FF666666" } };

  const numFmt = "#,##0";
  const numFmtQte = "#,##0.###";
  const fontColor = (v) =>
    v > 0
      ? { argb: "FF067D06" }
      : v < 0
        ? { argb: "FFCC0000" }
        : { argb: "FF000000" };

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
    cell.alignment = {
      horizontal:
        i + 1 >= col("stock") && i + 1 < col("gisement") ? "right" : "left",
    };
  });

  // Tri par défaut = celui de l'écran (désignation ou NART), puis gisement :
  // l'autofiltre permet ensuite tous les autres tris.
  const parNart = (a, b) => (a.nart || "").localeCompare(b.nart || "", "fr");
  const parDesign = (a, b) =>
    (a.design || "").localeCompare(b.design || "", "fr") || parNart(a, b);
  const tries = [...rows].sort(ordre === "nart" ? parNart : parDesign);

  let rownum = LIGNE_ENTETES + 1;
  for (const r of tries) {
    // `zonesBipees` est déjà trié (code puis emplacement) par l'appelant.
    const zones =
      Array.isArray(r.zonesBipees) && r.zonesBipees.length
        ? r.zonesBipees
        : [null];
    for (const z of zones) {
      const row = ws.getRow(rownum);
      const oc = row.getCell(col("occurrences"));
      oc.value = zones.length;
      oc.alignment = { horizontal: "center" };
      // Plusieurs emplacements : repère visuel, comme le D de la colonne ATT.
      if (zones.length > 1) oc.font = { bold: true, color: { argb: "FFCC0000" } };
      row.getCell(col("nart")).value = r.nart;
      const ac = row.getCell(col("att"));
      ac.value = r.att;
      if (r.att) ac.font = { bold: true, color: { argb: "FFCC0000" } };
      ac.alignment = { horizontal: "center" };
      row.getCell(col("design")).value = r.design;
      row.getCell(col("refer")).value = r.refer;
      row.getCell(col("gencod")).value = r.gencod;
      row.getCell(col("fourn")).value = r.fourn;
      row.getCell(col("fournNom")).value = r.fournNom;
      const sc = row.getCell(col("stock"));
      sc.value = r.stock;
      sc.numFmt = numFmtQte;
      if (avecLive) {
        const lc = row.getCell(col("stockLive"));
        lc.value = r.stockLive;
        lc.numFmt = numFmtQte;
      }
      const qc = row.getCell(col("qte"));
      qc.value = z ? z.qte : r.qte;
      qc.numFmt = numFmtQte;
      const qt = row.getCell(col("qteTotale"));
      qt.value = r.qte;
      qt.numFmt = numFmtQte;
      const dc = row.getCell(col("diff"));
      dc.value = r.diff;
      dc.numFmt = numFmtQte;
      dc.font = { color: fontColor(r.diff) };
      const vc = row.getCell(col("diffval"));
      vc.value = r.diffval;
      vc.numFmt = numFmt;
      vc.font = { color: fontColor(r.diffval) };
      row.getCell(col("gisement")).value = z ? z.code : "";
      row.getCell(col("rayon")).value = z ? z.libelle || "" : "";
      row.getCell(col("emplacement")).value = z ? z.type : "";
      rownum++;
    }
  }

  // Autofiltre sur les entêtes (tri/filtre dans Excel) + entêtes figées.
  ws.autoFilter = {
    from: { row: LIGNE_ENTETES, column: 1 },
    to: { row: Math.max(LIGNE_ENTETES, rownum - 1), column: nbCols },
  };
  ws.views = [{ state: "frozen", ySplit: LIGNE_ENTETES }];

  return wb;
};
