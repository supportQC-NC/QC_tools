// src/screens/admin/AdminZonesSansBipageScreen.jsx
//
// ZONES SANS AUCUN BIPAGE (12/12/2026) : les zones ACTIVES de l'inventaire en
// cours (présentes au snapshot, NON neutralisées) qui n'ont AUCUNE ligne de
// bipage — jamais comptées, ni au collecteur, ni par import, ni à la main.
// C'est la liste de « ce qu'il reste à faire » : on la lit, on la filtre par
// emplacement, on l'exporte pour aller sur le terrain.
//
// Une zone dont un bipage est OUVERT mais pas encore déposé remonte ici (pas
// encore de LigneBipage) mais avec le repère « bipage en cours », pour ne pas
// la confondre avec une zone vraiment vierge.
import React, { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  HiOutlineClipboardList,
  HiRefresh,
  HiSearch,
  HiArrowLeft,
  HiDownload,
  HiClock,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetZonesSansBipageQuery } from "../../slices/inventaireCollecteApiSlice";
import RetourHaut from "../../components/ui/RetourHaut/RetourHaut";
import AideBulle from "../../components/ui/AideBulle/AideBulle";
import "./InventaireZonesCommun.css";
import "./AdminZonesSansBipageScreen.css";

const fmtInt = (v) =>
  Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString("fr-FR") : "—";

const AdminZonesSansBipageScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data, isLoading, isFetching, refetch } = useGetZonesSansBipageQuery(
    { entrepriseId },
    { skip: !entrepriseId, refetchOnMountOrArgChange: true },
  );

  const [emplacement, setEmplacement] = useState("");
  const [recherche, setRecherche] = useState("");
  // Les zones « en cours de bipage » (collecte ouverte, pas encore déposée) ne
  // sont pas vraiment vierges : on peut les masquer pour ne voir que le reste.
  const [masquerEnCours, setMasquerEnCours] = useState(false);

  const types = useMemo(() => data?.types || [], [data]);

  const zones = useMemo(() => {
    const q = recherche.trim().toLowerCase();
    return (data?.zones || [])
      .filter((z) => !emplacement || z.type === emplacement)
      .filter((z) => (masquerEnCours ? !z.bipageEnCours : true))
      .filter((z) => {
        if (!q) return true;
        return (
          (z.code || "").toLowerCase().includes(q) ||
          (z.libelle || "").toLowerCase().includes(q)
        );
      });
  }, [data, emplacement, recherche, masquerEnCours]);

  const exporterCsv = () => {
    const entetes = [
      "Code",
      "Emplacement",
      "Libellé",
      "Papillonnage",
      "Bipage (phase)",
      "Contrôle",
      "Bipage en cours",
    ];
    const lignes = zones.map((z) =>
      [
        z.code,
        z.type || "",
        z.libelle || "",
        z.papillonnage ? "oui" : "non",
        z.bipage ? "oui" : "non",
        z.controle ? "oui" : "non",
        z.bipageEnCours ? "oui" : "non",
      ]
        .map((c) => `"${String(c).replace(/"/g, '""')}"`)
        .join(";"),
    );
    const csv = "﻿" + [entetes.join(";"), ...lignes].join("\r\n");
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8;" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = "zones_sans_bipage.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!entrepriseId) {
    return (
      <div className="zsb-screen inv-screen">
        <div className="inv-vide">
          <HiOutlineClipboardList />
          <p>Sélectionnez une société dans l'en-tête.</p>
        </div>
      </div>
    );
  }

  const total = data?.total || 0;
  const totalSansBipage = data?.totalSansBipage || 0;
  const part = total ? Math.round((100 * totalSansBipage) / total) : 0;

  return (
    <div className="zsb-screen inv-screen">
      <div className="inv-head">
        <h1>
          <HiOutlineClipboardList /> Zones sans bipage
        </h1>
        <div className="inv-head-actions">
          <button
            className="btn-secondary"
            onClick={exporterCsv}
            disabled={!zones.length}
            title="Exporter la liste filtrée en CSV"
          >
            <HiDownload /> Export CSV
          </button>
          <button
            className="btn-icon"
            onClick={refetch}
            title="Rafraîchir"
            aria-label="Rafraîchir"
          >
            <HiRefresh className={isFetching ? "inv-spin" : ""} />
          </button>
        </div>
      </div>

      <p className="zsb-sous">
        <Link className="inv-lien" to="/admin/inventaire-dashboard">
          <HiArrowLeft /> Tableau de bord
        </Link>
        {data?.session?.nom ? ` · ${data.session.nom}` : ""}
      </p>

      {isLoading ? (
        <div className="inv-chargement">Chargement…</div>
      ) : !data?.active ? (
        <div className="inv-vide">
          <HiOutlineClipboardList />
          <p>Aucun inventaire actif.</p>
        </div>
      ) : (
        <>
          <p className="zsb-resume">
            <b>{fmtInt(totalSansBipage)}</b> zone(s) sans aucun bipage sur{" "}
            {fmtInt(total)} zone(s) active(s) (<b>{part}%</b>).
            <AideBulle titre="Qu'est-ce qu'une zone sans bipage ?">
              <p>
                Une zone <b>active</b> (présente dans l'inventaire, non
                neutralisée) qui n'a <b>aucune ligne de bipage</b> : jamais
                comptée, ni au collecteur, ni par import de proforma/Excel, ni à
                la main. C'est ce qu'il reste à faire.
              </p>
              <p>
                Le repère <b>bipage en cours</b> signale une zone dont un
                comptage est ouvert sur un collecteur mais pas encore déposé —
                elle n'a donc pas encore de ligne, mais elle n'est pas vierge.
              </p>
            </AideBulle>
          </p>

          <div className="zsb-filtres">
            {types.length > 1 && (
              <select
                className="filter-select"
                value={emplacement}
                onChange={(e) => setEmplacement(e.target.value)}
                title="Filtrer par emplacement"
              >
                <option value="">Tous les emplacements</option>
                {types.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            )}
            <div className="zsb-search">
              <HiSearch />
              <input
                type="text"
                placeholder="Rechercher un code ou un libellé…"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
              />
            </div>
            <label className="zsb-case" title="Ne garder que les zones vraiment vierges">
              <input
                type="checkbox"
                checked={masquerEnCours}
                onChange={(e) => setMasquerEnCours(e.target.checked)}
              />
              Masquer les bipages en cours
            </label>
            <span className="zsb-count">
              {fmtInt(zones.length)} affichée(s)
              {isFetching ? " …" : ""}
            </span>
          </div>

          {zones.length === 0 ? (
            <div className="inv-vide">
              <HiOutlineClipboardList />
              <p>
                {totalSansBipage === 0
                  ? "Toutes les zones actives ont au moins un bipage. 🎉"
                  : "Aucune zone ne correspond aux filtres."}
              </p>
            </div>
          ) : (
            <div className="zsb-table-wrap">
              <table className="zsb-table">
                <thead>
                  <tr>
                    <th>Code</th>
                    <th>Emplacement</th>
                    <th>Libellé</th>
                    <th>Phases (coupons)</th>
                    <th>État</th>
                  </tr>
                </thead>
                <tbody>
                  {zones.map((z) => (
                    <tr key={`${z.code}|${z.type}`}>
                      <td className="zsb-code">{z.code}</td>
                      <td>{z.type || "—"}</td>
                      <td className="zsb-lib">{z.libelle || "—"}</td>
                      <td className="zsb-phases">
                        <span className={z.papillonnage ? "zsb-ph on" : "zsb-ph"}>
                          Papillonnage
                        </span>
                        <span className={z.bipage ? "zsb-ph on" : "zsb-ph"}>
                          Bipage
                        </span>
                        <span className={z.controle ? "zsb-ph on" : "zsb-ph"}>
                          Contrôle
                        </span>
                      </td>
                      <td>
                        {z.bipageEnCours ? (
                          <span className="zsb-etat encours">
                            <HiClock /> Bipage en cours
                          </span>
                        ) : (
                          <span className="zsb-etat todo">À faire</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <RetourHaut />
    </div>
  );
};

export default AdminZonesSansBipageScreen;
