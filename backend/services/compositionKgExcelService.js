// backend/services/compositionKgExcelService.js
//
// Export Excel du module « Composition KG » :
//   1. Oubliés — articles des proformas SANS AUCUNE correspondance KG
//      (ni lien basecomp, ni fiche jumelle), avec proforma + numéro de ligne NL ;
//   2. Réf KG via fiche jumelle — rapprochements indicatifs (doublons) ;
//   3. KG non bipés — le mode INVERSE : articles couverts par une réf KG
//      (NART « K… ») absents des proformas données ;
//   4. Détail des lignes — tout, ligne par ligne ;
//   5. Synthèse par proforma.
// Les quantités (QTE basecomp = articles par kg, qtés proforma) sont des
// colonnes NUMÉRIQUES : elles doivent se trier/comparer dans Excel.
import ExcelJS from "exceljs";
import { construireLignesComptage } from "./compositionKgService.js";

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

// Feuille « KG non bipés » (mode inverse) — partagée entre l'export complet et
// l'export dédié : articles couverts par une réf KG absents des proformas.
const ajouterFeuilleNonBipes = (wb, resultat) => {
  const ws = wb.addWorksheet("KG non bipés");
  ws.columns = [
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Réf KG", key: "refKg", width: 12 },
    { header: "Articles par kg (QTE)", key: "refKgQte", width: 18 },
    { header: "Rayon (GISM1)", key: "gism1", width: 14 },
    { header: "Dock (GISM2)", key: "gism2", width: 14 },
    { header: "Stock S1", key: "s1", width: 10 },
  ];
  styliser(ws, 8);
  (resultat.nonBipes || []).forEach((n) => {
    const ref = (n.refsKg || [])[0] || null;
    ws.addRow({
      ...n,
      designation: n.introuvable
        ? "(fiche article introuvable)"
        : n.designation,
      refKg: ref ? ref.nartKg : "",
      refKgQte: ref ? Number(ref.qte) || 0 : null,
      s1: n.s1 == null ? null : Number(n.s1),
    });
  });
  return ws;
};

// Liens au-delà du premier (kits multi-composants).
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

  // ── 1. Oubliés : AUCUNE correspondance KG ──────────────────────────────
  // UNE LIGNE PAR OCCURRENCE SUR LES PROFORMAS (demande client du
  // 30/11/2026) : chaque ligne du classeur porte SA proforma et SON numéro de
  // ligne (prodet.NL) — c'est lui que l'utilisateur pointe sur le papier.
  const wsOublies = wb.addWorksheet("Oubliés (aucune corresp. KG)");
  wsOublies.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "N° ligne proforma", key: "nl", width: 17 },
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Qté", key: "qteProforma", width: 10 },
  ];
  styliser(wsOublies, 6);
  resultat.lignes
    .filter((l) => l.statut === "manquant")
    .forEach((l) =>
      wsOublies.addRow({
        ...l,
        nl: l.nl == null ? null : Number(l.nl),
        qteProforma: Number(l.qteProforma) || 0,
      }),
    );

  // ── 2. Rapprochements indicatifs par fiche jumelle (doublons) ──────────
  const wsJumelles = wb.addWorksheet("Réf KG via fiche jumelle");
  wsJumelles.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "N° ligne proforma", key: "nl", width: 17 },
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Réf KG possible", key: "refKg", width: 15 },
    { header: "Articles par kg (QTE)", key: "refKgQte", width: 18 },
    { header: "Via fiche jumelle", key: "refKgVia", width: 50 },
  ];
  styliser(wsJumelles, 8);
  resultat.lignes
    .filter((l) => l.statut === "jumelle")
    .forEach((l) => {
      const p = (l.refKgPossible || [])[0] || null;
      const row = wsJumelles.addRow({
        ...l,
        refKg: p ? p.nartKg : "",
        refKgQte: p ? Number(p.qte) || 0 : null,
        refKgVia: p ? `${p.viaComposant} ${p.viaDesignation}` : "",
      });
      row.getCell("refKg").font = { bold: true, color: { argb: "FFB45F06" } };
    });

  // ── 3. Mode inverse : couverts par une réf KG mais non bipés ───────────
  ajouterFeuilleNonBipes(wb, resultat);

  // ── 4. Détail ligne par ligne ──────────────────────────────────────────
  const LIBELLES = {
    ref_kg: "Réf KG (composée)",
    composant: "Composant d'une réf KG",
    jumelle: "Réf KG via fiche jumelle",
    manquant: "MANQUANT",
  };
  const wsDetail = wb.addWorksheet("Détail des lignes");
  wsDetail.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "N° ligne proforma", key: "nl", width: 17 },
    { header: "NART", key: "nart", width: 10 },
    { header: "GENCOD", key: "gencod", width: 16 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Qté proforma", key: "qteProforma", width: 13 },
    { header: "Statut", key: "statut", width: 24 },
    { header: "Réf basecomp liée", key: "lienNart", width: 16 },
    { header: "Articles par kg (QTE)", key: "articlesParKg", width: 18 },
    { header: "Désignation réf liée", key: "lienDesign", width: 45 },
    { header: "Autres liens · Réf KG possible", key: "autresLiens", width: 50 },
  ];
  styliser(wsDetail, 11);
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
    } else if (l.statut === "jumelle") {
      row.getCell("statut").font = { bold: true, color: { argb: "FFB45F06" } };
    }
  });

  // ── 5. Synthèse par proforma ───────────────────────────────────────────
  const wsSynth = wb.addWorksheet("Synthèse");
  wsSynth.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "Client / libellé", key: "nom", width: 30 },
    { header: "Observation (TEXTE)", key: "texte", width: 30 },
    { header: "Date", key: "date", width: 12 },
    { header: "Lignes article", key: "nbLignes", width: 14 },
    { header: "Réfs KG", key: "refKg", width: 10 },
    { header: "Composants", key: "composant", width: 12 },
    { header: "Via jumelle", key: "jumelle", width: 12 },
    { header: "Manquants", key: "manquant", width: 12 },
    { header: "Commentaires de la proforma (lignes !)", key: "commentaires", width: 60 },
  ];
  styliser(wsSynth, 10);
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
      jumelle: t.jumelle + (p.jumelle || 0),
      manquant: t.manquant + p.manquant,
    }),
    { nbLignes: 0, refKg: 0, composant: 0, jumelle: 0, manquant: 0 },
  );
  const rowTot = wsSynth.addRow({ numfact: "TOTAL", ...totaux });
  rowTot.font = { bold: true };
  wsSynth.addRow({
    numfact: `KG non bipés : ${(resultat.nonBipes || []).length}`,
  });
  if (resultat.introuvables.length) {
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

/**
 * FICHE DE COMPTAGE (demande client du 30/11/2026) : une ligne par article des
 * proformas. Réf KG trouvée → réf + articles/kg remplis et case « Compte »
 * GRISÉE (l'agent pèse, case « Poids » à remplir) ; sinon → « X » dans Poids
 * (pas de conversion possible) et « Compte » à remplir à l'unité.
 * @returns {Promise<Buffer>}
 */
export const genererExcelFicheComptage = async (resultat, entreprise) => {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const ws = wb.addWorksheet("Fiche de comptage KG");
  ws.columns = [
    { header: "Proforma", key: "numfact", width: 12 },
    { header: "Client", key: "client", width: 26 },
    { header: "Observ", key: "observ", width: 24 },
    { header: "NL", key: "nl", width: 8 },
    { header: "NART", key: "nart", width: 10 },
    { header: "Désignation", key: "designation", width: 55 },
    { header: "Réf KG", key: "refKg", width: 12 },
    { header: "Articles par kg (QTE)", key: "articlesParKg", width: 18 },
    { header: "Poids", key: "poids", width: 14 },
    { header: "Compte", key: "compte", width: 14 },
  ];
  styliser(ws, 10);
  const GRIS = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFBFBFBF" },
  };
  construireLignesComptage(resultat).forEach((l) => {
    const row = ws.addRow({
      ...l,
      nl: l.nl == null ? null : Number(l.nl),
      poids: l.match ? "" : "X",
    });
    // Cases à remplir au stylo : bordure visible.
    ["poids", "compte"].forEach((k) => {
      row.getCell(k).border = {
        top: { style: "thin" },
        bottom: { style: "thin" },
        left: { style: "thin" },
        right: { style: "thin" },
      };
    });
    if (l.match) {
      // KG trouvé : on PÈSE — la case « Compte » est neutralisée.
      row.getCell("compte").fill = GRIS;
    } else {
      row.getCell("poids").alignment = { horizontal: "center" };
    }
  });
  return wb.xlsx.writeBuffer();
};

/**
 * Export DÉDIÉ au mode inverse : un classeur ne contenant QUE les articles
 * couverts par une réf KG mais absents des proformas données.
 * @param {object} resultat — la sortie de verifierProformas()
 * @returns {Promise<Buffer>}
 */
export const genererExcelKgNonBipes = async (resultat, entreprise, numfacts) => {
  const wb = new ExcelJS.Workbook();
  wb.created = new Date();
  const ws = ajouterFeuilleNonBipes(wb, resultat);
  ws.addRow({});
  ws.addRow({
    nart: `${(resultat.nonBipes || []).length} article(s) avec réf KG non bipé(s) — proformas vérifiées : ${(numfacts || []).join(", ")} — ${
      entreprise.nomComplet || entreprise.nomDossierDBF
    }, généré le ${new Date().toLocaleDateString("fr-FR")}.`,
  });
  return wb.xlsx.writeBuffer();
};
