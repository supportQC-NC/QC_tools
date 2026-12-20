// src/slices/apiSlice.js
import { createApi, fetchBaseQuery } from "@reduxjs/toolkit/query/react";
import { BASE_URL } from "../constants";

export const apiSlice = createApi({
  baseQuery: fetchBaseQuery({
    baseUrl: BASE_URL,
    credentials: "include", // Important pour les cookies JWT
  }),
  tagTypes: [
    "User",
    "Entreprise",
    "RepertoirePersonnel",
    "Article",
    "Inventaire",
    "Zone",
    "InventaireZone",
    "InventaireBilan",
    "LocalisationInventaire",
    "VerificationInventaire",
    "FicheControle",
    "Surveillance",
    "Bipage",
    "SuiviBipage",
    "AgentsInventaire",
    "Reappro",
    "PerformanceReappro",
    "ArticlePhoto",
    "Filiale",
    "Concurrent",
    "Releve",
    // ========== TAGS COMMANDES ==========
    "Commande",
    "CommandeDetail",
    // ====================================
    // ========== TAGS PROFORMAS ==========
    "Proforma",
    // ====================================
    // ========== TAGS FOURNISSEURS ==========
    "Fournisseurs",
    // ====================================
    // ========== TAGS FACTURE ==========
    "Factures",
    // ====================================
    "Collecteur",
    "AppRelease",
    // ========== TAGS LISTES DE RÉAPPRO ==========
    "DemandeReappro",
    // ========== TAGS PRÉPARATION (urgences + suivi) ==========
    "PreparationUrgence",
    // ========== TAGS ABONNEMENTS RAPPORTS ==========
    "ReportSubscription",
    // ========== TAGS ÉQUIPES ==========
    "Team",
    // ========== TAGS TÂCHES ==========
    "Task",
    // ========== TAGS EXÉCUTABLES ==========
    "Executable",
    // ========== TAGS NOTIFICATIONS (badges sidebar) ==========
    "Notif",
    // ========== TAGS CONVERSATIONS (Espace équipe) ==========
    "Conversation",
    "RoomMembers",
    // ========== TAGS MAILING ==========
    "MailCampaign",
    "MailSegment",
    "MailAutomation",
    "MailTemplate",
    // ========== TAGS ÉTIQUETTES ==========
    "EtiquetteTemplate",
    // ========== TAGS CHANGEMENT DE PRIX ==========
    "ChangementPrix",
    // ========== TAGS HISTORIQUE PRIX D'ACHAT ==========
    "PachatHistorique",
    // ========== TAGS CONTRÔLE RÉCEPTION MANUEL (fiches papier) ==========
    "ReceptionManuelle",
    // ========== TAGS PRÉPARATION COMMANDE MANUELLE (fiches papier) ==========
    "PreparationManuelle",
    // ========== TAGS SUIVI DES ENTREES ==========
    "SuiviEntrees",
    // ========== TAGS ENTREES SUR RESERVATION ==========
    "ResaEntrees",
    // ========== TAGS RAPPORT TGC ==========
    "RapportTgc",
    // ========== TAGS FRÉQUENTATION MAGASIN ==========
    "Frequentation",
    "FrequentationVacances",
    "FrequentationEvenements",
    "FrequentationMeteo",
    // ========== TAGS BALANCES CLIENTS ==========
    "Balances",
    // ========== TAGS COMMUNICATION CLIENT (nouveautés) ==========
    "Nouveautes",
    // ========== TAGS CONFIG RAPPORTS (master report) ==========
    "ConfigRapports",
    // ========== TAGS ASSISTANT IA ==========
    "AiConversation",
    // ========== TAGS ENVOI CDE FOURNISSEUR ==========
    "EnvoiCdeCommande",
    "FournisseurEmail",
    "MessageFournisseur",
    "ResponsableCc",
    "EnvoiCdeHistorique",
    "EnvoiCdeParametre",
    "EnvoiCdeAr",
    // ========== TAGS COMMERCIAUX ==========
    "TopVentes",
    // ========== TAGS ESPACE COMMERCIAL (portefeuille du commercial) ==========
    "CommercialProfil",
    "CommercialDashboard",
    "CommercialClients",
    "CommercialProformas",
    "CommercialReservationsDispo",
    "CommercialFactures",
    "CommercialAlertes",
    "CommercialRelances",
    "CommercialAnalyse",
    "CommercialPrime",
    // ========== TAGS INFOBULLES MENU ==========
    "MenuHint",
    "MenuLayout",
    "MyMenuLayout",
    "SmtpConfig",
    // ========== TAGS TABLEAU DE BORD PERSONNEL ==========
    "Raccourcis",
    // ========== TAGS DROITS CHAMP PAR CHAMP (DBF) ==========
    "ChampsDbf",
    // ========== TAGS VEILLE (rapports IA hebdomadaires) ==========
    "VeilleConfig",
    "VeilleRapport",
    // ========== TAGS MÉDIATHÈQUE (images/HTML pour signatures mail) ==========
    "Media",
    "MediaDossier",
    // ========== TAGS DOCUMENTS FTP (miroir robot-documents) ==========
    "DocumentsFtp",
    // ========== TAGS PROFILS TYPES (pré-remplissage utilisateur) ==========
    "ProfilUtilisateur",
    // ========== TAGS TICKETS INFODIS (interventions prestataire réseau) ==========
    "TicketInfodis",
    "TicketInfodisConfig",
    "TicketInfodisContrat",
  ],
  endpoints: (builder) => ({}),
});