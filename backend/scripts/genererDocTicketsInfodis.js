// backend/scripts/genererDocTicketsInfodis.js
//
// Génère « Guide_utilisateur_Tickets_Infodis.pdf » à la racine du dépôt.
//
// C'est la documentation UTILISATEUR du module Tickets Infodis : création des
// demandes d'intervention, suivi, échanges avec le prestataire, clôture,
// contrat d'heures, statistiques et paramètres. Elle décrit ce que voit et
// fait un utilisateur, pas le code.
//
//   node backend/scripts/genererDocTicketsInfodis.js
//
// Le moteur de rendu est celui de genererDocInventaire.js (même charte, même
// sommaire automatique). Le contenu est déclaratif : pour mettre à jour la
// doc, on modifie la fonction contenu() et on relance le script.

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import PDFDocument from "pdfkit";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RACINE = path.resolve(__dirname, "..", "..");
const SORTIE = path.join(RACINE, "Guide_utilisateur_Tickets_Infodis.pdf");

// ── Charte ───────────────────────────────────────────────────────────────────
// Helvetica = police standard PDF (encodage WinAnsi) : pas de flèches Unicode
// ni de pictogrammes exotiques dans les textes, ils sortiraient en carrés.
// Convention des guides du dépôt : textes sans accents.
const C = {
  texte: "#1a1a1a",
  gris: "#555555",
  grisClair: "#8a8a8a",
  trait: "#d5d5d5",
  bleu: "#1d4ed8",
  bleuPale: "#eef2ff",
  ambre: "#b45309",
  ambrePale: "#fef6e7",
  rouge: "#b91c1c",
  rougePale: "#fdecec",
  vert: "#15803d",
  vertPale: "#eefaf0",
  fondCode: "#f4f4f5",
};

const A4 = { w: 595.28, h: 841.89 };
const M = 52; // marge
const LARGEUR = A4.w - 2 * M;
const BAS = A4.h - 58; // limite basse du contenu (au-dessus du pied de page)

// ── Moteur de rendu (repris de genererDocInventaire.js) ─────────────────────

class Rendu {
  constructor(doc) {
    this.doc = doc;
    this.sommaire = []; // { niveau, titre, page }
  }

  numeroPage() {
    return this.doc.bufferedPageRange().count;
  }

  place(hauteur) {
    if (this.doc.y + hauteur > BAS) {
      this.doc.addPage();
      this.doc.y = M;
    }
  }

  espace(h = 10) {
    this.doc.y += h;
  }

  h1(titre, numero) {
    this.doc.addPage();
    this.doc.y = M;
    this.sommaire.push({ niveau: 1, titre, numero, page: this.numeroPage() });

    this.doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor(C.bleu)
      .text(`CHAPITRE ${numero}`, M, this.doc.y, { width: LARGEUR });
    this.doc.y += 2;
    this.doc
      .font("Helvetica-Bold")
      .fontSize(21)
      .fillColor(C.texte)
      .text(titre, M, this.doc.y, { width: LARGEUR });
    this.doc.y += 6;
    this.doc
      .save()
      .lineWidth(2)
      .strokeColor(C.bleu)
      .moveTo(M, this.doc.y)
      .lineTo(M + 60, this.doc.y)
      .stroke()
      .restore();
    this.doc.y += 16;
  }

  h2(titre) {
    this.place(60);
    this.espace(8);
    this.sommaire.push({ niveau: 2, titre, page: this.numeroPage() });
    this.doc
      .font("Helvetica-Bold")
      .fontSize(13.5)
      .fillColor(C.texte)
      .text(titre, M, this.doc.y, { width: LARGEUR });
    this.doc.y += 6;
  }

  h3(titre) {
    this.place(46);
    this.espace(6);
    this.doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(C.bleu)
      .text(titre, M, this.doc.y, { width: LARGEUR });
    this.doc.y += 3;
  }

  p(texte) {
    this.place(30);
    this.doc
      .font("Helvetica")
      .fontSize(10)
      .fillColor(C.texte)
      .text(texte, M, this.doc.y, {
        width: LARGEUR,
        align: "justify",
        lineGap: 2.2,
      });
    this.doc.y += 6;
  }

  puces(items) {
    items.forEach((t) => {
      this.place(24);
      const x = M + 12;
      const w = LARGEUR - 12;
      const yDepart = this.doc.y;
      this.doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(C.gris)
        .text("•", M + 2, yDepart, { width: 10, lineBreak: false });
      this.doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(C.texte)
        .text(t, x, yDepart, { width: w, align: "left", lineGap: 2 });
      this.doc.y += 3;
    });
    this.doc.y += 4;
  }

  etapes(items) {
    items.forEach((t, i) => {
      this.place(30);
      const yDepart = this.doc.y;
      const d = 15;
      this.doc
        .save()
        .circle(M + d / 2 + 1, yDepart + 6, d / 2)
        .fillColor(C.bleu)
        .fill()
        .restore();
      this.doc
        .font("Helvetica-Bold")
        .fontSize(8)
        .fillColor("#ffffff")
        .text(String(i + 1), M + 1, yDepart + 3, {
          width: d,
          align: "center",
          lineBreak: false,
        });
      this.doc
        .font("Helvetica")
        .fontSize(10)
        .fillColor(C.texte)
        .text(t, M + d + 8, yDepart, {
          width: LARGEUR - d - 8,
          align: "left",
          lineGap: 2,
        });
      this.doc.y += 7;
    });
    this.doc.y += 3;
  }

  encadre(titre, texte, type = "info") {
    const styles = {
      info: { bord: C.bleu, fond: C.bleuPale, couleur: C.bleu },
      attention: { bord: C.ambre, fond: C.ambrePale, couleur: C.ambre },
      interdit: { bord: C.rouge, fond: C.rougePale, couleur: C.rouge },
      ok: { bord: C.vert, fond: C.vertPale, couleur: C.vert },
    };
    const s = styles[type] || styles.info;
    const padding = 10;
    const largeurTexte = LARGEUR - 2 * padding - 4;

    this.doc.font("Helvetica-Bold").fontSize(9.5);
    const hTitre = titre
      ? this.doc.heightOfString(titre.toUpperCase(), { width: largeurTexte }) + 4
      : 0;
    this.doc.font("Helvetica").fontSize(9.5);
    const hTexte = this.doc.heightOfString(texte, {
      width: largeurTexte,
      lineGap: 2,
    });
    const hTotal = hTitre + hTexte + 2 * padding;

    this.place(hTotal + 8);
    const y0 = this.doc.y;

    this.doc.save().rect(M, y0, LARGEUR, hTotal).fillColor(s.fond).fill().restore();
    this.doc.save().rect(M, y0, 3.5, hTotal).fillColor(s.bord).fill().restore();

    let cy = y0 + padding;
    if (titre) {
      this.doc
        .font("Helvetica-Bold")
        .fontSize(9.5)
        .fillColor(s.couleur)
        .text(titre.toUpperCase(), M + padding + 4, cy, { width: largeurTexte });
      cy = this.doc.y + 2;
    }
    this.doc
      .font("Helvetica")
      .fontSize(9.5)
      .fillColor(C.texte)
      .text(texte, M + padding + 4, cy, { width: largeurTexte, lineGap: 2 });

    this.doc.y = y0 + hTotal + 10;
  }

  code(lignes) {
    const items = Array.isArray(lignes) ? lignes : [lignes];
    const padding = 8;
    this.doc.font("Courier").fontSize(9);
    const h =
      items.reduce(
        (s, l) =>
          s + this.doc.heightOfString(l, { width: LARGEUR - 2 * padding }) + 1.5,
        0,
      ) +
      2 * padding;
    this.place(h + 8);
    const y0 = this.doc.y;
    this.doc.save().rect(M, y0, LARGEUR, h).fillColor(C.fondCode).fill().restore();
    let cy = y0 + padding;
    items.forEach((l) => {
      this.doc
        .font("Courier")
        .fontSize(9)
        .fillColor(C.texte)
        .text(l, M + padding, cy, { width: LARGEUR - 2 * padding });
      cy = this.doc.y + 1.5;
    });
    this.doc.y = y0 + h + 10;
  }

  tableau(colonnes, lignes) {
    const totalPoids = colonnes.reduce((s, c) => s + c.w, 0);
    const largeurs = colonnes.map((c) => (c.w / totalPoids) * LARGEUR);
    const padCell = 5;

    const hauteurLigne = (valeurs, gras) => {
      this.doc.font(gras ? "Helvetica-Bold" : "Helvetica").fontSize(8.8);
      let h = 0;
      valeurs.forEach((v, i) => {
        const hv = this.doc.heightOfString(String(v == null ? "" : v), {
          width: largeurs[i] - 2 * padCell,
          lineGap: 1.5,
        });
        if (hv > h) h = hv;
      });
      return h + 2 * padCell;
    };

    const dessinerLigne = (valeurs, options = {}) => {
      const { gras = false, fond = null } = options;
      const h = hauteurLigne(valeurs, gras);
      this.place(h + 4);
      const y0 = this.doc.y;
      if (fond) {
        this.doc.save().rect(M, y0, LARGEUR, h).fillColor(fond).fill().restore();
      }
      let x = M;
      valeurs.forEach((v, i) => {
        this.doc
          .font(gras ? "Helvetica-Bold" : "Helvetica")
          .fontSize(8.8)
          .fillColor(C.texte)
          .text(String(v == null ? "" : v), x + padCell, y0 + padCell, {
            width: largeurs[i] - 2 * padCell,
            lineGap: 1.5,
          });
        x += largeurs[i];
      });
      this.doc
        .save()
        .lineWidth(0.5)
        .strokeColor(C.trait)
        .moveTo(M, y0 + h)
        .lineTo(M + LARGEUR, y0 + h)
        .stroke()
        .restore();
      this.doc.y = y0 + h;
    };

    this.place(60);
    dessinerLigne(
      colonnes.map((c) => c.t),
      { gras: true, fond: "#f0f2f5" },
    );
    lignes.forEach((l) => dessinerLigne(l));
    this.doc.y += 10;
  }

  legende(texte) {
    this.place(20);
    this.doc
      .font("Helvetica-Oblique")
      .fontSize(8.5)
      .fillColor(C.grisClair)
      .text(texte, M, this.doc.y, { width: LARGEUR, lineGap: 1.5 });
    this.doc.y += 10;
  }
}

// ── Figure : le cycle de vie d'un ticket ─────────────────────────────────────

const dessinerCycle = (r) => {
  const doc = r.doc;
  const h = 128;
  r.place(h + 42);
  const y0 = doc.y;
  const etapes = [
    ["1. A PLANIFIER", "Vous", "Creation du ticket.\nEmail envoye a Infodis.", C.bleu],
    ["2. PLANIFIE", "Infodis", "Date d'intervention\nconfirmee. Le createur\nest prevenu.", C.ambre],
    ["3. ARCHIVE", "Vous", "Temps d'intervention\nsaisi : le ticket est\nclos et archive.", C.vert],
  ];
  const bw = (LARGEUR - 2 * 26) / 3;
  etapes.forEach((e, i) => {
    const x = M + i * (bw + 26);
    doc.save().lineWidth(1.2).strokeColor(e[3]).rect(x, y0, bw, h).stroke().restore();
    doc.save().rect(x, y0, bw, 20).fillColor(e[3]).fill().restore();
    doc.font("Helvetica-Bold").fontSize(9).fillColor("#ffffff");
    doc.text(e[0], x, y0 + 6, { width: bw, align: "center", lineBreak: false });
    doc.font("Helvetica-Bold").fontSize(8).fillColor(C.gris);
    doc.text(e[1], x, y0 + 28, { width: bw, align: "center", lineBreak: false });
    doc.font("Helvetica").fontSize(8.5).fillColor(C.texte);
    doc.text(e[2], x + 6, y0 + 44, { width: bw - 12, align: "center", lineGap: 1.5 });
    if (i < 2) {
      const ax = x + bw + 6;
      const ay = y0 + h / 2;
      doc.save().lineWidth(1.4).strokeColor(C.grisClair);
      doc.moveTo(ax, ay).lineTo(ax + 12, ay).stroke();
      doc.moveTo(ax + 12, ay).lineTo(ax + 8, ay - 3.5).stroke();
      doc.moveTo(ax + 12, ay).lineTo(ax + 8, ay + 3.5).stroke();
      doc.restore();
    }
  });
  doc.y = y0 + h + 8;
  r.legende(
    "Le cycle normal d'un ticket. Une quatrieme issue existe : ANNULE (le ticket est retire avant " +
      "intervention, par son createur ou un admin). Un ticket archive ou annule n'est plus modifiable.",
  );
};

// ── Figure : la jauge du contrat ─────────────────────────────────────────────

const dessinerJauge = (r) => {
  const doc = r.doc;
  const h = 96;
  r.place(h + 30);
  const y0 = doc.y;

  doc.save().lineWidth(1).strokeColor(C.trait).rect(M, y0, LARGEUR, h).stroke().restore();
  doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.texte);
  doc.text("Contrat d'heures Infodis", M + 12, y0 + 10, { lineBreak: false });
  doc.font("Helvetica").fontSize(7.5).fillColor(C.gris);
  doc.text("tranche de 50 h ouverte le 05/01/2027 (2,1 mois)", M + 150, y0 + 11.5, {
    lineBreak: false,
  });

  // Barre
  const bx = M + 12;
  const bw = LARGEUR - 24;
  const by = y0 + 30;
  const bh = 13;
  doc.save().rect(bx, by, bw, bh).fillColor("#e8e8ea").fill().restore();
  doc.save().rect(bx, by, bw * 0.66, bh).fillColor(C.vert).fill().restore();
  // Reperes 80 % et 100 %
  [0.8, 1].forEach((p, i) => {
    const x = bx + bw * p - (i === 1 ? 1 : 0);
    doc.save().lineWidth(1).strokeColor(i ? C.rouge : C.ambre).dash(2, { space: 2 });
    doc.moveTo(x, by - 3).lineTo(x, by + bh + 3).stroke();
    doc.undash().restore();
    doc.font("Helvetica-Bold").fontSize(6.5).fillColor(i ? C.rouge : C.ambre);
    doc.text(i ? "100 % : alerte epuisement" : "80 % : premiere alerte", x - 50, by + bh + 6, {
      width: 100,
      align: "center",
      lineBreak: false,
    });
  });

  doc.font("Helvetica").fontSize(8.5).fillColor(C.texte);
  doc.text(
    "33 h consommees sur 50 h (66 %) - 14 intervention(s)",
    bx,
    by + bh + 20,
    { lineBreak: false },
  );
  doc.text(
    "reste 17 h - epuisee vers le 15/03 au rythme actuel",
    bx,
    by + bh + 33,
    { lineBreak: false },
  );

  doc.y = y0 + h + 8;
  r.legende(
    "La jauge telle qu'elle apparait en tete de l'ecran. Verte, elle passe orange a 80 % puis rouge " +
      "au-dela de 100 %. Les deux seuils declenchent chacun UN email d'alerte aux destinataires regles " +
      "dans Parametres.",
  );
};

// ── Couverture ───────────────────────────────────────────────────────────────

const couverture = (doc) => {
  doc.save().rect(0, 0, A4.w, 200).fillColor(C.bleu).fill().restore();
  doc.font("Helvetica-Bold").fontSize(11).fillColor("#c7d2fe");
  doc.text("OUTIL EN LIGNE - QUINCAILLERIE CALEDONIENNE", M, 62, { width: LARGEUR });
  doc.font("Helvetica-Bold").fontSize(31).fillColor("#ffffff");
  doc.text("Guide des tickets", M, 88, { width: LARGEUR });
  doc.text("Infodis", M, 122, { width: LARGEUR });
  doc.font("Helvetica").fontSize(11).fillColor("#dbeafe");
  doc.text(
    "Demandes d'intervention au prestataire reseau, suivi des echanges et contrat d'heures",
    M,
    162,
    { width: LARGEUR },
  );

  let y = 250;
  doc.font("Helvetica-Bold").fontSize(12).fillColor(C.texte);
  doc.text("A qui s'adresse ce guide", M, y, { width: LARGEUR });
  y = doc.y + 8;

  const publics = [
    [
      "Demandeur",
      "Cree les tickets quand un probleme informatique ou reseau survient, suit les reponses " +
        "d'Infodis, saisit le temps d'intervention a la fin. Chapitres 2 a 4.",
    ],
    [
      "Administrateur",
      "Pilote le contrat d'heures, les parametres du module et les comptes. " +
        "Chapitres 5, 8 et 10 en plus des precedents.",
    ],
    [
      "Infodis (prestataire)",
      "Recoit les tickets par email, confirme les dates d'intervention et repond dans l'outil " +
        "via son acces dedie. Chapitre 7.",
    ],
  ];
  publics.forEach(([titre, texte]) => {
    doc.save().rect(M, y, 3, 34).fillColor(C.bleu).fill().restore();
    doc.font("Helvetica-Bold").fontSize(10).fillColor(C.texte);
    doc.text(titre, M + 12, y, { width: LARGEUR - 12 });
    doc.font("Helvetica").fontSize(9).fillColor(C.gris);
    doc.text(texte, M + 12, doc.y + 1, { width: LARGEUR - 12, lineGap: 1.5 });
    y = Math.max(doc.y + 14, y + 46);
  });

  y += 6;
  doc.save().lineWidth(0.7).strokeColor(C.trait).moveTo(M, y).lineTo(M + LARGEUR, y).stroke().restore();
  y += 14;
  doc.font("Helvetica-Bold").fontSize(10).fillColor(C.texte);
  doc.text("En un coup d'oeil", M, y, { width: LARGEUR });
  y = doc.y + 6;
  doc.font("Helvetica").fontSize(9.5).fillColor(C.texte);
  doc.text(
    "Un probleme informatique = un ticket. A la creation, un email part automatiquement chez " +
      "Infodis avec la description et les photos. Infodis confirme une date d'intervention dans " +
      "l'outil (le demandeur est prevenu par email) et peut echanger par messages sur le ticket. " +
      "Une fois l'intervention faite, le demandeur saisit le temps passe et le nom du technicien : " +
      "le ticket s'archive et son temps est deduit du contrat d'heures (tranches de 50 h " +
      "renouvelables). Une jauge suit la consommation, des alertes partent a 80 % et 100 %, et un " +
      "recapitulatif est envoye chaque lundi matin.",
    M,
    y,
    { width: LARGEUR, align: "justify", lineGap: 2.5 },
  );

  const d = new Date();
  const stamp = `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
  doc.font("Helvetica").fontSize(8.5).fillColor(C.grisClair);
  doc.text(`Document genere le ${stamp} - Version 1`, M, A4.h - 76, {
    width: LARGEUR,
    align: "center",
    lineBreak: false,
  });
};

// ── Contenu ──────────────────────────────────────────────────────────────────

const contenu = (r) => {
  // ═══ 1. COMPRENDRE ═══
  r.h1("Comprendre le module", 1);

  r.p(
    "Infodis est le prestataire qui administre le reseau informatique du groupe. Le module Tickets " +
      "Infodis remplace les appels et les emails disperses par un circuit unique : chaque panne ou " +
      "demande devient un TICKET, numerote, trace de bout en bout, et dont le temps d'intervention " +
      "est automatiquement decompte du contrat d'heures.",
  );

  r.h2("Le cycle de vie d'un ticket");
  dessinerCycle(r);

  r.h2("Le vocabulaire du module");
  r.tableau(
    [
      { t: "Terme", w: 26 },
      { t: "Ce que c'est", w: 74 },
    ],
    [
      ["Ticket", "Une demande d'intervention : un numero (INF-2027-0001), un titre, une description, une societe concernee, des photos."],
      ["Demandeur", "La personne qui a SIGNALE le probleme (texte libre : elle n'a pas forcement de compte dans l'outil)."],
      ["Createur", "Le compte qui a saisi le ticket. C'est lui qui recoit les notifications et qui peut cloturer."],
      ["Priorite", "Basse, Normale ou Urgente. L'urgence est mise en avant partout et relancee plus vite."],
      ["Planifie", "Infodis a confirme une date d'intervention."],
      ["En retard", "Ticket planifie dont la date est passee sans cloture : il est marque en rouge."],
      ["Cloture / Archive", "L'intervention est faite, le temps est saisi : le ticket sort de la liste En cours."],
      ["Intervenant", "Le technicien d'Infodis qui est venu (choisi a la cloture)."],
      ["Contrat / tranche", "Le forfait d'heures achete a Infodis (50 h par defaut), debite par chaque cloture."],
      ["Relance", "Email automatique renvoye a Infodis quand un ticket attend trop longtemps sa date."],
    ],
  );

  r.h2("Ou se trouve le module");
  r.p(
    "Dans la barre laterale de l'application web, onglet Tickets Infodis (l'administrateur peut le " +
      "ranger dans le dossier de son choix via Organisation du menu). L'ecran unique porte quatre " +
      "vues : En cours, Archives, Statistiques et Parametres (cette derniere reservee aux admins).",
  );
  r.encadre(
    "Toutes les societes au meme endroit",
    "Le reseau est commun au groupe : la liste montre les tickets de TOUTES les societes, quelle " +
      "que soit la vôtre. La societe d'un ticket indique OU Infodis doit intervenir, pas qui peut le " +
      "voir.",
    "info",
  );

  // ═══ 2. CREER UN TICKET ═══
  r.h1("Creer un ticket", 2);

  r.p(
    "La creation est reservee aux utilisateurs habilites (droit Ecriture sur le module). Elle se " +
      "fait depuis le bouton + Nouveau ticket, en haut a droite de l'ecran : une fenetre s'ouvre " +
      "par-dessus la liste.",
  );

  r.h2("Mode operatoire");
  r.etapes([
    "Cliquer sur + Nouveau ticket. La fenetre de creation s'ouvre (Echap ou la croix pour annuler).",
    "Saisir un TITRE court et parlant : c'est l'objet de l'email qu'Infodis recevra. Exemple : L'imprimante du comptoir n'imprime plus.",
    "Choisir la SOCIETE concernee (obligatoire) : c'est le site ou Infodis devra intervenir.",
    "Choisir la CATEGORIE de panne (reseau, poste de travail, imprimante, serveur, telephonie...) et la PRIORITE.",
    "Indiquer le DEMANDEUR : le nom de la personne qui a signale le probleme, meme sans compte dans l'outil.",
    "Decrire le probleme : quel poste, depuis quand, ce qui a deja ete essaye...",
    "Joindre des PHOTOS ou captures d'ecran : glisser-deposer les fichiers dans la zone prevue, ou cliquer sur parcourir (8 fichiers maximum, images et PDF).",
    "Cliquer sur Creer le ticket et prevenir Infodis. Le ticket recoit son numero et l'email part immediatement, pieces jointes comprises.",
  ]);

  r.h2("L'avertissement de doublon");
  r.p(
    "Des que la societe est choisie, la fenetre verifie s'il existe deja des tickets EN COURS pour " +
      "cette societe (et cette categorie, si elle est choisie). Le cas echeant, un bandeau jaune les " +
      "liste avec leur numero et leur etat.",
  );
  r.encadre(
    "Deux signalements, une seule panne",
    "Si la panne listee est la meme que la votre, n'en creez pas un second : ouvrez le ticket " +
      "existant et ajoutez un message. Chaque ticket cloture consomme le contrat d'heures - un " +
      "doublon, c'est du temps facture deux fois. L'avertissement ne bloque pas : si c'est bien un " +
      "autre probleme, creez normalement.",
    "attention",
  );

  r.h2("Le mode test");
  r.encadre(
    "Tant que le mode test est actif, rien ne part chez Infodis",
    "A la mise en service, le module est en MODE TEST : les emails sont rediriges vers des adresses " +
      "internes et portent [TEST] dans l'objet. Un bandeau jaune le rappelle dans la fenetre de " +
      "creation. Seul un administrateur peut le desactiver (Parametres). Verifier ce bandeau avant " +
      "de croire qu'Infodis a recu quelque chose.",
    "interdit",
  );

  // ═══ 3. SUIVRE ET ECHANGER ═══
  r.h1("Suivre les tickets et echanger", 3);

  r.h2("La liste et ses indicateurs");
  r.p(
    "En tete d'ecran, six compteurs resument la situation : a planifier, planifies, urgents en " +
      "cours, en retard, clotures ce mois et temps d'intervention du mois. Les deux compteurs " +
      "d'alerte passent en rouge des qu'ils ne sont pas a zero.",
  );
  r.p(
    "La liste trie les urgences en premier, puis du plus recent au plus ancien. Chaque ligne montre " +
      "le numero, le titre (avec le nombre de pieces jointes et de messages), la societe, la " +
      "priorite, l'etat, la date d'intervention et l'anciennete. Une ligne EN RETARD (date " +
      "d'intervention depassee sans cloture) porte un lisere rouge.",
  );
  r.puces([
    "Recherche : numero, titre, demandeur, categorie, createur ou intervenant.",
    "Filtres : par societe et par priorite.",
    "Onglet Archives : les tickets clotures et annules (avec le temps passe en colonne).",
    "Bouton Excel : exporte la liste complete (voir chapitre 6).",
  ]);

  r.h2("Le detail d'un ticket");
  r.p(
    "Un clic sur une ligne ouvre le detail a droite (un second clic ou Echap le referme). En tete, " +
      "la FRISE DU CYCLE DE VIE montre ou en est le ticket : Cree, Envoye (avec mention test ou " +
      "erreur d'envoi), Planifie, Cloture - chaque etape porte sa date et son auteur.",
  );
  r.puces([
    "Les photos s'affichent en vignettes : un clic les ouvre en grand.",
    "Des pieces jointes peuvent etre ajoutees tant que le ticket est vivant (bouton Ajouter une piece jointe).",
    "Si le ticket a ete relance automatiquement, la mention Relance N fois apparait avec la date.",
    "Le fil Echanges avec Infodis retrace toute la conversation (voir ci-dessous).",
  ]);

  r.h2("Echanger avec Infodis");
  r.p(
    "Chaque ticket porte un fil de messages partage : ce que vous ecrivez est visible d'Infodis, et " +
      "inversement. Les messages d'Infodis sont marques d'une etiquette bleue. C'est LE canal a " +
      "utiliser : tout y est horodate, signe et conserve, meme apres archivage.",
  );
  r.etapes([
    "Ouvrir le ticket, ecrire dans la zone de message (Ctrl+Entree pour envoyer).",
    "Quand Infodis repond, le createur du ticket recoit un EMAIL avec le message et un bouton Ouvrir le ticket et repondre.",
    "Repondre depuis le ticket, jamais a l'email : la reponse doit rester tracee sur le ticket.",
  ]);
  r.encadre(
    "Temps reel",
    "Les ecrans ouverts se mettent a jour seuls : une date confirmee ou une reponse d'Infodis " +
      "apparait sans recharger la page, avec un bandeau d'information pour le createur.",
    "ok",
  );

  r.h2("Les relances automatiques");
  r.p(
    "Un ticket qui attend sa date d'intervention trop longtemps est RELANCE automatiquement : " +
      "l'email repart chez Infodis avec la mention Relance n°X. La cadence depend de la priorite " +
      "(reglable dans Parametres) :",
  );
  r.tableau(
    [
      { t: "Priorite", w: 30 },
      { t: "Relance apres", w: 35 },
      { t: "Puis", w: 35 },
    ],
    [
      ["Urgente", "1 jour sans date", "toutes les 24 h"],
      ["Normale", "3 jours sans date", "tous les 3 jours"],
      ["Basse", "7 jours sans date", "tous les 7 jours"],
    ],
  );
  r.legende(
    "Valeurs par defaut. Chaque relance est tracee sur le ticket et comptee dans les statistiques : " +
      "c'est l'historique opposable au prestataire.",
  );

  // ═══ 4. PLANIFIER ET CLOTURER ═══
  r.h1("Planifier, cloturer, annuler", 4);

  r.h2("La date d'intervention");
  r.p(
    "Le circuit normal : INFODIS confirme la date depuis son acces, et le createur du ticket recoit " +
      "un email avec la date retenue. Le ticket passe a l'etat Planifie.",
  );
  r.p(
    "Si Infodis confirme par telephone, n'importe quel utilisateur habilite peut saisir la date " +
      "directement dans le detail du ticket (champ Date d'intervention, bouton Enregistrer). La date " +
      "reste modifiable tant que le ticket n'est pas cloture.",
  );

  r.h2("Cloturer : saisir le temps, c'est archiver");
  r.p(
    "Une fois l'intervention faite, la cloture se fait dans le detail du ticket. Elle est reservee " +
      "au CREATEUR du ticket et aux administrateurs.",
  );
  r.etapes([
    "Choisir l'INTERVENANT Infodis : qui est venu (Christian, Marc-Alexandre... - liste reglable dans Parametres).",
    "Saisir le TEMPS PASSE en heures et minutes, tel que communique par Infodis.",
    "Cliquer sur Cloturer et archiver.",
  ]);
  r.encadre(
    "Ce que declenche la cloture",
    "Le ticket passe en Archive et disparait de la vue d'Infodis. Son temps est DEDUIT de la " +
      "tranche d'heures en cours, definitivement : verifier le temps avant de valider. Si la " +
      "cloture fait franchir 80 % ou 100 % du contrat, l'alerte email part aussitot.",
    "attention",
  );

  r.h2("Annuler ou supprimer");
  r.puces([
    "Annuler le ticket (createur ou admin, tant qu'il est vivant) : le ticket passe en Annule, sans consommer d'heures. Infodis ne le voit plus.",
    "Supprimer le ticket (droit Suppression, sur un ticket deja archive ou annule) : efface le ticket ET ses pieces jointes. A reserver au menage - un ticket archive ne gene pas.",
  ]);

  // ═══ 5. LE CONTRAT D'HEURES ═══
  r.h1("Le contrat d'heures (tranches de 50 h)", 5);

  r.p(
    "Infodis vend son assistance par tranches de 50 heures renouvelables. Le module tient le compte " +
      "a votre place : chaque ticket cloture debite la tranche en cours de son temps d'intervention, " +
      "et le ticket garde pour toujours la reference de la tranche qu'il a consommee.",
  );

  r.h2("La jauge");
  dessinerJauge(r);
  r.p(
    "La jauge apparait en tete des vues En cours et Archives, pour les utilisateurs habilites a " +
      "creer des tickets. Elle montre le consomme, le reste, le nombre d'interventions, l'eventuel " +
      "ajustement manuel, et une PROJECTION : au rythme de consommation constate, la date estimee " +
      "d'epuisement de la tranche.",
  );

  r.h2("Les alertes automatiques");
  r.tableau(
    [
      { t: "Seuil", w: 20 },
      { t: "Email envoye", w: 80 },
    ],
    [
      ["80 %", "Premiere alerte : anticiper la commande de la prochaine tranche aupres d'Infodis."],
      ["100 %", "La tranche est epuisee : prevoir le renouvellement, puis cliquer Renouveler sur la jauge."],
    ],
  );
  r.p(
    "Chaque seuil ne declenche qu'UN email par tranche. Les destinataires se reglent dans " +
      "Parametres (par defaut : n.leroux@quincaillerie.nc). Ces alertes sont internes : elles ne " +
      "partent jamais chez Infodis, mode test ou pas.",
  );

  r.h2("Renouveler la tranche (admin)");
  r.etapes([
    "Commander la nouvelle tranche aupres d'Infodis (hors outil).",
    "Sur la jauge, cliquer Renouveler... et confirmer : la tranche courante est close, une neuve de 50 h s'ouvre.",
    "Au besoin, ajuster la nouvelle tranche dans Parametres (nombre d'heures different, note avec le numero de commande).",
  ]);
  r.encadre(
    "L'historique ne bouge jamais",
    "Les tickets deja rattaches a une tranche y restent apres renouvellement : l'historique des " +
      "tranches epuisees (repli sous la jauge) montre pour chacune la periode, le consomme, le " +
      "nombre d'interventions et surtout EN COMBIEN DE TEMPS elle a ete mangee.",
    "info",
  );

  r.h2("L'ajustement manuel (admin)");
  r.p(
    "Des heures peuvent etre consommees HORS tickets (assistance telephonique facturee, " +
      "regularisation du releve Infodis). L'onglet Parametres permet d'ajouter ou retirer des " +
      "minutes a la tranche en cours pour coller au decompte du prestataire, avec une note " +
      "explicative.",
  );

  r.h2("Le releve de la tranche");
  r.p(
    "Le lien Releve Excel de la tranche, sous la jauge, exporte toutes les interventions de la " +
      "tranche en cours : numero, societe, dates, intervenant, temps par ticket et TOTAL en heures. " +
      "C'est le document a poser a cote de la facture d'Infodis pour la verifier.",
  );

  // ═══ 6. STATISTIQUES ET EXPORTS ═══
  r.h1("Statistiques et exports", 6);

  r.h2("L'onglet Statistiques");
  r.p(
    "Il repond a une question : quelle qualite de service recevons-nous ? Les chiffres portent sur " +
      "tous les tickets non annules.",
  );
  r.tableau(
    [
      { t: "Indicateur", w: 36 },
      { t: "Ce qu'il mesure", w: 64 },
    ],
    [
      ["Delai moyen de planification", "Temps entre la creation du ticket et la confirmation de la date par Infodis."],
      ["Planification vers cloture", "Temps entre la date confirmee et la cloture effective."],
      ["Resolution de bout en bout", "Temps total entre la creation et la cloture."],
      ["Relances envoyees", "Le nombre de fois ou il a fallu relancer Infodis."],
      ["Activite des 12 derniers mois", "Tickets crees par mois (colonnes) et heures cloturees (infobulle)."],
      ["Par categorie / societe / intervenant", "Repartition des tickets et du temps : ou part le contrat d'heures."],
    ],
  );

  r.h2("Les exports Excel");
  r.tableau(
    [
      { t: "Export", w: 30 },
      { t: "Ou", w: 26 },
      { t: "Contenu", w: 44 },
    ],
    [
      ["Liste complete", "Bouton Excel, barre de filtres", "Tous les tickets, tous etats : dates, intervenant, temps par ticket, relances, ligne TOTAL."],
      ["Releve de tranche", "Lien sous la jauge", "Les interventions de la tranche en cours seulement - pour verifier la facture."],
    ],
  );

  r.h2("Le recapitulatif du lundi");
  r.p(
    "Chaque lundi matin, un email de pilotage part automatiquement (destinataires regles dans " +
      "Parametres ; par defaut n.leroux et support). Il contient : l'etat de la jauge avec la " +
      "projection d'epuisement, l'activite de la semaine ecoulee (tickets crees, clotures, temps, " +
      "relances), la liste des tickets EN RETARD puis des tickets en cours.",
  );

  // ═══ 7. LE COTE INFODIS ═══
  r.h1("Le cote Infodis (prestataire)", 7);

  r.p(
    "Infodis dispose d'un COMPTE DEDIE dans l'outil, qui n'ouvre qu'un seul ecran : Mes " +
      "interventions. Il n'a acces a rien d'autre - ni stocks, ni clients, ni aux tickets archives.",
  );

  r.h2("Ce qu'Infodis voit et fait");
  r.puces([
    "La liste des tickets EN COURS de toutes les societes, urgences en premier, avec trois compteurs (dates a confirmer, planifies, en retard).",
    "Pour chaque ticket : le titre, la societe, le contact (createur et demandeur), la description, les photos.",
    "CONFIRMER ou modifier la date d'intervention : le demandeur est automatiquement prevenu par email.",
    "REPONDRE dans le fil d'echanges du ticket.",
    "JOINDRE un document (rapport d'intervention, photo).",
  ]);
  r.p(
    "La liste se met a jour toute seule (toutes les deux minutes au plus tard). Un ticket cloture " +
      "ou annule disparait immediatement de sa vue.",
  );
  r.encadre(
    "Ce qu'Infodis ne peut pas faire",
    "Creer un ticket, le cloturer, saisir du temps, voir les archives, la jauge du contrat ou les " +
      "statistiques. La saisie du temps reste cote interne : c'est vous qui tenez le compte.",
    "info",
  );

  // ═══ 8. PARAMETRES (ADMIN) ═══
  r.h1("Parametres (administrateurs)", 8);

  r.p(
    "L'onglet Parametres n'apparait qu'aux administrateurs. Il regroupe la configuration du module " +
      "et la correction de la tranche d'heures en cours.",
  );
  r.tableau(
    [
      { t: "Reglage", w: 30 },
      { t: "Role", w: 50 },
      { t: "Defaut", w: 20 },
    ],
    [
      ["Mode test", "Redirige tous les emails Infodis vers les adresses de test. A DESACTIVER a la mise en service, apres essai.", "ACTIF"],
      ["Adresses Infodis", "Les destinataires reels des tickets et relances.", "infodis@canl.nc"],
      ["Adresses de test", "Recoivent les emails tant que le mode test est actif.", "support@"],
      ["Categories de panne", "La liste proposee a la creation (une par ligne).", "6 categories"],
      ["Intervenants Infodis", "Les techniciens proposes a la cloture.", "Christian, Marc-Alexandre"],
      ["Relance urgente / normale / basse", "Jours sans date confirmee avant relance automatique, par priorite (0 = coupee).", "1 / 3 / 7 jours"],
      ["Alertes contrat", "Destinataires des emails 80 % et 100 %.", "n.leroux@"],
      ["Recap hebdomadaire", "Destinataires de l'email du lundi (vide = coupe).", "n.leroux@, support@"],
      ["Tranche en cours", "Heures du forfait, ajustement manuel en minutes (+/-), note (numero de commande).", "50 h"],
    ],
  );
  r.encadre(
    "Les reglages s'appliquent sans redemarrage",
    "Relances, recap et alertes relisent la configuration a chaque passage : une modification dans " +
      "Parametres prend effet dans l'heure qui suit, sans intervention technique.",
    "ok",
  );

  // ═══ 9. DROITS D'ACCES ═══
  r.h1("Droits d'acces", 9);

  r.p(
    "Le module s'accorde utilisateur par utilisateur dans la gestion des droits (ecran " +
      "Utilisateurs). Deux modules distincts existent : Tickets Infodis pour les internes, et " +
      "Tickets Infodis - acces prestataire, a n'accorder QU'AU compte Infodis.",
  );
  r.tableau(
    [
      { t: "Droit", w: 30 },
      { t: "Ce qu'il permet", w: 70 },
    ],
    [
      ["Tickets Infodis - Lecture", "Consulter la liste, les details, les echanges, les statistiques et les exports Excel."],
      ["Tickets Infodis - Ecriture", "Creer des tickets, ecrire dans les fils, saisir une date, ajouter des pieces jointes, voir la JAUGE du contrat. Cloturer et annuler restent reserves au createur du ticket (ou a un admin)."],
      ["Tickets Infodis - Suppression", "Supprimer un ticket deja archive ou annule (menage)."],
      ["Acces prestataire", "L'ecran Mes interventions d'Infodis : tickets en cours, confirmation de date, echanges, pieces jointes. RIEN d'autre."],
      ["Administrateur", "Tout ce qui precede, plus : Parametres, renouvellement et correction du contrat, cloture et annulation de n'importe quel ticket."],
    ],
  );
  r.encadre(
    "Le compteur d'heures est reserve aux demandeurs",
    "La jauge du contrat et son historique ne s'affichent qu'aux utilisateurs qui ont le droit " +
      "Ecriture (ceux qui creent des tickets). Un simple lecteur voit les tickets mais pas le " +
      "contrat.",
    "info",
  );

  // ═══ 10. MISE EN SERVICE ═══
  r.h1("Mise en service et questions frequentes", 10);

  r.h2("La premiere fois : checklist de l'administrateur");
  r.etapes([
    "Creer le compte Infodis (ecran Utilisateurs) et lui accorder UNIQUEMENT le module Tickets Infodis - acces prestataire (lecture + ecriture).",
    "Accorder le module Tickets Infodis aux utilisateurs habilites a creer des tickets (ecriture) et aux simples consultants (lecture).",
    "Ranger les onglets dans le menu (ecran Organisation du menu), sinon ils apparaissent dans Non classe.",
    "Ouvrir la PREMIERE TRANCHE de 50 h depuis la jauge : les tickets deja clotures sans contrat y seront rattaches.",
    "Verifier les Parametres : adresse d'Infodis, intervenants, destinataires des alertes et du recap.",
    "Faire un TICKET D'ESSAI complet en mode test : creation (l'email arrive sur l'adresse de test), date, echange, cloture, jauge debitee, export Excel.",
    "Desactiver le MODE TEST dans Parametres. A partir de la, les emails partent reellement chez Infodis.",
  ]);

  r.h2("Questions frequentes");
  r.tableau(
    [
      { t: "Question", w: 42 },
      { t: "Reponse", w: 58 },
    ],
    [
      [
        "L'email n'est pas parti chez Infodis, comment le savoir ?",
        "La frise du ticket le montre : l'etape Envoye passe en rouge avec le motif (adresse manquante, panne SMTP). Le ticket existe quand meme - corriger la cause puis prevenir Infodis autrement, ou annuler et recreer.",
      ],
      [
        "Infodis dit ne rien recevoir.",
        "Verifier d'abord le MODE TEST (Parametres) : actif, tout part sur les adresses de test. Verifier ensuite l'adresse Infodis saisie.",
      ],
      [
        "Je me suis trompe de temps a la cloture.",
        "La cloture est definitive cote ticket. Un admin peut corriger la tranche via l'AJUSTEMENT manuel (Parametres) en compensant la difference en minutes, note a l'appui.",
      ],
      [
        "Qui peut cloturer un ticket ?",
        "Son createur, ou n'importe quel administrateur. Les autres utilisateurs voient le ticket mais pas le bloc de cloture.",
      ],
      [
        "Un ticket urgent n'a toujours pas de date.",
        "La relance automatique part apres 1 jour, puis toutes les 24 h. Chaque relance est visible sur le ticket. Rien n'empeche d'appeler en parallele - et de saisir la date obtenue par telephone.",
      ],
      [
        "La jauge ne correspond pas au decompte d'Infodis.",
        "Comparer avec le Releve Excel de la tranche. Si l'ecart vient d'heures hors tickets (telephone), un admin l'ajoute en ajustement. Sinon, discuter ligne a ligne avec Infodis, releve en main.",
      ],
      [
        "Infodis peut-il voir nos ecrans internes (equipes, taches, menu) ?",
        "Non. Son compte est cloisonne : en dehors de son ecran Mes interventions et de son profil, toute page le redirige et toute requete est refusee par le serveur. Condition : son compte ne doit porter QUE le module acces prestataire - ne jamais lui en accorder un second.",
      ],
      [
        "Infodis a change la date d'intervention, suis-je prevenu ?",
        "Oui : chaque confirmation ET chaque report declenche un email au createur. Un report est marque REPLANIFIEE, avec l'ancienne date barree.",
      ],
      [
        "Peut-on rouvrir un ticket archive ?",
        "Non. Si le probleme revient, creer un nouveau ticket (l'ancien reste consultable dans Archives : mentionnez son numero dans la description).",
      ],
      [
        "Pourquoi deux boutons de date (interne et Infodis) ?",
        "Le circuit normal passe par Infodis. La saisie interne couvre le cas ou la date arrive par telephone : l'important est qu'elle soit DANS l'outil, d'ou qu'elle vienne.",
      ],
    ],
  );

  r.h2("Les bons reflexes");
  r.puces([
    "Un probleme = un ticket, meme petit : seul ce qui est trace pese dans le decompte des 50 h.",
    "Toujours repondre dans le fil du ticket, jamais a l'email : la conversation doit rester sur le ticket.",
    "Regarder l'avertissement de doublon avant de creer : commenter un ticket existant vaut mieux qu'un second ticket.",
    "Verifier le temps avant de cloturer : il part directement dans le decompte du contrat.",
    "Garder un oeil sur la jauge et sa projection : la commande d'une nouvelle tranche se negocie mieux avant l'epuisement.",
    "Sortir le Releve Excel de la tranche a CHAQUE facture d'Infodis.",
  ]);
};

// ── Sommaire (ecrit apres coup sur les pages reservees) ─────────────────────

const ecrireSommaire = (doc, sommaire, pages) => {
  let indexPage = 0;
  doc.switchToPage(pages[indexPage]);
  doc.font("Helvetica-Bold").fontSize(21).fillColor(C.texte);
  doc.text("Sommaire", M, M, { width: LARGEUR });
  let y = doc.y + 4;
  doc.save().lineWidth(2).strokeColor(C.bleu).moveTo(M, y).lineTo(M + 60, y).stroke().restore();
  y += 20;

  let omises = 0;
  sommaire.forEach((e) => {
    if (y > BAS - 16) {
      indexPage += 1;
      if (indexPage >= pages.length) {
        omises += 1;
        return;
      }
      doc.switchToPage(pages[indexPage]);
      y = M;
    }
    const estChapitre = e.niveau === 1;
    const x = estChapitre ? M : M + 18;
    const label = estChapitre ? `${e.numero}.  ${e.titre}` : e.titre;

    doc
      .font(estChapitre ? "Helvetica-Bold" : "Helvetica")
      .fontSize(estChapitre ? 11 : 9.5)
      .fillColor(estChapitre ? C.texte : C.gris);

    if (estChapitre) y += 6;
    const largeurLabel = doc.widthOfString(label);
    doc.text(label, x, y, { lineBreak: false });

    const numero = String(e.page);
    doc.font("Helvetica").fontSize(estChapitre ? 10 : 9).fillColor(C.gris);
    const largeurNum = doc.widthOfString(numero);
    doc.text(numero, M + LARGEUR - largeurNum, y, { lineBreak: false });

    const xDebut = x + largeurLabel + 6;
    const xFin = M + LARGEUR - largeurNum - 6;
    if (xFin > xDebut) {
      doc
        .save()
        .lineWidth(0.5)
        .strokeColor("#d0d0d0")
        .dash(1.2, { space: 3 })
        .moveTo(xDebut, y + (estChapitre ? 8 : 7))
        .lineTo(xFin, y + (estChapitre ? 8 : 7))
        .stroke()
        .undash()
        .restore();
    }
    y += estChapitre ? 19 : 15;
  });
  return omises;
};

// ── Pieds de page ────────────────────────────────────────────────────────────

const piedsDePage = (doc, total) => {
  for (let i = 1; i < total; i += 1) {
    doc.switchToPage(i);
    // ⚠️ PIEGE pdfkit : ecrire SOUS la marge basse (y = 801 > limite 790)
    // declenche un addPage SILENCIEUX — chaque pied de page ajoutait DEUX
    // pages blanches en fin de document (constate le 18/12/2026 : 32 pages
    // vides sur le guide Tickets). On neutralise la marge le temps d'ecrire.
    const margeBasse = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = A4.h - 40;
    doc
      .save()
      .lineWidth(0.5)
      .strokeColor(C.trait)
      .moveTo(M, y - 8)
      .lineTo(M + LARGEUR, y - 8)
      .stroke()
      .restore();
    doc.font("Helvetica").fontSize(8).fillColor(C.grisClair);
    doc.text("Guide des tickets Infodis", M, y, {
      width: LARGEUR / 2,
      lineBreak: false,
    });
    doc.text(String(i + 1), M + LARGEUR / 2, y, {
      width: LARGEUR / 2,
      align: "right",
      lineBreak: false,
    });
    doc.page.margins.bottom = margeBasse;
  }
};

// ── Programme ────────────────────────────────────────────────────────────────

const doc = new PDFDocument({
  size: "A4",
  margin: M,
  bufferPages: true,
  info: {
    Title: "Guide des tickets Infodis",
    Author: "Quincaillerie Caledonienne",
    Subject:
      "Documentation utilisateur du module Tickets Infodis (demandes d'intervention au prestataire reseau)",
  },
});

const flux = fs.createWriteStream(SORTIE);
doc.pipe(flux);

couverture(doc);

// Pages 2 et 3 : reservees au sommaire, remplies a la fin.
doc.addPage();
doc.addPage();
const PAGES_SOMMAIRE = [1, 2]; // index 0-based dans le buffer

const rendu = new Rendu(doc);
contenu(rendu);

const total = doc.bufferedPageRange().count;
const omises = ecrireSommaire(doc, rendu.sommaire, PAGES_SOMMAIRE);
piedsDePage(doc, total);

doc.flushPages();
doc.end();

flux.on("finish", () => {
  const taille = (fs.statSync(SORTIE).size / 1024).toFixed(0);
  console.log(`PDF genere : ${SORTIE}`);
  console.log(`${total} pages, ${taille} Ko, ${rendu.sommaire.length} entrees de sommaire.`);
  if (omises) {
    console.warn(
      `ATTENTION : ${omises} entree(s) de sommaire n'ont pas tenu sur les ${PAGES_SOMMAIRE.length} pages reservees.`,
    );
  }
});
