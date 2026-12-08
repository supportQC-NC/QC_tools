// src/utils/chargerEcran.js
//
// React.lazy AVEC RÉCUPÉRATION du ChunkLoadError (09/12/2026).
//
// Depuis le passage de tous les écrans en React.lazy (27/11/2026), chaque
// déploiement REMPLACE les chunks (`259.<hash>.chunk.js` → nouveau hash).
// Un utilisateur qui a gardé un onglet ouvert a encore l'ancien main.js en
// mémoire : son premier clic vers un écran pas encore visité demande un chunk
// qui n'existe plus sur le serveur → 404 → « Loading chunk 259 failed »,
// écran d'erreur.
//
// Correctif : si l'import du chunk échoue, on RECHARGE LA PAGE UNE FOIS —
// le navigateur repart du nouvel index.html, donc du nouveau main.js et des
// bons chunks, et l'utilisateur arrive sur l'écran demandé sans rien voir
// d'autre qu'un rechargement. Garde-fou anti-boucle en sessionStorage : si le
// chunk manque ENCORE après rechargement (serveur réellement en panne, hors
// ligne), on laisse l'erreur remonter plutôt que de recharger en boucle.
import { lazy } from "react";

const CLE_RECHARGE = "chunk-recharge-tente";

const chargerEcran = (importFn) =>
  lazy(async () => {
    try {
      const mod = await importFn();
      // Import réussi : on réarme le garde-fou pour le prochain déploiement.
      try {
        sessionStorage.removeItem(CLE_RECHARGE);
      } catch {
        /* stockage indisponible (navigation privée) : tant pis */
      }
      return mod;
    } catch (err) {
      let dejaTente = false;
      try {
        dejaTente = sessionStorage.getItem(CLE_RECHARGE) === "1";
        if (!dejaTente) sessionStorage.setItem(CLE_RECHARGE, "1");
      } catch {
        /* sans stockage, on recharge quand même : une boucle est improbable
           (le rechargement sert un index.html frais) */
      }
      if (!dejaTente) {
        window.location.reload();
        // Promesse jamais résolue : le Suspense affiche son attente pendant
        // que le navigateur recharge — pas de flash d'écran d'erreur.
        return new Promise(() => {});
      }
      throw err;
    }
  });

export default chargerEcran;
