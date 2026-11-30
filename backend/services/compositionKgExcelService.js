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

// « 123456 ×250/kg, 123457 ×100/kg » — lisible dans une cellule unique.
const fmtLien = (lien) =>
  (lien || [])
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
  ];
  styliser(wsOublies, 5);
  resultat.manquants.forEach((m) =>
    wsOublies.addRow({ ...m, proformas: m.proformas.join(", ") }),
  );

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
    { header: "Lien basecomp (NART, articles/kg)", key: "lien", width: 60 },
  ];
  styliser(wsDetail, 7);
  resultat.lignes.forEach((l) => {
    const row = wsDetail.addRow({
      ...l,
      statut: LIBELLES[l.statut] || l.statut,
      lien: fmtLien(l.lien),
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
