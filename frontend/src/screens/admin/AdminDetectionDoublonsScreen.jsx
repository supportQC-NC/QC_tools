// src/screens/admin/AdminDetectionDoublonsScreen.jsx
//
// DÉTECTION DOUBLONS (demande client du 01/12/2026) : zones de l'inventaire
// actif où un même article revient PLUSIEURS FOIS AVEC LA MÊME QUANTITÉ
// bipée — la signature typique d'une zone re-bipée en entier par un agent qui
// n'a pas vu qu'elle était déjà comptée. Un vrai complément (autre quantité)
// ne ressort pas.
//
// CONSULTATION SEULE (décision client) : la correction se fait depuis le
// Suivi bipage (mise à 0 / suppression du bipage fautif) ou le Détail des
// bipages. Les lignes à quantité nulle (bipages mis à 0) sont ignorées par le
// serveur.
//
// Coque visuelle partagée avec « Écarts de stock par zone » (invd-* + zr-*).
import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  HiDuplicate,
  HiRefresh,
  HiSearch,
  HiArrowRight,
  HiChevronDown,
  HiChevronRight,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetDoublonsBipageQuery } from "../../slices/bipageApiSlice";
import "./AdminInventaireDashboardScreen.css";
import "./AdminZonesRetoucheesScreen.css";
import "./AdminDetectionDoublonsScreen.css";

const fmtInt = (v) =>
  Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString("fr-FR") : "—";

// Quantités à 3 décimales max (articles vendus au mètre).
const fmtQte = (v) =>
  Number.isFinite(Number(v))
    ? Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 3 })
    : "—";

const AdminDetectionDoublonsScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data, isLoading, isFetching, refetch } = useGetDoublonsBipageQuery(
    entrepriseId,
    { skip: !entrepriseId },
  );

  const [recherche, setRecherche] = useState("");
  const [emplacement, setEmplacement] = useState("");
  // Zones repliées (toutes dépliées par défaut : on vient ici pour VOIR).
  const [replies, setReplies] = useState(() => new Set());

  const toutes = useMemo(() => data?.zones || [], [data]);

  const emplacements = useMemo(
    () => [...new Set(toutes.map((z) => z.zoneType).filter(Boolean))].sort(),
    [toutes],
  );

  const zones = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    return toutes
      .filter((z) => !emplacement || z.zoneType === emplacement)
      .filter((z) => {
        if (!q) return true;
        return (
          [z.zoneCode, z.zoneLibelle]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(q)) ||
          z.groupes.some(
            (g) =>
              String(g.nart || "").toLowerCase().includes(q) ||
              String(g.designation || "").toLowerCase().includes(q),
          )
        );
      });
  }, [toutes, emplacement, recherche]);

  const basculer = (cle) =>
    setReplies((prev) => {
      const n = new Set(prev);
      if (n.has(cle)) n.delete(cle);
      else n.add(cle);
      return n;
    });

  if (!entrepriseId) {
    return (
      <div className="invd-screen">
        <div className="invd-vide">
          <HiDuplicate />
          <p>Sélectionnez une société dans l'en-tête.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="invd-screen">
      <div className="invd-head">
        <h1>
          <HiDuplicate /> Détection doublons
        </h1>
        <button
          className="invd-icon-btn"
          onClick={refetch}
          title="Rafraîchir"
          aria-label="Rafraîchir"
        >
          <HiRefresh className={isFetching ? "invd-spin" : ""} />
        </button>
      </div>

      <p className="invd-sous">
        {data?.session?.nom ? `${data.session.nom} · ` : ""}
        Zones où un même article revient <b>plusieurs fois avec la même
        quantité</b> — souvent une zone re-bipée en entier par erreur.
      </p>

      <p className="invd-carte-aide zr-aide">
        Un <b>doublon</b> = le même NART répété avec la même quantité bipée
        dans la même zone. Un vrai complément de comptage (quantité différente)
        ne ressort pas ici, et les bipages <b>mis à 0</b> sont ignorés. Écran
        de consultation : pour corriger, passez par le{" "}
        <Link to="/admin/suivi-bipage">Suivi bipage</Link> (mettre à 0 ou
        supprimer le bipage fautif) ou le{" "}
        <Link to="/admin/bipages">Détail des bipages</Link>.
      </p>

      <div className="zr-barre">
        <div className="zr-search">
          <HiSearch />
          <input
            type="text"
            value={recherche}
            onChange={(e) => setRecherche(e.target.value)}
            placeholder="Zone, NART ou désignation…"
          />
        </div>

        <label className="zr-champ">
          <span>Emplacement</span>
          <select
            value={emplacement}
            onChange={(e) => setEmplacement(e.target.value)}
          >
            <option value="">Tous</option>
            {emplacements.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>

        <span className="zr-compte">
          {fmtInt(zones.length)} zone{zones.length > 1 ? "s" : ""} suspecte
          {zones.length > 1 ? "s" : ""}
          {data?.totaux
            ? ` · ${fmtInt(data.totaux.lignesEnTrop)} ligne${
                data.totaux.lignesEnTrop > 1 ? "s" : ""
              } en trop (${fmtQte(data.totaux.unitesEnTrop)} u)`
            : ""}
        </span>
      </div>

      <div className="zr-table-wrap">
        <table className="invd-table zr-table">
          <thead>
            <tr>
              <th>NART</th>
              <th>Désignation</th>
              <th className="invd-num">Qté bipée</th>
              <th
                className="invd-num"
                title="Nombre de fois où ce couple article + quantité apparaît dans la zone"
              >
                Fois
              </th>
              <th
                className="invd-num"
                title="Unités comptées en trop si une seule occurrence est la bonne : (fois − 1) × quantité"
              >
                En trop
              </th>
              <th title="Numéros de ligne (NL) sur la fiche de contrôle de la zone">
                Lignes
              </th>
              <th>Agents</th>
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={7} className="zr-vide">
                  Analyse des lignes bipées…
                </td>
              </tr>
            ) : data && !data.active ? (
              <tr>
                <td colSpan={7} className="zr-vide">
                  Aucun inventaire actif.
                </td>
              </tr>
            ) : !toutes.length ? (
              <tr>
                <td colSpan={7} className="zr-vide">
                  Aucun doublon détecté : aucun article n'est répété avec la
                  même quantité dans une même zone. 👍
                </td>
              </tr>
            ) : zones.length === 0 ? (
              <tr>
                <td colSpan={7} className="zr-vide">
                  Aucune zone ne correspond à ce filtre.
                </td>
              </tr>
            ) : (
              zones.map((z) => {
                const cle = `${z.zoneCode}|${z.zoneType}`;
                const repliee = replies.has(cle);
                return (
                  <React.Fragment key={cle}>
                    {/* Bandeau de zone, cliquable pour replier/déplier. */}
                    <tr
                      className="dd-zone"
                      onClick={() => basculer(cle)}
                      title={repliee ? "Déplier la zone" : "Replier la zone"}
                    >
                      <td colSpan={7}>
                        <span className="dd-zone-ligne">
                          {repliee ? <HiChevronRight /> : <HiChevronDown />}
                          <span className="invd-zone-code">{z.zoneCode}</span>
                          {z.zoneType && (
                            <span className="dd-zone-type">{z.zoneType}</span>
                          )}
                          {z.zoneLibelle && (
                            <span className="dd-zone-lib">{z.zoneLibelle}</span>
                          )}
                          <span className="dd-zone-stats">
                            {fmtInt(z.nbDoublons)} doublon
                            {z.nbDoublons > 1 ? "s" : ""} ·{" "}
                            {fmtInt(z.lignesEnTrop)} ligne
                            {z.lignesEnTrop > 1 ? "s" : ""} en trop ·{" "}
                            {fmtQte(z.unitesEnTrop)} u
                          </span>
                        </span>
                      </td>
                    </tr>
                    {!repliee &&
                      z.groupes.map((g) => (
                        <tr key={`${cle}|${g.code}|${g.qte}`}>
                          <td className="dd-nart">{g.nart || g.code}</td>
                          <td className="dd-design" title={g.designation}>
                            {g.designation || "—"}
                          </td>
                          <td className="invd-num">{fmtQte(g.qte)}</td>
                          <td className="invd-num dd-fois">
                            × {fmtInt(g.occurrences)}
                          </td>
                          <td className="invd-num invd-ec-plus">
                            +{fmtQte((g.occurrences - 1) * g.qte)}
                          </td>
                          <td className="dd-ordres">
                            {g.ordres.length
                              ? g.ordres.map((o) => `NL ${o}`).join(" · ")
                              : "—"}
                          </td>
                          <td className="dd-agents">
                            {g.agents.length ? g.agents.join(", ") : "—"}
                          </td>
                        </tr>
                      ))}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="invd-liens dd-liens">
        <Link className="invd-lien" to="/admin/suivi-bipage">
          Corriger depuis le Suivi bipage <HiArrowRight />
        </Link>
        <Link className="invd-lien" to="/admin/bipages">
          Voir le détail des bipages <HiArrowRight />
        </Link>
      </div>
    </div>
  );
};

export default AdminDetectionDoublonsScreen;
