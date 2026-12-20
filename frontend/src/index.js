import React from "react";
import ReactDOM from "react-dom/client";
import {
  createBrowserRouter,
  createRoutesFromElements,
  Route,
  RouterProvider,
  Navigate,
} from "react-router-dom";
import { Provider } from "react-redux";
import store from "./store";
import "./index.css";
import App from "./App";

import PrivateRoute from "./components/Utils/PrivateRoute";
import ModuleRoute from "./components/Utils/ModuleRoute";
import TeamRoute from "./components/Utils/TeamRoute";
import CommercialRoute from "./components/Utils/CommercialRoute";
import AccueilRoute from "./components/Utils/AccueilRoute";
import SuperAdminRoute from "./components/Utils/SuperAdminRoute";
import AdminRoute from "./components/Utils/AdminRoute";

// L'écran de CONNEXION reste dans le bundle principal : il doit s'afficher
// sans attendre le téléchargement d'un chunk.
import Login from "./screens/LoginScreen/LoginScreen";
// React.lazy AVEC récupération du ChunkLoadError : après un déploiement,
// un onglet resté ouvert demande des chunks qui n'existent plus — le
// wrapper recharge la page une fois au lieu d'afficher l'écran d'erreur.
import chargerEcran from "./utils/chargerEcran";

// Tous les AUTRES écrans sont chargés À LA DEMANDE (React.lazy, 27/11/2026) :
// importés statiquement, les ~130 écrans partaient dans UN SEUL bundle de
// 4,6 Mo (mapbox, ag-grid, jspdf, xlsx compris) téléchargé en entier avant le
// premier affichage. Chaque écran devient un chunk chargé à sa première
// visite via `chargerEcran` (React.lazy + rechargement auto si le chunk a
// disparu derrière un déploiement — utils/chargerEcran.js) ; le <Suspense>
// qui affiche l'attente est dans App.js, autour des
// <Outlet />. Un nouvel écran suit le même motif — ne pas réintroduire
// d'import statique ici.
const ForgotPassword = chargerEcran(() => import("./screens/ForgotPasswordScreen/ForgotPasswordScreen"));
const ResetPassword = chargerEcran(() => import("./screens/ResetPasswordScreen/ResetPasswordScreen"));
const NotFound = chargerEcran(() => import("./screens/NotFoundScreen/NotFoundScreen"));
const InstallAppScreen = chargerEcran(() => import("./screens/InstallAppScreen"));
const LocalisationKiosqueScreen = chargerEcran(() => import("./screens/LocalisationKiosqueScreen"));
const ProfileScreen = chargerEcran(() => import("./screens/ProfileScreen/ProfileScreen"));
const AdminUsers = chargerEcran(() => import("./screens/admin/AdminUsersScreen"));
const AdminBadgesScreen = chargerEcran(() => import("./screens/admin/AdminBadgesScreen"));
const AdminEntreprises = chargerEcran(() => import("./screens/admin/AdminEntreprisesScreen"));
const AdminEntrepriseConfigScreen = chargerEcran(() => import("./screens/admin/AdminEntrepriseConfigScreen"));
const AdminUserConfigScreen = chargerEcran(() => import("./screens/admin/AdminUserConfigScreen"));
const AdminUserCreateScreen = chargerEcran(() => import("./screens/admin/AdminUserCreateScreen"));
const AdminArticles = chargerEcran(() => import("./screens/admin/AdminArticlesScreen"));
const AdminConcurrents = chargerEcran(() => import("./screens/admin/AdminConcurrentsScreen"));
const AdminRelevesScreen = chargerEcran(() => import("./screens/admin/AdminRelevesScreen"));
const AdminInventairesScreen = chargerEcran(() => import("./screens/admin/AdminInventairesScreen"));
const AdminZonesScreen = chargerEcran(() => import("./screens/admin/AdminZonesScreen"));
const AdminInventaireProgressionScreen = chargerEcran(() => import("./screens/admin/AdminInventaireProgressionScreen"));
const AdminDangerScreen = chargerEcran(() => import("./screens/admin/AdminDangerScreen"));
const AdminDangerZoneScreen = chargerEcran(() => import("./screens/admin/AdminDangerZoneScreen"));
const AdminFichesControleScreen = chargerEcran(() => import("./screens/admin/AdminFichesControleScreen"));
const AdminBipagesScreen = chargerEcran(() => import("./screens/admin/AdminBipagesScreen"));
const AdminAjoutControleInventaireScreen = chargerEcran(() => import("./screens/admin/AdminAjoutControleInventaireScreen"));
const AdminDemandesBipageScreen = chargerEcran(() => import("./screens/admin/AdminDemandesBipageScreen"));
const AdminInventaireProformaScreen = chargerEcran(() => import("./screens/admin/AdminInventaireProformaScreen"));
const AdminEtiquettesScreen = chargerEcran(() => import("./screens/admin/AdminEtiquettesScreen"));
const ChangementPrixScreen = chargerEcran(() => import("./screens/admin/ChangementPrixScreen"));
const AdminCompositionKgScreen = chargerEcran(() => import("./screens/admin/AdminCompositionKgScreen"));
const HistoriquePachatScreen = chargerEcran(() => import("./screens/admin/HistoriquePachatScreen"));
const SuiviEntreesScreen = chargerEcran(() => import("./screens/admin/SuiviEntreesScreen"));
const ResaEntreesScreen = chargerEcran(() => import("./screens/admin/ResaEntreesScreen"));
const RapportTgcScreen = chargerEcran(() => import("./screens/admin/RapportTgcScreen"));
const BalancesClientsScreen = chargerEcran(() => import("./screens/admin/BalancesClientsScreen"));
const AdminFrequentationScreen = chargerEcran(() => import("./screens/admin/AdminFrequentationScreen"));
const CommunicationClientScreen = chargerEcran(() => import("./screens/admin/CommunicationClientScreen"));
const AdminEditionPromoScreen = chargerEcran(() => import("./screens/admin/AdminEditionPromoScreen"));
const AdminMailingScreen = chargerEcran(() => import("./screens/admin/AdminMailingScreen"));
const AssistantIAScreen = chargerEcran(() => import("./screens/user/AssistantIAScreen"));
const VeilleScreen = chargerEcran(() => import("./screens/user/VeilleScreen"));
const MediathequeScreen = chargerEcran(() => import("./screens/user/MediathequeScreen"));
const AdminTicketsInfodisScreen = chargerEcran(
  () => import("./screens/admin/AdminTicketsInfodisScreen"),
);
const PrestataireTicketsScreen = chargerEcran(
  () => import("./screens/PrestataireTicketsScreen"),
);
const AdminRecapZonesScreen = chargerEcran(() => import("./screens/admin/AdminRecapZonesScreen"));
const AdminSuiviInventaireScreen = chargerEcran(() => import("./screens/admin/AdminSuiviInventaireScreen"));
const AdminSuiviBipageScreen = chargerEcran(() => import("./screens/admin/AdminSuiviBipageScreen"));
const AdminSuiviDemandesBipageScreen = chargerEcran(() => import("./screens/admin/AdminSuiviDemandesBipageScreen"));
const AdminSuiviReapproScreen = chargerEcran(() => import("./screens/admin/AdminSuiviReapproScreen"));
const AdminSuiviPreparationScreen = chargerEcran(() => import("./screens/admin/AdminSuiviPreparationScreen"));
const AdminAgentsInventaireScreen = chargerEcran(() => import("./screens/admin/AdminAgentsInventaireScreen"));
const AdminInventaireDashboardScreen = chargerEcran(() => import("./screens/admin/AdminInventaireDashboardScreen"));
const AdminLocalisationInventaireScreen = chargerEcran(() => import("./screens/admin/AdminLocalisationInventaireScreen"));
const AdminDetectionDoublonsScreen = chargerEcran(() => import("./screens/admin/AdminDetectionDoublonsScreen"));
const AdminVerificationPointRougeScreen = chargerEcran(() => import("./screens/admin/AdminVerificationPointRougeScreen"));
const AdminInventaireBilansScreen = chargerEcran(() => import("./screens/admin/AdminInventaireBilansScreen"));
const AdminZonesRetoucheesScreen = chargerEcran(() => import("./screens/admin/AdminZonesRetoucheesScreen"));
const AdminZonesSansBipageScreen = chargerEcran(() => import("./screens/admin/AdminZonesSansBipageScreen"));
const AdminEcartsZonesScreen = chargerEcran(() => import("./screens/admin/AdminEcartsZonesScreen"));
const AdminReapprosScreen = chargerEcran(() => import("./screens/admin/AdminReapproScreen"));
const AdminReapproMecalacScreen = chargerEcran(() => import("./screens/admin/AdminReapproMecalacScreen"));
const AdminArticleInfosScreen = chargerEcran(() => import("./screens/admin/AdminArticleInfosScreen"));
const AdminCommandesScreen = chargerEcran(() => import("./screens/admin/AdminCommandesScreen"));
const AdminCommandeDetailScreen = chargerEcran(() => import("./screens/admin/AdminCommandeDetailsScreen"));
const EnvoiCdeFournisseurScreen = chargerEcran(() => import("./screens/admin/EnvoiCdeFournisseurScreen"));
const AdminTopVentesScreen = chargerEcran(() => import("./screens/admin/AdminTopVentesScreen"));
const AdminInfobullesScreen = chargerEcran(() => import("./screens/admin/AdminInfobullesScreen"));
const AdminSmtpScreen = chargerEcran(() => import("./screens/admin/AdminSmtpScreen"));

const InventaireScreen = chargerEcran(() => import("./screens/user/UserInventaire"));
const UserReappro = chargerEcran(() => import("./screens/user/UserReappro"));
const ReleveScreen = chargerEcran(() => import("./screens/user/RelevesScreen"));
const UserControleCommande = chargerEcran(() => import("./screens/user/UserControleCommande"));
const AdminMeilleursVentesScreen = chargerEcran(() => import("./screens/admin/AdminMeilleursVentesScreen"));
const UserPreparationCommande = chargerEcran(() => import("./screens/user/UserPreparationCommande"));
const AdminProformasScreen = chargerEcran(() => import("./screens/admin/AdminProformasScreen"));
const AdminProformaDetailScreen = chargerEcran(() => import("./screens/admin/AdminProformaDetailsScreen"));
const AdminReservationsScreen = chargerEcran(() => import("./screens/admin/AdminReservationsScreen"));
const UserProformasScreen = chargerEcran(() => import("./screens/user/UserProformasScreen"));
const AdminFournisseursScreen = chargerEcran(() => import("./screens/admin/AdminFournisseursScreen"));
const AdminFournisseurInfosScreen = chargerEcran(() => import("./screens/admin/AdminFournisseurInfosScreen"));
const AdminFacturesScreen = chargerEcran(() => import("./screens/admin/AdminFacturesScreen"));
const AdminFactureDetailScreen = chargerEcran(() => import("./screens/admin/AdminFactureDetailsScreen"));
const AdminClientDetailScreen = chargerEcran(() => import("./screens/admin/AdminClientDetailsScreen"));
const AdminClientsScreen = chargerEcran(() => import("./screens/admin/AdminClientsScreen"));
const AdminCommerciauxScreen = chargerEcran(() => import("./screens/admin/AdminCommerciauxScreen"));
const AdminCommercialDetailScreen = chargerEcran(() => import("./screens/admin/AdminCommercialDetailScreen"));
const AdminFilialesScreen = chargerEcran(() => import("./screens/admin/AdminFilialesScreen"));
const AdminReapproLocalScreen = chargerEcran(() => import("./screens/admin/AdminReapproLocalScreen"));
const AdminDebitComptantScreen = chargerEcran(() => import("./screens/admin/AdminDebitComptantScreen"));
const AdminGencodDoublonsScreen = chargerEcran(() => import("./screens/admin/AdminGencodDoublonsScreen"));
const AdminArticlesSansPhotoScreen = chargerEcran(() => import("./screens/admin/AdminArticlesSansPhotoScreen"));
const AdminDerniereFacturationScreen = chargerEcran(() => import("./screens/admin/AdminDerniereFacturationScreen"));
const AdminPerformanceDockScreen = chargerEcran(() => import("./screens/admin/AdminPerformanceDockScreen"));
const AdminCollecteursScreen = chargerEcran(() => import("./screens/admin/AdminCollecteursScreen"));
const AdminCollecteursMapScreen = chargerEcran(() => import("./screens/admin/AdminCollecteursMapScreen"));
const AdminAnalyseCaMatriceScreen = chargerEcran(() => import("./screens/admin/AdminAnalyseCaMatriceScreen"));
const AdminAnalyseCaMensuelleScreen = chargerEcran(() => import("./screens/admin/AdminAnalyseCaMensuelleScreen"));
const AdminHistoriquePromosScreen = chargerEcran(() => import("./screens/admin/AdminHistoriquePromosScreen"));
const AdminStatsCommerciauxScreen = chargerEcran(() => import("./screens/admin/AdminStatsCommerciauxScreen"));
const AdminAnalyseStockScreen = chargerEcran(() => import("./screens/admin/AdminAnalyseStockScreen"));
const AdminFactureAnalyseScreen = chargerEcran(() => import("./screens/admin/AdminFactureAnalyseScreen"));
const AdminProformaAnalyseScreen = chargerEcran(() => import("./screens/admin/AdminProformaAnalyseScreen"));
const AdminDocumentsFtpScreen = chargerEcran(() => import("./screens/admin/AdminDocumentsFtpScreen"));
const DictionnairesScreen = chargerEcran(() => import("./screens/user/DictionnairesScreen"));
const AdminJournalCaisseScreen = chargerEcran(() => import("./screens/admin/AdminJournalCaisseScreen"));
const AdminTopArticlesScreen = chargerEcran(() => import("./screens/admin/AdminTopArticlesScreen"));
const AdminAnalyseReapproScreen = chargerEcran(() => import("./screens/admin/AdminAnalyseReapproScreen"));
const AdminReceptionSuiviScreen = chargerEcran(() => import("./screens/admin/AdminReceptionSuiviScreen"));
const AdminExportGisementsScreen = chargerEcran(() => import("./screens/admin/AdminExportGisementsScreen"));
const AdminDictionnaireRayonsScreen = chargerEcran(() => import("./screens/admin/AdminDictionnaireRayonsScreen"));
const AdminExecutablesScreen = chargerEcran(() => import("./screens/admin/AdminExecutablesScreen"));
const AdminExecutableDetailScreen = chargerEcran(() => import("./screens/admin/AdminExecutableDetailScreen"));
const AdminEquipesScreen = chargerEcran(() => import("./screens/admin/AdminEquipesScreen"));
const AdminEquipeDetailScreen = chargerEcran(() => import("./screens/admin/AdminEquipeDetailScreen"));
const AdminTachesScreen = chargerEcran(() => import("./screens/admin/AdminTachesScreen"));
const MesTachesScreen = chargerEcran(() => import("./screens/user/MesTachesScreen"));
const EspaceEquipeScreen = chargerEcran(() => import("./screens/user/EspaceEquipeScreen"));
const DemandesInfodisScreen = chargerEcran(() => import("./screens/user/DemandesInfodisScreen"));
const MonMenuScreen = chargerEcran(() => import("./screens/user/MonMenuScreen"));
const ReceptionManuelleScreen = chargerEcran(() => import("./screens/user/ReceptionManuelleScreen"));
const PreparationManuelleScreen = chargerEcran(() => import("./screens/user/PreparationManuelleScreen"));
const ListesReapproScreen = chargerEcran(() => import("./screens/user/ListesReapproScreen"));
const CommercialDashboardScreen = chargerEcran(() => import("./screens/commercial/CommercialDashboardScreen"));
const CommercialPortefeuilleScreen = chargerEcran(() => import("./screens/commercial/CommercialPortefeuilleScreen"));
const CommercialClientScreen = chargerEcran(() => import("./screens/commercial/CommercialClientScreen"));
const CommercialProformasScreen = chargerEcran(() => import("./screens/commercial/CommercialProformasScreen"));
const CommercialReservationsScreen = chargerEcran(() => import("./screens/commercial/CommercialReservationsScreen"));
const CommercialSpecialesScreen = chargerEcran(() => import("./screens/commercial/CommercialSpecialesScreen"));
const CommercialFacturesScreen = chargerEcran(() => import("./screens/commercial/CommercialFacturesScreen"));
const CommercialAlertesScreen = chargerEcran(() => import("./screens/commercial/CommercialAlertesScreen"));
const CommercialAnalyseScreen = chargerEcran(() => import("./screens/commercial/CommercialAnalyseScreen"));
const CommercialPrimeScreen = chargerEcran(() => import("./screens/commercial/CommercialPrimeScreen"));

const router = createBrowserRouter(
  createRoutesFromElements(
    <Route path="/" element={<App />}>
      <Route path="/login" element={<Login />} />
      <Route path="/install" element={<InstallAppScreen />} />
      {/* KIOSQUE Localisation inventaire : page PUBLIQUE (sans connexion),
          lecture seule, société QC uniquement — déclarée dans PUBLIC_ROUTES
          d'App.js, servie par /api/localisation-kiosque. */}
      <Route
        path="/localisation-kiosque"
        element={<LocalisationKiosqueScreen />}
      />
      <Route path="/forgot-password" element={<ForgotPassword />} />
      <Route path="/reset-password/:token" element={<ResetPassword />} />

      {/* ===================== Routes utilisateur ===================== */}
      <Route element={<PrivateRoute />}>
        {/* Accueil : tableau de bord général, ou espace commercial si l'utilisateur
            est rattaché à un code vendeur (voir AccueilRoute). */}
        <Route path="/" element={<AccueilRoute />} />
        <Route path="/profile" element={<ProfileScreen />} />
        <Route path="/inventaire" element={<InventaireScreen />} />
        <Route path="/proformas" element={<UserProformasScreen />} />
        <Route path="/reappro" element={<UserReappro />} />
        <Route path="/releve" element={<ReleveScreen />} />
        <Route path="/controle-commandes" element={<UserControleCommande />} />
        <Route
          path="/preparation-commandes"
          element={<UserPreparationCommande />}
        />
        <Route path="/etiquettes" element={<AdminEtiquettesScreen />} />
        <Route path="/edition-promo" element={<AdminEditionPromoScreen />} />
        <Route path="/mes-taches" element={<MesTachesScreen />} />
        <Route path="/espace-equipe" element={<EspaceEquipeScreen />} />
        {/* Demandes d'intervention Infodis : ouvert à tout utilisateur connecté
            (la validation est gardée côté serveur — admin / responsable). */}
        <Route path="/demandes-infodis" element={<DemandesInfodisScreen />} />
        <Route path="/mon-menu" element={<MonMenuScreen />} />
        {/* Tableau de bord unique : l'ancienne route admin y renvoie. */}
        <Route path="/admin" element={<Navigate to="/" replace />} />
      </Route>

      {/* ===================== Espace commercial =====================
          Gaté par le PROFIL commercial (Permission.commercial), pas par un
          module : chaque commercial ne voit que les données de son ou ses
          codes vendeur, société par société (filtrage serveur). */}
      <Route element={<CommercialRoute />}>
        <Route path="/commercial" element={<CommercialDashboardScreen />} />
        <Route
          path="/commercial/clients"
          element={<CommercialPortefeuilleScreen />}
        />
        <Route
          path="/commercial/clients/:dossier/:tiers"
          element={<CommercialClientScreen />}
        />
        <Route
          path="/commercial/proformas"
          element={<CommercialProformasScreen />}
        />
        <Route
          path="/commercial/reservations"
          element={<CommercialReservationsScreen />}
        />
        <Route
          path="/commercial/commandes-speciales"
          element={<CommercialSpecialesScreen />}
        />
        <Route
          path="/commercial/factures"
          element={<CommercialFacturesScreen />}
        />
        <Route
          path="/commercial/analyses"
          element={<CommercialAnalyseScreen />}
        />
        <Route path="/commercial/prime" element={<CommercialPrimeScreen />} />
        <Route
          path="/commercial/alertes"
          element={<CommercialAlertesScreen />}
        />
      </Route>

      {/* ======= Écrans admin : garde par module (admin OU utilisateur
          autorisé ; données filtrées par société côté API) ======= */}

      {/* Communication · Mailing -> module "mailing" (strictement gaté) */}
      <Route element={<ModuleRoute module="mailing" />}>
        <Route path="/mailing" element={<AdminMailingScreen />} />
      </Route>

      {/* Communication · Assistant IA -> module "assistant_ia" (strictement gaté) */}
      <Route element={<ModuleRoute module="assistant_ia" />}>
        <Route path="/assistant-ia" element={<AssistantIAScreen />} />
      </Route>

      {/* Communication · Veille IA hebdomadaire -> module "veille" */}
      <Route element={<ModuleRoute module="veille" />}>
        <Route path="/veille" element={<VeilleScreen />} />
      </Route>

      {/* Communication · Catalogue nouveautés -> module "communication_client" */}
      <Route element={<ModuleRoute module="communication_client" />}>
        <Route path="/communication-client" element={<CommunicationClientScreen />} />
      </Route>

      {/* Communication · Médiathèque (images/HTML pour signatures mail) */}
      <Route element={<ModuleRoute module="mediatheque" />}>
        <Route path="/mediatheque" element={<MediathequeScreen />} />
      </Route>

      {/* Tickets Infodis — interventions du prestataire réseau */}
      <Route element={<ModuleRoute module="ticket_infodis" />}>
        <Route
          path="/admin/tickets-infodis"
          element={<AdminTicketsInfodisScreen />}
        />
      </Route>
      {/* Vue PRESTATAIRE : réservée au compte Infodis */}
      <Route element={<ModuleRoute module="ticket_infodis_presta" />}>
        <Route
          path="/prestataire/tickets"
          element={<PrestataireTicketsScreen />}
        />
      </Route>

      {/* Gestion · Changement de prix de vente -> module "changement_prix" */}
      <Route element={<ModuleRoute module="changement_prix" />}>
        <Route path="/changement-prix" element={<ChangementPrixScreen />} />
      </Route>

      {/* Gestion · Composition KG (ventes au poids) -> module "composition_kg" */}
      <Route element={<ModuleRoute module="composition_kg" />}>
        <Route path="/composition-kg" element={<AdminCompositionKgScreen />} />
      </Route>

      {/* Gestion · Contrôle réception manuel (fiches papier) */}
      <Route element={<ModuleRoute module="reception_manuelle" />}>
        <Route path="/reception-manuelle" element={<ReceptionManuelleScreen />} />
      </Route>

      {/* Gestion · Préparation de commande manuelle (fiches papier) */}
      <Route element={<ModuleRoute module="prep_commande_manuelle" />}>
        <Route
          path="/preparation-manuelle"
          element={<PreparationManuelleScreen />}
        />
        {/* Suivi unifié : préparations au collecteur + fiches papier marquées
            « préparées ». Le module manuel suffit à l'ouvrir. */}
        <Route
          path="/admin/suivi-preparation"
          element={<AdminSuiviPreparationScreen />}
        />
      </Route>

      {/* Gestion · Listes de réappro -> module "demande_reappro" */}
      <Route element={<ModuleRoute module="demande_reappro" />}>
        <Route path="/demandes-reappro" element={<ListesReapproScreen />} />
        {/* Suivi unifié : listes préparées au collecteur + réappros libres. */}
        <Route path="/admin/suivi-reappro" element={<AdminSuiviReapproScreen />} />
      </Route>

      {/* Gestion · Historique prix d'achat -> module "historique_pachat" */}
      <Route element={<ModuleRoute module="historique_pachat" />}>
        <Route path="/historique-pachat" element={<HistoriquePachatScreen />} />
      </Route>

      {/* Données · Suivi des entrées -> module "suivi_entrees" */}
      <Route element={<ModuleRoute module="suivi_entrees" />}>
        <Route path="/admin/suivi-entrees" element={<SuiviEntreesScreen />} />
      </Route>

      {/* Données · Entrées sur réservation -> module "resa_entrees" */}
      <Route element={<ModuleRoute module="resa_entrees" />}>
        <Route path="/admin/resa-entrees" element={<ResaEntreesScreen />} />
      </Route>

      {/* Analyse · Rapports TGC -> module "rapport_tgc" */}
      <Route element={<ModuleRoute module="rapport_tgc" />}>
        <Route path="/admin/rapport-tgc" element={<RapportTgcScreen />} />
      </Route>

      {/* Analyse · Balances / clients à bloquer -> module "balances_clients" */}
      <Route element={<ModuleRoute module="balances_clients" />}>
        <Route path="/admin/balances-clients" element={<BalancesClientsScreen />} />
      </Route>

      {/* Analyse · Fréquentation magasin -> module "frequentation_admin" */}
      <Route element={<ModuleRoute module="frequentation_admin" />}>
        <Route path="/admin/frequentation" element={<AdminFrequentationScreen />} />
      </Route>

      {/* Administration · Utilisateurs -> module "users_admin" (ou responsable,
          données scopées à son équipe côté API) */}
      <Route element={<ModuleRoute module="users_admin" roles={["responsable"]} />}>
        <Route path="/admin/users" element={<AdminUsers />} />
        {/* Badges (code-barres des comptes) : même périmètre que la gestion
            des utilisateurs — c'est la liste des mêmes personnes. */}
        <Route path="/admin/badges" element={<AdminBadgesScreen />} />
        {/* Création : page plein écran (le formulaire ne tient plus en modale). */}
        <Route path="/admin/users/nouveau" element={<AdminUserCreateScreen />} />
        <Route
          path="/admin/users/:id"
          element={<AdminUserConfigScreen />}
        />
      </Route>

      {/* Administration · Équipes & Tâches -> admins + responsables */}
      <Route element={<TeamRoute />}>
        <Route path="/admin/equipes" element={<AdminEquipesScreen />} />
        <Route path="/admin/equipes/:id" element={<AdminEquipeDetailScreen />} />
        <Route path="/admin/taches" element={<AdminTachesScreen />} />
      </Route>

      {/* Administration · Entreprises -> module "entreprises_admin" */}
      <Route element={<ModuleRoute module="entreprises_admin" />}>
        <Route path="/admin/entreprises" element={<AdminEntreprises />} />
        <Route
          path="/admin/entreprises/:id"
          element={<AdminEntrepriseConfigScreen />}
        />
      </Route>

      {/* Administration · Infobulles menu -> module "infobulles_admin" */}
      <Route element={<ModuleRoute module="infobulles_admin" />}>
        <Route path="/admin/infobulles" element={<AdminInfobullesScreen />} />
      </Route>

      {/* Administration · Paramètres SMTP -> module "smtp_admin" (backend admin-only) */}
      <Route element={<ModuleRoute module="smtp_admin" />}>
        <Route path="/admin/smtp" element={<AdminSmtpScreen />} />
      </Route>

      {/* Données · Articles / Fournisseurs / Meilleures ventes -> "stock" */}
      <Route element={<ModuleRoute module="stock" />}>
        <Route path="/admin/articles" element={<AdminArticles />} />
        <Route
          path="/admin/articles/:nomDossierDBF/:nart"
          element={<AdminArticleInfosScreen />}
        />
        <Route
          path="/admin/fournisseurs"
          element={<AdminFournisseursScreen />}
        />
        <Route
          path="/admin/fournisseurs/:nomDossierDBF"
          element={<AdminFournisseursScreen />}
        />
        <Route
          path="/admin/fournisseurs/:nomDossierDBF/:fournId"
          element={<AdminFournisseurInfosScreen />}
        />
        <Route
          path="/admin/meilleures-ventes"
          element={<AdminMeilleursVentesScreen />}
        />
      </Route>

      {/* Données · Clients -> module "client" */}
      <Route element={<ModuleRoute module="client" />}>
        <Route path="/admin/clients" element={<AdminClientsScreen />} />
        <Route
          path="/admin/clients/:nomDossierDBF"
          element={<AdminClientsScreen />}
        />
        <Route
          path="/admin/clients/:nomDossierDBF/:tiers"
          element={<AdminClientDetailScreen />}
        />
      </Route>

      {/* Données · Commandes -> module "commandes" */}
      <Route element={<ModuleRoute module="commandes" />}>
        <Route path="/admin/commandes" element={<AdminCommandesScreen />} />
        <Route
          path="/admin/commandes/:nomDossierDBF"
          element={<AdminCommandesScreen />}
        />
        <Route
          path="/admin/commandes/:nomDossierDBF/:numcde"
          element={<AdminCommandeDetailScreen />}
        />
      </Route>

      {/* Données · Proformas -> module "proforma" */}
      <Route element={<ModuleRoute module="proforma" />}>
        <Route path="/admin/proformas" element={<AdminProformasScreen />} />
        <Route
          path="/admin/proformas/:nomDossierDBF"
          element={<AdminProformasScreen />}
        />
        <Route
          path="/admin/proformas/:nomDossierDBF/:numfact"
          element={<AdminProformaDetailScreen />}
        />
      </Route>

      {/* Données · Réservations (proformas état <= 2) -> module "proforma".
          Le détail réutilise l'écran proforma (/admin/proformas/:dossier/:numfact). */}
      <Route element={<ModuleRoute module="proforma" />}>
        <Route path="/admin/reservations" element={<AdminReservationsScreen />} />
        <Route
          path="/admin/reservations/:nomDossierDBF"
          element={<AdminReservationsScreen />}
        />
      </Route>

      {/* Données · Factures -> module "facture" */}
      <Route element={<ModuleRoute module="facture" />}>
        <Route path="/admin/factures" element={<AdminFacturesScreen />} />
        <Route
          path="/admin/factures/:nomDossierDBF"
          element={<AdminFacturesScreen />}
        />
        <Route
          path="/admin/factures/:nomDossierDBF/:numfact"
          element={<AdminFactureDetailScreen />}
        />
      </Route>

      {/* Données · Concurrents -> module "concurrents" */}
      <Route element={<ModuleRoute module="concurrents" />}>
        <Route path="/admin/concurrents" element={<AdminConcurrents />} />
      </Route>

      {/* Données · Relevés (admin) -> module "releve" */}
      <Route element={<ModuleRoute module="releve" />}>
        <Route path="/admin/releves" element={<AdminRelevesScreen />} />
      </Route>

      {/* Données · Inventaires (admin) -> module "inventaire" */}
      <Route element={<ModuleRoute module="inventaire" />}>
        <Route path="/admin/inventaires" element={<AdminInventairesScreen />} />
        <Route path="/admin/zones" element={<AdminZonesScreen />} />
        <Route
          path="/admin/inventaire-progression"
          element={<AdminInventaireProgressionScreen />}
        />
        {/* Zones actives sans aucune ligne de bipage (reste à compter). */}
        <Route
          path="/admin/zones-sans-bipage"
          element={<AdminZonesSansBipageScreen />}
        />
        {/* Tableau de bord de l'inventaire en cours : recoupe les stats
            existantes, n'ajoute aucun agrégat serveur. */}
        <Route
          path="/admin/inventaire-dashboard"
          element={<AdminInventaireDashboardScreen />}
        />
        {/* Bilans de clôture : synthèse figée de chaque inventaire + comparaison
            inter-inventaires par zone. */}
        <Route
          path="/admin/inventaire-bilans"
          element={<AdminInventaireBilansScreen />}
        />
        {/* Classement complet des zones retouchées. Pas au menu : on y arrive
            depuis le tableau de bord. */}
        <Route
          path="/admin/zones-retouchees"
          element={<AdminZonesRetoucheesScreen />}
        />
        {/* Classement des écarts de stock. Pas au menu non plus : on y arrive
            depuis le tableau de bord. */}
        <Route
          path="/admin/ecarts-zones"
          element={<AdminEcartsZonesScreen />}
        />
        <Route path="/admin/recap-zones" element={<AdminRecapZonesScreen />} />
        {/* Affichage mural (plein écran, auto-actualisé) de l'inventaire. */}
        <Route
          path="/admin/suivi-inventaire"
          element={<AdminSuiviInventaireScreen />}
        />
        <Route path="/admin/suivi-bipage" element={<AdminSuiviBipageScreen />} />
        <Route
          path="/admin/detection-doublons"
          element={<AdminDetectionDoublonsScreen />}
        />
        <Route
          path="/admin/agents-inventaire"
          element={<AdminAgentsInventaireScreen />}
        />
      </Route>

      {/* Zone de danger : TOUTES les suppressions d'inventaire réunies
          (07/12/2026). ADMIN depuis le 18/12/2026 (décision client — plus
          seulement le super-admin) ; pas un module accordable. Les routes
          serveur sont gardées par le middleware admin + scoping société. */}
      <Route element={<AdminRoute />}>
        <Route path="/admin/danger" element={<AdminDangerScreen />} />
        {/* Détail Danger d'UNE zone (16/12/2026) : tous ses bipages, lignes
            dépliées, suppression ligne par ligne. Ouvert en cliquant le code
            de zone sur l'écran Danger — pas d'entrée de menu. */}
        <Route
          path="/admin/danger/zone/:zoneCode"
          element={<AdminDangerZoneScreen />}
        />
      </Route>

      {/* Terrain · Localisation inventaire -> module "localisation_inventaire"
          (module À PART ENTIÈRE, distinct d'« inventaire » : il sera aussi
          porté sur l'app mobile). */}
      <Route element={<ModuleRoute module="localisation_inventaire" />}>
        <Route
          path="/admin/localisation-inventaire"
          element={<AdminLocalisationInventaireScreen />}
        />
      </Route>

      {/* Terrain · Vérification point rouge -> module "verification_inventaire"
          (module à part entière ; version collecteur à venir). */}
      <Route element={<ModuleRoute module="verification_inventaire" />}>
        <Route
          path="/admin/verification-point-rouge"
          element={<AdminVerificationPointRougeScreen />}
        />
      </Route>

      {/* Données · Inventaire Proforma -> module "inventaire_proforma_admin" */}
      <Route element={<ModuleRoute module="inventaire_proforma_admin" />}>
        <Route
          path="/admin/inventaire-proforma"
          element={<AdminInventaireProformaScreen />}
        />
      </Route>

      {/* Données · Fiches de contrôle -> module "fiches_controle_admin" */}
      <Route element={<ModuleRoute module="fiches_controle_admin" />}>
        <Route
          path="/admin/fiches-controle"
          element={<AdminFichesControleScreen />}
        />
      </Route>

      {/* Données · Bipages (demandes) + Inventaire Zones · Détail des bipages -> module "bipage" */}
      <Route element={<ModuleRoute module="bipage" />}>
        <Route path="/admin/demandes-bipage" element={<AdminDemandesBipageScreen />} />
        {/* Suivi du bipage TERRAIN (demandes envoyées aux collecteurs). Le
            suivi du bipage d'INVENTAIRE est /admin/suivi-bipage, module
            « inventaire » : deux cycles de vie différents. */}
        <Route
          path="/admin/suivi-demandes-bipage"
          element={<AdminSuiviDemandesBipageScreen />}
        />
        <Route path="/admin/bipages" element={<AdminBipagesScreen />} />
        {/* Ajout des bipages OUBLIÉS découverts au contrôle (zone facultative
            → pseudo-zone CONTROLE) : ils rejoignent le Détail des bipages. */}
        <Route
          path="/admin/ajout-controle-inventaire"
          element={<AdminAjoutControleInventaireScreen />}
        />
      </Route>

      {/* Données · Réappros (admin) -> module "reapro" */}
      <Route element={<ModuleRoute module="reapro" />}>
        <Route path="/admin/reappros" element={<AdminReapprosScreen />} />
        {/* Terrain · Réappro Mécalac : descendre au rayon ce qui dort dans un
            entrepôt S2..S5. Même module de permission que le réappro. */}
        <Route
          path="/reappro-mecalac"
          element={<AdminReapproMecalacScreen />}
        />
      </Route>

      {/* Gestion · Envoi Commande Fournisseur -> module "envoi_cde_fournisseur" */}
      <Route element={<ModuleRoute module="envoi_cde_fournisseur" />}>
        <Route
          path="/admin/envoi-cde-fournisseur"
          element={<EnvoiCdeFournisseurScreen />}
        />
      </Route>

      {/* Commerciaux · Top Ventes -> module "commerciaux_outils" */}
      <Route element={<ModuleRoute module="commerciaux_outils" />}>
        <Route path="/admin/top-ventes" element={<AdminTopVentesScreen />} />
      </Route>

      {/* Analyse · Commerciaux -> module "commerciaux_admin" */}
      <Route element={<ModuleRoute module="commerciaux_admin" />}>
        <Route path="/admin/commerciaux" element={<AdminCommerciauxScreen />} />
        <Route
          path="/admin/commerciaux/:nomDossierDBF/:code"
          element={<AdminCommercialDetailScreen />}
        />
      </Route>

      {/* Analyse · Filiales -> module "filiales_admin" */}
      <Route element={<ModuleRoute module="filiales_admin" />}>
        <Route path="/admin/filiales" element={<AdminFilialesScreen />} />
      </Route>

      {/* Analyse · Reappro Local -> module "reappro_local_admin" */}
      <Route element={<ModuleRoute module="reappro_local_admin" />}>
        <Route
          path="/admin/reappro-local"
          element={<AdminReapproLocalScreen />}
        />
      </Route>

      {/* Analyse · Débit / Comptant -> module "debit_comptant_admin" */}
      <Route element={<ModuleRoute module="debit_comptant_admin" />}>
        <Route
          path="/admin/debit-comptant"
          element={<AdminDebitComptantScreen />}
        />
      </Route>

      {/* Analyse · Doublons GENCODE -> module "gencod_doublons_admin" */}
      <Route element={<ModuleRoute module="gencod_doublons_admin" />}>
        <Route
          path="/admin/gencod-doublons"
          element={<AdminGencodDoublonsScreen />}
        />
      </Route>
      <Route element={<ModuleRoute module="articles_sans_photo_admin" />}>
        <Route
          path="/admin/articles-sans-photo"
          element={<AdminArticlesSansPhotoScreen />}
        />
      </Route>

      {/* Analyse · Dernière facturation -> module "derniere_facturation_admin" */}
      <Route element={<ModuleRoute module="derniere_facturation_admin" />}>
        <Route
          path="/admin/derniere-facturation"
          element={<AdminDerniereFacturationScreen />}
        />
      </Route>

      {/* Analyse · Analyse CA -> module "analyse_ca_admin" */}
      <Route element={<ModuleRoute module="analyse_ca_admin" />}>
        <Route path="/admin/analyse-ca" element={<AdminAnalyseCaMatriceScreen />} />
      </Route>

      {/* Analyse · Analyse CA mensuelle -> module "analyse_ca_mensuelle_admin" */}
      <Route element={<ModuleRoute module="analyse_ca_mensuelle_admin" />}>
        <Route
          path="/admin/analyse-ca-mensuelle"
          element={<AdminAnalyseCaMensuelleScreen />}
        />
      </Route>

      {/* Analyse · Historique promos -> module "historique_promos_admin" */}
      <Route element={<ModuleRoute module="historique_promos_admin" />}>
        <Route
          path="/admin/historique-promos"
          element={<AdminHistoriquePromosScreen />}
        />
      </Route>

      {/* Analyse · Stats commerciaux -> module "stats_commerciaux_admin" */}
      <Route element={<ModuleRoute module="stats_commerciaux_admin" />}>
        <Route
          path="/admin/stats-commerciaux"
          element={<AdminStatsCommerciauxScreen />}
        />
      </Route>

      {/* Analyse · Analyse stock -> module "analyse_stock_admin" */}
      <Route element={<ModuleRoute module="analyse_stock_admin" />}>
        <Route
          path="/admin/analyse-stock"
          element={<AdminAnalyseStockScreen />}
        />
      </Route>

      {/* Analyse · Performance Dock -> module "performance_dock_admin" */}
      <Route element={<ModuleRoute module="performance_dock_admin" />}>
        <Route
          path="/admin/performance-dock"
          element={<AdminPerformanceDockScreen />}
        />
      </Route>

      {/* Analyse · Collecteurs -> module "collecteurs_admin" */}
      <Route element={<ModuleRoute module="collecteurs_admin" />}>
        <Route path="/admin/collecteurs" element={<AdminCollecteursScreen />} />
        <Route
          path="/admin/collecteurs-carte"
          element={<AdminCollecteursMapScreen />}
        />
      </Route>

      {/* Analyse · Facturation -> module "facture_analyse_admin" */}
      <Route element={<ModuleRoute module="facture_analyse_admin" />}>
        <Route
          path="/admin/facture-analyse"
          element={<AdminFactureAnalyseScreen />}
        />
      </Route>

      {/* Analyse · Proforma -> module "analyse_proforma_admin" */}
      <Route element={<ModuleRoute module="analyse_proforma_admin" />}>
        <Route
          path="/admin/analyse-proforma"
          element={<AdminProformaAnalyseScreen />}
        />
      </Route>

      {/* Données · Documents FTP -> module "documents_ftp_admin" */}
      <Route element={<ModuleRoute module="documents_ftp_admin" />}>
        <Route
          path="/admin/documents-ftp"
          element={<AdminDocumentsFtpScreen />}
        />
      </Route>

      {/* Annuaires du personnel -> module "dictionnaires" (clé et URL gardées
          telles quelles au renommage du 03/11/2026 : droits déjà accordés).
          Transverse : pas de scoping société (décision client 02/11/2026). */}
      <Route element={<ModuleRoute module="dictionnaires" />}>
        <Route path="/dictionnaires" element={<DictionnairesScreen />} />
      </Route>

      {/* Analyse · Journal de Caisse -> module "journal_caisse_admin" */}
      <Route element={<ModuleRoute module="journal_caisse_admin" />}>
        <Route
          path="/admin/journal-caisse"
          element={<AdminJournalCaisseScreen />}
        />
      </Route>

      {/* Analyse · Top Articles -> module "top_articles_admin" */}
      <Route element={<ModuleRoute module="top_articles_admin" />}>
        <Route path="/admin/top-articles" element={<AdminTopArticlesScreen />} />
      </Route>

      {/* Analyse · Analyse Réappro -> module "analyse_reappro_admin" */}
      <Route element={<ModuleRoute module="analyse_reappro_admin" />}>
        <Route
          path="/admin/analyse-reappro"
          element={<AdminAnalyseReapproScreen />}
        />
      </Route>

      {/* Données · Suivi Réceptions -> module "reception_suivi_admin" */}
      <Route element={<ModuleRoute module="reception_suivi_admin" />}>
        <Route
          path="/admin/suivi-receptions"
          element={<AdminReceptionSuiviScreen />}
        />
      </Route>

      {/* Données · Export Gisements -> module "export_gisements_admin" */}
      <Route element={<ModuleRoute module="export_gisements_admin" />}>
        <Route
          path="/admin/export-gisements"
          element={<AdminExportGisementsScreen />}
        />
        <Route
          path="/admin/dictionnaire-rayons"
          element={<AdminDictionnaireRayonsScreen />}
        />
      </Route>

      {/* Données · Exécutables -> module "executables_admin" */}
      <Route element={<ModuleRoute module="executables_admin" />}>
        <Route path="/admin/executables" element={<AdminExecutablesScreen />} />
        <Route
          path="/admin/executables/:name"
          element={<AdminExecutableDetailScreen />}
        />
      </Route>

      <Route path="*" element={<NotFound />} />
    </Route>,
  ),
);

const root = ReactDOM.createRoot(document.getElementById("root"));
root.render(
  <React.StrictMode>
    <Provider store={store}>
      <RouterProvider router={router} />
    </Provider>
  </React.StrictMode>,
);