// backend/scripts/genererFichesRetour.js
//
// Génère les QUATRE fiches papier de remontée utilisateur (13/12/2026,
// demande client), déposées À LA RACINE du dépôt :
//
//   · Fiche_Bug_Inventaire.pdf          — signaler un problème du module
//     Inventaire par zones (écrans web + collecteur) ;
//   · Fiche_Proposition_Inventaire.pdf  — proposer une amélioration du
//     module Inventaire ;
//   · Fiche_Bug_Application.pdf         — signaler un problème n'importe où
//     dans QC Tools ou sur les collecteurs ;
//   · Fiche_Proposition_Application.pdf — proposer une amélioration générale.
//
//   node backend/scripts/genererFichesRetour.js
//
// A4 portrait, à remplir AU STYLO : cases à cocher dessinées, lignes
// d'écriture espacées, cadre réservé au support en pied de page.
// Helvetica = police standard PDF (WinAnsi) : pas de pictogrammes Unicode.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.resolve(__dirname, "..", "..");

const MARGE = 40;
const LARGEUR = 595.28; // A4 portrait
const DROITE = LARGEUR - MARGE;
const GRIS = "#555555";
const TRAIT = "#9a9a9a";
const TRAIT_CLAIR = "#c8c8c8";

// ── Petit atelier de mise en page ───────────────────────────────────────────
const atelier = (doc) => {
  let y = MARGE;

  const enTete = (titre, sousTitre) => {
    doc.rect(MARGE, y, DROITE - MARGE, 54).lineWidth(1.2).stroke("#000");
    doc
      .font("Helvetica-Bold")
      .fontSize(15)
      .fillColor("#000")
      .text(titre, MARGE + 12, y + 9, { width: DROITE - MARGE - 24 });
    doc
      .font("Helvetica")
      .fontSize(9.5)
      .fillColor(GRIS)
      .text(sousTitre, MARGE + 12, y + 31, { width: DROITE - MARGE - 24 });
    doc.fillColor("#000");
    y += 54 + 10;
  };

  const section = (titre) => {
    y += 4;
    doc.font("Helvetica-Bold").fontSize(10.5).fillColor("#000");
    doc.text(titre, MARGE, y);
    y += 14;
    doc
      .moveTo(MARGE, y - 2)
      .lineTo(DROITE, y - 2)
      .lineWidth(0.8)
      .stroke(TRAIT);
    y += 4;
  };

  // Un (ou plusieurs) champ(s) « Libellé : ______ » sur UNE ligne, répartis.
  const champs = (liste) => {
    const h = 16;
    const totalPoids = liste.reduce((s, c) => s + (c.poids || 1), 0);
    let x = MARGE;
    doc.font("Helvetica").fontSize(9).fillColor("#000");
    for (const c of liste) {
      const largeur = ((DROITE - MARGE) * (c.poids || 1)) / totalPoids;
      const libelle = `${c.libelle} : `;
      doc.text(libelle, x, y + 3, { lineBreak: false });
      const lx = x + doc.widthOfString(libelle) + 2;
      doc
        .moveTo(lx, y + h - 3)
        .lineTo(x + largeur - 8, y + h - 3)
        .lineWidth(0.7)
        .stroke(TRAIT_CLAIR);
      x += largeur;
    }
    y += h + 2;
  };

  // Rangée de cases à cocher : libellé d'amorce puis cases.
  const cases = (amorce, options, { autreLigne = 0 } = {}) => {
    doc.font("Helvetica").fontSize(9).fillColor("#000");
    let x = MARGE;
    if (amorce) {
      doc.font("Helvetica-Bold").text(`${amorce} `, x, y + 3, { lineBreak: false });
      x += doc.widthOfString(`${amorce} `) + 4;
      doc.font("Helvetica");
    }
    for (const opt of options) {
      const largeurOpt = 11 + 4 + doc.widthOfString(opt) + 14;
      if (x + largeurOpt > DROITE) {
        y += 17;
        x = MARGE + 10;
      }
      doc.rect(x, y + 2.5, 10, 10).lineWidth(0.9).stroke("#000");
      doc.text(opt, x + 14, y + 3, { lineBreak: false });
      x += largeurOpt;
    }
    if (autreLigne > 0) {
      const lx = x + 2;
      if (lx < DROITE - 40) {
        doc
          .moveTo(lx, y + 12)
          .lineTo(DROITE, y + 12)
          .lineWidth(0.7)
          .stroke(TRAIT_CLAIR);
      }
    }
    y += 17;
  };

  // Zone d'écriture : libellé (gras) + aide éventuelle, puis n lignes réglées.
  const ecriture = (libelle, nLignes, aide = "") => {
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor("#000");
    doc.text(libelle, MARGE, y, { lineBreak: false });
    if (aide) {
      const lx = MARGE + doc.widthOfString(libelle) + 6;
      doc
        .font("Helvetica-Oblique")
        .fontSize(8)
        .fillColor(GRIS)
        .text(aide, lx, y + 1.5, { width: DROITE - lx, lineBreak: false });
      doc.fillColor("#000");
    }
    y += 14;
    for (let i = 0; i < nLignes; i++) {
      y += 14;
      doc
        .moveTo(MARGE, y)
        .lineTo(DROITE, y)
        .lineWidth(0.7)
        .stroke(TRAIT_CLAIR);
      y += 3;
    }
    y += 2;
  };

  // Cadre réservé au support, ANCRÉ en bas de page.
  const cadreSupport = (lignes) => {
    const hCadre = 26 + lignes.length * 19 + 8;
    const yCadre = 842 - MARGE - hCadre;
    doc
      .rect(MARGE, yCadre, DROITE - MARGE, hCadre)
      .lineWidth(1)
      .dash(3, { space: 2 })
      .stroke("#000")
      .undash();
    doc
      .font("Helvetica-Bold")
      .fontSize(9.5)
      .fillColor("#000")
      .text("CADRE RÉSERVÉ AU SUPPORT — ne rien écrire ici", MARGE + 10, yCadre + 8);
    let yy = yCadre + 26;
    doc.font("Helvetica").fontSize(9);
    for (const ligne of lignes) {
      let x = MARGE + 10;
      const totalPoids = ligne.reduce((s, c) => s + (c.poids || 1), 0);
      for (const c of ligne) {
        const largeur = ((DROITE - MARGE - 20) * (c.poids || 1)) / totalPoids;
        if (c.cases) {
          doc.font("Helvetica-Bold").text(`${c.libelle} : `, x, yy, { lineBreak: false });
          let cx = x + doc.widthOfString(`${c.libelle} : `) + 4;
          doc.font("Helvetica");
          for (const opt of c.cases) {
            doc.rect(cx, yy - 0.5, 9, 9).lineWidth(0.8).stroke("#000");
            doc.text(opt, cx + 12, yy, { lineBreak: false });
            cx += 12 + doc.widthOfString(opt) + 12;
          }
        } else {
          const libelle = `${c.libelle} : `;
          doc.text(libelle, x, yy, { lineBreak: false });
          doc
            .moveTo(x + doc.widthOfString(libelle) + 2, yy + 10)
            .lineTo(x + largeur - 8, yy + 10)
            .lineWidth(0.7)
            .stroke(TRAIT_CLAIR);
        }
        x += largeur;
      }
      yy += 19;
    }
  };

  const note = (texte) => {
    doc
      .font("Helvetica-Oblique")
      .fontSize(8)
      .fillColor(GRIS)
      .text(texte, MARGE, y, { width: DROITE - MARGE });
    y += doc.heightOfString(texte, { width: DROITE - MARGE }) + 4;
    doc.fillColor("#000");
  };

  return { enTete, section, champs, cases, ecriture, cadreSupport, note };
};

const genererFiche = (nomFichier, construire) =>
  new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: MARGE });
    const chemin = path.join(RACINE, nomFichier);
    const flux = fs.createWriteStream(chemin);
    doc.pipe(flux);
    construire(atelier(doc), doc);
    doc.end();
    flux.on("finish", () => {
      console.log(`OK  ${nomFichier}`);
      resolve();
    });
    flux.on("error", reject);
  });

// Identité du déclarant — commune aux quatre fiches.
const blocIdentite = (a) => {
  a.section("Qui remplit cette fiche ?");
  a.champs([
    { libelle: "Nom / Prénom", poids: 2 },
    { libelle: "Société / magasin", poids: 1.4 },
  ]);
  a.champs([
    { libelle: "Date", poids: 1 },
    { libelle: "Heure", poids: 1 },
    { libelle: "Téléphone / poste", poids: 1.6 },
  ]);
};

// ── Fiche 1 — BUG, module Inventaire ────────────────────────────────────────
const bugInventaire = (a) => {
  a.enTete(
    "SIGNALEMENT DE PROBLÈME — Module Inventaire",
    "Écrans web Inventaire Zones et collecteur (comptage, fiches, écarts). Une fiche par problème. Remettez-la au support avec vos captures ou fiches papier.",
  );
  blocIdentite(a);

  a.section("Où est le problème ?");
  a.cases("Écran web :", [
    "Progression",
    "Détail des bipages",
    "Fiches de contrôle",
    "Écarts",
    "Vérif point rouge",
    "Autre",
  ], { autreLigne: 1 });
  a.cases("Collecteur :", ["Comptage de zone", "Hors ligne", "Dépôt", "Autre"], {
    autreLigne: 1,
  });
  a.champs([
    { libelle: "N° / nom du collecteur", poids: 1 },
    { libelle: "Inventaire (nom ou date)", poids: 1.4 },
  ]);

  a.section("Contexte du comptage");
  a.champs([
    { libelle: "Zone(s) concernée(s)", poids: 1.6 },
    { libelle: "Emplacement (MAGASIN / DOCK / ...)", poids: 1.4 },
  ]);
  a.cases("Phase :", ["Papillonnage", "Bipage", "Contrôle", "Vérification"]);
  a.ecriture(
    "Article(s) concerné(s)",
    2,
    "NART ou gencode, un par ligne si possible — c'est ce qui permet de retrouver la ligne exacte.",
  );

  a.section("Le problème");
  a.ecriture("Ce qui s'est passé", 4, "Décrivez ce que vous avez vu à l'écran ou sur le papier.");
  a.ecriture("Ce qui aurait dû se passer", 2);
  a.ecriture("Comment le reproduire", 3, "Étape par étape : 1. ... 2. ... 3. ...");
  a.cases("Fréquence :", ["À chaque fois", "Souvent", "Une seule fois"]);
  a.cases("Gravité :", [
    "Bloquant (comptage arrêté)",
    "Gênant (on contourne)",
    "Mineur",
  ]);
  a.cases("Joint à cette fiche :", [
    "Capture d'écran",
    "Fiche de contrôle papier",
    "Export / photo",
    "Rien",
  ]);

  a.cadreSupport([
    [
      { libelle: "Reçue le", poids: 1 },
      { libelle: "Par", poids: 1 },
      { libelle: "Reproduit", cases: ["Oui", "Non"], poids: 1.2 },
    ],
    [{ libelle: "Diagnostic / correctif", poids: 1 }],
    [
      { libelle: "Corrigé le", poids: 1 },
      { libelle: "Déployé le", poids: 1 },
      { libelle: "Utilisateur prévenu", cases: ["Oui"], poids: 1 },
    ],
  ]);
};

// ── Fiche 2 — PROPOSITION, module Inventaire ────────────────────────────────
const propositionInventaire = (a) => {
  a.enTete(
    "PROPOSITION D'AMÉLIORATION — Module Inventaire",
    "Une idée pour compter plus vite, plus juste ou plus simplement ? Décrivez d'abord le problème vécu, puis votre idée. Une fiche par proposition.",
  );
  blocIdentite(a);

  a.section("Sur quoi porte l'idée ?");
  a.cases("Écran web :", [
    "Progression",
    "Détail des bipages",
    "Fiches de contrôle",
    "Écarts",
    "Vérif point rouge",
    "Autre",
  ], { autreLigne: 1 });
  a.cases("Collecteur :", ["Comptage de zone", "Hors ligne", "Dépôt", "Autre"], {
    autreLigne: 1,
  });

  a.section("Le besoin");
  a.ecriture(
    "Aujourd'hui, qu'est-ce qui est long, pénible ou source d'erreur ?",
    4,
    "Racontez une situation réelle vécue pendant l'inventaire.",
  );
  a.ecriture("Combien de fois cela arrive-t-il ?", 1, "Par jour, par zone, par inventaire...");

  a.section("La proposition");
  a.ecriture("Mon idée", 5, "Décrivez ce que l'écran ou le collecteur devrait faire.");
  a.cases("Qui en profiterait ?", [
    "Agents collecteur",
    "Bureau / pilotage",
    "Responsables",
    "Tout le monde",
  ]);
  a.cases("Gain principal attendu :", [
    "Temps",
    "Moins d'erreurs",
    "Lisibilité",
    "Autre",
  ], { autreLigne: 1 });
  a.cases("Souhait :", [
    "Avant le prochain inventaire",
    "Quand c'est possible",
    "Simple idée à discuter",
  ]);

  a.cadreSupport([
    [
      { libelle: "Reçue le", poids: 1 },
      { libelle: "Par", poids: 1 },
      { libelle: "Faisable", cases: ["Oui", "Non", "À creuser"], poids: 1.6 },
    ],
    [{ libelle: "Analyse / arbitrage", poids: 1 }],
    [
      { libelle: "Décision", cases: ["Acceptée", "Refusée", "Reportée"], poids: 1.6 },
      { libelle: "Prévue pour", poids: 1 },
    ],
  ]);
};

// ── Fiche 3 — BUG, application & collecteurs ────────────────────────────────
const bugApplication = (a) => {
  a.enTete(
    "SIGNALEMENT DE PROBLÈME — QC Tools & collecteurs",
    "Tous les modules de l'application web et des collecteurs. Une fiche par problème. Plus la description est précise, plus vite c'est corrigé.",
  );
  blocIdentite(a);

  a.section("Où est le problème ?");
  a.cases("Domaine :", [
    "Terrain (réappro / prépa / réception / bipage)",
    "Inventaire",
    "Données",
    "Analyse",
  ]);
  a.cases("", [
    "Communication / mailing",
    "Commercial",
    "Administration",
    "Étiquettes",
    "Autre",
  ], { autreLigne: 1 });
  a.champs([{ libelle: "Écran ou menu exact (tel qu'affiché)", poids: 1 }]);
  a.cases("Matériel :", [
    "Poste web (navigateur)",
    "Collecteur (QcApp)",
    "Imprimante",
    "Autre",
  ], { autreLigne: 1 });
  a.champs([
    { libelle: "N° / nom du collecteur ou du poste", poids: 1.3 },
    { libelle: "Date et heure du problème", poids: 1 },
  ]);

  a.section("Le problème");
  a.ecriture("Ce qui s'est passé", 5, "Décrivez ce que vous avez vu, et ce que vous faisiez juste avant.");
  a.ecriture("Ce qui aurait dû se passer", 2);
  a.ecriture("Comment le reproduire", 3, "Étape par étape : 1. ... 2. ... 3. ...");
  a.ecriture("Message d'erreur affiché", 2, "Recopiez-le mot à mot s'il y en a un.");
  a.cases("Fréquence :", ["À chaque fois", "Souvent", "Une seule fois"]);
  a.cases("Gravité :", [
    "Bloquant (travail arrêté)",
    "Gênant (on contourne)",
    "Mineur",
  ]);

  a.cadreSupport([
    [
      { libelle: "Reçue le", poids: 1 },
      { libelle: "Par", poids: 1 },
      { libelle: "Reproduit", cases: ["Oui", "Non"], poids: 1.2 },
    ],
    [{ libelle: "Diagnostic / correctif", poids: 1 }],
    [
      { libelle: "Corrigé le", poids: 1 },
      { libelle: "Déployé le", poids: 1 },
      { libelle: "Utilisateur prévenu", cases: ["Oui"], poids: 1 },
    ],
  ]);
};

// ── Fiche 4 — PROPOSITION, application & collecteurs ────────────────────────
const propositionApplication = (a) => {
  a.enTete(
    "PROPOSITION D'AMÉLIORATION — QC Tools & collecteurs",
    "Une idée pour n'importe quel module de l'application ou des collecteurs. Décrivez d'abord le problème vécu, puis votre idée. Une fiche par proposition.",
  );
  blocIdentite(a);

  a.section("Sur quoi porte l'idée ?");
  a.cases("Domaine :", [
    "Terrain (réappro / prépa / réception / bipage)",
    "Inventaire",
    "Données",
    "Analyse",
  ]);
  a.cases("", [
    "Communication / mailing",
    "Commercial",
    "Administration",
    "Étiquettes",
    "Autre",
  ], { autreLigne: 1 });
  a.champs([{ libelle: "Écran ou menu concerné (s'il existe déjà)", poids: 1 }]);

  a.section("Le besoin");
  a.ecriture(
    "Aujourd'hui, qu'est-ce qui est long, pénible ou source d'erreur ?",
    4,
    "Racontez une situation réelle : qui, quand, combien de temps perdu.",
  );
  a.ecriture("Combien de fois cela arrive-t-il ?", 1, "Par jour, par semaine, par mois...");

  a.section("La proposition");
  a.ecriture("Mon idée", 6, "Décrivez ce que l'application devrait faire. Un croquis au dos est bienvenu.");
  a.cases("Qui en profiterait ?", [
    "Magasin",
    "Dock / réception",
    "Bureau",
    "Commerciaux",
    "Tout le monde",
  ]);
  a.cases("Gain principal attendu :", [
    "Temps",
    "Moins d'erreurs",
    "Lisibilité",
    "Autre",
  ], { autreLigne: 1 });
  a.cases("Souhait :", ["Urgent", "Quand c'est possible", "Simple idée à discuter"]);

  a.cadreSupport([
    [
      { libelle: "Reçue le", poids: 1 },
      { libelle: "Par", poids: 1 },
      { libelle: "Faisable", cases: ["Oui", "Non", "À creuser"], poids: 1.6 },
    ],
    [{ libelle: "Analyse / arbitrage", poids: 1 }],
    [
      { libelle: "Décision", cases: ["Acceptée", "Refusée", "Reportée"], poids: 1.6 },
      { libelle: "Prévue pour", poids: 1 },
    ],
  ]);
};

await genererFiche("Fiche_Bug_Inventaire.pdf", bugInventaire);
await genererFiche("Fiche_Proposition_Inventaire.pdf", propositionInventaire);
await genererFiche("Fiche_Bug_Application.pdf", bugApplication);
await genererFiche("Fiche_Proposition_Application.pdf", propositionApplication);
console.log("Les 4 fiches sont à la racine du dépôt.");
