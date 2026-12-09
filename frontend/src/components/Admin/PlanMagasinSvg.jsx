// src/components/Admin/PlanMagasinSvg.jsx
//
// PLAN DE SALLE SVG de l'écran Localisation inventaire (02/12/2026) : chaque
// rayon du plan papier à sa position approchée, avec les couleurs de zones du
// plan (config/planMagasin.js). Trois familles de rayons :
//   - rayon AVEC données d'inventaire : plein, cliquable quand l'article y a
//     été trouvé (épingle + quantité), pointillés ambrés si 0 bipage,
//     hachures si zone neutralisée ;
//   - rayon du plan SANS données (« fantôme ») : très estompé — le plan reste
//     entier, et on voit d'un coup d'œil ce que l'inventaire n'a pas couvert ;
//   - décors (accueil, caisses, entrée…) : habillage non cliquable.
//
// Une salle MONOCHROME (pages du dock) porte `salle.couleur`, qui prime sur la
// couleur d'allée.
//
// VITRINES : une zone au code « …_V<n> » (ex. I_1G_V1 = vitrine 1 du rayon
// I_1, côté Gauche) est un petit carré violet COLLÉ à son rayon parent sur le
// plan — côté G/D du rayon, empilées dans l'ordre V1, V2… Une vitrine dont le
// rayon n'est repéré dans aucune salle tombe dans la BANDE de repli
// (`salle.bandes`) plutôt que de disparaître.
//
// Les ÉTATS et le CLIC sont strictement les mêmes que les chips historiques :
// ce composant ne décide rien, il reçoit tout de l'écran.

import React from "react";
import {
  codeBaseRayon,
  estCodeVitrine,
  infoVitrine,
} from "../../config/planMagasin";

// Libellé tronqué pour tenir dans le rayon (le titre complet reste en tooltip).
const tronquer = (s, max) =>
  !s ? "" : s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;

// Côté des vitrines : taille du carré et espacement.
const VIT = 20;
const VIT_GAP = 3;

const PlanMagasinSvg = ({
  salles,
  couleurs,
  textesSombres,
  zonesData, // Map code -> zone (de CET emplacement)
  hitDe, // (zone) -> hit (total compté) ou undefined
  estomperNonTrouves, // bool : une recherche a abouti, on estompe le reste
  onZoneClick, // (zone) -> void (garde déjà sur « trouvée »)
  fmtQte,
}) => {
  const texteSombre = (code, salle) =>
    salle.couleur ? false : textesSombres?.has?.(String(code)[0]);
  const couleurVitrine = couleurs?.V || "#9b59c9";

  // ── Rattachement des zones aux RAYONS du plan : l'inventaire nomme souvent
  // ses zones PAR FACE d'un même rayon physique (« F_2d » droite, « F_2g »
  // gauche, « A_2f » face, « I_4b » bout) alors que le plan papier ne dessine
  // que le rayon. Toutes les faces d'un code de base se retrouvent donc sur le
  // MÊME rect — sans ça les rayons F/G/H sortaient en fantôme « aucune zone »
  // alors que leurs faces étaient bien comptées.
  const zonesParRayon = new Map(); // code de base -> [zones]
  for (const z of zonesData.values()) {
    if (estCodeVitrine(z.zoneCode)) continue;
    const base = codeBaseRayon(z.zoneCode);
    if (!zonesParRayon.has(base)) zonesParRayon.set(base, []);
    zonesParRayon.get(base).push(z);
  }
  for (const liste of zonesParRayon.values()) {
    liste.sort((a, b) =>
      a.zoneCode.localeCompare(b.zoneCode, "fr", { numeric: true }),
    );
  }

  // ── Répartition des VITRINES : chaque vitrine est rattachée à la PREMIÈRE
  // salle qui porte son rayon parent ; le reste part dans la bande de repli.
  const vitrines = [...zonesData.values()].filter((z) =>
    estCodeVitrine(z.zoneCode),
  );
  const vitrinesParSalle = new Map(); // titre salle -> [{z, info, cleParent}]
  const vitrinesRestantes = [];
  for (const z of vitrines) {
    const info = infoVitrine(z.zoneCode);
    const salleHote = salles.find(
      (s) => s.zones[info.parent] || s.zones[info.parentBase],
    );
    if (salleHote) {
      const cleParent = salleHote.zones[info.parent]
        ? info.parent
        : info.parentBase;
      if (!vitrinesParSalle.has(salleHote.titre)) {
        vitrinesParSalle.set(salleHote.titre, []);
      }
      vitrinesParSalle.get(salleHote.titre).push({ z, info, cleParent });
    } else {
      vitrinesRestantes.push({ z, info });
    }
  }

  // Rendu d'UN rayon (statique, vitrine ou bande) — mêmes états partout.
  // `zs` = les zones de l'inventaire rattachées à ce rect : les FACES du
  // rayon pour un rect du plan (F_2d + F_2g sur le rect F_2), la zone seule
  // pour une vitrine. L'état est l'agrégat : trouvé si l'article l'est sur
  // UNE face, neutralisé si TOUTES le sont, vide si aucune ligne nulle part.
  const renderRayon = ({ code, label, x, y, w, h, couleur, sombre, zs }) => {
    const zones = zs || [];
    const hits = zones
      .map((z) => ({ z, hit: hitDe(z) }))
      .filter((e) => e.hit);
    const totalQte = hits.reduce(
      (s, e) => s + (Number(e.hit.totalQte) || 0),
      0,
    );
    const nbLignes = zones.reduce((s, z) => s + (Number(z.nbLignes) || 0), 0);
    const neutralisee =
      zones.length > 0 && zones.every((z) => z.neutralisee);
    const trouve = hits.length > 0;
    const vide = zones.length > 0 && !neutralisee && !trouve && !nbLignes;
    // Le clic mène à la face où l'article a été trouvé (la 1re sinon).
    const zClic = hits[0]?.z || zones[0];
    const vertical = h > w * 1.5;
    const classes = [
      "li-svgz",
      !zones.length ? "ghost" : "",
      trouve ? "trouve" : "",
      vide ? "vide" : "",
      neutralisee ? "neutre" : "",
      zones.length && estomperNonTrouves && !trouve ? "estompe" : "",
    ]
      .filter(Boolean)
      .join(" ");
    const cx = x + w / 2;
    const cy = y + h / 2;
    const place = (vertical ? h : w) / 6.5;
    const texte =
      label ??
      (zones.length
        ? tronquer(
            `${code}${
              zones[0].zoneLibelle && place > code.length + 4
                ? ` · ${zones[0].zoneLibelle}`
                : ""
            }`,
            Math.floor(place),
          )
        : code);
    // Infobulle (09/12/2026, demande client) : la QUANTITÉ comptée et la
    // DATE du comptage — plus le nombre de lignes bipées.
    const lignesDe = (z) =>
      z.neutralisee
        ? "neutralisée"
        : z.nbLignes
          ? `compté : ${fmtQte(z.totalQte || 0)}${
              z.dernierBipage
                ? ` le ${new Date(z.dernierBipage).toLocaleDateString("fr-FR")}`
                : ""
            }`
          : "aucun bipage enregistré";
    return (
      <g
        className={classes}
        key={code}
        onClick={zones.length ? () => onZoneClick(zClic) : undefined}
      >
        <title>
          {zones.length
            ? [
                zones.length === 1 ? zones[0].zoneCode : code,
                zones[0].zoneLibelle,
                neutralisee && zones.length > 1 ? "zone neutralisée" : "",
                zones.length === 1
                  ? lignesDe(zones[0])
                  : zones
                      .map((z) => `${z.zoneCode} : ${lignesDe(z)}`)
                      .join(" · "),
                trouve ? `Article compté ici : ${fmtQte(totalQte)}` : "",
              ]
                .filter(Boolean)
                .join(" · ")
            : `${code} — rayon du plan, aucune zone dans cet inventaire`}
        </title>
        <rect x={x} y={y} width={w} height={h} rx="2.5" fill={couleur} />
        {neutralisee && (
          <rect
            x={x}
            y={y}
            width={w}
            height={h}
            rx="2.5"
            fill="url(#li-hachures)"
          />
        )}
        <text
          x={cx}
          y={cy}
          textAnchor="middle"
          dominantBaseline="central"
          transform={vertical ? `rotate(-90 ${cx} ${cy})` : undefined}
          className={sombre ? "txt-sombre" : "txt-clair"}
        >
          {texte}
        </text>
        {trouve && (
          <g className="li-svgz-pin">
            <path
              d={`M ${cx} ${y - 4} c -7 -9 -7 -17 0 -17 c 7 0 7 8 0 17 z`}
            />
            <circle cx={cx} cy={y - 14.5} r="2.6" />
            <text x={cx + 10} y={y - 11} className="li-svgz-qte">
              {fmtQte(totalQte)}
            </text>
          </g>
        )}
      </g>
    );
  };

  // Vitrines d'une salle : petits carrés collés au rayon parent, côté G
  // (gauche/haut) ou D (droite/bas), empilés dans l'ordre V1, V2…
  const renderVitrinesSalle = (salle) => {
    const liste = (vitrinesParSalle.get(salle.titre) || []).sort((a, b) =>
      a.z.zoneCode.localeCompare(b.z.zoneCode, "fr", { numeric: true }),
    );
    const compteurs = new Map(); // "cleParent|cote" -> rang d'empilement
    return liste.map(({ z, info, cleParent }) => {
      const [px, py, pw, ph] = salle.zones[cleParent];
      const vertical = ph > pw * 1.5;
      const cote = info.cote || "D";
      const clePile = `${cleParent}|${cote}`;
      const rang = compteurs.get(clePile) || 0;
      compteurs.set(clePile, rang + 1);
      let x;
      let y;
      if (vertical) {
        // Rayon vertical : G = à gauche du rayon, D = à droite ; les
        // vitrines s'empilent du haut vers le bas.
        x = cote === "G" ? px - VIT - VIT_GAP : px + pw + VIT_GAP;
        y = py + rang * (VIT + VIT_GAP);
      } else {
        // Rayon horizontal : G = au-dessus, D = en dessous ; les vitrines
        // se suivent de gauche à droite.
        x = px + rang * (VIT + VIT_GAP);
        y = cote === "G" ? py - VIT - VIT_GAP : py + ph + VIT_GAP;
      }
      return renderRayon({
        code: z.zoneCode,
        label: info.etiquette,
        x,
        y,
        w: VIT,
        h: VIT,
        couleur: couleurVitrine,
        sombre: false,
        zs: [z],
      });
    });
  };

  return (
    <div className="li-svg-salles">
      {salles.map((salle) => (
        <div
          className="li-svg-salle"
          key={salle.titre}
          style={{ flexBasis: `${Math.min(100, (salle.w / 1000) * 100)}%` }}
        >
          <div className="li-svg-titre">{salle.titre}</div>
          <svg
            className="li-svg"
            viewBox={`0 0 ${salle.w} ${salle.h}`}
            role="img"
            aria-label={`Plan ${salle.titre}`}
          >
            <defs>
              {/* Hachures des zones neutralisées. */}
              <pattern
                id="li-hachures"
                width="7"
                height="7"
                patternUnits="userSpaceOnUse"
                patternTransform="rotate(45)"
              >
                <rect width="7" height="7" fill="transparent" />
                <line x1="0" y1="0" x2="0" y2="7" stroke="#8a8aa0" strokeWidth="2.4" />
              </pattern>
            </defs>

            {/* Murs de la salle. */}
            <rect
              x="4"
              y="4"
              width={salle.w - 8}
              height={salle.h - 8}
              rx="6"
              className="li-svg-murs"
            />

            {/* Décors (accueil, caisses, entrée…). */}
            {(salle.decors || []).map((d, i) => {
              if (d.type === "box") {
                return (
                  <g className="li-svg-decor" key={i}>
                    <rect x={d.x} y={d.y} width={d.w} height={d.h} rx="3" />
                    <text
                      x={d.x + d.w / 2}
                      y={d.y + d.h / 2 + 3}
                      textAnchor="middle"
                    >
                      {d.text}
                    </text>
                  </g>
                );
              }
              if (d.type === "porte") {
                return (
                  <g className="li-svg-porte" key={i}>
                    <line x1={d.x} y1={d.y} x2={d.x + d.w} y2={d.y} />
                    <text x={d.x + d.w / 2} y={d.y - 6} textAnchor="middle">
                      {d.text}
                    </text>
                    <path
                      d={`M ${d.x + d.w / 2 - 6} ${d.y + 12} l 6 -8 l 6 8 z`}
                    />
                  </g>
                );
              }
              // label
              return (
                <text
                  className="li-svg-label"
                  key={i}
                  x={d.x}
                  y={d.y}
                  transform={d.vertical ? `rotate(-90 ${d.x} ${d.y})` : undefined}
                >
                  {d.text}
                </text>
              );
            })}

            {/* Bande de REPLI : les vitrines dont le rayon parent n'est
                repéré dans aucune salle. */}
            {(salle.bandes || []).map((b) => {
              const zs = vitrinesRestantes.sort((a, c) =>
                a.z.zoneCode.localeCompare(c.z.zoneCode, "fr", {
                  numeric: true,
                }),
              );
              const gap = 4;
              const wZone = zs.length
                ? Math.min(90, (b.w - 8 - gap * (zs.length - 1)) / zs.length)
                : 0;
              return (
                <g key={`bande-${b.titre}`}>
                  <rect
                    className="li-svg-bande"
                    x={b.x}
                    y={b.y}
                    width={b.w}
                    height={b.h}
                    rx="4"
                  />
                  <text
                    className="li-svg-bande-titre"
                    x={b.x + 2}
                    y={b.y - 4}
                  >
                    {b.titre}
                  </text>
                  {zs.map(({ z }, i) =>
                    renderRayon({
                      code: z.zoneCode,
                      x: b.x + 4 + i * (wZone + gap),
                      y: b.y + 4,
                      w: wZone,
                      h: b.h - 8,
                      couleur: couleurVitrine,
                      sombre: false,
                      zs: [z],
                    }),
                  )}
                </g>
              );
            })}

            {/* Rayons à position figée — chaque rect ramasse TOUTES les
                faces de son code de base (F_2 ⇐ F_2, F_2d, F_2g…). */}
            {Object.entries(salle.zones).map(([code, [x, y, w, h]]) =>
              renderRayon({
                code,
                x,
                y,
                w,
                h,
                couleur:
                  salle.couleur || couleurs[String(code)[0]] || "#8a8aa0",
                sombre: texteSombre(code, salle),
                zs: zonesParRayon.get(code) || [],
              }),
            )}

            {/* Vitrines collées à leur rayon parent. */}
            {renderVitrinesSalle(salle)}
          </svg>
        </div>
      ))}

      {/* Légende des couleurs d'allées (celle du plan papier) — seulement
          quand l'emplacement en a une (le dock est monochrome par salle). */}
      {Object.keys(couleurs || {}).length > 0 && (
        <div className="li-svg-legende">
          {Object.entries(couleurs).map(([lettre, c]) => (
            <span className="li-svg-lg" key={lettre}>
              <i style={{ background: c }} />{" "}
              {lettre === "V" ? "Vitrines" : `Zone ${lettre}`}
            </span>
          ))}
        </div>
      )}
    </div>
  );
};

export default PlanMagasinSvg;
