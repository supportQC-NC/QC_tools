// src/screens/admin/AdminDetectionDoublonsScreen.jsx
//
// DÉTECTION DOUBLONS (01/12/2026, refonte du 08/12/2026) — trois lectures
// complémentaires du comptage de l'inventaire actif :
//
//   1. BIPAGES EN DOUBLE (verdicts) : un bipage qui reprend ≥ 70 % des lignes
//      d'un bipage antérieur de la MÊME zone, dans le MÊME ordre (LCS côté
//      serveur) — la signature d'une zone re-bipée en entier par un agent qui
//      n'a pas vu qu'elle était déjà comptée. ACTION DIRECTE : mise à 0
//      (réversible) du bipage en double, comme sur le Suivi bipage ; la
//      suppression définitive reste sur l'écran Danger.
//   2. SÉQUENCES RÉPÉTÉES : blocs d'au moins 3 lignes consécutives identiques
//      (article + quantité, même ordre) répétés dans le comptage — le re-scan
//      partiel d'une étagère au milieu d'un bipage.
//   3. DOUBLONS ISOLÉS (la vue historique) : même article + même quantité au
//      moins deux fois dans la zone.
//
// Chaque occurrence affiche SES agents : l'agent est tracé LIGNE PAR LIGNE
// (recomposition du cumul), donc « qui a bipé quoi » se lit directement.
// Les bipages mis à 0 restent listés dans les verdicts, marqués « mis à 0 »
// (les quantités comparées sont celles d'origine) ; leurs lignes à 0 sont
// ignorées des séquences et des doublons isolés.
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
  HiMinusCircle,
  HiReply,
  HiDownload,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { BASE_URL } from "../../constants";
import {
  useGetDoublonsBipageQuery,
  getDoublonsPdfUrl,
} from "../../slices/bipageApiSlice";
import { useSetMiseAZeroBipageMutation } from "../../slices/inventaireCollecteApiSlice";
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

const fmtDate = (d) => {
  if (!d) return "—";
  try {
    return new Date(d).toLocaleString("fr-FR", {
      dateStyle: "short",
      timeStyle: "short",
    });
  } catch {
    return "—";
  }
};

const AdminDetectionDoublonsScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data, isLoading, isFetching, refetch } = useGetDoublonsBipageQuery(
    entrepriseId,
    { skip: !entrepriseId },
  );
  const [setMiseAZero, { isLoading: miseAZeroEnCours }] =
    useSetMiseAZeroBipageMutation();

  const [onglet, setOnglet] = useState("verdicts"); // verdicts | sequences | isoles
  const [recherche, setRecherche] = useState("");
  const [emplacement, setEmplacement] = useState("");
  // Zones repliées (vue isolés) et séquences dépliées (détail des lignes).
  const [replies, setReplies] = useState(() => new Set());
  const [seqOuvertes, setSeqOuvertes] = useState(() => new Set());
  const [msg, setMsg] = useState(null); // { tone: "ok"|"err", texte }

  const toutes = useMemo(() => data?.zones || [], [data]);
  const verdicts = useMemo(() => data?.verdicts || [], [data]);
  const sequences = useMemo(() => data?.sequences || [], [data]);

  const emplacements = useMemo(() => {
    const vus = new Set();
    toutes.forEach((z) => z.zoneType && vus.add(z.zoneType));
    verdicts.forEach((v) => v.zoneType && vus.add(v.zoneType));
    sequences.forEach((s) => s.zoneType && vus.add(s.zoneType));
    return [...vus].sort();
  }, [toutes, verdicts, sequences]);

  const q = recherche.trim().toLowerCase();

  const verdictsFiltres = useMemo(
    () =>
      verdicts
        .filter((v) => !emplacement || v.zoneType === emplacement)
        .filter(
          (v) =>
            !q ||
            [v.zoneCode, v.zoneLibelle, v.base?.agent, v.doublon?.agent]
              .filter(Boolean)
              .some((x) => String(x).toLowerCase().includes(q)),
        ),
    [verdicts, emplacement, q],
  );

  const sequencesFiltrees = useMemo(
    () =>
      sequences
        .filter((s) => !emplacement || s.zoneType === emplacement)
        .filter(
          (s) =>
            !q ||
            [s.zoneCode, s.zoneLibelle].some((x) =>
              String(x || "").toLowerCase().includes(q),
            ) ||
            s.lignes.some(
              (l) =>
                String(l.nart || "").toLowerCase().includes(q) ||
                String(l.designation || "").toLowerCase().includes(q),
            ) ||
            s.occurrences.some((o) =>
              o.agents.some((a) => a.toLowerCase().includes(q)),
            ),
        ),
    [sequences, emplacement, q],
  );

  const zones = useMemo(() => {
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
  }, [toutes, emplacement, q]);

  const basculer = (cle) =>
    setReplies((prev) => {
      const n = new Set(prev);
      if (n.has(cle)) n.delete(cle);
      else n.add(cle);
      return n;
    });

  const basculerSeq = (cle) =>
    setSeqOuvertes((prev) => {
      const n = new Set(prev);
      if (n.has(cle)) n.delete(cle);
      else n.add(cle);
      return n;
    });

  // MISE À 0 (réversible) du bipage EN DOUBLE d'un verdict — même action que
  // le Suivi bipage : les lignes restent visibles avec une quantité nulle, la
  // zone est recomposée, la fiche repasse « À imprimer ». La suppression
  // définitive reste sur l'écran Danger (super-admin).
  const basculerMiseAZero = async (v, actif) => {
    setMsg(null);
    try {
      const r = await setMiseAZero({
        entrepriseId,
        id: v.doublon.id,
        actif,
      }).unwrap();
      setMsg({
        tone: "ok",
        texte:
          r?.message ||
          (actif
            ? `Bipage en double de ${v.zoneCode} mis à 0 (réversible).`
            : `Mise à 0 annulée sur ${v.zoneCode}.`),
      });
    } catch (e) {
      setMsg({
        tone: "err",
        texte: e?.data?.message || "Action impossible (droit en écriture requis).",
      });
    }
  };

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

  const t = data?.totaux;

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
        Bipages qui se <b>répètent dans le même ordre</b> — zone re-bipée en
        entier, étagère re-scannée, ou doublons isolés — avec, pour chaque
        occurrence, <b>qui a bipé</b>.
      </p>

      {msg && (
        <p className={`dd-msg dd-msg-${msg.tone}`}>{msg.texte}</p>
      )}

      {/* ── Onglets des trois détections ── */}
      <div className="dd-onglets">
        <button
          type="button"
          className={`dd-onglet ${onglet === "verdicts" ? "actif" : ""}`}
          onClick={() => setOnglet("verdicts")}
          title="Bipages qui répètent un bipage antérieur de la même zone, dans le même ordre"
        >
          Bipages en double ({verdicts.length})
        </button>
        <button
          type="button"
          className={`dd-onglet ${onglet === "sequences" ? "actif" : ""}`}
          onClick={() => setOnglet("sequences")}
          title="Blocs d'au moins 3 lignes consécutives identiques répétés dans le comptage d'une zone"
        >
          Séquences répétées ({sequences.length}
          {data?.sequencesTronquees ? "+" : ""})
        </button>
        <button
          type="button"
          className={`dd-onglet ${onglet === "isoles" ? "actif" : ""}`}
          onClick={() => setOnglet("isoles")}
          title="Même article + même quantité au moins deux fois dans la zone (vue historique)"
        >
          Doublons isolés ({t ? fmtInt(t.nbDoublons) : "…"})
        </button>
      </div>

      <div className="zr-barre">
        <div className="zr-search">
          <HiSearch />
          <input
            type="text"
            value={recherche}
            onChange={(e) => setRecherche(e.target.value)}
            placeholder="Zone, NART, désignation ou agent…"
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

        {/* Export PDF des doublons isolés : la liste de contrôle à emporter
            en rayon (suit le filtre d'emplacement). */}
        <button
          type="button"
          className="btn-primary dd-pdf-btn"
          disabled={!toutes.length}
          onClick={() =>
            window.open(
              `${BASE_URL}${getDoublonsPdfUrl(entrepriseId, { type: emplacement })}`,
              "_blank",
            )
          }
          title="Télécharger la liste de contrôle des doublons en PDF (A4 paysage, par zone — suit le filtre d'emplacement)"
        >
          <HiDownload /> PDF contrôle
        </button>

        <span className="zr-compte">
          {onglet === "verdicts" &&
            (t
              ? `${fmtInt(verdictsFiltres.length)} verdict${verdictsFiltres.length > 1 ? "s" : ""} · ${fmtQte(t.unitesEnTropVerdicts)} u en double`
              : "")}
          {onglet === "sequences" &&
            (t
              ? `${fmtInt(sequencesFiltrees.length)} séquence${sequencesFiltrees.length > 1 ? "s" : ""} · ${fmtQte(t.unitesEnTropSequences)} u en trop`
              : "")}
          {onglet === "isoles" &&
            (t
              ? `${fmtInt(zones.length)} zone${zones.length > 1 ? "s" : ""} · ${fmtInt(t.lignesEnTrop)} ligne${t.lignesEnTrop > 1 ? "s" : ""} en trop (${fmtQte(t.unitesEnTrop)} u)`
              : "")}
        </span>
      </div>

      {/* ══ 1 · BIPAGES EN DOUBLE (verdicts bipage contre bipage) ══ */}
      {onglet === "verdicts" && (
        <>
          <p className="invd-carte-aide zr-aide">
            Un verdict = un bipage qui reprend au moins <b>70 %</b> des lignes
            d'un bipage <b>antérieur de la même zone</b>, dans le <b>même
            ordre</b> (article + quantité) : la zone a très probablement été
            bipée deux fois. « <b>Mettre à 0</b> » neutralise le bipage en
            double en gardant ses lignes visibles à quantité nulle —
            <b> réversible</b>. La suppression définitive se fait depuis{" "}
            <Link to="/admin/danger">l'écran Danger</Link>.
          </p>
          <div className="zr-table-wrap">
            <table className="invd-table zr-table">
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Bipage d'origine</th>
                  <th>Bipage en double</th>
                  <th
                    className="invd-num"
                    title="Part des lignes du plus petit des deux bipages reprise dans le même ordre"
                  >
                    Similarité
                  </th>
                  <th className="invd-num">Lignes communes</th>
                  <th
                    className="invd-num"
                    title="Somme des quantités des lignes du bipage en double qui répètent le bipage d'origine"
                  >
                    En double
                  </th>
                  <th
                    className="invd-num"
                    title="Parmi les articles dupliqués, combien dépassent leur stock théorique (total bipé toutes zones > stock figé ou réel) — la confirmation chiffrée que le double bipage a gonflé le stock"
                  >
                    Surstock
                  </th>
                  <th aria-label="Action" />
                </tr>
              </thead>
              <tbody>
                {isLoading ? (
                  <tr>
                    <td colSpan={8} className="zr-vide">
                      Analyse des bipages…
                    </td>
                  </tr>
                ) : data && !data.active ? (
                  <tr>
                    <td colSpan={8} className="zr-vide">
                      Aucun inventaire actif.
                    </td>
                  </tr>
                ) : verdictsFiltres.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="zr-vide">
                      {verdicts.length
                        ? "Aucun verdict ne correspond à ce filtre."
                        : "Aucun bipage en double détecté : aucun bipage ne répète un bipage antérieur de sa zone. 👍"}
                    </td>
                  </tr>
                ) : (
                  verdictsFiltres.map((v) => (
                    <tr
                      key={`${v.zoneCode}|${v.zoneType}|${v.base.id}|${v.doublon.id}`}
                      className={v.doublon.miseAZero ? "dd-verdict-traite" : ""}
                    >
                      <td>
                        <span className="invd-zone-code">{v.zoneCode}</span>
                        {v.zoneType && (
                          <span className="dd-zone-type">{v.zoneType}</span>
                        )}
                        {v.zoneLibelle && (
                          <div className="dd-zone-lib">{v.zoneLibelle}</div>
                        )}
                      </td>
                      <td>
                        <div className="dd-bipage-agent">
                          {v.base.agent || "—"}
                        </div>
                        <div className="dd-bipage-meta">
                          {fmtInt(v.base.articles)} art. ·{" "}
                          {fmtDate(v.base.deposeAt)}
                          {v.base.estComplement ? " · ajout" : ""}
                          {v.base.miseAZero ? " · mis à 0" : ""}
                        </div>
                      </td>
                      <td>
                        <div className="dd-bipage-agent">
                          {v.doublon.agent || "—"}
                        </div>
                        <div className="dd-bipage-meta">
                          {fmtInt(v.doublon.articles)} art. ·{" "}
                          {fmtDate(v.doublon.deposeAt)}
                          {v.doublon.estComplement ? " · ajout" : ""}
                        </div>
                      </td>
                      <td className="invd-num dd-fois">{v.similarite}%</td>
                      <td className="invd-num">{fmtInt(v.lignesCommunes)}</td>
                      <td className="invd-num invd-ec-plus">
                        +{fmtQte(v.unitesEnTrop)}
                      </td>
                      <td className="invd-num">
                        {v.articlesSurstock > 0 ? (
                          <span
                            className="dd-badge-surstock"
                            title={`${v.articlesSurstock} des ${v.articlesCompares} articles dupliqués dépassent leur stock théorique au total de la session`}
                          >
                            {fmtInt(v.articlesSurstock)}/
                            {fmtInt(v.articlesCompares)} art.
                          </span>
                        ) : (
                          <span
                            className="dd-badge-dans-stock"
                            title="Aucun des articles dupliqués ne dépasse son stock théorique : le doublon PEUT être légitime (articles réellement présents en plusieurs exemplaires)"
                          >
                            dans le stock
                          </span>
                        )}
                      </td>
                      <td className="dd-action-cell">
                        {v.doublon.miseAZero ? (
                          <>
                            <span className="dd-badge-zero">mis à 0</span>
                            <button
                              type="button"
                              className="dd-btn dd-btn-retablir"
                              disabled={miseAZeroEnCours}
                              title="Annuler la mise à 0 : rétablir les quantités d'origine du bipage en double"
                              onClick={() => basculerMiseAZero(v, false)}
                            >
                              <HiReply /> Rétablir
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            className="dd-btn dd-btn-zero"
                            disabled={miseAZeroEnCours}
                            title="Mettre le bipage EN DOUBLE à 0 (réversible) : ses lignes restent visibles avec une quantité nulle, la zone est recomposée et sa fiche repasse « À imprimer »"
                            onClick={() => basculerMiseAZero(v, true)}
                          >
                            <HiMinusCircle /> Mettre à 0
                          </button>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ══ 2 · SÉQUENCES RÉPÉTÉES (blocs de lignes dans le même ordre) ══ */}
      {onglet === "sequences" && (
        <>
          <p className="invd-carte-aide zr-aide">
            Une séquence = un bloc d'au moins <b>3 lignes consécutives
            identiques</b> (article + quantité, même ordre) qui apparaît{" "}
            <b>plusieurs fois</b> dans le comptage d'une zone — souvent une
            étagère re-scannée. Chaque occurrence indique ses numéros de ligne
            (NL) et <b>son agent</b> : la suppression de la bonne moitié se
            fait ligne à ligne depuis{" "}
            <Link to="/admin/danger">l'écran Danger</Link> (dérouler le bipage,
            cocher, supprimer).
          </p>
          <div className="zr-table-wrap">
            {isLoading ? (
              <p className="zr-vide">Analyse des séquences…</p>
            ) : sequencesFiltrees.length === 0 ? (
              <p className="zr-vide">
                {sequences.length
                  ? "Aucune séquence ne correspond à ce filtre."
                  : "Aucune séquence répétée détectée. 👍"}
              </p>
            ) : (
              sequencesFiltrees.map((s, idx) => {
                const cle = `${s.zoneCode}|${s.zoneType}|${idx}`;
                const ouverte = seqOuvertes.has(cle);
                return (
                  <div key={cle} className="dd-seq">
                    <button
                      type="button"
                      className="dd-seq-head"
                      onClick={() => basculerSeq(cle)}
                      aria-expanded={ouverte}
                    >
                      {ouverte ? <HiChevronDown /> : <HiChevronRight />}
                      <span className="invd-zone-code">{s.zoneCode}</span>
                      {s.zoneType && (
                        <span className="dd-zone-type">{s.zoneType}</span>
                      )}
                      {s.zoneLibelle && (
                        <span className="dd-zone-lib">{s.zoneLibelle}</span>
                      )}
                      <span className="dd-zone-stats">
                        bloc de {fmtInt(s.longueur)} ligne
                        {s.longueur > 1 ? "s" : ""} × {fmtInt(s.repetitions)}{" "}
                        · <b>+{fmtQte(s.unitesEnTrop)} u</b> en trop
                        {s.articlesSurstock > 0 && (
                          <span
                            className="dd-badge-surstock"
                            title={`${s.articlesSurstock} des ${s.articlesCompares} articles du bloc dépassent leur stock théorique au total de la session`}
                          >
                            {fmtInt(s.articlesSurstock)}/
                            {fmtInt(s.articlesCompares)} art. en surstock
                          </span>
                        )}
                      </span>
                    </button>
                    <div className="dd-seq-occurrences">
                      {s.occurrences.map((o, i) => (
                        <span
                          key={`${o.nlDebut}-${i}`}
                          className="dd-seq-occ"
                          title={
                            o.agents.length
                              ? `Bipé par ${o.agents.join(", ")}`
                              : "Agent inconnu"
                          }
                        >
                          NL {o.nlDebut}–{o.nlFin}
                          {o.agents.length ? ` · ${o.agents.join(", ")}` : ""}
                        </span>
                      ))}
                    </div>
                    {ouverte && (
                      <table className="invd-table zr-table dd-seq-lignes">
                        <thead>
                          <tr>
                            <th>NART</th>
                            <th>Désignation</th>
                            <th className="invd-num">Qté</th>
                            <th
                              className="invd-num"
                              title="Stock théorique de l'article (photo figée si active, sinon stock réel) et total bipé toutes zones de la session"
                            >
                              Stock / bipé
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {s.lignes.map((l, i) => (
                            <tr key={`${l.nart}|${i}`}>
                              <td className="dd-nart">{l.nart || "—"}</td>
                              <td className="dd-design" title={l.designation}>
                                {l.designation || "—"}
                              </td>
                              <td className="invd-num">{fmtQte(l.qte)}</td>
                              <td className="invd-num dd-stock-cell">
                                {fmtQte(l.stock)} / {fmtQte(l.totalBipe)}
                                {l.surstock && (
                                  <span
                                    className="dd-badge-surstock"
                                    title={`Surstock : ${fmtQte(l.excedent)} unité(s) bipée(s) au-delà du stock théorique`}
                                  >
                                    +{fmtQte(l.excedent)}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                );
              })
            )}
            {data?.sequencesTronquees && (
              <p className="zr-vide">
                Liste limitée aux 200 séquences les plus importantes — traitez
                celles-ci d'abord, les suivantes apparaîtront au
                rafraîchissement.
              </p>
            )}
          </div>
        </>
      )}

      {/* ══ 3 · DOUBLONS ISOLÉS (la vue historique article + quantité) ══ */}
      {onglet === "isoles" && (
        <>
          <p className="invd-carte-aide zr-aide">
            Un <b>doublon isolé</b> = le même NART répété avec la même quantité
            bipée dans la même zone ; les <b>lignes en trop</b> sont les
            répétitions au-delà de la première (× 3 = 2 lignes en trop). La
            colonne <b>Stock / bipé</b> tranche : si le total bipé de l'article
            (toutes zones) dépasse son stock théorique, c'est du{" "}
            <b>surstock</b> — le doublon est quasi certainement un comptage en
            trop ; sinon le doublon peut être légitime. Un vrai complément
            (quantité différente) ne ressort pas ici, et les bipages{" "}
            <b>mis à 0</b> sont ignorés.
          </p>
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
                  <th
                    className="invd-num"
                    title="Total bipé par ce doublon DANS CETTE zone : fois × quantité"
                  >
                    Bipé zone
                  </th>
                  <th
                    className="invd-num"
                    title="Stock théorique de l'article : photo figée si active, sinon stock réel du cache"
                  >
                    Stock théo.
                  </th>
                  <th
                    className="invd-num"
                    title="Total bipé TOUTES zones de la session — s'il dépasse le stock théorique, le doublon est quasi certainement un comptage en trop (surstock)"
                  >
                    Bipé total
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
                    <td colSpan={10} className="zr-vide">
                      Analyse des lignes bipées…
                    </td>
                  </tr>
                ) : data && !data.active ? (
                  <tr>
                    <td colSpan={10} className="zr-vide">
                      Aucun inventaire actif.
                    </td>
                  </tr>
                ) : !toutes.length ? (
                  <tr>
                    <td colSpan={10} className="zr-vide">
                      Aucun doublon détecté : aucun article n'est répété avec la
                      même quantité dans une même zone. 👍
                    </td>
                  </tr>
                ) : zones.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="zr-vide">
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
                          <td colSpan={10}>
                            <span className="dd-zone-ligne">
                              {repliee ? <HiChevronRight /> : <HiChevronDown />}
                              <span className="invd-zone-code">{z.zoneCode}</span>
                              {z.zoneType && (
                                <span className="dd-zone-type">{z.zoneType}</span>
                              )}
                              {z.zoneLibelle && (
                                <span className="dd-zone-lib">{z.zoneLibelle}</span>
                              )}
                              <span
                                className="dd-zone-stats"
                                title="Doublons = couples article + quantité répétés dans la zone. « X/Y lignes en doublon » = lignes concernées par un doublon sur le total de lignes de la zone. En trop = les répétitions au-delà de la première ; unités = la somme de leurs quantités."
                              >
                                {fmtInt(z.nbDoublons)} doublon
                                {z.nbDoublons > 1 ? "s" : ""} ·{" "}
                                <b>
                                  {fmtInt(z.lignesDoublon)}/
                                  {fmtInt(z.lignesZone)}
                                </b>{" "}
                                lignes en doublon · {fmtInt(z.lignesEnTrop)} en
                                trop · {fmtQte(z.unitesEnTrop)} u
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
                              <td className="invd-num dd-stock-cell">
                                {fmtQte(
                                  g.bipeZone ?? g.occurrences * g.qte,
                                )}
                              </td>
                              <td className="invd-num dd-stock-cell">
                                {fmtQte(g.stock)}
                              </td>
                              <td className="invd-num dd-stock-cell">
                                {fmtQte(g.totalBipe)}
                                {g.surstock ? (
                                  <span
                                    className="dd-badge-surstock"
                                    title={`SURSTOCK : ${fmtQte(g.excedent)} unité(s) bipée(s) au-delà du stock théorique, toutes zones confondues — le doublon est quasi certainement un comptage en trop`}
                                  >
                                    +{fmtQte(g.excedent)}
                                  </span>
                                ) : (
                                  <span
                                    className="dd-badge-dans-stock"
                                    title="Le total bipé ne dépasse pas le stock théorique : le doublon PEUT être légitime (article réellement présent en plusieurs exemplaires)"
                                  >
                                    ok
                                  </span>
                                )}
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
        </>
      )}

      <div className="invd-liens dd-liens">
        <Link className="invd-lien" to="/admin/danger">
          Supprimer un bipage ou des lignes (écran Danger) <HiArrowRight />
        </Link>
        <Link className="invd-lien" to="/admin/suivi-bipage">
          Suivi bipage <HiArrowRight />
        </Link>
        <Link className="invd-lien" to="/admin/bipages">
          Détail des bipages <HiArrowRight />
        </Link>
      </div>
    </div>
  );
};

export default AdminDetectionDoublonsScreen;
