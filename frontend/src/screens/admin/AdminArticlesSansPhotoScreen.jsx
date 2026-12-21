// src/screens/admin/AdminArticlesSansPhotoScreen.jsx
//
// ARTICLES SANS PHOTO (module `articles_sans_photo_admin`, 09/12/2026).
// Pour la société sélectionnée : tous les articles dont la fiche n'a pas de
// photo (champ DBF `article.FOTO` ≠ "F" — F = photo présente, même convention
// que la recherche articles), les NART commençant par « 00 » étant EXCLUS
// (demande client). Sert à piloter les campagnes de prise de vue :
// la liste s'exporte en Excel (NART, GENCOD, DESIGN, STOCK, REFER,
// FOURNISSEUR) pour être distribuée.
//
// Liste PAGINÉE côté serveur (chez QC des dizaines de milliers d'articles
// peuvent être sans photo) ; la recherche (NART / gencod / désignation /
// référence) et l'export suivent le même filtre — on exporte ce qu'on voit.
import React, { useEffect, useState } from "react";
import {
  HiCamera,
  HiRefresh,
  HiSearch,
  HiDownload,
  HiChevronLeft,
  HiChevronRight,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import {
  selectGlobalDossier,
  selectGlobalEntrepriseId,
} from "../../slices/entrepriseGlobalSlice";
import {
  useGetArticlesSansPhotoQuery,
  getArticlesSansPhotoExportUrl,
} from "../../slices/articlesSansPhotoApiSlice";
import { BASE_URL } from "../../constants";
import "./AdminArticlesSansPhotoScreen.css";

const fmtInt = (v) =>
  Number.isFinite(Number(v)) ? Number(v).toLocaleString("fr-FR") : "—";

const fmtStock = (v) =>
  Number.isFinite(Number(v))
    ? Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 3 })
    : "—";

const AdminArticlesSansPhotoScreen = () => {
  const dossier = useSelector(selectGlobalDossier) || "";
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";

  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [exporting, setExporting] = useState(false);
  const [msg, setMsg] = useState("");

  // Recherche débouncée (400 ms) : chaque frappe relancerait un parcours du
  // cache articles complet côté serveur.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  // Changement de société : repartir de la première page, recherche vidée.
  useEffect(() => {
    setSearchInput("");
    setSearch("");
    setPage(1);
    setMsg("");
  }, [entrepriseId]);

  const { data, isLoading, isFetching, isError, error, refetch } =
    useGetArticlesSansPhotoQuery({ dossier, search, page }, { skip: !dossier });

  const lignes = data?.lignes || [];
  const couverture =
    data && data.totalArticles > 0
      ? Math.round(
          ((data.totalArticles - data.totalSansPhoto) / data.totalArticles) *
            100,
        )
      : null;

  const exporterExcel = async () => {
    if (!dossier) return;
    setExporting(true);
    setMsg("");
    try {
      const url = `${BASE_URL}${getArticlesSansPhotoExportUrl(dossier, search)}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        let m = `Export échoué (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) m = j.message;
        } catch {
          /* réponse non JSON */
        }
        throw new Error(m);
      }
      const blob = await res.blob();
      let filename = "articles_sans_photo.xlsx";
      const cd = res.headers.get("Content-Disposition");
      if (cd) {
        const m = cd.match(/filename\*?=(?:UTF-8'')?"?([^"\n;]+)"?/i);
        if (m && m[1]) filename = decodeURIComponent(m[1]);
      }
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(href);
    } catch (e) {
      setMsg(e.message || "Export impossible");
    } finally {
      setExporting(false);
    }
  };

  if (!dossier) {
    return (
      <div className="admin-asp">
        <div className="asp-placeholder">
          <HiCamera />
          <p>Sélectionnez une société dans l'en-tête.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-asp">
      <div className="asp-header">
        <h1>
          <HiCamera /> Articles sans photo
        </h1>
        <div className="asp-header-actions">
          <button
            className="btn-icon"
            onClick={refetch}
            disabled={isFetching}
            title="Rafraîchir"
            aria-label="Rafraîchir"
          >
            <HiRefresh className={isFetching ? "asp-spin" : ""} />
          </button>
        </div>
      </div>

      {/* KPI : le volume à traiter, en face du total du catalogue. */}
      {data && (
        <div className="asp-kpis">
          <div className="asp-kpi manque">
            <b>{fmtInt(data.totalSansPhoto)}</b>
            <span>sans photo</span>
          </div>
          <div className="asp-kpi">
            <b>{fmtInt(data.totalArticles)}</b>
            <span>articles (hors NART en 00…)</span>
          </div>
          {couverture !== null && (
            <div className="asp-kpi ok">
              <b>{couverture} %</b>
              <span>du catalogue avec photo</span>
            </div>
          )}
        </div>
      )}

      <div className="asp-barre">
        <div className="asp-search">
          <HiSearch />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="NART, gencod, désignation ou référence…"
          />
        </div>
        <span className="asp-compte">
          {data ? `${fmtInt(data.totalSansPhoto)} article(s)` : ""}
          {search ? " (filtrés)" : ""}
        </span>
        <button
          className="btn-primary"
          onClick={exporterExcel}
          disabled={exporting || !data || data.totalSansPhoto === 0}
          title="Exporter la liste complète (filtre de recherche appliqué) : NART, GENCOD, DESIGN, STOCK, REFER, FOURNISSEUR"
        >
          <HiDownload /> {exporting ? "Export…" : "Export Excel"}
        </button>
      </div>

      {msg && <p className="asp-msg">{msg}</p>}

      <div className="asp-table-wrap">
        <table className="asp-table">
          <thead>
            <tr>
              <th>NART</th>
              <th>GENCOD</th>
              <th>Désignation</th>
              <th className="asp-num">Stock</th>
              <th>Référence</th>
              <th>Fournisseur</th>
            </tr>
          </thead>
          <tbody>
            {isLoading || (isFetching && !data) ? (
              <tr>
                <td colSpan={6} className="asp-vide">
                  Chargement… (le premier passage charge le cache articles)
                </td>
              </tr>
            ) : isError ? (
              // ⚠️ Sans cette branche, un échec de l'API (cache articles
              // encore froid sur le VPS, partage injoignable, 504…) affichait
              // « Tous les articles ont une photo » — constaté sur DQ le
              // 22/12/2026. On montre l'erreur et on propose de réessayer.
              <tr>
                <td colSpan={6} className="asp-vide asp-erreur">
                  Impossible de charger la liste
                  {error?.status ? ` (erreur ${error.status})` : ""} :{" "}
                  {error?.data?.message ||
                    "le serveur n'a pas répondu — le premier chargement du cache articles peut être long."}
                  <br />
                  <button
                    className="btn-primary"
                    onClick={refetch}
                    disabled={isFetching}
                  >
                    Réessayer
                  </button>
                </td>
              </tr>
            ) : !data ? null : lignes.length === 0 ? (
              <tr>
                <td colSpan={6} className="asp-vide">
                  {search
                    ? "Aucun article sans photo ne correspond à cette recherche."
                    : "Tous les articles de la société ont une photo. 🎉"}
                </td>
              </tr>
            ) : (
              lignes.map((l) => (
                <tr key={l.nart}>
                  <td className="asp-code">{l.nart}</td>
                  <td className="asp-code">{l.gencod || "—"}</td>
                  <td className="asp-design">{l.design}</td>
                  <td className="asp-num">{fmtStock(l.stock)}</td>
                  <td>{l.refer || "—"}</td>
                  <td>
                    {l.fourn ? (
                      <>
                        <span className="asp-fourn-code">{l.fourn}</span>
                        {l.fournNom ? ` ${l.fournNom}` : ""}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {data && data.pages > 1 && (
        <div className="asp-pagination">
          <button
            className="btn-icon"
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            disabled={page <= 1 || isFetching}
            aria-label="Page précédente"
          >
            <HiChevronLeft />
          </button>
          <span>
            Page {data.page} / {data.pages}
          </span>
          <button
            className="btn-icon"
            onClick={() => setPage((p) => Math.min(data.pages, p + 1))}
            disabled={page >= data.pages || isFetching}
            aria-label="Page suivante"
          >
            <HiChevronRight />
          </button>
        </div>
      )}
    </div>
  );
};

export default AdminArticlesSansPhotoScreen;
