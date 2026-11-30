// backend/services/compositionKgPdfService.js
//
// FICHE DE COMPTAGE KG en PDF (A4 paysage) — même contenu que l'export Excel
// (`construireLignesComptage`, un seul endroit décide) : réf KG trouvée → réf
// + articles/kg imprimés et case « Compte » GRISÉE (l'agent pèse, case
// « Poids » vide à remplir) ; sinon → « X » dans Poids et « Compte » à remplir.
import { construireLignesComptage } from "./compositionKgService.js";

// ⚠️ PAS de colonnes RÉF KG / ART-PAR-KG sur le PDF (demande client du
// 30/11/2026) : la fiche papier sert à peser/compter, la conversion reste dans
// l'EXCEL. La règle « compte grisé si réf KG trouvée » s'applique toujours.
const COLS = [
  { key: "numfact", label: "PROFORMA", w: 55, align: "left" },
  { key: "client", label: "CLIENT", w: 100, align: "left" },
  { key: "observ", label: "OBSERV", w: 85, align: "left" },
  { key: "nl", label: "NL", w: 30, align: "center" },
  { key: "nart", label: "NART", w: 55, align: "left" },
  { key: "designation", label: "DÉSIGNATION", w: 270, align: "left" },
  // Cases de saisie manuscrite : larges, c'est leur raison d'être.
  { key: "poids", label: "POIDS", w: 90, align: "center" },
  { key: "compte", label: "COMPTE", w: 90, align: "center" },
];

/** Tronque un texte avec … pour qu'il tienne dans maxWidth (police courante). */
const fitText = (doc, text, maxWidth) => {
  const str = text == null ? "" : String(text);
  if (!str) return "";
  if (doc.widthOfString(str) <= maxWidth) return str;
  let t = str;
  while (t.length > 1 && doc.widthOfString(t + "…") > maxWidth) {
    t = t.slice(0, -1);
  }
  return t + "…";
};

/**
 * @returns {Promise<Buffer>}
 */
export const genererPdfFicheComptage = async (resultat, entreprise) => {
  const mod = await import("pdfkit").catch(() => {
    throw new Error("Module 'pdfkit' introuvable. Lancez : npm i pdfkit (backend).");
  });
  const PDFDocument = mod.default;

  const margin = 30;
  // bufferPages : repasser écrire « Page i / n » une fois le total connu.
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin,
    bufferPages: true,
  });
  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const fini = new Promise((resolve) => doc.on("end", resolve));

  const left = margin;
  const right = doc.page.width - margin;
  const tableWidth = COLS.reduce((s, c) => s + c.w, 0);
  // Lignes hautes : POIDS et COMPTE se remplissent AU STYLO.
  const rowH = 20;
  const headH = 16;

  let y = margin;

  const titre = () => {
    doc
      .font("Helvetica-Bold")
      .fontSize(14)
      .text("FICHE DE COMPTAGE KG", left, y, {
        width: right - left,
        align: "center",
      });
    y += 20;
    doc
      .font("Helvetica")
      .fontSize(9)
      .text(
        `${entreprise.nomComplet || entreprise.nomDossierDBF} — ${new Date().toLocaleDateString("fr-FR")} — réf KG trouvée : PESER (compte grisé) · « X » dans Poids : COMPTER à l'unité`,
        left,
        y,
        { width: right - left, align: "center" },
      );
    y += 18;
  };

  const drawHeader = () => {
    let x = left;
    doc.rect(left, y, tableWidth, headH).fillAndStroke("#e8e8e8", "#000");
    doc.fillColor("#000").font("Helvetica-Bold").fontSize(8);
    COLS.forEach((c) => {
      doc.text(c.label, x + 2, y + 5, { width: c.w - 4, align: c.align });
      x += c.w;
    });
    y += headH;
  };

  titre();
  drawHeader();

  const lignes = construireLignesComptage(resultat);
  // Une proforma par page (demande client du 01/12/2026) : les lignes arrivent
  // triées par NUMFACT, chaque changement ouvre une nouvelle page — l'agent
  // traite un document à la fois, sans lignes d'un autre en bas de feuille.
  let numfactPrec = null;
  for (const l of lignes) {
    const changeProforma = numfactPrec !== null && l.numfact !== numfactPrec;
    numfactPrec = l.numfact;
    if (changeProforma || y + rowH > doc.page.height - margin - 20) {
      doc.addPage();
      y = margin;
      drawHeader();
    }
    doc.font("Helvetica").fontSize(8);
    let x = left;
    doc.strokeColor("#999");
    COLS.forEach((c) => {
      // Case COMPTE grisée quand la réf KG existe : on pèse, on ne compte pas.
      if (c.key === "compte" && l.match) {
        doc.save();
        doc.rect(x, y, c.w, rowH).fill("#bfbfbf");
        doc.restore();
      }
      doc.rect(x, y, c.w, rowH).stroke();
      const brut =
        c.key === "poids"
          ? l.match
            ? ""
            : "X"
          : c.key === "compte"
            ? ""
            : l[c.key] == null
              ? ""
              : String(l[c.key]);
      if (brut) {
        doc
          .fillColor("#000")
          .text(fitText(doc, brut, c.w - 4), x + 2, y + 6, {
            width: c.w - 4,
            align: c.align,
            lineBreak: false,
          });
      }
      x += c.w;
    });
    doc.strokeColor("#000");
    y += rowH;
  }

  // Numérotation des pages (même mécanique que les fiches de contrôle).
  const pages = doc.bufferedPageRange();
  for (let i = pages.start; i < pages.start + pages.count; i += 1) {
    doc.switchToPage(i);
    const margeBasse = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc
      .fillColor("#000")
      .font("Helvetica")
      .fontSize(8)
      .text(`Page ${i + 1} / ${pages.count}`, left, doc.page.height - 18, {
        width: right - left,
        align: "right",
        lineBreak: false,
      });
    doc.page.margins.bottom = margeBasse;
  }

  doc.end();
  await fini;
  return Buffer.concat(chunks);
};
