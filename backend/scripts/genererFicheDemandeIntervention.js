// backend/scripts/genererFicheDemandeIntervention.js
//
// Génère « Fiche_demande_intervention_Infodis.pdf » à la racine du dépôt.
//
// FICHE PAPIER de demande d'intervention : à remplir par un employé SANS
// compte dans l'outil (caisse, magasin, dock…) puis à transmettre au support,
// qui crée le ticket dans le module Tickets Infodis. Une page A4, à imprimer
// en pile et laisser aux comptoirs.
//
//   node backend/scripts/genererFicheDemandeIntervention.js
//
// Charte des documents du dépôt (guides PDF) : Helvetica/WinAnsi, textes sans
// accents, bandeau bleu. Une seule page — aucun pied de page bufferPages,
// donc pas d'exposition au piège des pages blanches.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.resolve(__dirname, "..", "..");
const SORTIE = path.join(RACINE, "Fiche_demande_intervention_Infodis.pdf");

const C = {
  texte: "#1a1a1a",
  gris: "#555555",
  grisClair: "#9a9a9a",
  trait: "#c9c9c9",
  bleu: "#1d4ed8",
  bleuPale: "#eef2ff",
  ambre: "#b45309",
  fondReserve: "#f2f2f4",
};

const A4 = { w: 595.28, h: 841.89 };
const M = 40;
const LARGEUR = A4.w - 2 * M;

const doc = new PDFDocument({
  size: "A4",
  margin: M,
  info: {
    Title: "Fiche de demande d'intervention Infodis",
    Author: "Quincaillerie Caledonienne",
    Subject:
      "Formulaire papier a transmettre au support pour creation d'un ticket Infodis",
  },
});
doc.pipe(fs.createWriteStream(SORTIE));

// ── Primitives de formulaire ─────────────────────────────────────────────────

/** Ligne d'ecriture : etiquette + trait, sur une largeur donnee. */
const champ = (x, y, largeur, etiquette, hauteurTrait = 16) => {
  doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
  doc.text(etiquette.toUpperCase(), x, y, { width: largeur, lineBreak: false });
  const yTrait = y + hauteurTrait + 6;
  doc
    .save()
    .lineWidth(0.8)
    .strokeColor(C.trait)
    .moveTo(x, yTrait)
    .lineTo(x + largeur, yTrait)
    .stroke()
    .restore();
  return yTrait;
};

/** Case a cocher + libelle ; renvoie la largeur occupee. */
const caseACocher = (x, y, libelle, gras = false) => {
  const c = 10;
  doc.save().lineWidth(1).strokeColor(C.texte).rect(x, y, c, c).stroke().restore();
  doc
    .font(gras ? "Helvetica-Bold" : "Helvetica")
    .fontSize(9.5)
    .fillColor(C.texte);
  doc.text(libelle, x + c + 5, y + 1, { lineBreak: false });
  return c + 5 + doc.widthOfString(libelle) + 18;
};

/** Titre de section sur fond bleu pale. */
const section = (y, titre) => {
  doc.save().rect(M, y, LARGEUR, 17).fillColor(C.bleuPale).fill().restore();
  doc.save().rect(M, y, 3, 17).fillColor(C.bleu).fill().restore();
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.bleu);
  doc.text(titre.toUpperCase(), M + 10, y + 4.5, { lineBreak: false });
  return y + 25;
};

/** Zone de redaction lignee. */
const zoneLignee = (y, hauteur, interligne = 17) => {
  for (let ly = y + interligne; ly <= y + hauteur; ly += interligne) {
    doc
      .save()
      .lineWidth(0.7)
      .strokeColor(C.trait)
      .moveTo(M, ly)
      .lineTo(M + LARGEUR, ly)
      .stroke()
      .restore();
  }
  return y + hauteur;
};

// ── Bandeau ──────────────────────────────────────────────────────────────────
doc.save().rect(0, 0, A4.w, 74).fillColor(C.bleu).fill().restore();
doc.font("Helvetica-Bold").fontSize(8.5).fillColor("#c7d2fe");
doc.text("OUTIL EN LIGNE - QUINCAILLERIE CALEDONIENNE", M, 16, { lineBreak: false });
doc.font("Helvetica-Bold").fontSize(17).fillColor("#ffffff");
doc.text("DEMANDE D'INTERVENTION INFODIS", M, 30, { lineBreak: false });
doc.font("Helvetica").fontSize(8.5).fillColor("#dbeafe");
doc.text(
  "Fiche a remplir puis a transmettre au SUPPORT (support@quincaillerie.nc) - le support cree le ticket dans l'outil.",
  M,
  52,
  { width: LARGEUR, lineBreak: false },
);

let y = 92;

// ── 1 · Demandeur ────────────────────────────────────────────────────────────
y = section(y, "1 · Qui demande ?");
const demiL = (LARGEUR - 16) / 2;
champ(M, y, demiL, "Nom et prenom");
champ(M + demiL + 16, y, demiL, "Telephone / poste");
y += 34;
champ(M, y, demiL, "Societe / magasin (QC, DQ, MQ, LD...)");
champ(M + demiL + 16, y, demiL, "Date de la demande");
y += 40;

// ── 2 · Le probleme ──────────────────────────────────────────────────────────
y = section(y, "2 · Le probleme");

doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
doc.text("PRIORITE", M, y, { lineBreak: false });
let x = M + 70;
x += caseACocher(x, y - 1, "Basse");
x += caseACocher(x, y - 1, "Normale");
caseACocher(x, y - 1, "URGENTE (blocage de caisse / magasin)", true);
y += 20;

doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
doc.text("CATEGORIE", M, y, { lineBreak: false });
x = M + 70;
for (const cat of ["Reseau", "Poste de travail", "Imprimante", "Serveur", "Telephonie", "Autre"]) {
  x += caseACocher(x, y - 1, cat);
}
y += 24;

champ(M, y, LARGEUR, "En une phrase : que se passe-t-il ? (ce titre sera repris sur le ticket)");
y += 34;
champ(M, y, demiL, "Poste / materiel concerne (n° de caisse, nom du PC...)");
champ(M + demiL + 16, y, demiL, "Depuis quand ?");
y += 36;

doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
doc.text(
  "DESCRIPTION (ce qui s'affiche, ce qui a deja ete essaye, a quel moment ca se produit...)",
  M,
  y,
  { lineBreak: false },
);
y = zoneLignee(y + 6, 120) + 12;

// Rappels
doc.save().rect(M, y, LARGEUR, 34).fillColor("#fef6e7").fill().restore();
doc.save().rect(M, y, 3, 34).fillColor(C.ambre).fill().restore();
doc.font("Helvetica-Bold").fontSize(8).fillColor(C.ambre);
doc.text("RAPPELS", M + 10, y + 5, { lineBreak: false });
doc.font("Helvetica").fontSize(8.5).fillColor(C.texte);
doc.text(
  "Un probleme = une fiche. Si possible, joindre une photo de l'ecran ou du message d'erreur " +
    "(le support l'attachera au ticket). En cas d'urgence bloquante, appeler le support EN PLUS de la fiche.",
  M + 60,
  y + 5,
  { width: LARGEUR - 72, lineGap: 1.5 },
);
y += 46;

// ── 3 · Reserve au support ───────────────────────────────────────────────────
const hReserve = 108;
doc.save().rect(M, y, LARGEUR, hReserve).fillColor(C.fondReserve).fill().restore();
doc
  .save()
  .lineWidth(0.8)
  .strokeColor(C.grisClair)
  .dash(3, { space: 2 })
  .rect(M, y, LARGEUR, hReserve)
  .stroke()
  .undash()
  .restore();
doc.font("Helvetica-Bold").fontSize(9).fillColor(C.gris);
doc.text("3 · RESERVE AU SUPPORT (ne rien ecrire ici)", M + 10, y + 8, { lineBreak: false });

const yR = y + 30;
const tiers = (LARGEUR - 20 - 32) / 3;
champ(M + 10, yR, tiers, "N° de ticket cree (INF-....-....)");
champ(M + 10 + tiers + 16, yR, tiers, "Cree le");
champ(M + 10 + 2 * (tiers + 16), yR, tiers, "Par (support)");
const yR2 = yR + 36;
doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
doc.text("EMAIL PARTI CHEZ INFODIS :", M + 10, yR2, { lineBreak: false });
let xR = M + 10 + 130;
xR += caseACocher(xR, yR2 - 1, "Oui");
caseACocher(xR, yR2 - 1, "Non (motif au dos)");
champ(M + 10 + 2 * (tiers + 16), yR2 - 16, tiers, "");
doc.font("Helvetica").fontSize(7).fillColor(C.grisClair);
doc.text("fiche a agrafer / classer apres saisie", M + 10 + 2 * (tiers + 16), yR2 + 4, {
  lineBreak: false,
});

// ── Pied (une seule page : ecrit AVANT la marge basse) ──────────────────────
const d = new Date();
const stamp = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
doc.font("Helvetica").fontSize(7.5).fillColor(C.grisClair);
doc.text(
  `Fiche generee le ${stamp} - les categories et priorites correspondent au module Tickets Infodis de l'outil interne.`,
  M,
  A4.h - 62,
  { width: LARGEUR, align: "center", lineBreak: false },
);

doc.end();

console.log(`PDF genere : ${SORTIE}`);
