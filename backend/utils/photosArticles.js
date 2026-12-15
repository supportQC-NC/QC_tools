// backend/utils/photosArticles.js
//
// Localisation du FICHIER photo d'un article dans un dossier de photos —
// extrait de photoController le 15/12/2026 (qui s'en sert toujours).
// Extraction motivée par le poste Localisation HORS LIGNE : le contrôleur
// importe le modèle Entreprise (mongoose), inembarquable dans l'application
// de poste, alors que cette recherche de fichier est pure (fs + path).

import path from "path";
import fs from "fs";

/** Extensions d'images supportées (ordre de priorité). */
export const SUPPORTED_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];

export const MIME_TYPES = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  bmp: "image/bmp",
};

/** Ne garde que les caractères sûrs d'un code article pour un nom de fichier. */
export const nettoyerNartPhoto = (nart) =>
  String(nart || "")
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, "");

/**
 * Cherche un fichier photo avec différentes extensions et casses.
 * @returns {object|null} { photoPath, extension } ou null
 */
export const findPhotoFile = (basePath, nartClean) => {
  for (const ext of SUPPORTED_EXTENSIONS) {
    // Essayer le nom tel quel
    const testPath = path.join(basePath, `${nartClean}.${ext}`);
    if (fs.existsSync(testPath)) {
      return { photoPath: testPath, extension: ext };
    }

    // Essayer en majuscules
    const testPathUpper = path.join(
      basePath,
      `${nartClean.toUpperCase()}.${ext}`,
    );
    if (fs.existsSync(testPathUpper)) {
      return { photoPath: testPathUpper, extension: ext };
    }

    // Essayer avec extension en majuscules
    const testPathExtUpper = path.join(
      basePath,
      `${nartClean}.${ext.toUpperCase()}`,
    );
    if (fs.existsSync(testPathExtUpper)) {
      return { photoPath: testPathExtUpper, extension: ext };
    }

    // Essayer tout en majuscules
    const testPathAllUpper = path.join(
      basePath,
      `${nartClean.toUpperCase()}.${ext.toUpperCase()}`,
    );
    if (fs.existsSync(testPathAllUpper)) {
      return { photoPath: testPathAllUpper, extension: ext };
    }
  }

  return null;
};
