// backend/services/compositionKgExcelService.js
//
// Export Excel du module « Composition KG » : les OUBLIS d'abord (articles des
// proformas absents de basecomp.dbf), puis le détail complet ligne par ligne
// et une synthèse par proforma. Même moteur exceljs que les autres rapports.
import ExcelJS from "exceljs";

const ENTETE_FILL = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFDCE6F1" },
};

const styliser = (ws, nbCols) => {
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = ENTETE_FILL;
  ws.views = [{ state: "frozen", ySplit: 1 }];
  ws.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: nbCols },
  };
};

const fmtDate = (d) => {
  if (!d) return "";
  const date = d instanceof Date ? d : new Date(d);
  return Number.isNaN(date.getTime())
    ? ""
    : date.toLocaleDateString("fr-FR");
};

// Liens au-delà du premier (kits multi-composants) — cellule texte de secours,
// le premier lien ayant ses propres colonnes NART + QTE numérique.
const fmtAutresLiens = (lien) =>
  (lien || [])
    .slice(1)
    .map((c) => `${c.nart} (${c.qte}/kg)${c.designation ? ` ${c.designation}` : ""}`)
    .join(" | ");

/**
 * @param {object} resultat — la sortie de verifierProformas()
 * @returns {Promise<Buffer>}
 */
export const genererExcelCompositionKg = async (resultat, entreprise) => {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();

  // ── Oubliés (dédupliqués par NART) ─────────────────────────────────────
  const wsOublies = wb.addWorksheet("Oubliés (absents basecomp)");
  wsOublies.columns = [
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Qté cumulée (proformas)", key: "qteTotale", width: 20 },
    { header: "Proformas", key: "proformas", width: 28 },
    // Rapprochement INDICATIF par fiche jumelle (doublons sans GENDOUBL) :
    // la réf KG qui couvre une AUTRE fiche du même produit, avec son QTE en
    // colonne NUMÉRIQUE pour trier/comparer.
    { header: "Réf KG possible", key: "refKg", width: 15 },
    { header: "Articles par kg (QTE)", key: "refKgQte", width: 18 },
    { header: "Via fiche jumelle", key: "refKgVia", width: 45 },
  ];
  styliser(wsOublies, 8);
  resultat.manquants.forEach((m) => {
    const p = (m.refKgPossible || [])[0] || null;
    const row = wsOublies.addRow({
      ...m,
      qteTotale: Number(m.qteTotale) || 0,
      proformas: m.proformas.join(", "),
      refKg: p ? p.nartKg : "",
      refKgQte: p ? Number(p.qte) || 0 : null,
      refKgVia: p ? `${p.viaComposant} ${p.viaDesignation}` : "",
    });
    if (p) {
      row.getCell("refKg").font = { bold: true, color: { argb: "FFB45F06" } };
    }
  });

  // ── Détail ligne par ligne ─────────────────────────────────────────────
  const LIBELLES = {
    ref_kg: "Réf KG (composée)",
    composant: "Composant d'une réf KG",
    manquant: "MANQUANT",
  };
  const wsDetail = wb.addWorksheet("Détail des lignes");
  wsDetail.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Qté proforma", key: "qteProforma", width: 13 },
    { header: "Statut", key: "statut", width: 22 },
    { header: "Réf basecomp liée", key: "lienNart", width: 16 },
    // Colonne NUMÉRIQUE (demande client du 30/11/2026) : le QTE de basecomp —
    // le nombre d'articles par kg — doit se trier/comparer dans Excel, pas
    // vivre concaténé dans une chaîne.
    { header: "Articles par kg (QTE)", key: "articlesParKg", width: 18 },
    { header: "Désignation réf liée", key: "lienDesign", width: 45 },
    { header: "Autres liens · Réf KG possible", key: "autresLiens", width: 50 },
  ];
  styliser(wsDetail, 10);
  resultat.lignes.forEach((l) => {
    const premier = (l.lien || [])[0] || null;
    const possible = (l.refKgPossible || [])[0] || null;
    const row = wsDetail.addRow({
      ...l,
      qteProforma: Number(l.qteProforma) || 0,
      statut: LIBELLES[l.statut] || l.statut,
      lienNart: premier ? premier.nart : "",
      articlesParKg: premier ? Number(premier.qte) || 0 : null,
      lienDesign: premier ? premier.designation : "",
      autresLiens: possible
        ? `Réf KG possible : ${possible.nartKg} (${possible.qte}/kg) via ${possible.viaComposant}`
        : fmtAutresLiens(l.lien),
    });
    if (l.statut === "manquant") {
      row.getCell("statut").font = { bold: true, color: { argb: "FFC00000" } };
    }
  });

  // ── Synthèse par proforma ──────────────────────────────────────────────
  const wsSynth = wb.addWorksheet("Synthèse");
  wsSynth.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "Client / libellé", key: "nom", width: 30 },
    { header: "Observation (TEXTE)", key: "texte", width: 30 },
    { header: "Date", key: "date", width: 12 },
    { header: "Lignes article", key: "nbLignes", width: 14 },
    { header: "Réfs KG", key: "refKg", width: 10 },
    { header: "Composants", key: "composant", width: 12 },
    { header: "Manquants", key: "manquant", width: 12 },
    { header: "Commentaires de la proforma (lignes !)", key: "commentaires", width: 60 },
  ];
  styliser(wsSynth, 9);
  resultat.proformas.forEach((p) =>
    wsSynth.addRow({
      ...p,
      date: fmtDate(p.date),
      commentaires: (p.commentaires || []).join(" | "),
    }),
  );
  const totaux = resultat.proformas.reduce(
    (t, p) => ({
      nbLignes: t.nbLignes + p.nbLignes,
      refKg: t.refKg + p.refKg,
      composant: t.composant + p.composant,
      manquant: t.manquant + p.manquant,
    }),
    { nbLignes: 0, refKg: 0, composant: 0, manquant: 0 },
  );
  const rowTot = wsSynth.addRow({ numfact: "TOTAL", ...totaux });
  rowTot.font = { bold: true };
  if (resultat.introuvables.length) {
    wsSynth.addRow({});
    wsSynth.addRow({
      numfact: `Numéros introuvables : ${resultat.introuvables.join(", ")}`,
    });
  }
  wsSynth.addRow({});
  wsSynth.addRow({
    numfact: `Source : basecomp.dbf de ${
      entreprise.nomComplet || entreprise.nomDossierDBF
    } (${resultat.basecomp.nbLignes} lignes, ${
      resultat.basecomp.nbRefsComposees
    } réfs composées) — généré le ${new Date().toLocaleDateString("fr-FR")}.`,
  });

  return wb.xlsx.writeBuffer();
};
