// src/components/ui/RetourHaut/RetourHaut.jsx
//
// Bouton flottant « revenir en haut » partagé (Lot 2 du chantier ergonomie
// Inventaire par zone, 09/12/2026). Même mécanique que le Détail des bipages :
// c'est le CONTENEUR DU LAYOUT (.main-content, overflow-y) qui défile, pas la
// fenêtre — on écoute donc cet ancêtre, retrouvé depuis une ancre montée dans
// l'écran. Le style (.inv-retour-haut) vit dans InventaireZonesCommun.css :
// poser ce composant suppose la classe racine `inv-screen` sur l'écran.
import React, { useEffect, useRef, useState } from "react";
import { HiArrowUp } from "react-icons/hi";

const RetourHaut = ({ seuil = 400 }) => {
  const [visible, setVisible] = useState(false);
  const ancreRef = useRef(null);
  const scrollerRef = useRef(null);

  useEffect(() => {
    const scroller = ancreRef.current?.closest(".main-content");
    if (!scroller) return undefined;
    scrollerRef.current = scroller;
    const surScroll = () => setVisible(scroller.scrollTop > seuil);
    surScroll();
    scroller.addEventListener("scroll", surScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", surScroll);
  }, [seuil]);

  const remonter = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const reduit = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    )?.matches;
    scroller.scrollTo({ top: 0, behavior: reduit ? "auto" : "smooth" });
  };

  return (
    <span ref={ancreRef}>
      {visible && (
        <button
          type="button"
          className="inv-retour-haut"
          onClick={remonter}
          title="Revenir en haut"
          aria-label="Revenir en haut"
        >
          <HiArrowUp />
        </button>
      )}
    </span>
  );
};

export default RetourHaut;
