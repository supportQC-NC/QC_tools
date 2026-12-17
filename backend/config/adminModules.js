// backend/config/adminModules.js
//
// SOURCE DE VÉRITÉ des modules soumis au contrôle de permission par utilisateur.
// 4 groupes : gestion (côté user), donnees (écrans admin données), analyse
// (écrans admin analyse), administration (dashboard/users/entreprises).
// Contrôle = checkModuleAccess(cle, action) [+ checkEntrepriseAccess quand la
// route porte :nomDossierDBF/:entrepriseId] -> module scopé aux sociétés.

export const MODULE_GROUPS = {
  gestion: "Gestion",
  donnees: "Données",
  commerciaux: "Commerciaux",
  analyse: "Analyse",
  administration: "Administration",
};

export const PERMISSION_MODULES = [
  // ── Gestion (utilisateur + écrans données partagés) ───────────────────────
  { key: "stock", label: "Recherche Article", group: "gestion" },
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
  // Accès PRESTATAIRE : à n'accorder qu'au compte Infodis (il ne voit que ses
  // tickets en cours, confirme les dates et commente — rien d'autre).
  {
    key: "ticket_infodis_presta",
    label: "Tickets Infodis — accès prestataire",
    group: "gestion",
  },
  // ── Données (écrans admin) ────────────────────────────────────────────────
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
  // ── Commerciaux (boîte à outils commerciale — accès global unique) ─────────
  { key: "commerciaux_outils", label: "Outils Commerciaux", group: "commerciaux" },
  // ── Analyse (écrans admin) ────────────────────────────────────────────────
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
  { key: "facture_analyse_admin", label: "Analyse Facturation", group: "analyse" },
  { key: "analyse_proforma_admin", label: "Analyse Proforma", group: "analyse" },
  { key: "documents_ftp_admin", label: "Documents FTP", group: "analyse" },
  { key: "dictionnaires", label: "Annuaires (personnel)", group: "gestion" },
  { key: "journal_caisse_admin", label: "Journal de Caisse", group: "analyse" },
  { key: "top_articles_admin", label: "Top Articles", group: "analyse" },
  { key: "analyse_reappro_admin", label: "Analyse Réappro", group: "analyse" },
  { key: "collecteurs_admin", label: "Collecteurs", group: "analyse" },
  { key: "rapport_tgc", label: "Rapports TGC", group: "analyse" },
  { key: "balances_clients", label: "Balances / clients à bloquer", group: "analyse" },
  { key: "frequentation_admin", label: "Fréquentation magasin", group: "analyse" },
  // ── Administration ────────────────────────────────────────────────────────
  { key: "dashboard_admin", label: "Tableau de bord", group: "administration" },
  { key: "users_admin", label: "Utilisateurs", group: "administration" },
  { key: "entreprises_admin", label: "Entreprises", group: "administration" },
  { key: "infobulles_admin", label: "Organisation du menu", group: "administration" },
  { key: "smtp_admin", label: "Paramètres Email (SMTP)", group: "administration" },
];

export const PERMISSION_MODULE_KEYS = PERMISSION_MODULES.map((m) => m.key);

export const PERMISSION_MODULE_BY_KEY = PERMISSION_MODULES.reduce((acc, m) => {
  acc[m.key] = m;
  return acc;
}, {});

export default PERMISSION_MODULES;