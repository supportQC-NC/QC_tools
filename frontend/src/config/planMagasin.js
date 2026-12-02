// src/config/planMagasin.js
//
// DISPOSITION RÉELLE (approchée) des allées pour le plan de l'écran
// Localisation inventaire — calquée sur les plans papier du magasin
// (« PLAN QC 2026 », MAJ 17/03/2026, dossier plan du client) :
//
//   - MAGASIN 1 : entrée + accueil en haut à gauche ; C (caisse/expo/promo) en
//     haut ; A (ventilation) et B (EPI/vêtements) en bandeau haut droit ;
//     D (consommables + marques) en bandeau sous A/B ; les TROIS allées
//     verticales I, H, G côte à côte au centre (I la plus à gauche) ;
//     E (plomberie/élec) en rayons horizontaux empilés à droite ;
//     F (peinture/bois) dessous, le rayon BOIS fermant le bas.
//   - MAGASIN 2 : J (jardin/motoculture) au RDC, L à la mezzanine.
//   - DOCK : une MEZZANINE par allée (DOCK A OUTILLAGE → MEZZ B ELEC →
//     MEZZ C BLUM → …), enchaînées — rendu en chaîne de blocs, dans l'ordre
//     de parcours.
//
// ⚠️ Ça reste un plan APPROCHÉ : seules les POSITIONS RELATIVES des allées et
// l'orientation de leurs rayons viennent du plan papier — les dimensions ne
// sont pas à l'échelle. Les zones de chaque allée restent triées par l'ordre
// de parcours (comparerCodeGisement), comme partout ailleurs.
//
// Structure :
//   PLANS_MAGASIN[trigramme][emplacement] = {
//     aires: [...]            // grid-template-areas, une chaîne par rangée —
//                             // les noms d'aires sont « a<LETTRE D'ALLÉE> »,
//                             // plus « entree » (cellule décor) et « vide »
//     colonnes: "…"           // grid-template-columns
//     sens: { A: "h"|"v" }    // orientation des zones DANS l'allée :
//                             //   "h" = rayons en ligne (bandeau, gondoles)
//                             //   "v" = allée verticale (zones empilées)
//     secteurs: { J: "Magasin 2" } // libellé ajouté sous la lettre (annexe)
//   }
//   ou { mezzanines: true } : chaîne de mezzanines (dock).
//
// Une allée présente dans les DONNÉES mais absente du plan sort dans un bloc
// « Hors plan » sous la grille — le plan ne doit jamais rien cacher.

// ── PLAN SVG « vraie salle » (02/12/2026) ───────────────────────────────────
// Chaque rayon du plan papier est posé à sa position approchée sur un canevas
// SVG (viewBox w×h), avec les COULEURS DE ZONE du plan papier. Les rayons du
// plan absents des données de l'inventaire sortent en « fantôme » : le plan
// reste entier, on voit ce qui n'a pas été couvert. `zones` : code → [x, y,
// largeur, hauteur] (un rayon plus haut que large est rendu vertical, texte
// pivoté). `decors` : habillage non cliquable (accueil, caisses, escaliers…).

// Couleurs de la légende du plan papier, par lettre d'allée.
export const COULEURS_ALLEES_QC = {
  A: "#4e8f8c",
  B: "#d96a1b",
  C: "#d81b7a",
  D: "#e3c62a",
  E: "#2d7a3f",
  F: "#8a2d2d",
  G: "#3a76c2",
  H: "#9dc4d4",
  I: "#e8dca8",
  J: "#e8c3a8",
  L: "#2d6fc9",
};
// Allées à fond clair : le texte passe en sombre pour rester lisible.
export const TEXTE_SOMBRE_QC = new Set(["D", "H", "I", "J"]);

const SALLE_MAGASIN_1 = {
  titre: "Magasin 1",
  w: 1000,
  h: 720,
  decors: [
    { type: "porte", x: 70, y: 46, w: 210, text: "ENTRÉE MAGASIN" },
    { type: "box", x: 375, y: 48, w: 105, h: 28, text: "ACCUEIL" },
    { type: "label", x: 30, y: 360, text: "BUREAUX", vertical: true },
    { type: "box", x: 845, y: 598, w: 125, h: 95, text: "SURSTOCK" },
    { type: "label", x: 330, y: 706, text: "ISSUE SECOURS" },
  ],
  zones: {
    // Zone A — ventilation (bandeaux haut centre)
    A_1: [492, 66, 140, 14],
    A_2: [492, 104, 140, 14],
    // Zone B — EPI / vêtements (haut droit)
    B_1: [650, 58, 170, 14],
    B_2: [838, 58, 52, 14],
    B_3: [876, 80, 14, 60],
    B_5: [650, 82, 118, 13],
    B_4: [650, 104, 170, 14],
    // Zone C — caisse stock / expo / promo (haut gauche)
    C_6: [80, 100, 78, 58],
    C_5: [92, 166, 34, 13],
    C_3: [196, 150, 16, 48],
    C_2: [190, 206, 40, 13],
    C_4: [238, 98, 16, 98],
    C_1: [300, 112, 88, 128],
    // Zone D — consommables + marques (bandeaux sous A/B)
    D_1: [560, 128, 260, 13],
    D_5: [836, 128, 14, 76],
    D_2: [500, 152, 300, 13],
    D_3: [500, 176, 300, 13],
    D_4: [500, 200, 300, 13],
    D_6: [508, 228, 14, 46],
    D_7: [540, 228, 14, 46],
    D_8: [572, 228, 14, 46],
    D_10: [604, 228, 14, 46],
    D_9: [650, 224, 34, 50],
    // Zone E — plomberie / élec (rayons horizontaux, droite haut)
    E_1: [715, 252, 235, 13],
    E_2: [726, 276, 212, 13],
    E_3: [726, 300, 212, 13],
    E_4: [726, 324, 212, 13],
    E_5: [726, 348, 212, 13],
    E_6: [726, 372, 212, 13],
    E_9: [715, 396, 235, 13],
    E_7: [958, 250, 14, 62],
    E_8: [958, 318, 14, 62],
    // Zone F — échelles / peinture / bois (droite bas)
    F_1: [715, 424, 235, 13],
    F_2: [726, 448, 212, 13],
    F_3: [726, 472, 212, 13],
    F_4: [726, 496, 212, 13],
    F_5: [726, 520, 212, 13],
    F_7: [726, 544, 100, 13],
    F_8: [840, 544, 98, 13],
    F_6: [946, 478, 34, 24],
    F_9: [958, 520, 16, 110],
    F_10: [390, 648, 430, 16],
    // Zone G — quincaillerie bâtiment (allées verticales, centre droit)
    G_1: [408, 295, 16, 108],
    G_2: [408, 428, 16, 108],
    G_3: [452, 295, 16, 108],
    G_4: [452, 428, 16, 108],
    G_5: [496, 295, 16, 108],
    G_6: [496, 428, 16, 108],
    G_7: [540, 295, 16, 108],
    G_8: [540, 428, 16, 108],
    G_9: [584, 295, 16, 108],
    G_10: [584, 428, 16, 108],
    G_11: [640, 295, 16, 108],
    // Zone H — outillage (3 rangées d'allées verticales, centre gauche)
    H_4: [132, 295, 16, 100],
    H_1: [176, 295, 16, 100],
    H_12: [220, 295, 16, 100],
    H_9: [264, 295, 16, 100],
    H_6: [308, 295, 16, 100],
    H_3: [348, 295, 16, 100],
    H_15: [382, 295, 10, 100],
    H_2: [176, 420, 16, 95],
    H_13: [220, 420, 16, 95],
    H_10: [264, 420, 16, 95],
    H_7: [308, 420, 16, 95],
    H_16: [382, 420, 10, 95],
    H_14: [220, 545, 16, 85],
    H_11: [264, 545, 16, 85],
    H_8: [308, 545, 16, 85],
    H_5: [348, 545, 16, 85],
    // Zone I — machines / aménagement (bord gauche)
    I_15: [52, 295, 16, 55],
    I_14: [52, 360, 16, 40],
    I_13: [76, 295, 16, 40],
    I_11: [76, 345, 16, 55],
    I_12: [60, 420, 60, 14],
    I_8: [96, 450, 16, 170],
    I_10: [128, 448, 16, 80],
    I_5: [152, 448, 16, 80],
    I_2: [176, 448, 16, 80],
    I_9: [128, 548, 16, 70],
    I_6: [152, 548, 16, 70],
    I_3: [176, 548, 16, 78],
    I_1: [200, 548, 16, 78],
    I_7: [120, 638, 70, 13],
  },
};

const SALLE_MAGASIN_2 = {
  titre: "Magasin 2 — RDC",
  w: 1000,
  h: 265,
  decors: [
    { type: "porte", x: 790, y: 18, w: 180, text: "ENTRÉE MAGASIN" },
    { type: "box", x: 800, y: 70, w: 80, h: 45, text: "CAISSE" },
  ],
  zones: {
    J_12: [190, 24, 560, 13],
    J_11: [60, 36, 70, 60],
    J_13: [100, 120, 26, 60],
    J_3: [150, 165, 34, 40],
    J_10: [210, 48, 16, 95],
    J_9: [300, 48, 16, 95],
    J_8: [390, 48, 16, 95],
    J_7: [480, 48, 16, 95],
    J_6: [570, 48, 16, 95],
    J_5: [660, 48, 16, 95],
    J_4: [760, 34, 16, 100],
    J_2: [230, 170, 290, 70],
    J_1: [570, 170, 330, 70],
  },
};

const SALLE_MAGASIN_2_MEZZ = {
  titre: "Magasin 2 — Mezzanine",
  w: 600,
  h: 215,
  decors: [
    { type: "box", x: 60, y: 165, w: 60, h: 30, text: "SAS" },
    { type: "box", x: 300, y: 95, w: 70, h: 55, text: "ESCALIER" },
  ],
  zones: {
    L_2: [40, 28, 130, 12],
    L_1: [190, 28, 210, 12],
    L_9: [430, 28, 130, 12],
    L_3: [30, 52, 14, 120],
    L_4: [60, 72, 150, 12],
    L_5: [60, 100, 145, 12],
    L_7: [250, 68, 90, 30],
    L_10: [430, 78, 110, 12],
    L_11: [430, 112, 110, 12],
    L_8: [390, 118, 14, 80],
    L_6: [130, 165, 160, 13],
    L_12: [430, 145, 90, 25],
    L_13: [440, 188, 140, 12],
  },
};

export const PLANS_MAGASIN = {
  QC: {
    MAGASIN: {
      // Plan SVG « vraie salle » — prioritaire sur la grille `aires` ci-dessous
      // (conservée en repli si le SVG devait être retiré).
      svg: {
        salles: [SALLE_MAGASIN_1, SALLE_MAGASIN_2, SALLE_MAGASIN_2_MEZZ],
        couleurs: COULEURS_ALLEES_QC,
        textesSombres: TEXTE_SOMBRE_QC,
      },
      aires: [
        "entree aC aA aB",
        "aI aH aG aD",
        "aI aH aG aE",
        "aI aH aG aF",
        "aJ aJ aL aL",
      ],
      colonnes:
        "minmax(170px, 1fr) minmax(170px, 1fr) minmax(170px, 1fr) minmax(240px, 1.45fr)",
      sens: {
        A: "h",
        B: "h",
        C: "h",
        D: "h",
        E: "v",
        F: "v",
        G: "v",
        H: "v",
        I: "v",
        J: "h",
        L: "h",
      },
      secteurs: {
        J: "Magasin 2 · RDC",
        L: "Magasin 2 · mezzanine",
      },
      entree: "Entrée magasin · Accueil",
    },
    DOCK: { mezzanines: true },
  },
};

/**
 * Disposition d'un emplacement pour une société, ou null (→ rendu générique).
 */
export const getPlanEmplacement = (trigramme, emplacement) =>
  PLANS_MAGASIN[String(trigramme || "").toUpperCase()]?.[
    String(emplacement || "").toUpperCase()
  ] || null;

export default PLANS_MAGASIN;
