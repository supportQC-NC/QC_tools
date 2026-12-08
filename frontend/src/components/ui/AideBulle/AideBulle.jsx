// src/components/ui/AideBulle/AideBulle.jsx
//
// Bulle d'aide « ? » (08/12/2026, demande client) : les écrans d'inventaire
// portaient des paragraphes d'explication permanents qui mangeaient l'écran —
// l'explication complète vit désormais DERRIÈRE un petit bouton « ? », ouverte
// au clic, fermée au clic ailleurs ou à Échap. Même patron que la bulle
// « Périmètre » de la feuille d'écarts, factorisé.
//
// Usage :
//   <AideBulle titre="Qu'est-ce qu'un doublon ?">
//     <p>…texte long…</p>
//   </AideBulle>
//
// Purement visuel : aucun état partagé, aucun appel réseau.
import React, { useEffect, useRef, useState } from "react";
import { HiInformationCircle } from "react-icons/hi";
import "./AideBulle.css";

const AideBulle = ({ titre = "Aide", children, className = "" }) => {
  const [ouverte, setOuverte] = useState(false);
  const racineRef = useRef(null);

  useEffect(() => {
    if (!ouverte) return undefined;
    const fermer = (e) => {
      if (racineRef.current && !racineRef.current.contains(e.target))
        setOuverte(false);
    };
    const parEchap = (e) => {
      if (e.key === "Escape") setOuverte(false);
    };
    document.addEventListener("mousedown", fermer);
    document.addEventListener("keydown", parEchap);
    return () => {
      document.removeEventListener("mousedown", fermer);
      document.removeEventListener("keydown", parEchap);
    };
  }, [ouverte]);

  return (
    <span className={`aide-bulle ${className}`} ref={racineRef}>
      <button
        type="button"
        className="aide-bulle-btn"
        onClick={(e) => {
          // Le bouton vit parfois dans un <label> : sans ça, le clic
          // déclencherait aussi le champ associé.
          e.preventDefault();
          e.stopPropagation();
          setOuverte((o) => !o);
        }}
        aria-expanded={ouverte}
        aria-label={titre}
        title={titre}
      >
        <HiInformationCircle />
      </button>
      {ouverte && (
        <div
          className="aide-bulle-contenu"
          role="tooltip"
          onClick={(e) => e.preventDefault()}
        >
          {titre && <b className="aide-bulle-titre">{titre}</b>}
          {children}
        </div>
      )}
    </span>
  );
};

export default AideBulle;
