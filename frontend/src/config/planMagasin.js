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
  // Vitrines (codes V…) : violet, absent du plan papier — rayons mobiles.
  V: "#9b59c9",
};
// Allées à fond clair : le texte passe en sombre pour rester lisible.
export const TEXTE_SOMBRE_QC = new Set(["D", "H", "I", "J"]);

/**
 * FACES DE RAYON : l'inventaire nomme souvent ses zones PAR FACE d'un même
 * rayon physique — « F_2d » (droite), « F_2g » (gauche), « A_2f » (face),
 * « I_4b » (bout). Le plan papier ne dessine que le RAYON : toutes ses faces
 * se rattachent au même rect. Ce helper rend le code du rayon de base
 * (« F_2d » → « F_2 », « H_16 » → « H_16 »).
 */
export const codeBaseRayon = (code) => {
  const s = String(code || "").trim().toUpperCase();
  const m = /^(.*_\d+)[GDFB]$/.exec(s);
  return m ? m[1] : s;
};

/**
 * VITRINES : un code qui CONTIENT un segment V<n> final désigne une vitrine
 * accrochée à un RAYON — ex. « I_1G_V1 » = vitrine 1 du rayon I_1, côté
 * Gauche. Le numéro est facultatif (« B_1_V » = la vitrine unique du rayon
 * B_1). La vitrine est posée SUR le plan, collée à son rayon parent.
 */
export const estCodeVitrine = (code) => {
  const segs = String(code || "").toUpperCase().split("_");
  return segs.length >= 2 && /^V\d*[A-Z]?$/.test(segs[segs.length - 1]);
};

/**
 * Décompose un code de vitrine :
 *   « I_1G_V1 » → { etiquette: "V1", parent: "I_1G", parentBase: "I_1",
 *                   cote: "G" }
 * `parent` = le code SANS le segment V ; `parentBase` = le même sans la
 * FACE du repère — G/D mais aussi F/B (c'est lui qu'on retrouve sur le
 * plan) ; `cote` = G (gauche) ou D (droite), "" si non précisé (une face
 * F/B est placée comme D).
 */
export const infoVitrine = (code) => {
  const segs = String(code || "").trim().toUpperCase().split("_");
  const etiquette = segs[segs.length - 1];
  const parentSegs = segs.slice(0, -1);
  const parent = parentSegs.join("_");
  const dernier = parentSegs[parentSegs.length - 1] || "";
  const m = /^(\d+[A-Z]*?)([GDFB])$/.exec(dernier);
  const cote = m && m[2] === "G" ? "G" : m ? "D" : "";
  const parentBase = m
    ? [...parentSegs.slice(0, -1), m[1]].join("_")
    : parent;
  return { etiquette, parent, parentBase, cote };
};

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
  // REPLI des vitrines : une vitrine (code …_V<n>) est normalement COLLÉE à
  // son rayon parent sur le plan ; quand le rayon n'est repéré dans aucune
  // salle, elle atterrit dans cette bande près de l'entrée plutôt que de
  // disparaître.
  bandes: [{ titre: "VITRINES (rayon non repéré)", x: 62, y: 56, w: 290, h: 38 }],
  zones: {
    // Zone A — ventilation (bandeaux haut centre, empilés A_1 → A_5)
    A_1: [492, 58, 140, 13],
    A_2: [492, 76, 140, 13],
    A_4: [492, 94, 140, 13],
    A_5: [492, 112, 140, 13],
    // Zone B — EPI / vêtements (haut droit)
    B_1: [650, 58, 170, 14],
    B_2: [838, 58, 52, 14],
    B_3: [876, 80, 14, 60],
    B_5: [650, 82, 118, 13],
    B_4: [650, 104, 170, 14],
    // Zone C — caisse stock / expo / promo (haut gauche)
    C_6: [80, 100, 78, 58],
    C_5: [92, 166, 34, 13],
    C_7: [92, 190, 34, 13],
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
    D_11: [700, 228, 14, 46],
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
    H_17: [382, 545, 10, 85],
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
    I_4: [200, 448, 16, 80],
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

// ── DOCK : une SALLE (mezzanine / pièce) par allée, d'après les pages du plan
// papier (DOCK A OUTILLAGE … DOCK K BUREAU). Chaque salle est monochrome sur
// le papier : `couleur` prime alors sur la couleur d'allée.
const DOCK_A = {
  titre: "Dock A — Outillage (mezz)",
  w: 1000,
  h: 700,
  couleur: "#d96a1b",
  decors: [
    { type: "box", x: 135, y: 322, w: 60, h: 83, text: "ESCALIER" },
    { type: "label", x: 940, y: 560, text: "PC" },
  ],
  zones: {
    A_9: [136, 64, 230, 40],
    A_8: [372, 64, 118, 40],
    A_10: [136, 105, 33, 168],
    A_11: [260, 180, 20, 115],
    A_12: [289, 180, 40, 115],
    A_13: [339, 180, 40, 115],
    A_14: [389, 180, 21, 115],
    A_15: [255, 372, 124, 35],
    A_16: [336, 407, 43, 255],
    A_17: [509, 627, 375, 45],
    A_7: [487, 122, 42, 382],
    A_6: [586, 64, 30, 456],
    A_5: [650, 64, 27, 456],
    A_4: [719, 64, 27, 456],
    A_3: [787, 64, 27, 456],
    A_2: [862, 64, 27, 456],
    A_1: [930, 64, 28, 456],
  },
};

const DOCK_B = {
  titre: "Dock B — Élec (mezz)",
  w: 1000,
  h: 650,
  couleur: "#5aa7e8",
  decors: [
    { type: "box", x: 497, y: 75, w: 62, h: 60, text: "SAS" },
    { type: "box", x: 145, y: 507, w: 102, h: 77, text: "ESCALIER" },
    { type: "label", x: 620, y: 20, text: "VERS MEZZ A ▲" },
    { type: "label", x: 500, y: 640, text: "VERS MEZZ C ▼" },
  ],
  zones: {
    B_1: [627, 30, 340, 65],
    B_2: [627, 140, 340, 62],
    B_11: [159, 139, 338, 33],
    B_10: [159, 216, 338, 30],
    B_9: [174, 289, 341, 63],
    B_8: [167, 411, 347, 46],
    B_12: [72, 330, 30, 162],
    B_7: [247, 525, 267, 30],
    B_3: [672, 290, 272, 30],
    B_4: [672, 347, 272, 60],
    B_5: [672, 436, 272, 61],
    B_6: [672, 539, 272, 63],
  },
};

const DOCK_C = {
  titre: "Dock C — Blum (mezz)",
  w: 1000,
  h: 640,
  couleur: "#2196d9",
  decors: [
    { type: "box", x: 135, y: 295, w: 60, h: 112, text: "ESCALIER" },
    { type: "label", x: 300, y: 70, text: "VERS MEZZ B ▲" },
    { type: "label", x: 135, y: 440, text: "PC" },
  ],
  zones: {
    C_12: [135, 114, 120, 25],
    C_11: [97, 146, 26, 111],
    C_13: [135, 146, 120, 113],
    C_10: [202, 295, 26, 112],
    C_9: [135, 462, 26, 142],
    C_8: [200, 490, 32, 75],
    C_1: [432, 164, 295, 25],
    C_2: [432, 232, 295, 25],
    C_3: [432, 304, 295, 25],
    C_4: [432, 377, 295, 25],
    C_5: [432, 461, 295, 23],
    C_6: [382, 567, 295, 32],
    C_7: [697, 552, 52, 52],
  },
};

const DOCK_D = {
  titre: "Dock D (mezz)",
  w: 1000,
  h: 620,
  couleur: "#4e8f8c",
  decors: [
    { type: "box", x: 114, y: 216, w: 145, h: 25, text: "COMPTOIR" },
    { type: "box", x: 311, y: 528, w: 145, h: 39, text: "SAS" },
    { type: "label", x: 100, y: 355, text: "◀ VERS DOCK B" },
    { type: "label", x: 620, y: 605, text: "VERS DOCK E ▼" },
  ],
  zones: {
    D_3: [114, 132, 211, 23],
    D_2: [327, 132, 142, 23],
    D_1: [470, 132, 357, 23],
    D_9: [432, 216, 302, 61],
    D_4: [787, 171, 40, 121],
    D_5: [787, 295, 40, 120],
    D_10: [432, 351, 302, 62],
    D_8: [114, 517, 191, 38],
    D_7: [464, 517, 147, 41],
    D_6: [680, 517, 147, 41],
  },
};

const DOCK_E = {
  titre: "Dock E — Fond (mezz)",
  w: 1000,
  h: 245,
  couleur: "#2196d9",
  decors: [
    { type: "box", x: 199, y: 10, w: 128, h: 40, text: "ESCALIER" },
    { type: "box", x: 187, y: 202, w: 96, h: 25, text: "SAS" },
    { type: "label", x: 60, y: 190, text: "◀ VERS DOCK" },
  ],
  zones: {
    E_7: [114, 40, 25, 122],
    E_5: [169, 55, 162, 27],
    E_6: [169, 125, 162, 27],
    E_1: [411, 12, 528, 22],
    E_2: [411, 67, 528, 25],
    E_3: [411, 135, 528, 25],
    E_4: [549, 195, 390, 26],
  },
};

const DOCK_F = {
  titre: "Dock F — Fond RDC",
  w: 1000,
  h: 400,
  couleur: "#2196d9",
  decors: [
    { type: "box", x: 114, y: 132, w: 126, h: 51, text: "ESCALIER" },
    { type: "box", x: 368, y: 200, w: 467, h: 72, text: "ZONE DE CONTRÔLE" },
    { type: "box", x: 279, y: 322, w: 503, h: 23, text: "TABLE DE CONTRÔLE" },
    { type: "label", x: 170, y: 385, text: "PORTE D'ACCÈS — VERS DOCK" },
    { type: "label", x: 760, y: 385, text: "PORTE D'ACCÈS — VERS COUR" },
  ],
  zones: {
    F_1: [279, 134, 660, 26],
    F_2: [914, 167, 25, 89],
    F_3: [114, 224, 48, 105],
  },
};

const DOCK_G = {
  titre: "Dock G — RDC",
  w: 1000,
  h: 700,
  couleur: "#4e8f8c",
  decors: [
    { type: "box", x: 735, y: 106, w: 196, h: 296, text: "DÉPÔT SAV" },
  ],
  zones: {
    G_3: [67, 324, 573, 41],
    G_4: [67, 552, 40, 70],
    G_1: [347, 579, 347, 41],
    G_2: [695, 565, 40, 105],
  },
};

const DOCK_H = {
  titre: "Dock H — RDC (visserie)",
  w: 1000,
  h: 700,
  couleur: "#3a76c2",
  decors: [
    { type: "box", x: 268, y: 630, w: 137, h: 42, text: "ESCALIER" },
    { type: "label", x: 200, y: 560, text: "◀ VERS DOCK" },
    { type: "label", x: 430, y: 665, text: "◀ VERS DOCK B" },
  ],
  zones: {
    H_6: [268, 186, 41, 233],
    H_5: [347, 186, 41, 233],
    H_4: [444, 186, 40, 233],
    H_3: [485, 387, 132, 31],
    H_2: [624, 387, 31, 82],
    H_9: [268, 596, 56, 31],
    H_8: [326, 547, 30, 80],
    H_7: [356, 547, 33, 80],
    H_1: [514, 644, 131, 31],
  },
};

const DOCK_I = {
  titre: "Dock I — Comptoir",
  w: 1000,
  h: 600,
  couleur: "#e8a516",
  decors: [
    { type: "box", x: 295, y: 480, w: 162, h: 77, text: "SURSTOCK SOUS ESCALIER" },
    { type: "label", x: 60, y: 545, text: "◀ VERS MAGASIN" },
  ],
  zones: {
    I_11: [19, 192, 60, 227],
    I_10: [102, 191, 58, 56],
    I_9: [102, 248, 58, 55],
    I_8: [102, 305, 58, 116],
    I_13: [165, 181, 62, 240],
    I_12: [229, 114, 267, 63],
    I_1: [497, 114, 72, 292],
    I_2: [632, 114, 72, 267],
    I_3: [767, 114, 72, 267],
    I_4: [898, 114, 71, 407],
    I_5: [500, 522, 470, 33],
    I_6: [265, 447, 191, 30],
    I_7: [149, 507, 90, 61],
  },
};

const DOCK_J = {
  titre: "Dock J — Chambre froide",
  w: 1000,
  h: 560,
  couleur: "#7a9cc9",
  decors: [{ type: "label", x: 968, y: 460, text: "ENTRÉE ◀", vertical: false }],
  zones: {
    J_12: [79, 184, 381, 50],
    J_6: [489, 184, 128, 50],
    J_5: [629, 184, 336, 50],
    J_13: [7, 249, 36, 223],
    J_11: [100, 304, 286, 45],
    J_10: [100, 350, 286, 45],
    J_14: [389, 295, 37, 100],
    J_8: [452, 304, 17, 211],
    J_7: [472, 304, 38, 186],
    J_3: [931, 239, 33, 105],
    J_4: [647, 355, 30, 86],
    J_2: [677, 355, 287, 86],
    J_9: [7, 476, 460, 51],
    J_1: [482, 476, 476, 51],
  },
};

const DOCK_K = {
  titre: "Dock K — Bureau",
  w: 1000,
  h: 600,
  couleur: "#7a74c9",
  decors: [
    { type: "box", x: 192, y: 132, w: 98, h: 40, text: "BAIE BRASSAGE" },
  ],
  zones: {
    K_1: [362, 132, 465, 40],
    K_2: [218, 212, 609, 80],
    K_3: [218, 341, 609, 40],
    K_4: [218, 429, 609, 40],
    K_5: [218, 519, 609, 40],
    K_6: [114, 331, 38, 241],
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
    DOCK: {
      // Plan SVG « vraie salle » : une pièce par allée, comme les pages du
      // plan papier. Chaque salle est MONOCHROME (salle.couleur), pas de
      // légende de couleurs. La chaîne de mezzanines reste le repli.
      svg: {
        salles: [
          DOCK_A,
          DOCK_B,
          DOCK_C,
          DOCK_D,
          DOCK_E,
          DOCK_F,
          DOCK_G,
          DOCK_H,
          DOCK_I,
          DOCK_J,
          DOCK_K,
        ],
        couleurs: {},
        textesSombres: new Set(["I"]),
      },
      mezzanines: true,
    },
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
