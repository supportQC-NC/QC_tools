// src/config/inventaireVisuel.js
//
// LANGAGE COULEUR UNIQUE des écrans d'inventaire par zone (08/12/2026,
// demande client) : provenances des lignes et marques de la fiche de contrôle
// portaient des nuances différentes selon l'écran — une seule palette,
// consommée par Détail des bipages, Danger, Détection doublons, Fiches…
//
// ⚠️ Purement VISUEL : libellés et couleurs, aucune logique. Les phases
// (papillonnage / bipage / contrôle / vérif) restent dans
// utils/progressionInventaire.js (PHASE_META), déjà partagé.

// Provenance d'une ligne de bipage (champ `source` de LigneBipage ; `estAjout`
// distingue le complément d'un second passage à l'intérieur du collecteur).
export const PROVENANCE_META = {
  dat: { label: "Collecteur", color: "#60a5fa" },
  ajout: { label: "Ajout collecteur", color: "#c084fc" },
  proforma: { label: "Proforma", color: "#34d399" },
  excel: { label: "Excel", color: "#2dd4bf" },
  manuel: { label: "Ajout manuel", color: "#fbbf24" },
  controle: { label: "Ajout contrôle", color: "#fb923c" },
  // Renommage du 15/12/2026 : l'ancien « point rouge » devient « Modif
  // bipage » ; « Point rouge » désigne désormais le nouveau geste (article
  // jamais bipé dans le rayon → ligne à la quantité du scotch).
  verification: { label: "Modif bipage", color: "#f87171" },
  pointrouge: { label: "Point rouge", color: "#f472b6" },
};

/** Clé de provenance d'une ligne (source + drapeau estAjout). */
export const provenanceDe = (ligne) => {
  if (ligne?.estAjout) return "ajout";
  const s = String(ligne?.source || "dat");
  return PROVENANCE_META[s] ? s : "dat";
};

// Marques des lignes — mêmes lettres que la fiche de contrôle papier.
export const MARQUE_META = {
  D: {
    label: "D — compté plusieurs fois",
    court: "D",
    color: "#fbbf24",
    aide: "Article compté dans plusieurs séquences ou zones.",
  },
  XX: {
    label: "XX — quantité > stock",
    court: "XX",
    color: "#f87171",
    aide: "Le total bipé de l'article dépasse son stock théorique.",
  },
  C: {
    label: "C — corrigée",
    court: "C",
    color: "#38bdf8",
    aide: "Ligne corrigée à la main (reste affichée même sous le seuil).",
  },
  AJ: {
    label: "AJ — bipage d'ajout",
    court: "AJ",
    color: "#c084fc",
    aide: "Ligne d'un second passage (zone complétée après un premier dépôt).",
  },
};

// Anomalies d'une ligne (vue « Anomalies » du Détail des bipages) : LES MÊMES
// que la FICHE DE CONTRÔLE, et seulement elles (demande client du 08/12/2026
// — mêmes règles que `construireLignes`, ficheControleService) :
//   A = article inconnu du catalogue ;
//   X = surplus — le TOTAL bipé de l'article dans la zone dépasse son stock ;
//   D = même article (NART résolu) sur PLUSIEURS lignes de la zone, quantité
//       IGNORÉE.
// ⚠️ Rien à voir avec l'écran Détection doublons (même article + MÊME
// quantité) : celui-là est une sécurité supplémentaire, indépendante.
export const ANOMALIE_META = {
  A: { label: "A — article non trouvé", color: "#f87171" },
  X: { label: "X — surplus (total article > stock)", color: "#fb923c" },
  D: { label: "D — article compté plusieurs fois", color: "#fbbf24" },
};
