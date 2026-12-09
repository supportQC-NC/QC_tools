// src/utils/progressionInventaire.js
//
// Règles d'avancement d'un inventaire par zones, partagées entre les écrans
// de suivi (Suivi inventaire, Récap par zone…). Mêmes règles que
// `computeProgress` côté serveur : une zone = 4 étapes depuis le 01/12/2026
// (3 phases scannées + la vérification contrôle), et les zones NEUTRALISÉES
// (rayon qui n'existe plus physiquement) ne comptent pas.

export const PHASES = ["papillonnage", "bipage", "controle"];

// ÉTAPES = PHASES + la VÉRIFICATION CONTRÔLE (01/12/2026) : étape manuelle
// marquée depuis le Détail des bipages, SANS code-barres. Elle compte dans
// l'avancement (le % n'atteint 100 qu'une fois les zones vérifiées) mais
// reste hors de PHASES, réservé aux phases SCANNÉES (coupons, colonnes de
// toggles, crédits d'agents). Son état vit au niveau SESSION
// (`verificationsControle`, paires code+type), pas sur les zones : les
// helpers prennent donc ce tableau en second argument.
export const ETAPES = [...PHASES, "verification"];

export const PHASE_META = {
  papillonnage: { label: "Papillonnage", color: "#8b5cf6" },
  // « Bipage », pas « Comptage » (demande client 23/11/2026) : le terme que
  // le terrain emploie, partout dans le module inventaire par zones.
  bipage: { label: "Bipage", color: "#4da6ff" },
  controle: { label: "Contrôle", color: "#4ade80" },
  verification: { label: "Vérif contrôle", color: "#38bdf8" },
};

/** Set des paires « code||type » vérifiées, depuis session.verificationsControle. */
export const setVerifications = (verifications) =>
  new Set((verifications || []).map((v) => `${v.code}||${v.type || ""}`));

// Statut d'avancement d'une zone (évalué de haut en bas) : 3 phases → complet ;
// bipage → comptage ; papillonnage seul → papillonnage ; sinon pas commencé.
// ⚠️ COULEURS ALIGNÉES SUR PHASE_META (09/12/2026, chantier visuel) : le
// statut porte la couleur de la DERNIÈRE PHASE ATTEINTE — avant,
// « Papillonnage » était orange ici et violet dans PHASE_META sur le même
// écran. Seule source : les copies locales des écrans ont été supprimées.
export const STATUTS = {
  complet: { label: "Complet", color: "#4ade80" },
  comptage: { label: "Bipage", color: "#4da6ff" },
  papillonnage: { label: "Papillonnage", color: "#8b5cf6" },
  todo: { label: "Pas commencé", color: "#ff6b6b" },
  // Hors avancement (rayon qui n'existe plus) — hors ORDRE_STATUTS, les
  // écrans qui itèrent les 4 statuts actifs ne la voient pas.
  neutralisee: { label: "Neutralisée (hors inventaire)", color: "#6b7280" },
};
export const ORDRE_STATUTS = ["todo", "papillonnage", "comptage", "complet"];

export const zoneStatut = (z) => {
  if (z?.neutralisee) return "neutralisee";
  const pap = !!z?.papillonnage?.fait;
  const bip = !!z?.bipage?.fait;
  const ctrl = !!z?.controle?.fait;
  if (pap && bip && ctrl) return "complet";
  if (bip) return "comptage";
  if (pap) return "papillonnage";
  return "todo";
};

/**
 * Avancement d'un lot de zones : total d'étapes faites, pourcentage, détail
 * par étape et compteur de zones par statut. `verifications` =
 * session.verificationsControle (la 4e étape, portée par la session) — un
 * appel sans ce tableau compte simplement 0 vérification, le dénominateur
 * reste 4 étapes par zone.
 */
export const calculerProgression = (lot, verifications = []) => {
  const compteurs = { papillonnage: 0, bipage: 0, controle: 0, verification: 0 };
  const parStatut = { todo: 0, papillonnage: 0, comptage: 0, complet: 0 };
  const verifSet = setVerifications(verifications);
  const actives = lot.filter((z) => !z.neutralisee);
  actives.forEach((z) => {
    PHASES.forEach((ph) => {
      if (z[ph]?.fait) compteurs[ph] += 1;
    });
    if (verifSet.has(`${z.code}||${z.type || ""}`))
      compteurs.verification += 1;
    parStatut[zoneStatut(z)] += 1;
  });
  const totalZones = actives.length;
  const zonesNeutralisees = lot.length - actives.length;
  const totalPhases = totalZones * ETAPES.length;
  const faites = ETAPES.reduce((t, ph) => t + compteurs[ph], 0);
  const parPhase = {};
  ETAPES.forEach((ph) => {
    parPhase[ph] = {
      faites: compteurs[ph],
      total: totalZones,
      pct: totalZones ? Math.round((compteurs[ph] / totalZones) * 100) : 0,
    };
  });
  return {
    totalZones,
    totalPhases,
    faites,
    pct: totalPhases ? Math.round((faites / totalPhases) * 100) : 0,
    zonesNeutralisees,
    parPhase,
    parStatut,
  };
};

/**
 * ESTIMATION DE FIN PAR ÉTAPE (09/12/2026, partagée dashboard + Suivi
 * inventaire) sur un LOT de zones quelconque (tout l'inventaire, ou un seul
 * emplacement) : chaque étape — papillonnage, bipage, contrôle, vérification —
 * a son propre rythme sur les 7 derniers jours calendaires (jours creux
 * compris, repli sur « depuis son premier accomplissement »), donc sa propre
 * date de fin projetée ; la fin du lot est celle de l'étape GOULOT (le max).
 * Les accomplissements sans horodatage comptent dans les « faites » mais
 * n'alimentent pas le rythme. `verifications` = session.verificationsControle
 * (filtré ici aux zones du lot). Zones neutralisées exclues.
 */
export const calculerEtaEtapes = (lot, verifications = [], maintenant = Date.now()) => {
  const JOUR_MS = 24 * 3600 * 1000;
  const actives = (lot || []).filter((z) => !z.neutralisee);
  const total = actives.length;

  const dates = { papillonnage: [], bipage: [], controle: [], verification: [] };
  const faites = { papillonnage: 0, bipage: 0, controle: 0, verification: 0 };
  for (const z of actives) {
    for (const ph of PHASES) {
      if (z[ph]?.fait) {
        faites[ph] += 1;
        if (z[ph]?.at) dates[ph].push(new Date(z[ph].at).getTime());
      }
    }
  }
  const zonesSet = new Set(actives.map((z) => `${z.code}||${z.type || ""}`));
  for (const v of verifications || []) {
    if (!zonesSet.has(`${v.code}||${v.type || ""}`)) continue;
    faites.verification += 1;
    if (v.at) dates.verification.push(new Date(v.at).getTime());
  }

  const rythmeDe = (liste) => {
    if (!liste.length) return 0;
    const sur7 = liste.filter((t) => t >= maintenant - 7 * JOUR_MS).length;
    if (sur7) return sur7 / 7;
    const depuisJours = Math.max(1, (maintenant - Math.min(...liste)) / JOUR_MS);
    return liste.length / depuisJours;
  };

  const parEtape = ETAPES.map((cle) => {
    const restantes = Math.max(0, total - faites[cle]);
    const rythme = rythmeDe(dates[cle]);
    const jours = restantes <= 0 ? 0 : rythme > 0 ? restantes / rythme : Infinity;
    return {
      cle,
      label: PHASE_META[cle].label,
      faites: faites[cle],
      restantes,
      rythme,
      jours,
      date:
        restantes > 0 && Number.isFinite(jours) && jours <= 365
          ? new Date(maintenant + Math.ceil(jours) * JOUR_MS)
          : null,
    };
  });

  const enCours = parEtape.filter((e) => e.restantes > 0);
  const terminee = total > 0 && !enCours.length;
  const enAttente =
    !terminee && !Object.values(dates).some((d) => d.length);
  const goulot = enCours.length
    ? [...enCours].sort((a, b) => b.jours - a.jours)[0]
    : null;

  return { total, parEtape, goulot, terminee, enAttente };
};

/**
 * Ventilation d'un lot de zones par EMPLACEMENT (zone.type, valeur libre des
 * fiches d'inventaire — magasin, dock, réserve, SAV…). Les zones sans type
 * sont regroupées sous la clé "" (à libeller « Sans emplacement » à
 * l'affichage). Renvoie [{ key, ...progression }] trié par nom.
 */
export const progressionParEmplacement = (zones, verifications = []) => {
  const groupes = new Map();
  zones.forEach((z) => {
    const key = String(z?.type || "").trim();
    if (!groupes.has(key)) groupes.set(key, []);
    groupes.get(key).push(z);
  });
  return [...groupes.entries()]
    .map(([key, lot]) => ({ key, ...calculerProgression(lot, verifications) }))
    .sort((a, b) => a.key.localeCompare(b.key, "fr", { numeric: true }));
};
