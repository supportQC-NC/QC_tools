// backend/middleware/prestataireAccess.js
//
// CLOISONNEMENT DU COMPTE PRESTATAIRE (Infodis) — 18/12/2026.
//
// Le compte Infodis est un `user` dont le SEUL module accordé est
// `ticket_infodis_presta`. Or beaucoup d'écrans et d'API ne sont gardés que
// par « être connecté » (espace d'équipe, tâches, Mon menu, notifications,
// chat…) : sans verrou supplémentaire, le prestataire y accédait (constaté
// par le client le 18/12).
//
// Règle : un compte est PRESTATAIRE quand il n'est pas admin, n'a pas
// `allModules`, et que le seul module où il possède un droit est
// `ticket_infodis_presta`. Un tel compte est ENFERMÉ dans une liste blanche
// d'URL — tout le reste répond 403. Le même critère est recalculé côté
// frontend (adminModules.estComptePrestataire) pour rediriger les écrans,
// mais C'EST CE VERROU SERVEUR QUI PROTÈGE : le front n'est que du confort.
//
// ⚠️ Corollaire assumé : accorder un 2e module au compte Infodis le fait
// sortir du statut prestataire (le verrou tombe). C'est documenté dans le
// guide : ce compte doit porter UN module exactement.

/** Le document Permission correspond-il à un compte prestataire ? */
export const estPermissionPrestataire = (permission) => {
  if (!permission || permission.allModules) return false;
  const modules = permission.modules || {};
  let aLeModulePresta = false;
  for (const [cle, droits] of Object.entries(modules)) {
    const accorde = droits && (droits.read || droits.write || droits.delete);
    if (!accorde) continue;
    if (cle === "ticket_infodis_presta") {
      aLeModulePresta = true;
    } else {
      return false; // un autre module accordé : compte interne normal
    }
  }
  return aLeModulePresta;
};

// Liste blanche du prestataire. Préfixes d'URL (req.originalUrl), méthode
// indifférente sauf mention : son écran, la déconnexion, son propre profil
// (changement de mot de passe), et la LECTURE de l'habillage du menu — sans
// elle la coquille de l'application (sidebar) s'affiche en erreur.
const PREFIXES_AUTORISES = [
  "/api/tickets-infodis/presta",
  "/api/users/logout",
  "/api/users/profile",
];
const PREFIXES_AUTORISES_GET = ["/api/menu-layout", "/api/menu-hints"];

/** L'URL est-elle permise à un compte prestataire ? */
export const urlAutoriseePrestataire = (req) => {
  const url = String(req.originalUrl || "").split("?")[0];
  if (PREFIXES_AUTORISES.some((p) => url.startsWith(p))) return true;
  if (
    req.method === "GET" &&
    PREFIXES_AUTORISES_GET.some((p) => url.startsWith(p))
  ) {
    return true;
  }
  return false;
};
