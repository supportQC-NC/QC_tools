// backend/controllers/compositionKgController.js
//
// Module « Composition KG » : l'utilisateur donne un ou plusieurs numéros de
// proforma ; chaque ligne article est confrontée à basecomp.dbf (réf KG →
// composant, QTE = articles par kg) pour détecter les articles vendus au poids
// SANS composition — les « oublis ». Lecture seule, aucune écriture DBF.
// Société injectée via checkEntrepriseAccess (:nomDossierDBF -> req.entreprise).
import asyncHandler from "../middleware/asyncHandler.js";
import { verifierProformas } from "../services/compositionKgService.js";
import {
  genererExcelCompositionKg,
  genererExcelKgNonBipes,
  genererExcelFicheComptage,
} from "../services/compositionKgExcelService.js";
import { genererPdfFicheComptage } from "../services/compositionKgPdfService.js";

// "0306992, 306993 0307001" -> ["0306992", "306993", "0307001"] (max 50 :
// au-delà c'est un usage hors écran, et chaque proforma coûte une passe cache).
const parseNumfacts = (raw) => {
  const liste = String(raw ?? "")
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set(liste)].slice(0, 50);
};

/**
 * @desc   Vérification des proformas contre basecomp.dbf.
 * @route  GET /api/composition-kg/:nomDossierDBF/verifier?numfacts=0306992,0306993
 * @access Private (module composition_kg, read)
 */
const verifierCompositions = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const numfacts = parseNumfacts(req.query.numfacts);
  if (!numfacts.length) {
    res.status(400);
    throw new Error("Donnez au moins un numéro de proforma.");
  }
  const resultat = await verifierProformas(entreprise, numfacts);
  if (!resultat.basecomp.existe) {
    res.status(404);
    throw new Error(
      `Pas de fichier basecomp.dbf pour ${
        entreprise.nomComplet || entreprise.nomDossierDBF
      } : cette société n'a pas de table de composition.`,
    );
  }
  res.json(resultat);
});

/**
 * @desc   Export Excel. Complet par défaut (oubliés + jumelles + non bipés +
 *         détail + synthèse) ; `?seulement=non_bipes` ne sort QUE le mode
 *         inverse (articles couverts par une réf KG absents des proformas).
 * @route  GET /api/composition-kg/:nomDossierDBF/excel?numfacts=...[&seulement=non_bipes]
 * @access Private (module composition_kg, read)
 */
const exportExcel = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const numfacts = parseNumfacts(req.query.numfacts);
  if (!numfacts.length) {
    res.status(400);
    throw new Error("Donnez au moins un numéro de proforma.");
  }
  const resultat = await verifierProformas(entreprise, numfacts);
  if (!resultat.basecomp.existe) {
    res.status(404);
    throw new Error("Pas de fichier basecomp.dbf pour cette société.");
  }
  const seulNonBipes = req.query.seulement === "non_bipes";
  const buffer = seulNonBipes
    ? await genererExcelKgNonBipes(resultat, entreprise, numfacts)
    : await genererExcelCompositionKg(resultat, entreprise);
  const horodatage = new Date().toISOString().slice(0, 10);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="composition_kg_${
      seulNonBipes ? "non_bipes_" : ""
    }${entreprise.nomDossierDBF}_${horodatage}.xlsx"`,
  );
  res.send(Buffer.from(buffer));
});

/**
 * @desc   FICHE DE COMPTAGE : une ligne par article des proformas — réf KG
 *         trouvée → réf + articles/kg et « Compte » grisé (on pèse) ; sinon
 *         « X » dans Poids et « Compte » à remplir (on compte à l'unité).
 * @route  GET /api/composition-kg/:nomDossierDBF/fiche-comptage?numfacts=...&format=excel|pdf
 * @access Private (module composition_kg, read)
 */
const exportFicheComptage = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const numfacts = parseNumfacts(req.query.numfacts);
  if (!numfacts.length) {
    res.status(400);
    throw new Error("Donnez au moins un numéro de proforma.");
  }
  const format = req.query.format === "pdf" ? "pdf" : "excel";
  const resultat = await verifierProformas(entreprise, numfacts);
  if (!resultat.basecomp.existe) {
    res.status(404);
    throw new Error("Pas de fichier basecomp.dbf pour cette société.");
  }
  const horodatage = new Date().toISOString().slice(0, 10);
  if (format === "pdf") {
    const buffer = await genererPdfFicheComptage(resultat, entreprise);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="fiche_comptage_kg_${entreprise.nomDossierDBF}_${horodatage}.pdf"`,
    );
    return res.send(buffer);
  }
  const buffer = await genererExcelFicheComptage(resultat, entreprise);
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="fiche_comptage_kg_${entreprise.nomDossierDBF}_${horodatage}.xlsx"`,
  );
  res.send(Buffer.from(buffer));
});

export { verifierCompositions, exportExcel, exportFicheComptage };
