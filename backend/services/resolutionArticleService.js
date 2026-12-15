// backend/services/resolutionArticleService.js
//
// Résolution d'un code saisi/bipé vers la fiche ACTIVE du catalogue — extraite
// de bipageController le 15/12/2026 (qui la RÉEXPORTE : les importeurs
// historiques — fiches de contrôle, localisation, vérification point rouge —
// ne changent pas). Extraction motivée par le poste Localisation HORS LIGNE :
// cette fonction ne dépend que du cache articles (DBF), mais le contrôleur
// bipage importe les modèles Mongo — inembarquable dans l'application de
// poste. Ne rien ajouter ici qui dépende d'un modèle mongoose.

import articleCacheService from "./articleService.js";

/**
 * Résout un code saisi (GENCOD ou NART, zéros de tête tolérés) vers la fiche
 * ACTIVE du catalogue : même suivi des renvois GENDOUBL que la fiche de
 * contrôle (10 sauts max, arrêt sur la dernière fiche trouvée).
 */
export const resoudreArticleActif = async (entreprise, code) => {
  let record = null;
  try {
    record = await articleCacheService.findByCode(entreprise, code);
  } catch {
    record = null;
  }
  let renvoye = false;
  if (record) {
    let sauts = 0;
    while (sauts < 10) {
      const gendoubl = String(record.GENDOUBL || "").trim();
      if (!gendoubl) break;
      let suivant = null;
      try {
        suivant = await articleCacheService.findByNart(entreprise, gendoubl);
      } catch {
        suivant = null;
      }
      if (!suivant) break;
      record = suivant;
      renvoye = true;
      sauts += 1;
    }
  }
  return { record, renvoye };
};
