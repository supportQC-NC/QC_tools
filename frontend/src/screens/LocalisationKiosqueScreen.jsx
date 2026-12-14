// src/screens/LocalisationKiosqueScreen.jsx
//
// KIOSQUE Localisation inventaire — page PUBLIQUE /localisation-kiosque
// (15/12/2026) : les postes du magasin l'ouvrent SANS connexion et scannent
// directement (société QC uniquement, servie par /api/localisation-kiosque,
// lecture seule). C'est l'écran admin en mode `kiosque` : société fournie par
// le serveur, renommage masqué, mêmes plan/recherche/suggestions.
//
// MODE BORNE (15/12/2026) :
//  - gros caractères (CSS .loc-kiosque, écran lu debout, à distance) ;
//  - bouton plein écran (geste utilisateur requis par le navigateur) ;
//  - RETOUR À L'ACCUEIL après inactivité : si quelqu'un a interagi puis
//    laissé l'écran, l'écran interne est REMONTÉ (clé React) au bout de
//    2 minutes sans activité — recherche vidée, plan réaffiché, focus prêt
//    pour le prochain scan. Sans interaction, on ne remonte rien : pas de
//    requêtes réseau en boucle sur un poste inactif.
//
// La page est rendue HORS de la coque de l'app (pas de Header/Sidebar quand on
// n'est pas connecté — App.js) : la coquille reprend le fond et le
// remplissage que .main-content donne aux écrans internes.

import { useEffect, useRef, useState } from "react";
import { HiArrowsExpand, HiX } from "react-icons/hi";
import AdminLocalisationInventaireScreen from "./admin/AdminLocalisationInventaireScreen";
import "./LocalisationKiosqueScreen.css";

const INACTIVITE_MS = 2 * 60 * 1000;

const LocalisationKiosqueScreen = () => {
  // Changer la clé remonte l'écran interne : c'est le « retour à l'accueil ».
  const [cle, setCle] = useState(0);
  const [pleinEcran, setPleinEcran] = useState(false);
  const interactionDepuisReset = useRef(false);

  useEffect(() => {
    let minuteur = null;
    const armer = () => {
      clearTimeout(minuteur);
      minuteur = setTimeout(() => {
        // On ne remet à zéro que si quelqu'un a touché l'écran depuis le
        // dernier état propre — sinon le poste inactif rechargerait ses
        // données toutes les 2 minutes pour rien.
        if (interactionDepuisReset.current) {
          interactionDepuisReset.current = false;
          setCle((c) => c + 1);
        }
        armer();
      }, INACTIVITE_MS);
    };
    const surActivite = () => {
      interactionDepuisReset.current = true;
      armer();
    };
    const evenements = ["pointerdown", "keydown", "touchstart", "wheel"];
    evenements.forEach((e) =>
      window.addEventListener(e, surActivite, { passive: true }),
    );
    armer();
    return () => {
      clearTimeout(minuteur);
      evenements.forEach((e) => window.removeEventListener(e, surActivite));
    };
  }, []);

  // Suit l'état plein écran quel que soit le déclencheur (bouton, Échap, F11).
  useEffect(() => {
    const maj = () => setPleinEcran(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", maj);
    return () => document.removeEventListener("fullscreenchange", maj);
  }, []);

  const basculerPleinEcran = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen?.().catch?.(() => {});
    } else {
      document.documentElement.requestFullscreen?.().catch?.(() => {});
    }
  };

  return (
    <div className="loc-kiosque">
      <button
        className="loc-kiosque-plein"
        onClick={basculerPleinEcran}
        title={pleinEcran ? "Quitter le plein écran" : "Passer en plein écran"}
        aria-label={
          pleinEcran ? "Quitter le plein écran" : "Passer en plein écran"
        }
      >
        {pleinEcran ? <HiX /> : <HiArrowsExpand />}
      </button>
      <AdminLocalisationInventaireScreen kiosque key={cle} />
    </div>
  );
};

export default LocalisationKiosqueScreen;
