// backend/services/zonesResolutionService.js
//
// Résolution PURE des zones d'un inventaire — extraite de
// verificationInventaireService le 15/12/2026 (qui RÉEXPORTE les deux
// fonctions : aucun importeur existant ne change). Extraction motivée par le
// poste Localisation HORS LIGNE : ces fonctions n'ont besoin ni de Mongo ni
// du DBF, mais l'ancien module importait LigneBipage (mongoose) — impossible
// à embarquer dans l'application de poste. Ne RIEN ajouter ici qui dépende
// d'un modèle ou d'un service à état.

/**
 * L'ALLÉE d'un code de zone : première lettre pour les codes « lettre +
 * repère » (A_1), le code ENTIER pour un préfixe de 2 lettres ou plus
 * (DOCK_DQ, SAV) — une zone hors convention est sa propre allée.
 */
export const cleAllee = (code) => {
  const c = String(code || "").trim().toUpperCase();
  const lettres = c.match(/^[A-Z]+/);
  if (!lettres) return "#";
  // Préfixe de 2 lettres ou plus = zone hors convention : son allée est son
  // code entier, elle s'ouvre à la vérification dès qu'ELLE est contrôlée.
  if (lettres[0].length > 1) return c;
  return lettres[0];
};

/**
 * Résout le QR de rayon bipé vers une (ou deux) zone(s), dans le SNAPSHOT de
 * la session (les EAN y sont figés à l'init, comme pour les coupons).
 * Priorités — mêmes conventions que `resoudreZone` du collecteur :
 *   1. EAN principal exact (le QR de la fiche de zone encode `eanPrincipal`) ;
 *   2. EAN de phase (papillonnage / bipage / contrôle — tolérance au mauvais
 *      coupon bipé) ;
 *   3. forme « code|emplacement » des fiches de zone ;
 *   4. code brut : TOUTES les correspondances (ambigu MAGASIN/DOCK — le client
 *      fait choisir l'emplacement quand il y en a plusieurs).
 *
 * `allee` null/undefined = TOUTE la session (recherche inverse par rayon de la
 * localisation inventaire) ; sinon la résolution est bornée à cette allée
 * (vérification point rouge).
 */
export const resoudreZoneAllee = ({ session, allee, code }) => {
  const c = String(code || "").trim();
  if (!c) return [];
  const cMaj = c.toUpperCase();

  const zones = (session.zones || []).filter(
    (z) => !z.neutralisee && (allee == null || cleAllee(z.code) === allee),
  );
  const resume = (z) => ({
    code: z.code,
    libelle: z.libelle || "",
    type: String(z.type || "").trim(),
  });

  let m = zones.filter((z) => z.eanPrincipal && z.eanPrincipal === c);
  if (m.length) return m.map(resume);

  m = zones.filter((z) =>
    [z.eanPapillonnage, z.eanBipage, z.eanControle].filter(Boolean).includes(c),
  );
  if (m.length) return m.map(resume);

  const idx = cMaj.indexOf("|");
  if (idx > 0) {
    const codeZone = cMaj.slice(0, idx).trim();
    const type = cMaj.slice(idx + 1).trim();
    m = zones.filter(
      (z) =>
        z.code.toUpperCase() === codeZone &&
        String(z.type || "").trim().toUpperCase() === type,
    );
    if (m.length) return m.map(resume);
  }

  return zones.filter((z) => z.code.toUpperCase() === cMaj).map(resume);
};
