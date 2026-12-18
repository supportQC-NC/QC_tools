// src/screens/admin/TicketsInfodisStats.jsx
//
// Onglet STATISTIQUES du module Tickets Infodis : délais moyens (création →
// planification → clôture), répartition par catégorie et par société, et les
// 12 derniers mois (tickets créés / heures clôturées). Ce sont les chiffres
// qui permettent de discuter avec le prestataire, relevé en main.
//
// Barres en CSS pur (pas de lib de graphiques : volumes modestes, rendu net
// dans le thème sombre). Les données viennent de GET /stats, calculées côté
// serveur sur tous les tickets non annulés.

import React from "react";
import { useGetTicketsInfodisStatsQuery } from "../../slices/ticketsInfodisApiSlice";
import { fmtTemps } from "./AdminTicketsInfodisScreen";

const fmtDelai = (heures) => {
  if (heures === null || heures === undefined) return "—";
  if (heures < 1) return `${Math.round(heures * 60)} min`;
  if (heures < 48) return `${heures.toFixed(1).replace(".", ",")} h`;
  return `${(heures / 24).toFixed(1).replace(".", ",")} j`;
};

// Barres horizontales : libellé, valeur, barre proportionnelle au max.
const Barres = ({ titre, lignes, valeur, rendu }) => {
  const max = Math.max(1, ...lignes.map(valeur));
  return (
    <div className="tki-stats-bloc">
      <h4>{titre}</h4>
      {lignes.length === 0 && <p className="tki-vide">Aucune donnée.</p>}
      {lignes.map((l) => (
        <div key={l.libelle} className="tki-stats-ligne">
          <span className="tki-stats-libelle" title={l.libelle}>
            {l.libelle}
          </span>
          <span className="tki-stats-barre-fond">
            <span
              className="tki-stats-barre"
              style={{ width: `${(valeur(l) / max) * 100}%` }}
            />
          </span>
          <span className="tki-stats-valeur">{rendu(l)}</span>
        </div>
      ))}
    </div>
  );
};

const TicketsInfodisStats = () => {
  const { data, isLoading } = useGetTicketsInfodisStatsQuery();
  if (isLoading || !data) return <p>Chargement…</p>;

  const {
    totaux,
    delaisHeures,
    parCategorie,
    parSociete,
    parIntervenant = [],
    parMois,
  } = data;
  const maxMois = Math.max(1, ...parMois.map((m) => m.nb));

  return (
    <div className="tki-stats">
      {/* Délais moyens : la qualité de service du prestataire. */}
      <div className="tki-kpis">
        <div className="tki-kpi">
          <span className="tki-kpi-valeur">{totaux.tickets}</span>
          <span className="tki-kpi-libelle">tickets (hors annulés)</span>
        </div>
        <div className="tki-kpi">
          <span className="tki-kpi-valeur">{fmtTemps(totaux.minutes)}</span>
          <span className="tki-kpi-libelle">d'intervention au total</span>
        </div>
        <div className="tki-kpi">
          <span className="tki-kpi-valeur">
            {fmtDelai(delaisHeures.creationPlanification)}
          </span>
          <span className="tki-kpi-libelle">délai moyen de planification</span>
        </div>
        <div className="tki-kpi">
          <span className="tki-kpi-valeur">
            {fmtDelai(delaisHeures.planificationCloture)}
          </span>
          <span className="tki-kpi-libelle">planification → clôture</span>
        </div>
        <div className="tki-kpi">
          <span className="tki-kpi-valeur">
            {fmtDelai(delaisHeures.creationCloture)}
          </span>
          <span className="tki-kpi-libelle">résolution de bout en bout</span>
        </div>
        <div className={`tki-kpi ${totaux.relances ? "tki-kpi-alerte" : ""}`}>
          <span className="tki-kpi-valeur">{totaux.relances}</span>
          <span className="tki-kpi-libelle">relances envoyées</span>
        </div>
        <div className={`tki-kpi ${totaux.reports ? "tki-kpi-alerte" : ""}`}>
          <span className="tki-kpi-valeur">
            {totaux.reports}
            {totaux.ticketsPlanifiesUneFois > 0 && totaux.ticketsReportes > 0 && (
              <small style={{ fontSize: "0.6em", fontWeight: 400 }}>
                {" "}
                ·{" "}
                {Math.round(
                  (totaux.ticketsReportes / totaux.ticketsPlanifiesUneFois) * 100,
                )}
                % des planifiés
              </small>
            )}
          </span>
          <span className="tki-kpi-libelle">dates reportées par Infodis</span>
        </div>
      </div>

      {/* 12 derniers mois : colonnes = tickets créés, infobulle = heures. */}
      <div className="tki-stats-bloc">
        <h4>Activité des 12 derniers mois</h4>
        <div className="tki-stats-mois">
          {parMois.map((m) => (
            <div
              key={m.mois}
              className="tki-stats-colonne"
              title={`${m.nb} ticket(s) créés · ${fmtTemps(m.minutes)} clôturées`}
            >
              <span className="tki-stats-colonne-nb">{m.nb || ""}</span>
              <span
                className="tki-stats-colonne-barre"
                style={{ height: `${(m.nb / maxMois) * 100}%` }}
              />
              <span className="tki-stats-colonne-mois">{m.mois}</span>
            </div>
          ))}
        </div>
      </div>

      <div className="tki-stats-grille">
        <Barres
          titre="Par catégorie de panne"
          lignes={parCategorie}
          valeur={(l) => l.nb}
          rendu={(l) => `${l.nb} · ${fmtTemps(l.minutes)}`}
        />
        <Barres
          titre="Par société"
          lignes={parSociete}
          valeur={(l) => l.nb}
          rendu={(l) => `${l.nb} · ${fmtTemps(l.minutes)}`}
        />
        <Barres
          titre="Par intervenant Infodis (tickets clôturés)"
          lignes={parIntervenant}
          valeur={(l) => l.nb}
          rendu={(l) => `${l.nb} · ${fmtTemps(l.minutes)}`}
        />
      </div>
    </div>
  );
};

export default TicketsInfodisStats;
