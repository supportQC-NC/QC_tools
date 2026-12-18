// src/config/adminModules.js
//
// Miroir frontend du registre backend. Fournit :
//  - PERMISSION_MODULES (clés + libellés + groupes) pour l'UI (UserModal) ;
//  - PATH_MODULE_MAP (chemin d'écran admin -> clé) pour le menu et <ModuleRoute> ;
//  - helpers hasModuleAccess / moduleForPath.

export const MODULE_GROUPS = {
  gestion: "Gestion",
  donnees: "Données",
  commerciaux: "Commerciaux",
  analyse: "Analyse",
  administration: "Administration",
};

export const PERMISSION_MODULES = [
  // Le libellé ne dit plus « Recherche Article » : l'écran web du même nom a
  // été retiré le 10/09/2026. Le module gouverne désormais Données ▸ Articles
  // et ▸ Fournisseurs, ainsi que la recherche article de l'app mobile.
  { key: "stock", label: "Articles & stock", group: "gestion" },
  { key: "inventaire", label: "Inventaire", group: "gestion" },
  {
    key: "localisation_inventaire",
    label: "Localisation inventaire",
    group: "gestion",
  },
  {
    key: "verification_inventaire",
    label: "Vérification point rouge",
    group: "gestion",
  },
  { key: "reapro", label: "Reapro", group: "gestion" },
  { key: "demande_reappro", label: "Listes de réappro", group: "gestion" },
  { key: "proforma", label: "Proformas", group: "gestion" },
  { key: "ctr_commande", label: "Contrôle Commandes", group: "gestion" },
  { key: "reception", label: "Réception marchandises", group: "gestion" },
  { key: "reception_manuelle", label: "Contrôle réception manuel", group: "gestion" },
  { key: "prep_commande", label: "Préparation Commandes", group: "gestion" },
  {
    key: "prep_commande_manuelle",
    label: "Préparation commande manuelle",
    group: "gestion",
  },
  { key: "envoi_cde_fournisseur", label: "Envoi Cde Fournisseur", group: "gestion" },
  { key: "ctrl_info_produit", label: "Contrôle Infos Produit", group: "gestion" },
  { key: "releve", label: "Relevé de prix", group: "gestion" },
  { key: "etiquettes", label: "Générateur d'étiquettes", group: "gestion" },
  { key: "changement_prix", label: "Changement de prix de vente", group: "gestion" },
  { key: "composition_kg", label: "Composition KG (ventes au poids)", group: "gestion" },
  { key: "historique_pachat", label: "Historique prix d'achat", group: "gestion" },
  { key: "edition_promo", label: "Édition Promo", group: "gestion" },
  { key: "mailing", label: "Mailing clients", group: "gestion" },
  { key: "communication_client", label: "Communication client", group: "gestion" },
  { key: "assistant_ia", label: "Assistant IA", group: "gestion" },
  { key: "veille", label: "Veille", group: "gestion" },
  { key: "mediatheque", label: "Médiathèque (signatures)", group: "gestion" },
  { key: "ticket_infodis", label: "Tickets Infodis", group: "gestion" },
  // Accès PRESTATAIRE : à n'accorder qu'au compte Infodis.
  {
    key: "ticket_infodis_presta",
    label: "Tickets Infodis — accès prestataire",
    group: "gestion",
  },
  { key: "client", label: "Clients", group: "donnees" },
  { key: "commandes", label: "Commandes", group: "donnees" },
  { key: "facture", label: "Factures", group: "donnees" },
  { key: "bipage", label: "Bipages", group: "donnees" },
  { key: "concurrents", label: "Concurrents", group: "donnees" },
  { key: "inventaire_proforma_admin", label: "Inventaire Proforma", group: "donnees" },
  { key: "fiches_controle_admin", label: "Fiches de contrôle", group: "donnees" },
  { key: "reception_suivi_admin", label: "Suivi Réceptions", group: "donnees" },
  { key: "suivi_entrees", label: "Suivi des entrées", group: "donnees" },
  { key: "articles_sans_photo_admin", label: "Articles sans photo", group: "donnees" },
  { key: "resa_entrees", label: "Entrées sur réservation", group: "donnees" },
  { key: "export_gisements_admin", label: "Export Gisements", group: "donnees" },
  { key: "executables_admin", label: "Exécutables", group: "donnees" },
  { key: "commerciaux_outils", label: "Outils Commerciaux", group: "commerciaux" },
  { key: "commerciaux_admin", label: "Analyse Commerciaux", group: "analyse" },
  { key: "filiales_admin", label: "Analyse Filiales", group: "analyse" },
  { key: "reappro_local_admin", label: "Reappro Local", group: "analyse" },
  { key: "debit_comptant_admin", label: "Débit / Comptant", group: "analyse" },
  { key: "gencod_doublons_admin", label: "Doublons GENCODE", group: "analyse" },
  { key: "derniere_facturation_admin", label: "Dernière facturation", group: "analyse" },
  { key: "analyse_ca_admin", label: "Analyse CA", group: "analyse" },
  { key: "analyse_ca_mensuelle_admin", label: "Analyse CA mensuelle", group: "analyse" },
  { key: "historique_promos_admin", label: "Historique promos", group: "analyse" },
  { key: "stats_commerciaux_admin", label: "Stats commerciaux", group: "analyse" },
  { key: "analyse_stock_admin", label: "Analyse stock", group: "analyse" },
  { key: "performance_dock_admin", label: "Performance réappro magasin", group: "analyse" },
  { key: "collecteurs_admin", label: "Collecteurs", group: "analyse" },
  { key: "rapport_tgc", label: "Rapports TGC", group: "analyse" },
  { key: "balances_clients", label: "Balances / clients à bloquer", group: "analyse" },
  { key: "frequentation_admin", label: "Fréquentation magasin", group: "analyse" },
  { key: "facture_analyse_admin", label: "Analyse Facturation", group: "analyse" },
  { key: "analyse_proforma_admin", label: "Analyse Proforma", group: "analyse" },
  { key: "documents_ftp_admin", label: "Documents FTP", group: "analyse" },
  { key: "dictionnaires", label: "Annuaires (personnel)", group: "gestion" },
  { key: "journal_caisse_admin", label: "Journal de Caisse", group: "analyse" },
  { key: "top_articles_admin", label: "Top Articles", group: "analyse" },
  { key: "analyse_reappro_admin", label: "Analyse Réappro", group: "analyse" },
  { key: "dashboard_admin", label: "Tableau de bord", group: "administration" },
  { key: "users_admin", label: "Utilisateurs", group: "administration" },
  { key: "entreprises_admin", label: "Entreprises", group: "administration" },
  { key: "infobulles_admin", label: "Organisation du menu", group: "administration" },
  { key: "smtp_admin", label: "Paramètres Email (SMTP)", group: "administration" },
];

export const PERMISSION_MODULE_BY_KEY = PERMISSION_MODULES.reduce((acc, m) => {
  acc[m.key] = m;
  return acc;
}, {});

// Chemin d'écran admin -> clé de permission qui le protège (préfixe).
export const PATH_MODULE_MAP = [
  { path: "/admin/tickets-infodis", key: "ticket_infodis" },
  { path: "/prestataire/tickets", key: "ticket_infodis_presta" },
  // Administration
  { path: "/admin/users", key: "users_admin" },
  // Badges : même module que la gestion des utilisateurs.
  { path: "/admin/badges", key: "users_admin" },
  { path: "/admin/entreprises", key: "entreprises_admin" },
  { path: "/admin/infobulles", key: "infobulles_admin" },
  { path: "/admin/smtp", key: "smtp_admin" },
  { path: "/admin/meilleures-ventes", key: "stock" },
  // "/admin" n'est plus un écran : il redirige vers le tableau de bord unique
  // ("/"), accessible à tout utilisateur connecté. Le module dashboard_admin
  // sert désormais à gater les WIDGETS globaux du catalogue (cf.
  // backend/config/dashboardCatalogue.js).
  // Données
  { path: "/admin/articles", key: "stock" },
  { path: "/admin/fournisseurs", key: "stock" },
  { path: "/admin/clients", key: "client" },
  { path: "/admin/reservations", key: "proforma" },
  { path: "/admin/commandes", key: "commandes" },
  { path: "/admin/proformas", key: "proforma" },
  { path: "/admin/factures", key: "facture" },
  { path: "/admin/concurrents", key: "concurrents" },
  { path: "/admin/releves", key: "releve" },
  { path: "/changement-prix", key: "changement_prix" },
  { path: "/composition-kg", key: "composition_kg" },
  { path: "/historique-pachat", key: "historique_pachat" },
  { path: "/reception-manuelle", key: "reception_manuelle" },
  { path: "/preparation-manuelle", key: "prep_commande_manuelle" },
  { path: "/admin/suivi-preparation", key: "prep_commande_manuelle" },
  { path: "/demandes-reappro", key: "demande_reappro" },
  { path: "/admin/suivi-reappro", key: "demande_reappro" },
  { path: "/mailing", key: "mailing" },
  { path: "/communication-client", key: "communication_client" },
  { path: "/assistant-ia", key: "assistant_ia" },
  { path: "/veille", key: "veille" },
  { path: "/mediatheque", key: "mediatheque" },
  { path: "/admin/inventaire-proforma", key: "inventaire_proforma_admin" },
  { path: "/admin/fiches-controle", key: "fiches_controle_admin" },
  { path: "/admin/suivi-receptions", key: "reception_suivi_admin" },
  { path: "/admin/suivi-entrees", key: "suivi_entrees" },
  { path: "/admin/resa-entrees", key: "resa_entrees" },
  { path: "/admin/export-gisements", key: "export_gisements_admin" },
  { path: "/admin/dictionnaire-rayons", key: "export_gisements_admin" },
  { path: "/admin/executables", key: "executables_admin" },
  { path: "/admin/inventaires", key: "inventaire" },
  { path: "/admin/zones", key: "inventaire" },
  { path: "/admin/inventaire-progression", key: "inventaire" },
  { path: "/admin/zones-sans-bipage", key: "inventaire" },
  { path: "/admin/inventaire-dashboard", key: "inventaire" },
  { path: "/admin/zones-retouchees", key: "inventaire" },
  { path: "/admin/ecarts-zones", key: "inventaire" },
  { path: "/admin/recap-zones", key: "inventaire" },
  { path: "/admin/suivi-inventaire", key: "inventaire" },
  { path: "/admin/inventaire-bilans", key: "inventaire" },
  { path: "/admin/suivi-bipage", key: "inventaire" },
  { path: "/admin/detection-doublons", key: "inventaire" },
  { path: "/admin/agents-inventaire", key: "inventaire" },
  { path: "/admin/localisation-inventaire", key: "localisation_inventaire" },
  { path: "/admin/verification-point-rouge", key: "verification_inventaire" },
  { path: "/admin/bipages", key: "bipage" },
  { path: "/admin/ajout-controle-inventaire", key: "bipage" },
  { path: "/admin/demandes-bipage", key: "bipage" },
  { path: "/admin/suivi-demandes-bipage", key: "bipage" },
  { path: "/admin/reappros", key: "reapro" },
  { path: "/reappro-mecalac", key: "reapro" },
  { path: "/admin/envoi-cde-fournisseur", key: "envoi_cde_fournisseur" },
  // Commerciaux (accès global unique)
  { path: "/admin/top-ventes", key: "commerciaux_outils" },
  // Analyse
  { path: "/admin/commerciaux", key: "commerciaux_admin" },
  { path: "/admin/filiales", key: "filiales_admin" },
  { path: "/admin/reappro-local", key: "reappro_local_admin" },
  { path: "/admin/debit-comptant", key: "debit_comptant_admin" },
  { path: "/admin/gencod-doublons", key: "gencod_doublons_admin" },
  { path: "/admin/articles-sans-photo", key: "articles_sans_photo_admin" },
  { path: "/admin/derniere-facturation", key: "derniere_facturation_admin" },
  { path: "/admin/analyse-ca", key: "analyse_ca_admin" },
  { path: "/admin/analyse-ca-mensuelle", key: "analyse_ca_mensuelle_admin" },
  { path: "/admin/historique-promos", key: "historique_promos_admin" },
  { path: "/admin/stats-commerciaux", key: "stats_commerciaux_admin" },
  { path: "/admin/analyse-stock", key: "analyse_stock_admin" },
  { path: "/admin/performance-dock", key: "performance_dock_admin" },
  { path: "/admin/collecteurs", key: "collecteurs_admin" },
  { path: "/admin/rapport-tgc", key: "rapport_tgc" },
  { path: "/admin/balances-clients", key: "balances_clients" },
  { path: "/admin/frequentation", key: "frequentation_admin" },
  { path: "/admin/collecteurs-carte", key: "collecteurs_admin" },
  { path: "/admin/facture-analyse", key: "facture_analyse_admin" },
  { path: "/admin/analyse-proforma", key: "analyse_proforma_admin" },
  { path: "/admin/documents-ftp", key: "documents_ftp_admin" },
  { path: "/dictionnaires", key: "dictionnaires" },
  { path: "/admin/journal-caisse", key: "journal_caisse_admin" },
  { path: "/admin/top-articles", key: "top_articles_admin" },
  { path: "/admin/analyse-reappro", key: "analyse_reappro_admin" },
];

// L'utilisateur a-t-il l'action demandée sur ce module ?
// role admin et allModules -> accès total.
export function hasModuleAccess(userInfo, moduleKey, action = "read") {
  if (!userInfo) return false;
  if (userInfo.role === "admin") return true;
  const perm = userInfo.permissions;
  if (!perm) return false;
  if (perm.allModules) return true;
  const m = perm.modules?.[moduleKey];
  return !!(m && m[action]);
}

// ===========================================================================
// COMPTE PRESTATAIRE (Infodis) — même critère que le serveur
// (backend/middleware/prestataireAccess.js) : non-admin, pas allModules, et
// le SEUL module accordé est ticket_infodis_presta. Miroir de CONFORT : le
// vrai verrou est côté serveur (403 hors liste blanche) — ici on redirige
// les écrans (PrivateRoute) pour ne pas afficher des pages mortes.
export function estComptePrestataire(userInfo) {
  if (!userInfo || userInfo.role === "admin") return false;
  const perm = userInfo.permissions;
  if (!perm || perm.allModules) return false;
  let aLeModulePresta = false;
  for (const [cle, droits] of Object.entries(perm.modules || {})) {
    const accorde = droits && (droits.read || droits.write || droits.delete);
    if (!accorde) continue;
    if (cle === "ticket_infodis_presta") aLeModulePresta = true;
    else return false;
  }
  return aLeModulePresta;
}

// ===========================================================================
// PROFIL COMMERCIAL — espace dédié /commercial/*
// ===========================================================================
// Le profil est porté par Permission.commercial ({ actif, codes:[{entreprise, code}] })
// et NON par un module : un commercial voit son espace dès qu'il est actif et
// rattaché à au moins un code vendeur. Les modules supplémentaires (recherche
// article, etc.) restent gérés par le système de droits habituel.

// L'utilisateur a-t-il un profil commercial exploitable ?
export function estCommercial(userInfo) {
  const c = userInfo?.permissions?.commercial;
  return !!(c && c.actif && (c.codes || []).length > 0);
}

// Sociétés (ids) sur lesquelles il possède un code vendeur.
export function entreprisesCommerciales(userInfo) {
  const c = userInfo?.permissions?.commercial;
  if (!c?.actif) return [];
  const ids = new Set(
    (c.codes || [])
      .map((l) => String(l.entreprise?._id || l.entreprise || ""))
      .filter(Boolean),
  );
  return [...ids];
}

// Clé de permission protégeant un chemin (préfixe le plus spécifique), ou null.
export function moduleForPath(pathname) {
  let best = null;
  for (const entry of PATH_MODULE_MAP) {
    if (pathname === entry.path || pathname.startsWith(entry.path + "/")) {
      if (!best || entry.path.length > best.path.length) best = entry;
    }
  }
  return best ? best.key : null;
}

// ===========================================================================
// HIÉRARCHIE — miroir CLIENT de l'atténuation serveur (assertGrantWithinScope).
// Sert à l'UI (UserModal) : un acteur ne peut proposer/accorder que ce qu'il a.
// La sécurité RÉELLE reste côté serveur ; ceci évite juste des tentatives vaines.
// ===========================================================================

// Super-admin côté client : admin + (aucune permission héritée OU allEntreprises).
export function isSuperAdminClient(userInfo) {
  if (!userInfo || userInfo.role !== "admin") return false;
  const p = userInfo.permissions;
  return !p || p.allEntreprises === true;
}

// Rôles que l'acteur peut attribuer (miroir de canAssignRole).
export function assignableRoles(userInfo) {
  if (isSuperAdminClient(userInfo)) return ["user", "responsable", "admin"];
  if (userInfo?.role === "admin") return ["user", "responsable"];
  if (userInfo?.role === "responsable") return ["user"];
  return [];
}

// L'acteur peut-il accorder « tous les modules » ? (un admin a tous les modules)
export function actorCanGrantAllModules(userInfo) {
  if (isSuperAdminClient(userInfo)) return true;
  if (userInfo?.role === "admin") return true;
  return userInfo?.permissions?.allModules === true;
}

// L'acteur peut-il accorder « toutes les entreprises » ?
export function actorCanGrantAllEntreprises(userInfo) {
  if (isSuperAdminClient(userInfo)) return true;
  return userInfo?.permissions?.allEntreprises === true;
}

// Ids des entreprises que l'acteur peut accorder (null = toutes).
export function actorGrantableEntrepriseIds(userInfo) {
  if (actorCanGrantAllEntreprises(userInfo)) return null;
  return (userInfo?.permissions?.entreprises || []).map((e) => e._id || e);
}

// L'acteur peut-il accorder l'action `action` sur le module `key` ?
export function actorCanGrantModuleAction(userInfo, key, action) {
  if (actorCanGrantAllModules(userInfo)) return true;
  return !!userInfo?.permissions?.modules?.[key]?.[action];
}

// L'utilisateur a-t-il accès à AU MOINS UNE action d'un des modules d'un groupe ?
// (utile pour l'affichage des sections de menu)
export function hasAnyModuleInGroup(userInfo, group) {
  if (!userInfo) return false;
  if (userInfo.role === "admin") return true;
  if (userInfo.permissions?.allModules) return true;
  return PERMISSION_MODULES.filter((m) => m.group === group).some((m) =>
    hasModuleAccess(userInfo, m.key, "read"),
  );
}

export default PERMISSION_MODULES;