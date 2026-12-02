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
// Les ÉTATS et le CLIC sont strictement les mêmes que les chips historiques :
// ce composant ne décide rien, il reçoit tout de l'écran.

import React from "react";

// Libellé tronqué pour tenir dans le rayon (le titre complet reste en tooltip).
const tronquer = (s, max) =>
  !s ? "" : s.length <= max ? s : `${s.slice(0, Math.max(1, max - 1))}…`;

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
  const couleurDe = (code) => couleurs[String(code)[0]] || "#8a8aa0";
  const texteSombre = (code) => textesSombres?.has?.(String(code)[0]);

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

            {/* Rayons. */}
            {Object.entries(salle.zones).map(([code, [x, y, w, h]]) => {
              const z = zonesData.get(code);
              const hit = z ? hitDe(z) : undefined;
              const vide = z && !z.neutralisee && !z.nbLignes;
              const vertical = h > w * 1.5;
              const couleur = couleurDe(code);
              const classes = [
                "li-svgz",
                !z ? "ghost" : "",
                z && hit ? "trouve" : "",
                vide ? "vide" : "",
                z?.neutralisee ? "neutre" : "",
                z && estomperNonTrouves && !hit ? "estompe" : "",
              ]
                .filter(Boolean)
                .join(" ");
              const cx = x + w / 2;
              const cy = y + h / 2;
              // Place pour le libellé à côté du code quand le rayon est long.
              const place = (vertical ? h : w) / 6.5;
              const texte = z
                ? tronquer(
                    `${code}${
                      z.zoneLibelle && place > code.length + 4
                        ? ` · ${z.zoneLibelle}`
                        : ""
                    }`,
                    Math.floor(place),
                  )
                : code;
              return (
                <g
                  className={classes}
                  key={code}
                  onClick={z ? () => onZoneClick(z) : undefined}
                >
                  <title>
                    {z
                      ? [
                          z.zoneCode,
                          z.zoneLibelle,
                          z.neutralisee
                            ? "zone neutralisée"
                            : `${z.nbLignes} ligne${
                                z.nbLignes > 1 ? "s" : ""
                              } bipée${z.nbLignes > 1 ? "s" : ""}`,
                          hit
                            ? `Article compté ici : ${fmtQte(hit.totalQte)}`
                            : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : `${code} — rayon du plan, aucune zone dans cet inventaire`}
                  </title>
                  <rect
                    x={x}
                    y={y}
                    width={w}
                    height={h}
                    rx="2.5"
                    fill={couleur}
                  />
                  {z?.neutralisee && (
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
                    className={texteSombre(code) ? "txt-sombre" : "txt-clair"}
                  >
                    {texte}
                  </text>
                  {hit && (
                    <g className="li-svgz-pin">
                      {/* Épingle + quantité au-dessus du rayon. */}
                      <path
                        d={`M ${cx} ${y - 4} c -7 -9 -7 -17 0 -17 c 7 0 7 8 0 17 z`}
                      />
                      <circle cx={cx} cy={y - 14.5} r="2.6" />
                      <text x={cx + 10} y={y - 11} className="li-svgz-qte">
                        {fmtQte(hit.totalQte)}
                      </text>
                    </g>
                  )}
                </g>
              );
            })}
          </svg>
        </div>
      ))}

      {/* Légende des couleurs d'allées — celle du plan papier. */}
      <div className="li-svg-legende">
        {Object.entries(couleurs).map(([lettre, c]) => (
          <span className="li-svg-lg" key={lettre}>
            <i style={{ background: c }} /> Zone {lettre}
          </span>
        ))}
      </div>
    </div>
  );
};

export default PlanMagasinSvg;
