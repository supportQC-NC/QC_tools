// backend/models/PermissionModel.js
import mongoose from "mongoose";

const permissionSchema = new mongoose.Schema(
  {
    user: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    entreprises: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "Entreprise",
      },
    ],
    modules: {
      // ══════════ GESTION (utilisateur + écrans données admin partagés) ══════════
      // Recherche Article
      stock: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Inventaire
      inventaire: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Localisation inventaire (où trouver un article, d'après les bipages)
      localisation_inventaire: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Vérification point rouge (balayage des scotchs en fin d'inventaire)
      verification_inventaire: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Reapro
      reapro: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Listes de réappro (création, suivi, préparation collecteur)
      demande_reappro: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Proformas
      proforma: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Contrôle Commandes
      ctr_commande: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Réception marchandises
      reception: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Contrôle réception MANUEL (fiches papier à remplir à la main)
      reception_manuelle: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Préparation Commandes
      prep_commande: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Préparation de commande MANUELLE (fiches papier à remplir à la main)
      prep_commande_manuelle: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Envoi Commande Fournisseur (envoi par email des commandes préparées)
      envoi_cde_fournisseur: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Contrôle Infos Produit
      ctrl_info_produit: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Relevé de prix
      releve: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Générateur d'étiquettes
      etiquettes: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Changement de prix de vente (verif.dbf : rapport + étiquettes)
      changement_prix: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Composition KG (basecomp.dbf : vérification des ventes au poids)
      composition_kg: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Historique prix d'achat (évolution du PACHAT par article, source commandes)
      historique_pachat: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Édition Promo
      edition_promo: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Mailing clients
      mailing: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Communication client (catalogue nouveautés envoyé aux abonnés newsletter)
      communication_client: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Assistant IA (chat métier branché sur les données DBF/Mongo)
      assistant_ia: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Veille (rapports hebdomadaires générés par l'IA, personnels)
      veille: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Médiathèque (images/HTML en ligne, liens publics pour signatures mail)
      mediatheque: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Tickets Infodis (demandes d'intervention au prestataire réseau)
      ticket_infodis: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Tickets Infodis — ACCÈS PRESTATAIRE (uniquement le compte Infodis)
      ticket_infodis_presta: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // ══════════ DONNÉES (écrans admin) ══════════
      // Clients
      client: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Commandes
      commandes: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Factures
      facture: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Bipages
      bipage: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Concurrents
      concurrents: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Inventaire Proforma
      inventaire_proforma_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Fiches de contrôle
      fiches_controle_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Suivi des entrées (entrees.dbf : marchandises reçues du jour)
      suivi_entrees: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Entrées sur réservation (articles réservés qui entrent en stock)
      resa_entrees: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // ══════════ COMMERCIAUX (boîte à outils commerciale — accès global) ══════════
      commerciaux_outils: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // ══════════ ANALYSE (écrans admin) ══════════
      // Analyse Commerciaux
      commerciaux_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse Filiales
      filiales_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Reappro Local
      reappro_local_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Débit / Comptant
      debit_comptant_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Doublons GENCODE
      gencod_doublons_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Articles sans photo (article.FOTO != "F")
      articles_sans_photo_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Dernière facturation par client
      derniere_facturation_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse CA
      analyse_ca_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse CA mensuelle (classeurs Excel CA_MENSUELLE du Rcommun)
      analyse_ca_mensuelle_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Historique promos (fichiers <trig>.json du FTPS robot-documents)
      historique_promos_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Stats commerciaux (classeurs stats_<TRIG>.xlsx du FTPS robot-documents)
      stats_commerciaux_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse stock (classeurs analyse_stock_<trig>_<MM>_<AAAA>.xlsx du FTPS)
      analyse_stock_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse proforma (entêtes de proforma.dbf par plage de dates + vendeur)
      analyse_proforma_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Documents FTP (miroir des .dat / rapports / fiches sur robot-documents)
      documents_ftp_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Dictionnaires (répertoires du personnel — transverse, sans scoping société)
      dictionnaires: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Performance Dock
      performance_dock_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Collecteurs
      collecteurs_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Rapports TGC mensuels (déclaration fiscale depuis facture/detail.dbf)
      rapport_tgc: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Fréquentation magasin (plages horaires depuis les factures éditées)
      frequentation_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Balances / clients à bloquer (encours depuis balances.dbf)
      balances_clients: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Export Gisements (outil d'export Excel GISM1..GISM5)
      export_gisements_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // ══════════ MODULES LONGTEMPS ABSENTS DE CE SCHÉMA ══════════
      // Ces six droits étaient cochables dans l'écran d'administration et
      // contrôlés par les routes, mais MANQUAIENT ici : Mongoose ignore
      // silencieusement une clé hors schéma, la case revenait donc décochée
      // après enregistrement et l'utilisateur n'obtenait jamais l'accès
      // (signalé par le client le 08/09/2026). Ajouter un module, c'est
      // toucher LES TROIS registres : ce schéma, backend/config/adminModules.js
      // et frontend/src/config/adminModules.js.
      // Suivi Réceptions (/admin/suivi-receptions)
      reception_suivi_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Exécutables (/admin/executables)
      executables_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse Facturation (/admin/facture-analyse)
      facture_analyse_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Journal de Caisse (/admin/journal-caisse)
      journal_caisse_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Top Articles (/admin/top-articles)
      top_articles_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Analyse Réappro (/admin/analyse-reappro)
      analyse_reappro_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // ══════════ ADMINISTRATION (dashboard, users, entreprises) ══════════
      // Tableau de bord
      dashboard_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Utilisateurs
      users_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Entreprises
      entreprises_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Infobulles menu (édition des textes au survol des onglets)
      infobulles_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
      // Paramètres Email / SMTP (global + par module)
      smtp_admin: {
        read: { type: Boolean, default: false },
        write: { type: Boolean, default: false },
        delete: { type: Boolean, default: false },
      },
    },
    allEntreprises: {
      type: Boolean,
      default: false,
    },
    allModules: {
      type: Boolean,
      default: false,
    },
    // ══════════ ANALYSE — droit d'accès PAR ÉCRAN d'analyse ══════════
    // Objet clé -> booléen (ex: { commerciaux: true, topArticles: false, ... }).
    // Cas particulier `filiales` : objet { DQ, QC, LD } (accès par réseau).
    // Voir middleware/accessControl.js (ANALYSE_KEYS, hasAnalyseAccess). Mixed
    // car hétérogène (booléens + sous-objet filiales) et lu par accès direct.
    analyse: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    // ══════════ COMMERCIAUX — codes autorisés PAR ENTREPRISE ══════════
    // Objet entrepriseId(string) -> tableau de codes commerciaux (strings).
    // Voir middleware/accessControl.js (getCommerciauxCodes).
    commerciauxScope: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
    // ══════════ PROFIL COMMERCIAL — espace dédié « mes clients » ══════════
    // Un utilisateur marqué commercial accède à /commercial/* : son dashboard,
    // son portefeuille clients, ses proformas, réservations, commandes spéciales.
    // Le rattachement est le couple SOCIÉTÉ + CODE VENDEUR (REPRES) : un même
    // commercial a un code DIFFÉRENT selon la société (QC=12, KQ=08, DQ=15...).
    // Plusieurs codes pour une même société sont autorisés (une ligne par code).
    // Toutes les données de l'espace sont filtrées sur ce couple — jamais sur le
    // seul code (voir middleware/commercialAccess.js).
    commercial: {
      actif: { type: Boolean, default: false },
      codes: {
        type: [
          new mongoose.Schema(
            {
              entreprise: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Entreprise",
                required: true,
              },
              code: { type: String, trim: true, default: "" },
            },
            { _id: false },
          ),
        ],
        default: () => [],
      },
    },
    // ══════════ CHAMPS DBF VISIBLES — par table de l'ERP ══════════
    // Objet table(string) -> { mode: "tous" | "liste", champs: [String] }.
    //   "tous"  : aucune restriction (défaut, comportement historique)
    //   "liste" : SEULS les champs listés sont renvoyés à cet utilisateur
    // Tables déclarées dans config/dbfTables.js.
    //
    // ATTENTION : le masquage s'applique PAR NOM DE CHAMP sur toutes les
    // réponses de l'API (voir middleware/masquerChampsDbf.js). Un champ retiré
    // sur une table est donc masqué partout où ce nom apparaît — le filtrage
    // est volontairement plus strict que fin, pour ne jamais laisser fuir une
    // donnée par un écran oublié.
    champsDbf: {
      type: mongoose.Schema.Types.Mixed,
      default: () => ({}),
    },
  },
  {
    timestamps: true,
  },
);

permissionSchema.index({ user: 1 });

const Permission = mongoose.model("Permission", permissionSchema);

export default Permission;