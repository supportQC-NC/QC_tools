// backend/services/verificationInventaireService.js
//
// VÉRIFICATION POINT ROUGE — la mécanique de croisement. Au papillonnage,
// l'agent écrit la quantité comptée sur un scotch ; au bipage, un point rouge
// est collé après chaque scan. Quand TOUTES les zones d'une allée sont
// contrôlées, un agent balaye l'allée RAYON PAR RAYON : il bipe d'abord le QR
// du rayon (l'étiquette de zone), puis chaque scotch SANS point rouge, et on
// cherche dans les bipages de CE RAYON si l'article y est, à la bonne quantité.
//
// ⚠️ Croisement STRICT PAR ZONE (demande client du 26/11/2026, remplace le
// croisement au niveau de l'allée entière) : un même article peut être à
// PLUSIEURS endroits de la même allée (scotch « 5 » en A_1 et « 3 » en A_3).
// Comparer un scotch au total de l'allée faisait mentir le verdict (5 ≠ 8 →
// faux écart) et la ligne de delta partait dans une zone choisie à la main.
// Chaque scotch se compare donc aux bipages du rayon bipé, et c'est là que la
// ligne de delta s'écrit — un article bipé dans une zone voisine ne compte pas.
//
// L'allée = la PREMIÈRE lettre du code de zone pour les codes qui suivent la
// convention « lettre + repère » (A_1, A_2d, B22… → « A », « B », même esprit
// que le filtre du Récap par zone), SAUF pour les zones dont le code commence
// par PLUSIEURS lettres (DOCK_DQ, SAV…) : celles-là sont leur PROPRE allée.
// Constaté en prod le 26/11/2026 : la zone DOCK_DQ de QC, contrôlée, restait
// invisible — rangée dans l'allée « D » (1/50), elle ne serait devenue
// vérifiable qu'une fois les 49 rayons D_* contrôlés, ce qui n'a pas de sens
// pour une zone à part. Un code ne commençant pas par une lettre tombe dans
// « # ».

import LigneBipage from "../models/LigneBipageModel.js";
import { variantesCodeBarres, variantesNart } from "../utils/codeBarres.js";

// `cleAllee` et `resoudreZoneAllee` vivent depuis le 15/12/2026 dans
// zonesResolutionService (module PUR, sans Mongo — embarquable dans le poste
// Localisation hors ligne) ; réexportées ici pour tous les importeurs
// historiques — même motif que comparerCodeGisement/preparationService.
export { cleAllee, resoudreZoneAllee } from "./zonesResolutionService.js";
import { cleAllee } from "./zonesResolutionService.js";

/**
 * Allées de la session (zones non neutralisées), avec leur état de contrôle :
 * la vérification d'une allée n'ouvre que quand TOUTES ses zones sont
 * contrôlées (arbitrage client du 24/11/2026).
 */
export const construireAllees = (session) => {
  const parLettre = new Map();
  for (const z of session.zones || []) {
    if (z.neutralisee) continue;
    const lettre = cleAllee(z.code);
    let a = parLettre.get(lettre);
    if (!a) {
      a = { lettre, nbZones: 0, nbControlees: 0, zones: [] };
      parLettre.set(lettre, a);
    }
    a.nbZones += 1;
    if (z.controle?.fait) a.nbControlees += 1;
    a.zones.push({
      code: z.code,
      libelle: z.libelle || "",
      type: String(z.type || "").trim(),
      controleFait: !!z.controle?.fait,
    });
  }
  return [...parLettre.values()]
    .map((a) => ({ ...a, prete: a.nbControlees === a.nbZones }))
    .sort((a, b) => a.lettre.localeCompare(b.lettre, "fr"));
};

// Toutes les écritures équivalentes du code bipé + celles du NART résolu :
// la ligne stockée peut porter le gencod OU le nart, sous n'importe laquelle
// de leurs formes (zéros de tête).
const variantesRecherche = (code, nartResolu) => {
  const s = new Set();
  for (const v of variantesCodeBarres(code)) s.add(v);
  for (const v of variantesNart(code)) s.add(v);
  if (nartResolu) for (const v of variantesNart(nartResolu)) s.add(v);
  return [...s].filter(Boolean);
};

/**
 * Cherche le code dans les bipages du RAYON bipé (zone = code + emplacement) :
 * lignes trouvées et total — un article re-bipé sort en plusieurs lignes,
 * c'est le TOTAL de la zone que l'agent compare au scotch.
 */
/**
 * Cherche le code dans les bipages de TOUTE L'ALLÉE, détaillés PAR RAYON
 * (évolution client du 09/12/2026 : plus de bip du QR de rayon — l'agent
 * vérifie « à la volée », le serveur renvoie le détail rayon par rayon).
 * Un seul rayon → le client tranche directement contre lui ; plusieurs →
 * l'agent désigne à l'écran le rayon devant lequel il se trouve (un scotch ne
 * porte que la quantité de SON rayon — comparer au total de l'allée referait
 * les faux écarts d'avant le 26/11). Les zones neutralisées et les
 * pseudo-zones (CONTROLE…) sont hors du croisement.
 */
export const rechercherDansAllee = async ({
  session,
  allee,
  code,
  nartResolu,
}) => {
  const zonesAllee = (session.zones || [])
    .filter((z) => !z.neutralisee && cleAllee(z.code) === allee)
    .map((z) => ({
      code: z.code,
      libelle: z.libelle || "",
      type: String(z.type || "").trim(),
      // Grain RAYON (15/12/2026) : seule une zone contrôlée est vérifiable —
      // les clients grisent les autres au choix du rayon (le serveur refuse
      // de toute façon en 409). Champ additif : les apps déployées l'ignorent.
      controleFait: !!z.controle?.fait,
    }));

  const variantes = variantesRecherche(code, nartResolu);
  if (!variantes.length) return { parZone: [], totalQte: 0, zonesAllee };

  const cles = new Map(zonesAllee.map((z) => [`${z.code}||${z.type}`, z]));

  const lignes = await LigneBipage.find({
    session: session._id,
    $or: [
      { nart: { $in: variantes } },
      { gencod: { $in: variantes } },
      { codeScanne: { $in: variantes } },
      { eanArticle: { $in: variantes } },
    ],
  })
    .select("zoneCode zoneType qteScan source agentNom designation nart gencod")
    .lean();

  const parZoneMap = new Map();
  for (const l of lignes) {
    const type = String(l.zoneType || "").trim();
    const k = `${l.zoneCode}||${type}`;
    const zone = cles.get(k);
    if (!zone) continue; // ligne hors de l'allée (ou pseudo-zone)
    let g = parZoneMap.get(k);
    if (!g) {
      g = { zone, lignes: [], qte: 0 };
      parZoneMap.set(k, g);
    }
    g.lignes.push({
      zoneCode: l.zoneCode,
      zoneType: type,
      qteScan: l.qteScan,
      source: l.source,
      agentNom: l.agentNom || "",
      designation: l.designation || "",
    });
    g.qte += Number(l.qteScan) || 0;
  }

  const parZone = [...parZoneMap.values()]
    .map((g) => ({ ...g, qte: Math.round(g.qte * 1000) / 1000 }))
    .sort(
      (a, b) =>
        a.zone.code.localeCompare(b.zone.code, "fr", { numeric: true }) ||
        a.zone.type.localeCompare(b.zone.type, "fr"),
    );
  const totalQte =
    Math.round(parZone.reduce((s, g) => s + g.qte, 0) * 1000) / 1000;

  return { parZone, totalQte, zonesAllee };
};

export const rechercherDansZone = async ({
  session,
  zoneCode,
  zoneType,
  code,
  nartResolu,
}) => {
  const variantes = variantesRecherche(code, nartResolu);
  if (!variantes.length) return { lignes: [], totalQte: 0 };

  const lignes = await LigneBipage.find({
    session: session._id,
    zoneCode,
    zoneType,
    $or: [
      { nart: { $in: variantes } },
      { gencod: { $in: variantes } },
      { codeScanne: { $in: variantes } },
      { eanArticle: { $in: variantes } },
    ],
  })
    .select("zoneCode zoneType qteScan source agentNom designation nart gencod")
    .lean();

  const totalQte =
    Math.round(
      lignes.reduce((s, l) => s + (Number(l.qteScan) || 0), 0) * 1000,
    ) / 1000;

  return { lignes, totalQte };
};
