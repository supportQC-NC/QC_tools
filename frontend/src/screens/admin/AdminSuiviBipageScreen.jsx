// src/screens/admin/AdminSuiviBipageScreen.jsx
//
// Suivi bipage INVENTAIRE — pour chaque zone bipée sur le collecteur : qui l'a
// bipée,
// quand ça a commencé, quand ça s'est terminé, combien de temps ça a pris, et
// les observations (celle de l'agent, saisie au dépôt, et celle du suivi,
// saisie ici).
//
// Les durées sont reconstituées côté serveur depuis les horodatages de la
// collecte (entrée dans la zone, scans, dépôt) : rien n'est mesuré en plus sur
// le terminal, l'écran fonctionne donc aussi sur les bipages déjà faits.
import React, { useState, useEffect, useMemo, useRef } from "react";
import { useSelector } from "react-redux";
import { Link } from "react-router-dom";
import {
  HiClock,
  HiRefresh,
  HiSearch,
  HiDownload,
  HiUserGroup,
  HiArrowRight,
  HiCheckCircle,
  HiPencilAlt,
  HiArrowUp,
  HiMinusCircle,
  HiReply,
} from "react-icons/hi";
import * as XLSX from "xlsx";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import {
  useGetSuiviBipageQuery,
  useUpdateObservationBipageMutation,
  useSetMiseAZeroBipageMutation,
} from "../../slices/inventaireCollecteApiSlice";
import useInventaireMaj from "../../hooks/useInventaireMaj";
import AideBulle from "../../components/ui/AideBulle/AideBulle";
import "./InventaireZonesCommun.css";
import "./AdminSuiviBipageScreen.css";

// ── Helpers ─────────────────────────────────────────────────────────────────
// Durée lisible. Identique au formateur des statistiques réappro : même
// vocabulaire d'un écran à l'autre.
const fmtDuree = (ms) => {
  const s = Math.round((Number(ms) || 0) / 1000);
  if (s <= 0) return "—";
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rs = s % 60;
  if (m < 60) return rs ? `${m} min ${rs} s` : `${m} min`;
  const h = Math.floor(m / 60);
  const rm = m % 60;
  return rm ? `${h} h ${String(rm).padStart(2, "0")}` : `${h} h`;
};

const fmtHeure = (v) =>
  v
    ? new Date(v).toLocaleTimeString("fr-FR", {
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

const fmtDateHeure = (v) =>
  v ? new Date(v).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" }) : "";

// Le jour n'est répété dans la colonne « Début » que s'il diffère d'aujourd'hui.
const fmtJourSiUtile = (v) => {
  if (!v) return "";
  const d = new Date(v);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "";
  return d.toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
};

const AdminSuiviBipageScreen = () => {
  // Société active : sélection GLOBALE (Header), comme les autres écrans admin.
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";

  const [session, setSession] = useState("active");
  const [statut, setStatut] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [msg, setMsg] = useState("");

  // Brouillons d'observation en cours de saisie (id -> texte).
  const [brouillons, setBrouillons] = useState({});
  const dirty = useRef(new Set());

  // Bouton « revenir en haut » : même mécanique que le Détail des bipages —
  // c'est le CONTENEUR DU LAYOUT (.main-content, overflow-y) qui défile, pas
  // la fenêtre, on écoute donc cet ancêtre.
  const racineRef = useRef(null);
  const scrollerRef = useRef(null);
  const [montrerRetourHaut, setMontrerRetourHaut] = useState(false);
  useEffect(() => {
    const scroller = racineRef.current?.closest(".main-content");
    if (!scroller) return undefined;
    scrollerRef.current = scroller;
    const surScroll = () => setMontrerRetourHaut(scroller.scrollTop > 400);
    surScroll();
    scroller.addEventListener("scroll", surScroll, { passive: true });
    return () => scroller.removeEventListener("scroll", surScroll);
  }, []);
  const remonterEnHaut = () => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const reduit = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    )?.matches;
    scroller.scrollTo({ top: 0, behavior: reduit ? "auto" : "smooth" });
  };

  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(""), 4000);
    return () => clearTimeout(t);
  }, [msg]);

  const { data, isLoading, isFetching, refetch } = useGetSuiviBipageQuery(
    { entrepriseId: selectedEntreprise, session, statut, search },
    // Un inventaire est une opération vivante : le TEMPS RÉEL vient du socket
    // `inventaire:maj` (ci-dessous) ; ce polling n'est que le filet de
    // sécurité quand le socket décroche.
    { skip: !selectedEntreprise, pollingInterval: 30000 },
  );

  // Dépôt / reprise d'une collecte → refetch immédiat.
  useInventaireMaj(selectedEntreprise, refetch);

  const [updateObservation] = useUpdateObservationBipageMutation();
  const [setMiseAZero, { isLoading: miseAZeroEnCours }] =
    useSetMiseAZeroBipageMutation();

  // Actions par bipage (mise à 0, suppression) : INVENTAIRE ACTIF seulement —
  // le serveur refuse de toucher une session archivée, on ne montre donc les
  // boutons que sur le filtre « Inventaire en cours ».
  const actionsVisibles = session === "active";

  // MISE À 0 (réversible) : les lignes du bipage restent dans le Détail des
  // bipages et la feuille d'écarts, mais comptent pour une quantité nulle.
  const basculerMiseAZero = async (b) => {
    const versZero = !b.miseAZero;
    const ok = window.confirm(
      versZero
        ? `Mettre à 0 le bipage de la zone « ${b.zoneCode} »${
            b.agent?.nom ? ` (${b.agent.nom})` : ""
          } ?\n\nSes ${b.totalArticles} ligne(s) restent visibles dans le Détail ` +
            `des bipages et la feuille d'écarts, mais compteront pour une ` +
            `quantité NULLE. La fiche de contrôle de la zone sera réimprimée.\n\n` +
            `Réversible : « Rétablir » restaure les quantités d'origine.`
        : `Rétablir le bipage de la zone « ${b.zoneCode} »${
            b.agent?.nom ? ` (${b.agent.nom})` : ""
          } ?\n\nSes quantités d'origine reviennent dans le comptage de la zone ` +
            `(détail, écarts et fiche de contrôle recomposés).`,
    );
    if (!ok) return;
    try {
      const r = await setMiseAZero({
        entrepriseId: selectedEntreprise,
        id: b._id,
        actif: versZero,
      }).unwrap();
      setMsg(r?.message || "Bipage mis à jour.");
    } catch (e) {
      setMsg(e?.data?.message || "Échec de la mise à 0 du bipage.");
    }
  };

  // SUPPRESSION d'un bipage : DÉPLACÉE vers l'écran « Danger » (/admin/danger,
  // super-admin seulement, 07/12/2026) — la route serveur est gardée par le
  // middleware superAdmin. Seule la mise à 0 (réversible) reste ici.

  const bipages = useMemo(() => data?.bipages || [], [data]);
  const agents = data?.agents || [];
  const totaux = data?.totaux;

  // Mini-barre de durée (08/12/2026) : le temps effectif de chaque bipage en
  // barre proportionnelle au PLUS LONG de la liste — comparer les zones d'un
  // coup d'œil sans lire les chiffres.
  const maxActifMs = useMemo(
    () => bipages.reduce((m, b) => Math.max(m, Number(b.tempsActifMs) || 0), 0),
    [bipages],
  );

  const valeurObservation = (b) =>
    brouillons[b._id] !== undefined ? brouillons[b._id] : b.observation || "";

  const onObservationChange = (id, valeur) => {
    dirty.current.add(id);
    setBrouillons((p) => ({ ...p, [id]: valeur }));
  };

  // Enregistrement à la sortie du champ (même geste que « Détail des bipages »).
  const enregistrerObservation = async (b) => {
    if (!dirty.current.has(b._id)) return;
    dirty.current.delete(b._id);
    try {
      await updateObservation({
        entrepriseId: selectedEntreprise,
        id: b._id,
        observation: valeurObservation(b),
      }).unwrap();
      setBrouillons((p) => {
        const n = { ...p };
        delete n[b._id];
        return n;
      });
      setMsg(`Observation enregistrée pour la zone ${b.zoneCode}.`);
    } catch (e) {
      setMsg(e?.data?.message || "Échec de l'enregistrement de l'observation.");
    }
  };

  const exporterExcel = () => {
    if (!bipages.length) return;
    const lignes = bipages.map((b) => ({
      Zone: b.zoneCode,
      Libellé: b.zoneLibelle || "",
      Emplacement: b.zoneType || "",
      Agent: b.agent?.nom || "",
      Statut: b.status === "exporte" ? "Terminé" : "En cours",
      "Complément": b.estComplement ? "Oui" : "",
      "Annulé": b.annulee ? "Oui" : "",
      "Mis à 0": b.miseAZero ? "Oui" : "",
      Début: fmtDateHeure(b.debutAt),
      "Premier scan": fmtDateHeure(b.premierScanAt),
      Fin: fmtDateHeure(b.finAt),
      "Temps effectif": fmtDuree(b.tempsActifMs),
      "Temps effectif (s)": Math.round((b.tempsActifMs || 0) / 1000),
      "Temps brut": fmtDuree(b.tempsBrutMs),
      Articles: b.totalArticles,
      Unités: b.totalQuantite,
      "Observation agent": b.observationAgent || "",
      "Observation suivi": b.observation || "",
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lignes), "Suivi bipage");
    if (agents.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(
          agents.map((a) => ({
            Agent: a.nom,
            Bipages: a.nbBipages,
            Terminés: a.nbTermines,
            Articles: a.totalArticles,
            Unités: a.totalQuantite,
            "Temps effectif": fmtDuree(a.tempsActifMs),
          })),
        ),
        "Par agent",
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `suivi_bipage_${stamp}.xlsx`);
  };

  return (
    <div className="suivi-bipage inv-screen" ref={racineRef}>
      <div className="suivi-bipage-header inv-head">
        <h1>
          <HiClock /> Suivi bipage inventaire
        </h1>
        <div className="suivi-bipage-actions inv-head-actions">
          <Link className="inv-lien" to="/admin/inventaire-dashboard" title="Revenir au tableau de bord de l'inventaire">Tableau de bord</Link>
          <button
            className="btn-icon"
            onClick={refetch}
            disabled={!selectedEntreprise || isFetching}
            title="Rafraîchir"
          >
            <HiRefresh />
          </button>
        </div>
      </div>

      {!selectedEntreprise ? (
        <div className="suivi-bipage-placeholder">
          <HiClock />
          <p>Sélectionnez une société pour voir le suivi des bipages.</p>
        </div>
      ) : isLoading ? (
        <div className="admin-loading inv-chargement">Chargement…</div>
      ) : (
        <>
          {msg && <div className="suivi-bipage-msg">{msg}</div>}

          <div className="suivi-bipage-toolbar">
            <select
              className="filter-select"
              value={session}
              onChange={(e) => setSession(e.target.value)}
              title="Inventaire concerné"
            >
              <option value="active">Inventaire en cours</option>
              {/* Depuis la conservation des bipages archivés (24/11/2026),
                  « toutes » cumule RÉELLEMENT plusieurs années. */}
              <option value="toutes">Tous les inventaires (cumul)</option>
              {(data?.sessions || []).map((s) => (
                <option key={s._id} value={s._id}>
                  {s.nom} {s.statut === "archive" ? "(archivé)" : ""}
                </option>
              ))}
            </select>

            <select
              className="filter-select"
              value={statut}
              onChange={(e) => setStatut(e.target.value)}
            >
              <option value="">Tous les états</option>
              <option value="exporte">Terminés (déposés)</option>
              <option value="en_cours">En cours</option>
            </select>

            <div className="search-box">
              <HiSearch />
              <input
                type="text"
                placeholder="Zone, agent, observation…"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
              />
            </div>

            <span className="suivi-bipage-count">
              {bipages.length} bipage{bipages.length > 1 ? "s" : ""}
              {isFetching ? " …" : ""}
            </span>

            <button
              className="btn-primary"
              onClick={exporterExcel}
              disabled={!bipages.length}
            >
              <HiDownload /> Excel
            </button>
          </div>

          {totaux && (
            <div className="suivi-bipage-kpis">
              <div className="kpi">
                <span className="kpi-val">{totaux.nbBipages}</span>
                <span className="kpi-lbl">zones bipées</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">
                  <HiCheckCircle /> {totaux.nbTermines}
                </span>
                <span className="kpi-lbl">déposées</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">{totaux.nbEnCours}</span>
                <span className="kpi-lbl">en cours</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">{totaux.totalArticles}</span>
                <span className="kpi-lbl">articles</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">{totaux.totalQuantite}</span>
                <span className="kpi-lbl">unités</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">{fmtDuree(totaux.tempsActifMs)}</span>
                <span className="kpi-lbl">temps effectif cumulé</span>
              </div>
            </div>
          )}

          {/* La synthèse par personne a son propre écran : elle réunit le
              collecteur ET les coupons détachables, que cet écran-ci ne voit
              pas. On ne duplique donc pas les cartes ici. */}
          {agents.length > 0 && (
            <Link className="suivi-bipage-lien-agents" to="/admin/agents-inventaire">
              <HiUserGroup />
              <span>
                <b>{agents.length}</b> agent{agents.length > 1 ? "s" : ""} sur cet
                inventaire — voir la synthèse par personne (zones, coupons, temps)
              </span>
              <HiArrowRight />
            </Link>
          )}

          <div className="suivi-bipage-tablewrap">
            <table className="admin-table suivi-bipage-table">
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Agent</th>
                  <th>Début</th>
                  <th>Fin</th>
                  <th
                    className="num"
                    title={`Somme des intervalles de travail. Un silence de plus de ${Math.round(
                      (data?.seuilPauseMs || 0) / 60000,
                    )} min est considéré comme une pause et n'est pas compté.`}
                  >
                    Temps effectif
                  </th>
                  <th className="num" title="De l'entrée dans la zone au dépôt, pauses comprises">
                    Temps brut
                  </th>
                  <th className="num">Articles</th>
                  <th className="num">Unités</th>
                  <th>Observations</th>
                  {actionsVisibles && (
                    <th
                      className="sb-actions-col"
                      title="Mettre à 0 (réversible) ou supprimer un bipage — inventaire en cours seulement"
                    >
                      Actions
                    </th>
                  )}
                </tr>
              </thead>
              <tbody>
                {bipages.length === 0 ? (
                  <tr>
                    <td colSpan={actionsVisibles ? 10 : 9} className="vide">
                      Aucun bipage pour ce filtre. Les zones apparaissent ici dès
                      qu'un agent en ouvre une sur le collecteur.
                    </td>
                  </tr>
                ) : (
                  bipages.map((b) => (
                    <tr key={b._id} className={b.status === "en_cours" ? "en-cours" : ""}>
                      <td>
                        <div className="zone-code">
                          {/* Lien croisé (Lot 2) : le Détail des bipages
                              s'ouvre déjà filtré sur cette zone. */}
                          <Link
                            className="inv-zone-lien"
                            to={`/admin/bipages?zone=${encodeURIComponent(b.zoneCode)}${b.zoneType ? `&type=${encodeURIComponent(b.zoneType)}` : ""}`}
                            title="Voir les bipages de cette zone (Détail des bipages)"
                          >
                            {b.zoneCode}
                          </Link>
                          {/* Zone bipée en plusieurs fois : ce comptage s'est
                              AJOUTÉ à un bipage déjà déposé (le .dat et la fiche
                              de contrôle portent le cumul de la zone). */}
                          {b.estComplement && (
                            <span
                              className="badge-complement"
                              title="Complément : ces bipages se sont ajoutés à un comptage déjà déposé pour cette zone"
                            >
                              +
                            </span>
                          )}
                          {b.annulee && (
                            <span
                              className="badge-annulee"
                              title="Comptage supprimé (« Recommencer la zone » ou suppression depuis cet écran) : il n'alimente plus ni la fiche ni les écarts"
                            >
                              annulé
                            </span>
                          )}
                          {!b.annulee && b.miseAZero && (
                            <span
                              className="badge-zero"
                              title={`Bipage MIS À 0${
                                b.miseAZeroAt
                                  ? ` le ${fmtDateHeure(b.miseAZeroAt)}`
                                  : ""
                              } : ses lignes restent visibles dans le détail et les écarts, avec une quantité nulle. « Rétablir » restaure les quantités.`}
                            >
                              mis à 0
                            </span>
                          )}
                        </div>
                        <div className="zone-lbl">
                          {b.zoneLibelle}
                          {b.zoneType ? ` · ${b.zoneType}` : ""}
                        </div>
                      </td>
                      <td>{b.agent?.nom || "—"}</td>
                      <td>
                        {fmtHeure(b.debutAt)}
                        {fmtJourSiUtile(b.debutAt) && (
                          <span className="jour"> {fmtJourSiUtile(b.debutAt)}</span>
                        )}
                      </td>
                      <td>
                        {b.status === "exporte" ? (
                          fmtHeure(b.finAt)
                        ) : (
                          <span className="badge-encours">en cours</span>
                        )}
                      </td>
                      <td className="num strong">
                        {fmtDuree(b.tempsActifMs)}
                        {maxActifMs > 0 && Number(b.tempsActifMs) > 0 && (
                          <div className="sb-duree-track" aria-hidden="true">
                            <div
                              className="sb-duree-fill"
                              style={{
                                width: `${Math.max(
                                  3,
                                  Math.round(
                                    ((Number(b.tempsActifMs) || 0) /
                                      maxActifMs) *
                                      100,
                                  ),
                                )}%`,
                              }}
                            />
                          </div>
                        )}
                      </td>
                      <td className="num dim">{fmtDuree(b.tempsBrutMs)}</td>
                      <td className="num">{b.totalArticles}</td>
                      <td className="num">{b.totalQuantite}</td>
                      <td className="obs-cell">
                        {b.observationAgent && (
                          <div className="obs-agent" title="Saisie par l'agent sur le collecteur">
                            <b>Agent :</b> {b.observationAgent}
                          </div>
                        )}
                        <div className="obs-suivi">
                          <HiPencilAlt />
                          <input
                            type="text"
                            placeholder="Observation du suivi…"
                            value={valeurObservation(b)}
                            onChange={(e) => onObservationChange(b._id, e.target.value)}
                            onBlur={() => enregistrerObservation(b)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.target.blur();
                            }}
                          />
                        </div>
                        {b.observation && b.observationPar && (
                          <div className="obs-meta">
                            {b.observationPar} · {fmtDateHeure(b.observationAt)}
                          </div>
                        )}
                      </td>
                      {actionsVisibles && (
                        <td className="sb-actions-cell">
                          {!b.annulee && (
                            <>
                              {/* Mise à 0 : seulement sur un bipage DÉPOSÉ (un
                                  bipage en cours n'a pas encore de lignes). */}
                              {b.status === "exporte" && (
                                <button
                                  className={`sb-act${b.miseAZero ? " sb-act-retablir" : ""}`}
                                  onClick={() => basculerMiseAZero(b)}
                                  disabled={miseAZeroEnCours}
                                  title={
                                    b.miseAZero
                                      ? "Rétablir : restaurer les quantités d'origine de ce bipage"
                                      : "Mettre à 0 : ses lignes restent visibles mais comptent pour une quantité nulle (réversible)"
                                  }
                                  aria-label={
                                    b.miseAZero
                                      ? `Rétablir le bipage de la zone ${b.zoneCode}`
                                      : `Mettre à 0 le bipage de la zone ${b.zoneCode}`
                                  }
                                >
                                  {b.miseAZero ? <HiReply /> : <HiMinusCircle />}
                                </button>
                              )}
                              {/* La SUPPRESSION d'un bipage vit désormais sur
                                  l'écran « Danger » (super-admin seulement). */}
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Légende repliée en bulle (Lot 4, 09/12/2026) : le paragraphe
              permanent répétait mot pour mot les infobulles des colonnes
              « Temps effectif » et « Temps brut ». */}
          <p className="suivi-bipage-legende">
            Temps effectif / temps brut : comment sont-ils mesurés ?
            <AideBulle titre="Temps effectif et temps brut">
              <p>
                Le <b>temps effectif</b> additionne les intervalles entre
                l'entrée dans la zone, chaque article compté et le dépôt ;
                au-delà de {Math.round((data?.seuilPauseMs || 0) / 60000)}{" "}
                minutes sans activité, l'intervalle est considéré comme une
                pause et n'est pas compté.
              </p>
              <p>
                Le <b>temps brut</b> va de l'entrée dans la zone au dépôt,
                pauses et reprises comprises.
              </p>
            </AideBulle>
          </p>
        </>
      )}

      {/* Retour en haut de page : n'apparaît qu'après un vrai défilement
          (400 px) du conteneur du layout. Même pastille que le Détail des
          bipages. */}
      <button
        type="button"
        className={`suivi-retour-haut${montrerRetourHaut ? " visible" : ""}`}
        onClick={remonterEnHaut}
        title="Revenir en haut de page"
        aria-label="Revenir en haut de page"
        aria-hidden={!montrerRetourHaut}
        tabIndex={montrerRetourHaut ? 0 : -1}
      >
        <HiArrowUp />
      </button>
    </div>
  );
};

export default AdminSuiviBipageScreen;
