// src/screens/LocalisationKiosqueScreen.jsx
//
// KIOSQUE Localisation inventaire — page PUBLIQUE /localisation-kiosque
// (15/12/2026) : les postes du magasin l'ouvrent SANS connexion et scannent
// directement (société QC uniquement, servie par /api/localisation-kiosque,
// lecture seule). C'est l'écran admin en mode `kiosque` : société fournie par
// le serveur, renommage masqué, mêmes plan/recherche/suggestions.
//
// La page est rendue HORS de la coque de l'app (pas de Header/Sidebar quand on
// n'est pas connecté — App.js) : la coquille ci-dessous reprend le fond et le
// remplissage que .main-content donne aux écrans internes.

import AdminLocalisationInventaireScreen from "./admin/AdminLocalisationInventaireScreen";
import "./LocalisationKiosqueScreen.css";

const LocalisationKiosqueScreen = () => (
  <div className="loc-kiosque">
    <AdminLocalisationInventaireScreen kiosque />
  </div>
);

export default LocalisationKiosqueScreen;
