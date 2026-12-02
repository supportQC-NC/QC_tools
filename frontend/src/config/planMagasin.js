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

export const PLANS_MAGASIN = {
  QC: {
    MAGASIN: {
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
