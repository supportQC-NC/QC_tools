// src/screens/admin/AdminFichesControleScreen.jsx
import React, { useEffect, useMemo, useState } from "react";
import {
  HiDocumentReport,
  HiRefresh,
  HiDownload,
  HiEye,
  HiCheckCircle,
  HiExclamationCircle,
  HiClock,
  HiPlay,
  HiStop,
  HiSearch,
  HiPrinter,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { Link } from "react-router-dom";
import AideBulle from "../../components/ui/AideBulle/AideBulle";
import {
  useGetFichesQuery,
  useLazyRechercheArticleFichesQuery,
  useScanFichesMutation,
  useReprintFicheMutation,
  useMarquerImprimeesMutation,
  useGetWatchStatusQuery,
  useStartWatchMutation,
  useStopWatchMutation,
  getFichePdfUrl,
  telechargerFichePdf,
} from "../../slices/ficheControleApiSlice";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import useInventaireMaj from "../../hooks/useInventaireMaj";
import "./InventaireZonesCommun.css";
import "./AdminFichesControleScreen.css";

// Une fiche traitée par le watcher émet `inventaire:maj` : le socket fait le
// temps réel (useInventaireMaj), le polling n'est que le filet.
const POLL = 15000;

// Origine d'une fiche, lue dans sa référence (datFileName). Depuis le
// 16/11/2026 les imports d'une zone partagent UNE fiche groupée
// (« imports <zone> », cumul de toutes les proformas / fichiers Excel) ; les
// anciens préfixes par document (« proforma … », « excel … », « deduction … »)
// sont rangés sous la même origine — tout le reste est un .DAT du collecteur.
const origineFiche = (f) => {
  const ref = String(f?.datFileName || "");
  if (/^(imports |(deduction )?proforma |excel |deduction )/.test(ref))
    return "imports";
  return "dat";
};

const FILTRES_ORIGINE = [
  { cle: "", label: "Toutes" },
  { cle: "dat", label: "Collecteur (.DAT)" },
  { cle: "imports", label: "Imports (proforma / Excel)" },
];

// Normalisation de recherche (13/12/2026) : minuscules SANS ACCENTS —
// « electricite » trouve « Électricité », comme la recherche de la sidebar.
const normTexte = (s) =>
  String(s || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

// Valeur sentinelle du filtre d'emplacement pour les fiches SANS type (zones
// historiques) : une chaîne vide voudrait dire « pas de filtre ».
const SANS_TYPE = "__SANS__";

// Fiche RÉÉDITÉE : marque « RÉÉDITION (n) - AJOUT » (ajout de bipage) OU
// impression auto sautée (mise à 0 / suppression sans complément — pas de
// marque dans le titre, mais pas d'impression automatique non plus).
const estReedition = (f) => !!(f?.reedition || f?.impressionAutoSautee);

const AdminFichesControleScreen = () => {
  // Société active : lue depuis la sélection GLOBALE (Header).
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";
  const [scanReport, setScanReport] = useState(null);
  // Erreur d'aperçu / de téléchargement (message renvoyé par le backend).
  const [pdfErreur, setPdfErreur] = useState("");
  // Id de la fiche en cours de téléchargement (bouton désactivé pendant).
  const [enTelechargement, setEnTelechargement] = useState("");

  const {
    data,
    isLoading,
    refetch,
  } = useGetFichesQuery(selectedEntreprise, {
    skip: !selectedEntreprise,
    pollingInterval: selectedEntreprise ? POLL : 0,
  });

  // Un dépôt de collecte précède de quelques secondes la fiche générée par le
  // watcher : le refetch socket raccourcit d'autant l'attente. ⚠️ En prod le
  // watcher tourne dans le print-agent, qui n'émet PAS de socket : le polling
  // ci-dessus reste indispensable pour voir les fiches arriver.
  useInventaireMaj(selectedEntreprise, refetch);

  const [scanFiches, { isLoading: scanning }] = useScanFichesMutation();
  // Impression AU MAGASIN à la demande : pose `reprintRequested`, exécuté par
  // l'agent local (poste imprimante) à son prochain passage. C'est la voie
  // d'impression des rééditions, qui ne sortent plus automatiquement.
  const [reprintFiche] = useReprintFicheMutation();
  const [enImpression, setEnImpression] = useState("");

  // `ajouts: true` → n'imprimer que les lignes AJOUTÉES de la fiche
  // (demande client du 02/12/2026) — PDF partiel régénéré par l'agent.
  const handleReprint = async (f, ajouts = false) => {
    setEnImpression(f._id);
    try {
      await reprintFiche({
        entrepriseId: selectedEntreprise,
        id: f._id,
        ajouts,
      }).unwrap();
    } catch (e) {
      setPdfErreur(
        e?.data?.message || "Impossible d'envoyer la demande d'impression.",
      );
    } finally {
      setEnImpression("");
    }
  };

  const { data: watchStatus } = useGetWatchStatusQuery(undefined, {
    pollingInterval: 15000,
  });
  const [startWatch, { isLoading: starting }] = useStartWatchMutation();
  const [stopWatch, { isLoading: stopping }] = useStopWatchMutation();

  const watching = !!watchStatus?.watching;

  const toggleWatch = async () => {
    try {
      if (watching) await stopWatch().unwrap();
      else await startWatch().unwrap();
    } catch {
      /* ignore */
    }
  };

  const active = data?.active;
  const fiches = useMemo(() => data?.fiches || [], [data]);
  const session = data?.session;

  // Recherche + filtre d'origine (collecteur / proforma / Excel) — demande
  // client du 30/10/2026. Filtrage local : la liste est déjà en mémoire.
  const [recherche, setRecherche] = useState("");
  const [filtreOrigine, setFiltreOrigine] = useState("");
  // Filtre par EMPLACEMENT (DOCK / MAGASIN / …, 13/12/2026, demande client) :
  // chips construites sur les types réellement présents dans les fiches.
  const [filtreEmplacement, setFiltreEmplacement] = useState("");
  // Recherche par ARTICLE (13/12/2026, demande client) : NART ou gencode →
  // le serveur dit dans quelles ZONES l'article a été compté (résolution
  // tolérante : zéros de tête, renvois GENDOUBL), et la liste ne garde que
  // les fiches de ces zones.
  const [articleInput, setArticleInput] = useState("");
  const [articleCode, setArticleCode] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setArticleCode(articleInput.trim()), 400);
    return () => clearTimeout(t);
  }, [articleInput]);
  const [chercherArticle, { data: articleData, isFetching: articleFetching }] =
    useLazyRechercheArticleFichesQuery();
  useEffect(() => {
    if (articleCode && selectedEntreprise)
      chercherArticle({ entrepriseId: selectedEntreprise, code: articleCode });
  }, [articleCode, selectedEntreprise, chercherArticle]);
  // Résultat pris en compte seulement s'il correspond au code SAISI (le lazy
  // query ressert la dernière réponse pendant la frappe).
  const rechercheArticle =
    articleCode && articleData?.code === articleCode ? articleData : null;
  const zonesArticle = useMemo(() => {
    if (!rechercheArticle) return null;
    return new Set(
      (rechercheArticle.zones || []).map(
        (z) =>
          `${String(z.zoneCode || "").trim().toUpperCase()}||${String(z.zoneType || "").trim().toUpperCase()}`,
      ),
    );
  }, [rechercheArticle]);
  // Ne montrer que les fiches RÉÉDITÉES (ajout de bipage, mise à 0,
  // suppression) — elles ne sortent plus automatiquement sur l'imprimante
  // (demande client du 02/12/2026) : c'est ICI qu'on les retrouve toutes.
  const [filtreReedition, setFiltreReedition] = useState(false);
  // Onglets « À imprimer » / « Imprimées » : les fiches cochées puis marquées
  // imprimées quittent la liste de travail sans disparaître (réimpression
  // toujours possible depuis l'onglet Imprimées).
  const [onglet, setOnglet] = useState("a_imprimer"); // a_imprimer | imprimees
  const [selection, setSelection] = useState([]); // ids cochés (onglet courant)
  const [marquer, { isLoading: marquage }] = useMarquerImprimeesMutation();

  const nbParOrigine = useMemo(() => {
    const n = { dat: 0, imports: 0 };
    for (const f of fiches) n[origineFiche(f)] += 1;
    return n;
  }, [fiches]);

  const nbReeditions = useMemo(
    () => fiches.filter(estReedition).length,
    [fiches],
  );

  // Emplacements présents dans les fiches (type + compteur) : alimente les
  // chips DOCK / MAGASIN / … — jamais de liste en dur, les types viennent des
  // fiches elles-mêmes (une société peut déclarer RESERVE, QUAI, MECALAC…).
  const emplacementsFiches = useMemo(() => {
    const parType = new Map();
    for (const f of fiches) {
      const t = String(f.zoneType || "").trim() || SANS_TYPE;
      parType.set(t, (parType.get(t) || 0) + 1);
    }
    return [...parType.entries()]
      .map(([type, nb]) => ({ type, nb }))
      .sort((a, b) =>
        (a.type === SANS_TYPE ? "zzz" : a.type).localeCompare(
          b.type === SANS_TYPE ? "zzz" : b.type,
          "fr",
        ),
      );
  }, [fiches]);

  const fichesVisibles = useMemo(() => {
    let liste = fiches;
    if (filtreOrigine) {
      liste = liste.filter((f) => origineFiche(f) === filtreOrigine);
    }
    if (filtreEmplacement) {
      liste = liste.filter(
        (f) =>
          (String(f.zoneType || "").trim() || SANS_TYPE) === filtreEmplacement,
      );
    }
    if (filtreReedition) {
      liste = liste.filter(estReedition);
    }
    // Recherche par ARTICLE : ne garder que les fiches des zones où le code
    // saisi a été compté (réponse serveur). Tant que la réponse n'est pas
    // arrivée, la liste reste entière (le bandeau dit « Recherche… »).
    if (zonesArticle) {
      liste = liste.filter((f) =>
        zonesArticle.has(
          `${String(f.zoneCode || "").trim().toUpperCase()}||${String(f.zoneType || "").trim().toUpperCase()}`,
        ),
      );
    }
    // Recherche multi-mots SANS ACCENTS (13/12/2026) : tous les mots saisis
    // doivent être présents, dans n'importe quel champ affiché — zone,
    // libellé, emplacement, référence du fichier, proforma (n°, client,
    // observation) et date de la fiche (« 12/12 » retrouve les fiches du
    // jour).
    const mots = normTexte(recherche).split(/\s+/).filter(Boolean);
    if (mots.length) {
      liste = liste.filter((f) => {
        const p = f.proforma || {};
        const txt = normTexte(
          `${f.zoneCode} ${f.zoneLibelle} ${f.zoneType} ${f.datFileName} ` +
            `${p.tiers ?? ""} ${p.nomClient ?? ""} ${p.observation ?? ""} ` +
            `${f.date ? new Date(f.date).toLocaleDateString("fr-FR") : ""}`,
        );
        return mots.every((m) => txt.includes(m));
      });
    }
    return liste;
  }, [
    fiches,
    filtreOrigine,
    filtreEmplacement,
    filtreReedition,
    zonesArticle,
    recherche,
  ]);

  const aImprimer = useMemo(
    () => fichesVisibles.filter((f) => !f.printed),
    [fichesVisibles],
  );
  const imprimees = useMemo(
    () => fichesVisibles.filter((f) => f.printed),
    [fichesVisibles],
  );
  const fichesOnglet = onglet === "imprimees" ? imprimees : aImprimer;

  const toutCoche =
    fichesOnglet.length > 0 &&
    fichesOnglet.every((f) => selection.includes(f._id));

  const basculerSelection = (id) =>
    setSelection((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));

  const changerOnglet = (o) => {
    setOnglet(o);
    setSelection([]); // ne jamais agir sur des fiches devenues invisibles
  };

  const appliquerMarquage = async (printed) => {
    if (!selection.length) return;
    try {
      await marquer({
        entrepriseId: selectedEntreprise,
        ids: selection,
        printed,
      }).unwrap();
      setSelection([]);
    } catch {
      /* le poll rafraîchira l'état réel */
    }
  };

  const formatDate = (d) =>
    d
      ? new Date(d).toLocaleString("fr-FR", {
          day: "2-digit",
          month: "2-digit",
          year: "numeric",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "-";

  const handleScan = async () => {
    try {
      const res = await scanFiches(selectedEntreprise).unwrap();
      setScanReport(res?.report || null);
    } catch {
      setScanReport(null);
    }
  };

  // L'impression ne peut pas se faire depuis le serveur (le VPS n'a pas
  // d'imprimante) : on télécharge le PDF sur le poste, l'utilisateur l'imprime
  // ensuite depuis son lecteur PDF.
  const handleDownload = async (fiche) => {
    setPdfErreur("");
    setEnTelechargement(fiche._id);
    const nom =
      fiche.pdfFileName ||
      `fiche ${[fiche.zoneCode, fiche.zoneType].filter(Boolean).join(" ")}.pdf`;
    try {
      await telechargerFichePdf(selectedEntreprise, fiche._id, nom);
    } catch (err) {
      setPdfErreur(err.message || "Téléchargement impossible");
    } finally {
      setEnTelechargement("");
    }
  };

  // Suppression d'une fiche : DÉPLACÉE vers l'écran « Danger » (/admin/danger,
  // super-admin seulement, 07/12/2026) — la route serveur est gardée par le
  // middleware superAdmin.

  const openPdf = (id, ajouts = false) => {
    setPdfErreur("");
    window.open(
      getFichePdfUrl(selectedEntreprise, id, { ajouts }),
      "_blank",
      "noopener",
    );
  };

  return (
    <div className="admin-fiches inv-screen">
      <div className="admin-fiches-header inv-head">
        <h1>
          <HiDocumentReport /> Fiches de contrôle
        </h1>
        <div className="admin-fiches-actions inv-head-actions">
          <Link className="inv-lien" to="/admin/inventaire-dashboard" title="Revenir au tableau de bord de l'inventaire">Tableau de bord</Link>
          <button
            className="btn-icon"
            onClick={refetch}
            disabled={!selectedEntreprise}
            title="Rafraîchir"
          >
            <HiRefresh />
          </button>
        </div>
      </div>

      {!selectedEntreprise ? (
        <div className="admin-fiches-placeholder">
          <HiDocumentReport />
          <p>
            Sélectionnez une société dans l'en-tête pour voir les fiches de
            contrôle.
          </p>
        </div>
      ) : isLoading ? (
        <div className="admin-loading inv-chargement">Chargement…</div>
      ) : !active ? (
        <div className="admin-fiches-placeholder">
          <HiDocumentReport />
          <p>
            Aucun inventaire actif. Initialisez-en un depuis l'écran
            « Progression d'inventaire ».
          </p>
        </div>
      ) : (
        <>
          <div className="fiches-bar">
            <div className="fiches-info">
              <strong>{session?.nom}</strong>
              {session?.dossierDat && (
                <span className="fiches-path">{session.dossierDat}</span>
              )}
            </div>
            <div className="fiches-bar-actions">
              <span className={`watch-pill ${watching ? "on" : "off"}`}>
                <span className="watch-dot" />
                Surveillance {watching ? "active" : "arrêtée"}
              </span>
              <button
                className={watching ? "btn-danger" : "btn-primary"}
                onClick={toggleWatch}
                disabled={starting || stopping}
              >
                {watching ? (
                  <>
                    <HiStop /> Arrêter
                  </>
                ) : (
                  <>
                    <HiPlay /> Démarrer
                  </>
                )}
              </button>
              <button
                className="btn-secondary"
                onClick={handleScan}
                disabled={scanning}
              >
                <HiRefresh /> {scanning ? "Scan…" : "Scanner une fois"}
              </button>
            </div>
          </div>

          {pdfErreur && (
            <div className="fiches-erreur">
              <HiExclamationCircle />
              <span>{pdfErreur}</span>
              <button
                className="scan-report-close"
                onClick={() => setPdfErreur("")}
              >
                ✕
              </button>
            </div>
          )}

          {scanReport && (
            <div className="scan-report">
              <div className="scan-report-head">
                <strong>Diagnostic du dernier scan</strong>
                <button
                  className="scan-report-close"
                  onClick={() => setScanReport(null)}
                >
                  ✕
                </button>
              </div>
              {scanReport.sessions?.length === 0 && (
                <p className="scan-line warn">
                  Aucun inventaire actif détecté côté serveur.
                </p>
              )}
              {scanReport.sessions?.map((s, i) => (
                <div key={i} className="scan-session">
                  <div className="scan-path">📂 {s.dossierDat || "(aucun dossier)"}</div>
                  {s.error && <p className="scan-line err">⚠ {s.error}</p>}
                  {s.ok && s.files.length === 0 && (
                    <p className="scan-line warn">
                      Dossier accessible mais aucun fichier .DAT trouvé dedans.
                    </p>
                  )}
                  {s.files.map((f, j) => (
                    <p key={j} className={`scan-line ${f.status}`}>
                      <code>{f.name}</code> — {f.status}
                      {f.message ? ` : ${f.message}` : ""}
                    </p>
                  ))}
                </div>
              ))}
            </div>
          )}

          {/* ── KPI (08/12/2026) : l'essentiel en gros chiffres avant la
              liste — comptés sur TOUTES les fiches, filtres ignorés.
              CLIQUABLES depuis le Lot 3 (09/12/2026) : ils PILOTENT la liste
              (onglet À imprimer / Imprimées, filtre rééditions) — la rangée
              d'onglets séparée a été fusionnée ici, l'écran passe de 4 barres
              à 3 et plus aucun compteur n'est affiché deux fois. */}
          <div className="fiches-kpis">
            <div className="fiches-kpi">
              <b>{fiches.length}</b>
              <span>fiches</span>
            </div>
            <button
              type="button"
              className={`fiches-kpi attente ${onglet === "a_imprimer" ? "actif" : ""}`}
              onClick={() => changerOnglet("a_imprimer")}
              title="Afficher les fiches à imprimer"
            >
              <b>{fiches.filter((f) => !f.printed).length}</b>
              <span>à imprimer</span>
            </button>
            <button
              type="button"
              className={`fiches-kpi ok ${onglet === "imprimees" ? "actif" : ""}`}
              onClick={() => changerOnglet("imprimees")}
              title="Afficher les fiches déjà imprimées"
            >
              <b>{fiches.filter((f) => f.printed).length}</b>
              <span>imprimées</span>
            </button>
            <button
              type="button"
              className={`fiches-kpi reed ${filtreReedition ? "actif" : ""}`}
              onClick={() => setFiltreReedition((v) => !v)}
              title="N'afficher que les fiches rééditées après un ajout de bipage, une mise à 0 ou une suppression — non imprimées automatiquement"
            >
              <b>{nbReeditions}</b>
              <span>rééditions</span>
            </button>
          </div>

          {/* ── Recherche + filtres origine / emplacement ── */}
          <div className="fiches-filtres">
            <div className="fiches-recherche">
              <HiSearch />
              <input
                type="search"
                placeholder="Rechercher : zone, libellé, emplacement, n° proforma, client, fichier, date… (accents ignorés)"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
                title="Tous les mots saisis doivent être présents — accents et majuscules ignorés. Exemples : « a_1 dock », « 735 », « 12/12/2026 »."
              />
              {recherche && (
                <button
                  type="button"
                  className="fiches-recherche-effacer"
                  onClick={() => setRecherche("")}
                  title="Effacer la recherche"
                >
                  ✕
                </button>
              )}
            </div>
            {/* Recherche par ARTICLE (13/12/2026) : NART ou gencode (douchette
                acceptée) → seules les fiches des zones où l'article a été
                compté restent listées. */}
            <div className="fiches-recherche fiches-recherche-article">
              <HiSearch />
              <input
                type="search"
                placeholder="Article : NART ou gencode…"
                value={articleInput}
                onChange={(e) => setArticleInput(e.target.value)}
                title="Taper un NART ou doucher un gencode : la liste ne garde que les fiches des zones où cet article a été compté (zéros de tête et renvois GENDOUBL gérés)."
              />
              {articleInput && (
                <button
                  type="button"
                  className="fiches-recherche-effacer"
                  onClick={() => setArticleInput("")}
                  title="Effacer la recherche article"
                >
                  ✕
                </button>
              )}
            </div>
            <div className="fiches-chips">
              {FILTRES_ORIGINE.map((fo) => (
                <button
                  key={fo.cle || "toutes"}
                  type="button"
                  className={`fiches-chip ${filtreOrigine === fo.cle ? "on" : ""}`}
                  onClick={() => setFiltreOrigine(fo.cle)}
                >
                  {fo.label} (
                  {fo.cle ? nbParOrigine[fo.cle] : fiches.length})
                </button>
              ))}
              {/* (le filtre « Ajouts / rééditions » est devenu le KPI
                  cliquable « rééditions » ci-dessus — Lot 3) */}
            </div>
            {/* Filtre par EMPLACEMENT (13/12/2026, demande client) : une chip
                par type présent dans les fiches (DOCK, MAGASIN, …), compteur
                inclus — cliquer filtre, re-cliquer retire. Masqué quand les
                fiches ne portent qu'un seul emplacement. */}
            {emplacementsFiches.length > 1 && (
              <div className="fiches-chips fiches-chips-empl">
                <button
                  type="button"
                  className={`fiches-chip ${!filtreEmplacement ? "on" : ""}`}
                  onClick={() => setFiltreEmplacement("")}
                >
                  Tous emplacements
                </button>
                {emplacementsFiches.map(({ type, nb }) => (
                  <button
                    key={type}
                    type="button"
                    className={`fiches-chip ${
                      filtreEmplacement === type ? "on" : ""
                    }`}
                    onClick={() =>
                      setFiltreEmplacement((cur) => (cur === type ? "" : type))
                    }
                  >
                    {type === SANS_TYPE ? "Sans emplacement" : type} ({nb})
                  </button>
                ))}
              </div>
            )}
            <span className="fiches-compteur">
              {fichesOnglet.length} fiche{fichesOnglet.length > 1 ? "s" : ""}{" "}
              affichée{fichesOnglet.length > 1 ? "s" : ""}
              {/* Légende des repères de la colonne Anomalies (Lot 3) : elle
                  n'existait que sur le Détail des bipages alors que les mêmes
                  badges sortent ici. */}
              <AideBulle titre="Que veulent dire D, A, XX, AJ et OK ?">
                <p>
                  <b>D</b> — article compté plusieurs fois sur la fiche
                  (doublon à vérifier).
                </p>
                <p>
                  <b>A</b> — article inconnu du catalogue.
                </p>
                <p>
                  <b>XX</b> — surplus : quantité bipée supérieure au stock
                  théorique.
                </p>
                <p>
                  <b>AJ</b> — lignes issues d'un bipage d'ajout (zone
                  complétée après un premier dépôt) — une provenance, pas une
                  anomalie.
                </p>
                <p>
                  <b>OK</b> — aucune anomalie sur la fiche.
                </p>
              </AideBulle>
            </span>
            {/* Action sur la sélection : rapatriée de l'ancienne rangée
                d'onglets (fusionnée dans les KPI — Lot 3). */}
            {selection.length > 0 && (
              <button
                type="button"
                className="btn-primary fiches-marquer"
                disabled={marquage}
                onClick={() => appliquerMarquage(onglet === "a_imprimer")}
              >
                <HiCheckCircle />{" "}
                {marquage
                  ? "…"
                  : onglet === "a_imprimer"
                    ? `Marquer imprimée${selection.length > 1 ? "s" : ""} (${selection.length})`
                    : `Repasser à imprimer (${selection.length})`}
              </button>
            )}
          </div>

          {/* Résultat de la recherche par article : où l'article a été
              compté — ou « aucun bipage » (le code et l'inventaire font foi). */}
          {articleCode && (
            <div
              className={`fiches-article-resultat${
                rechercheArticle && !rechercheArticle.zones?.length
                  ? " vide"
                  : ""
              }`}
            >
              {articleFetching && !rechercheArticle ? (
                <>Recherche de l'article « {articleCode} »…</>
              ) : rechercheArticle ? (
                rechercheArticle.zones.length ? (
                  <>
                    Article{" "}
                    <b>
                      {rechercheArticle.article?.designation || articleCode}
                    </b>
                    {rechercheArticle.article?.nart
                      ? ` (NART ${rechercheArticle.article.nart})`
                      : ""}{" "}
                    — compté dans {rechercheArticle.zones.length} zone
                    {rechercheArticle.zones.length > 1 ? "s" : ""} :{" "}
                    {rechercheArticle.zones
                      .map(
                        (z) =>
                          `${z.zoneCode}${z.zoneType ? ` (${z.zoneType})` : ""} : ${z.qte}`,
                      )
                      .join(" · ")}
                    . Seules les fiches de ces zones sont listées.
                  </>
                ) : (
                  <>
                    Aucun bipage pour « {articleCode} » sur cet inventaire
                    {rechercheArticle.article?.found
                      ? ` (${rechercheArticle.article.designation})`
                      : " — code inconnu du catalogue"}
                    .
                  </>
                )
              ) : null}
            </div>
          )}

          <div className="admin-fiches-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>
                    <input
                      type="checkbox"
                      checked={toutCoche}
                      title="Tout cocher"
                      onChange={() =>
                        setSelection(
                          toutCoche ? [] : fichesOnglet.map((f) => f._id),
                        )
                      }
                    />
                  </th>
                  <th>Zone</th>
                  <th>Origine</th>
                  <th>Date</th>
                  <th>Lignes</th>
                  <th>Anomalies</th>
                  <th>Impression</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {fichesOnglet.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="no-data">
                      {fiches.length === 0
                        ? "Aucune fiche pour l'instant. Les .DAT déposés dans le dossier de l'inventaire seront traités automatiquement."
                        : onglet === "imprimees"
                          ? "Aucune fiche imprimée sur cette sélection."
                          : "Aucune fiche à imprimer sur cette sélection."}
                    </td>
                  </tr>
                ) : (
                  fichesOnglet.map((f) => (
                    <tr
                      key={f._id}
                      /* Bord gauche coloré par statut d'impression
                         (08/12/2026) : vert = imprimée, rouge = erreur,
                         ambre = à imprimer / en attente. */
                      className={`fc-ligne ${
                        f.printed
                          ? "fc-imprimee"
                          : f.printError
                            ? "fc-erreur"
                            : "fc-attente"
                      }`}
                    >
                      <td>
                        <input
                          type="checkbox"
                          checked={selection.includes(f._id)}
                          onChange={() => basculerSelection(f._id)}
                        />
                      </td>
                      <td>
                        {/* Code de zone CLIQUABLE (15/12/2026, demande
                            client) : ouvre dans un NOUVEL ONGLET le Détail
                            des bipages filtré sur cette zone — même lien
                            croisé ?zone=&type= que partout ailleurs. */}
                        {f.zoneCode ? (
                          <a
                            className="zone-code zone-code-lien"
                            href={`/admin/bipages?zone=${encodeURIComponent(
                              f.zoneCode,
                            )}${
                              f.zoneType
                                ? `&type=${encodeURIComponent(f.zoneType)}`
                                : ""
                            }`}
                            target="_blank"
                            rel="noopener noreferrer"
                            title={`Ouvrir le détail des bipages de la zone ${f.zoneCode} dans un nouvel onglet`}
                          >
                            {f.zoneCode}
                          </a>
                        ) : (
                          <span className="zone-code">—</span>
                        )}
                        {f.zoneLibelle && (
                          <span className="zone-lib">{f.zoneLibelle}</span>
                        )}
                        {/* Marque de réédition figée sur la fiche (watcher) :
                            le même texte rouge que le sous-titre du PDF. */}
                        {f.reedition && (
                          <span
                            className="zone-reedition"
                            title="Cette fiche remplace une fiche déjà éditée (ajout de bipage, mise à 0 ou suppression). Elle n'est pas imprimée automatiquement : aperçu / téléchargement ici, ou impression magasin (🖨)."
                          >
                            {f.reedition}
                          </span>
                        )}
                        {/* Fiche issue d'une proforma : client et observation
                            du document ERP, résolus par le serveur. */}
                        {f.proforma && (
                          <>
                            <span className="zone-client">
                              Client {f.proforma.tiers ?? "?"}
                              {f.proforma.nomClient
                                ? ` — ${f.proforma.nomClient}`
                                : ""}
                            </span>
                            {f.proforma.observation && (
                              <span
                                className="zone-obs"
                                title={f.proforma.observation}
                              >
                                « {f.proforma.observation} »
                              </span>
                            )}
                          </>
                        )}
                      </td>
                      <td>
                        {origineFiche(f) === "imports" ? (
                          <span
                            className="fiches-origine proforma"
                            title="Fiche groupée de la zone : cumul de toutes les proformas / fichiers Excel intégrés (le libellé liste les documents)"
                          >
                            Imports
                          </span>
                        ) : (
                          <span className="fiches-origine dat">Collecteur</span>
                        )}
                      </td>
                      <td>{formatDate(f.date)}</td>
                      <td className="num-cell">{f.stats?.total ?? 0}</td>
                      <td>
                        <div className="badges">
                          {f.stats?.doublons > 0 && (
                            <span className="badge badge-d" title="Doublons">
                              D {f.stats.doublons}
                            </span>
                          )}
                          {f.stats?.attention > 0 && (
                            <span
                              className="badge badge-a"
                              title="Articles inconnus du catalogue"
                            >
                              A {f.stats.attention}
                            </span>
                          )}
                          {f.stats?.excedent > 0 && (
                            <span
                              className="badge badge-xx"
                              title="Surplus de stock : quantité bipée supérieure au stock théorique"
                            >
                              XX {f.stats.excedent}
                            </span>
                          )}
                          {/* AJ = lignes issues d'un bipage d'AJOUT : une
                              provenance, pas une anomalie — n'empêche pas OK. */}
                          {f.stats?.ajouts > 0 && (
                            <span
                              className="badge badge-aj"
                              title="Lignes issues d'un bipage d'AJOUT (zone complétée après un premier dépôt)"
                            >
                              AJ {f.stats.ajouts}
                            </span>
                          )}
                          {!f.stats?.doublons &&
                            !f.stats?.attention &&
                            !f.stats?.excedent && (
                              <span className="badge badge-ok">OK</span>
                            )}
                        </div>
                      </td>
                      <td>
                        {f.printed ? (
                          <span className="print-ok">
                            <HiCheckCircle /> Imprimée
                          </span>
                        ) : f.printError ? (
                          <span className="print-err" title={f.printError}>
                            <HiExclamationCircle /> Erreur
                          </span>
                        ) : f.reprintRequested ? (
                          <span
                            className="print-wait"
                            title="Impression demandée : c'est l'agent local (poste imprimante) qui l'exécute à son prochain passage. Si ce statut persiste, vérifier que l'agent tourne et qu'il est à jour."
                          >
                            <HiClock /> Envoi imprimante…
                          </span>
                        ) : estReedition(f) ? (
                          <span
                            className="print-wait"
                            title="Les rééditions (ajout de bipage, mise à 0, suppression) ne sont plus imprimées automatiquement : téléchargez le PDF ou demandez l'impression magasin (🖨)."
                          >
                            <HiClock /> Non imprimée (réédition)
                          </span>
                        ) : (
                          <span className="print-wait">
                            <HiClock /> En attente
                          </span>
                        )}
                      </td>
                      <td>
                        <div className="row-actions">
                          <button
                            className="btn-icon"
                            onClick={() => openPdf(f._id)}
                            title="Aperçu du PDF"
                          >
                            <HiEye />
                          </button>
                          <button
                            className="btn-icon"
                            onClick={() => handleDownload(f)}
                            disabled={enTelechargement === f._id}
                            title="Télécharger le PDF (à imprimer depuis le poste)"
                          >
                            <HiDownload />
                          </button>
                          <button
                            className="btn-icon"
                            onClick={() => handleReprint(f)}
                            disabled={
                              enImpression === f._id || f.reprintRequested
                            }
                            title={
                              f.reprintRequested
                                ? "Impression déjà demandée : l'agent local va la sortir"
                                : "Imprimer sur l'imprimante du magasin (exécuté par l'agent d'impression local)"
                            }
                          >
                            <HiPrinter />
                          </button>
                          {/* AJOUTS SEULS : uniquement quand la fiche porte
                              des lignes de bipage d'ajout — PDF partiel,
                              N° de ligne d'origine conservés. */}
                          {(f.stats?.ajouts || 0) > 0 && (
                            <>
                              <button
                                className="btn-icon btn-aj"
                                onClick={() => openPdf(f._id, true)}
                                title={`Aperçu des lignes AJOUTÉES seulement (${f.stats.ajouts} ligne${f.stats.ajouts > 1 ? "s" : ""})`}
                              >
                                <HiEye />
                                <span className="aj-tag">AJ</span>
                              </button>
                              <button
                                className="btn-icon btn-aj"
                                onClick={() => handleReprint(f, true)}
                                disabled={
                                  enImpression === f._id || f.reprintRequested
                                }
                                title={
                                  f.reprintRequested
                                    ? "Impression déjà demandée : l'agent local va la sortir"
                                    : `Imprimer au magasin les lignes AJOUTÉES seulement (${f.stats.ajouts} ligne${f.stats.ajouts > 1 ? "s" : ""})`
                                }
                              >
                                <HiPrinter />
                                <span className="aj-tag">AJ</span>
                              </button>
                            </>
                          )}
                          {/* La suppression d'une fiche vit désormais sur
                              l'écran « Danger » (super-admin seulement). */}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};

export default AdminFichesControleScreen;