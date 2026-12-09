// src/screens/admin/AdminSuiviInventaireScreen.jsx
//
// SUIVI INVENTAIRE — écran d'affichage mural (TV / grand écran) de
// l'inventaire actif : avancement global et avancement PAR EMPLACEMENT
// (les types portés par les fiches d'inventaire : magasin, dock, réserve…).
//
// Pensé pour tourner sans personne au clavier :
//   - rafraîchissement AUTOMATIQUE par polling (aucun rechargement de page) ;
//   - bouton « Plein écran » (API Fullscreen du navigateur, Échap pour sortir) ;
//   - typographie en clamp() : lisible de loin une fois en plein écran.
// Aucune action n'est possible ici — c'est une vitrine, le pilotage reste sur
// l'écran Progression.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  HiPresentationChartBar,
  HiClipboardCheck,
  HiArrowsExpand,
  HiViewGrid,
  HiX,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { useGetActiveSessionQuery } from "../../slices/inventaireZoneApiSlice";
import {
  useGetSuiviBipageQuery,
  useGetAgentsInventaireQuery,
} from "../../slices/inventaireCollecteApiSlice";
import { useGetMyEntreprisesQuery } from "../../slices/entrepriseApiSlice";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { getSocket } from "../../socketClient";
import Horloge from "../../components/Global/Horloge";
import {
  PHASES,
  ETAPES,
  PHASE_META,
  STATUTS,
  ORDRE_STATUTS,
  calculerProgression,
  progressionParEmplacement,
  calculerEtaEtapes,
} from "../../utils/progressionInventaire";
import "./AdminSuiviInventaireScreen.css";

// Polling un peu plus lent que les écrans de pilotage : l'écran tourne toute
// la journée, 10 s suffisent largement pour un mur d'affichage.
const POLL = 10000;

// Le suivi bipage (« Zones en cours de bipage ») et les agents (top 3 par
// phase) sont plus lourds que /active — ils relisent les collectes — : on les
// sonde un peu moins souvent. 15 s reste imperceptible sur un mur d'affichage,
// et le top est EN PLUS resynchronisé dès que la progression bouge (voir le
// useEffect sur `global.faites`) : valider un coupon se voit sans recharger.
const POLL_BIPAGE = 15000;
const POLL_AGENTS = 15000;

// Durées : minutes tant que c'est lisible, puis heures — même règle que les
// autres écrans de suivi.
const fmtDuree = (ms) => {
  if (!Number.isFinite(ms) || ms <= 0) return "—";
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const reste = min % 60;
  if (h < 24) return reste ? `${h} h ${reste} min` : `${h} h`;
  return `${Math.floor(h / 24)} j ${h % 24} h`;
};

// Durée relative « vivante » : en dessous de la minute, « il y a 0 min » n'a
// pas de sens — on dit « à l'instant ».
const fmtDepuis = (ms) =>
  !Number.isFinite(ms) || ms < 0
    ? "—"
    : ms < 60000
      ? "à l'instant"
      : `il y a ${fmtDuree(ms)}`;

/** Anneau SVG de pourcentage (l'élément central du mur d'affichage). */
const AnneauPct = ({ pct, size = 180 }) => {
  const stroke = Math.max(10, Math.round(size * 0.07));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  return (
    <svg
      className="si-ring"
      viewBox={`0 0 ${size} ${size}`}
      role="img"
      aria-label={`Avancement global ${pct}%`}
    >
      <circle
        className="si-ring-bg"
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
      />
      <circle
        className="si-ring-val"
        cx={size / 2}
        cy={size / 2}
        r={r}
        strokeWidth={stroke}
        strokeDasharray={c}
        strokeDashoffset={c * (1 - pct / 100)}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
      />
      <text
        className="si-ring-text"
        x="50%"
        y="50%"
        dominantBaseline="central"
        textAnchor="middle"
      >
        {pct}%
      </text>
    </svg>
  );
};

const AdminSuiviInventaireScreen = () => {
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";
  const [fullscreen, setFullscreen] = useState(false);
  // NOTIFICATIONS « bipage d'AJOUT » (08/12/2026, demande client) : quand un
  // agent re-bipe une zone déjà déposée, l'événement socket « complement »
  // porte zone + agent — on l'affiche en toast ~30 s (3 max à l'écran).
  const [alertesComplement, setAlertesComplement] = useState([]);
  // Minute courante (pour les durées relatives / ETA). Le tick est à la
  // seconde mais le setState renvoie la MÊME valeur tant que la minute n'a
  // pas changé : React saute alors le re-rendu — l'écran entier ne se
  // redessine plus qu'une fois par minute, l'horloge affichée étant un
  // composant autonome (<Horloge />).
  const [minute, setMinute] = useState(() => Math.floor(Date.now() / 60000));

  const { data: entreprises } = useGetMyEntreprisesQuery();
  const entrepriseObj = entreprises?.find((e) => e._id === selectedEntreprise);

  const {
    data: activeData,
    isLoading,
    refetch: refetchSession,
  } = useGetActiveSessionQuery(selectedEntreprise, {
    skip: !selectedEntreprise,
    pollingInterval: selectedEntreprise ? POLL : 0,
  });

  // Les collectes (dont celles encore ouvertes) pour « Zones en cours de
  // bipage ».
  const { data: bipageData, refetch: refetchBipage } = useGetSuiviBipageQuery(
    { entrepriseId: selectedEntreprise },
    {
      skip: !selectedEntreprise,
      pollingInterval: selectedEntreprise ? POLL_BIPAGE : 0,
    },
  );

  // Les agents de l'inventaire (compteur de phases par agent) pour le top 3.
  const { data: agentsData, refetch: refetchAgents } =
    useGetAgentsInventaireQuery(
      { entrepriseId: selectedEntreprise },
      {
        skip: !selectedEntreprise,
        pollingInterval: selectedEntreprise ? POLL_AGENTS : 0,
      },
    );

  // Phase 05 (07/12/2026) : un même événement (coupon validé, dépôt)
  // déclenchait DEUX refetch d'agents-inventaire — un par le socket, puis un
  // second par l'effet sur `totalPhasesFaites` quand /active revenait.
  // Coalescence sur 2 s : le PREMIER appel part immédiatement, les suivants
  // sont regroupés en UN appel de queue — aucune information perdue, même
  // fraîcheur perçue, moitié moins d'appels sur la route la plus lourde de
  // l'écran. Même convention de délai que le débounce du type « scan ».
  const agentsCoalesce = useRef({ dernier: 0, timer: null });
  const refetchAgentsCoalesce = useCallback(() => {
    const etat = agentsCoalesce.current;
    const depuis = Date.now() - etat.dernier;
    if (depuis >= 2000) {
      etat.dernier = Date.now();
      refetchAgents();
      return;
    }
    if (etat.timer) return;
    etat.timer = setTimeout(() => {
      etat.timer = null;
      etat.dernier = Date.now();
      refetchAgents();
    }, 2000 - depuis);
  }, [refetchAgents]);
  useEffect(
    () => () => {
      if (agentsCoalesce.current.timer)
        clearTimeout(agentsCoalesce.current.timer);
    },
    [],
  );

  const session = activeData?.active || null;
  const zones = useMemo(() => session?.zones || [], [session]);

  // Avancement global + ventilation par emplacement, recalculés sur les mêmes
  // règles que le serveur (une zone = 4 étapes depuis le 01/12/2026 : les
  // 3 phases scannées + la vérification contrôle, neutralisées exclues).
  const verifications = session?.verificationsControle;
  const global = useMemo(
    () => calculerProgression(zones, verifications),
    [zones, verifications],
  );
  const parEmplacement = useMemo(
    () => progressionParEmplacement(zones, verifications),
    [zones, verifications],
  );

  // ── Temps réel par socket ──
  // Le backend émet `inventaire:maj` à chaque changement (phase validée,
  // collecte ouverte/déposée, ligne bipée, init/annulation). On rafraîchit les
  // requêtes concernées À LA SECONDE ; le polling ci-dessus reste le filet
  // (reconnexion socket, et prod : le watcher tourne dans le process
  // print-agent qui n'a pas de socket vers les navigateurs).
  // ⚠️ Le type "scan" arrive à chaque bip d'article : il est DÉBOUNCÉ (2 s)
  // et ne relance que le suivi bipage — sans ça, dix agents qui bipent
  // déclencheraient une rafale de requêtes lourdes.
  useEffect(() => {
    if (!selectedEntreprise) return undefined;
    const socket = getSocket();
    let timerScan = null;
    const onMaj = (evt) => {
      if (!evt || String(evt.entrepriseId) !== String(selectedEntreprise))
        return;
      if (evt.type === "scan") {
        if (timerScan) return;
        timerScan = setTimeout(() => {
          timerScan = null;
          refetchBipage();
        }, 2000);
        return;
      }
      // Bipage d'AJOUT : toast en plus du rafraîchissement — la zone entre
      // aussi dans « Zones en cours de bipage » (carte marquée complément).
      if (evt.type === "complement" && evt.zoneCode) {
        const id = `${evt.at || Date.now()}-${evt.zoneCode}`;
        setAlertesComplement((prev) => [
          ...prev.slice(-2),
          {
            id,
            zoneCode: evt.zoneCode,
            zoneType: evt.zoneType || "",
            zoneLibelle: evt.zoneLibelle || "",
            agent: evt.agent || "",
          },
        ]);
        setTimeout(
          () =>
            setAlertesComplement((prev) => prev.filter((a) => a.id !== id)),
          30000,
        );
      }
      refetchSession();
      refetchBipage();
      refetchAgentsCoalesce();
    };
    socket.on("inventaire:maj", onMaj);
    return () => {
      socket.off("inventaire:maj", onMaj);
      if (timerScan) clearTimeout(timerScan);
    };
  }, [selectedEntreprise, refetchSession, refetchBipage, refetchAgentsCoalesce]);

  // Une phase vient d'être validée quelque part : le total de phases faites a
  // bougé dans /active (sondé toutes les 10 s), donc les compteurs par agent
  // ont forcément bougé aussi. On resynchronise le top IMMÉDIATEMENT plutôt
  // que d'attendre le prochain tick de POLL_AGENTS — c'est ce qui rend le
  // podium vivant sans jamais recharger la page. Le premier rendu est ignoré :
  // la requête initiale part déjà toute seule.
  const totalPhasesFaites = global.faites;
  const premierSyncAgents = useRef(true);
  useEffect(() => {
    if (premierSyncAgents.current) {
      premierSyncAgents.current = false;
      return;
    }
    if (!selectedEntreprise) return;
    refetchAgentsCoalesce();
  }, [totalPhasesFaites, selectedEntreprise, refetchAgentsCoalesce]);

  // `minute` vient directement du state (voir plus haut) : les durées
  // relatives et l'ETA n'ont pas besoin de bouger à la seconde.

  // ── Projection de fin ──
  // Date de complétion d'une zone = le moment où sa DERNIÈRE phase a été faite
  // (max des trois `at`). Le rythme est pris sur les 7 derniers jours
  // calendaires, jours creux compris : c'est une date calendaire qu'on
  // projette, un week-end sans comptage retarde réellement la fin. Repli sur
  // le rythme depuis le début quand la semaine écoulée est vide.
  // AFFINÉE le 09/12/2026 (même logique PARTAGÉE que le dashboard,
  // calculerEtaEtapes) : chaque étape — vérification contrôle INCLUSE — a son
  // rythme 7 jours propre, la fin estimée est celle de l'étape GOULOT.
  // Projection sans arrondi au jour : la fraction donne l'heure affichée.
  const eta = useMemo(() => {
    const actives = zones.filter((z) => !z.neutralisee);
    if (!actives.length) return null;
    const maintenant = minute * 60000;
    const { parEtape, goulot, terminee, enAttente } = calculerEtaEtapes(
      actives,
      verifications,
      maintenant,
    );
    if (terminee) return { terminee: true };
    if (enAttente) return { enAttente: true };
    if (!goulot || !Number.isFinite(goulot.jours) || goulot.jours > 365)
      return { goulot, horsPortee: true };
    return {
      goulot,
      parEtape,
      date: new Date(maintenant + goulot.jours * 24 * 3600 * 1000),
    };
  }, [zones, verifications, minute]);

  // ETA PAR EMPLACEMENT (09/12/2026, demande client) : chaque emplacement a
  // SA vitesse — même calcul par étape, sur les seules zones du type. La
  // tuile affiche la fin estimée de chaque phase et celle de l'emplacement.
  const etaParEmplacement = useMemo(() => {
    const maintenant = minute * 60000;
    const groupes = new Map();
    for (const z of zones) {
      const k = String(z?.type || "").trim();
      if (!groupes.has(k)) groupes.set(k, []);
      groupes.get(k).push(z);
    }
    const m = new Map();
    for (const [k, lot] of groupes)
      m.set(k, calculerEtaEtapes(lot, verifications, maintenant));
    return m;
  }, [zones, verifications, minute]);

  // ── En zone maintenant ──
  // Les collectes encore OUVERTES sur un collecteur : qui est en zone, depuis
  // quand, et depuis combien de temps plus rien n'a été scanné — une zone
  // longtemps silencieuse est souvent une zone oubliée (son verrou empêche les
  // autres de la reprendre). Activité la plus récente d'abord.
  const zonesEnCours = useMemo(() => {
    const maintenant = minute * 60000;
    return (bipageData?.bipages || [])
      .filter((b) => b.status === "en_cours" && !b.annulee)
      .map((b) => {
        const dernierEvt = b.dernierScanAt || b.debutAt;
        const silenceMs = dernierEvt
          ? maintenant - new Date(dernierEvt).getTime()
          : null;
        // Rythme de CE bipage : articles comptés par minute ACTIVE (le temps
        // actif du suivi, pauses > 3 min exclues — demande client du
        // 08/12/2026). Affiché seulement après 1 min d'activité réelle : un
        // ratio sur 10 secondes de scan n'informe personne.
        const actifMs = Number(b.tempsActifMs) || 0;
        const rythmeParMin =
          actifMs >= 60000 && (b.totalArticles || 0) > 0
            ? (b.totalArticles || 0) / (actifMs / 60000)
            : null;
        return {
          ...b,
          ouvertureMs: b.debutAt
            ? maintenant - new Date(b.debutAt).getTime()
            : null,
          silenceMs,
          rythmeParMin,
          aScanne: !!b.dernierScanAt,
          etat:
            silenceMs != null && silenceMs < 5 * 60000
              ? "actif"
              : silenceMs != null && silenceMs >= 30 * 60000
                ? "silence"
                : "pause",
        };
      })
      .sort((a, b) => (a.silenceMs ?? Infinity) - (b.silenceMs ?? Infinity));
  }, [bipageData, minute]);

  // ── Top 3 des agents par phase ──
  // Qui a validé le plus de zones dans chaque phase (crédit du coupon :
  // `zone.<phase>.by`, la même source que le récap de progression). Les agents
  // à zéro ne sont pas listés — un podium vide vaut mieux qu'un podium forcé.
  const topParPhase = useMemo(() => {
    const agents = agentsData?.agents || [];
    const tops = {};
    for (const ph of PHASES) {
      tops[ph] = agents
        .filter((a) => (a.phases?.[ph] || 0) > 0)
        .sort(
          (x, y) =>
            (y.phases[ph] || 0) - (x.phases[ph] || 0) ||
            x.nom.localeCompare(y.nom),
        )
        .slice(0, 3)
        .map((a) => ({ nom: a.nom, nb: a.phases[ph] }));
    }
    return tops;
  }, [agentsData]);

  // Tick : à la seconde, mais le re-rendu n'a lieu qu'au changement de minute
  // (setState à valeur identique = re-rendu sauté par React).
  useEffect(() => {
    const t = setInterval(
      () => setMinute(Math.floor(Date.now() / 60000)),
      1000,
    );
    return () => clearInterval(t);
  }, []);

  // Plein écran : on suit l'état réel du navigateur (Échap, F11…) plutôt que
  // notre propre booléen — c'est `fullscreenchange` qui fait foi.
  // ⚠️ Le plein écran est demandé sur `document.documentElement`, PAS sur le
  // div de l'écran : un élément démonté par la navigation fait sortir le
  // navigateur du mode, alors que la racine survit au changement de route —
  // c'est ce qui permet de basculer Suivi ↔ Récap sans quitter le plein écran
  // (le bouton « Récap zones » du bandeau). L'écran se superpose alors au
  // layout via `.si-fs` (position fixed). Préfixes webkit : la borne du récap
  // est un iPad, et on peut arriver ici depuis elle.
  // L'appel immédiat de onChange couvre l'arrivée DEPUIS l'autre écran déjà
  // en plein écran (aucun `fullscreenchange` ne sera émis au montage).
  useEffect(() => {
    const onChange = () => {
      const el =
        document.fullscreenElement || document.webkitFullscreenElement || null;
      setFullscreen(el === document.documentElement);
    };
    onChange();
    document.addEventListener("fullscreenchange", onChange);
    document.addEventListener("webkitfullscreenchange", onChange);
    return () => {
      document.removeEventListener("fullscreenchange", onChange);
      document.removeEventListener("webkitfullscreenchange", onChange);
    };
  }, []);

  const toggleFullscreen = () => {
    const actif =
      document.fullscreenElement || document.webkitFullscreenElement;
    if (actif) {
      (document.exitFullscreen || document.webkitExitFullscreen)?.call(
        document,
      );
    } else {
      const el = document.documentElement;
      (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
    }
  };

  return (
    <div className={`suivi-inv${fullscreen ? " si-fs" : ""}`}>
      {/* Toasts « bipage d'AJOUT » : par-dessus tout, lisibles de loin. */}
      {alertesComplement.length > 0 && (
        <div className="si-toasts" role="status" aria-live="polite">
          {alertesComplement.map((a) => (
            <div key={a.id} className="si-toast">
              <span className="si-toast-titre">⚠ Bipage d'AJOUT</span>
              <span className="si-toast-corps">
                Zone <b>{a.zoneCode}</b>
                {a.zoneType ? ` (${a.zoneType})` : ""}
                {a.zoneLibelle ? ` — ${a.zoneLibelle}` : ""} re-bipée
                {a.agent ? (
                  <>
                    {" "}
                    par <b>{a.agent}</b>
                  </>
                ) : null}{" "}
                : ses bipages s'ajouteront au comptage déjà déposé.
              </span>
              <button
                type="button"
                className="si-toast-fermer"
                onClick={() =>
                  setAlertesComplement((prev) =>
                    prev.filter((x) => x.id !== a.id),
                  )
                }
                aria-label="Fermer la notification"
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      {/* Bandeau : identité + horloge + plein écran */}
      <div className="si-topbar">
        <h1>
          <HiPresentationChartBar /> Suivi inventaire
          {entrepriseObj?.trigramme && (
            <span className="si-societe">{entrepriseObj.trigramme}</span>
          )}
        </h1>
        <div className="si-topbar-right">
          <span
            className="si-live"
            title={`Actualisation automatique toutes les ${POLL / 1000} s`}
          >
            <i /> en direct
          </span>
          <Horloge className="si-horloge" />
          {/* Bascule vers le Récap par zone SANS quitter le plein écran :
              navigation react-router, le documentElement reste fullscreen. */}
          {/* Sur téléphone (≤ 480 px) ces deux boutons passent en icône seule
              (le libellé est masqué en CSS, le title reste). */}
          <Link
            className="si-fs-btn"
            to="/admin/recap-zones"
            title="Basculer sur le Récap par zone (le plein écran est conservé)"
            aria-label="Récap zones"
          >
            <HiViewGrid /> <span className="si-fs-btn-txt">Récap zones</span>
          </Link>
          <button
            className="si-fs-btn"
            onClick={toggleFullscreen}
            title={
              fullscreen
                ? "Quitter le plein écran (Échap)"
                : "Afficher en plein écran (pour un écran mural)"
            }
            aria-label={
              fullscreen ? "Quitter le plein écran" : "Plein écran"
            }
          >
            {fullscreen ? <HiX /> : <HiArrowsExpand />}
            <span className="si-fs-btn-txt">
              {fullscreen ? "Quitter" : "Plein écran"}
            </span>
          </button>
        </div>
      </div>

      {!selectedEntreprise ? (
        <div className="si-placeholder">
          <HiPresentationChartBar />
          <p>Sélectionnez une société dans l'en-tête pour suivre son
            inventaire.</p>
        </div>
      ) : isLoading && !session ? (
        <div className="si-placeholder">Chargement…</div>
      ) : !session ? (
        <div className="si-placeholder">
          <HiClipboardCheck />
          <p>Aucun inventaire actif pour {entrepriseObj?.trigramme}.</p>
          {!fullscreen && (
            <Link className="btn-primary" to="/admin/inventaire-progression">
              Initialiser un inventaire
            </Link>
          )}
        </div>
      ) : (
        <>
          {/* ── Avancement global ── */}
          <div className="si-global">
            <AnneauPct pct={global.pct} />
            <div className="si-global-infos">
              <div className="si-session-nom">{session.nom}</div>
              <div className="si-global-detail">
                {global.faites}/{global.totalPhases} phases validées ·{" "}
                {global.totalZones} zone{global.totalZones > 1 ? "s" : ""}
                {global.zonesNeutralisees > 0 &&
                  ` (+${global.zonesNeutralisees} neutralisée${
                    global.zonesNeutralisees > 1 ? "s" : ""
                  })`}
              </div>
              {/* Détail par étape, en barres : les 3 phases scannées + la
                  vérification contrôle (marquée depuis le Détail des bipages). */}
              <div className="si-global-phases">
                {ETAPES.map((ph) => (
                  <div key={ph} className="si-phase">
                    <div className="si-phase-head">
                      <span>{PHASE_META[ph].label}</span>
                      <span>
                        {global.parPhase[ph].faites}/{global.parPhase[ph].total}{" "}
                        · {global.parPhase[ph].pct}%
                      </span>
                    </div>
                    <div className="si-track">
                      <div
                        className="si-fill"
                        style={{
                          width: `${global.parPhase[ph].pct}%`,
                          background: PHASE_META[ph].color,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              {/* Zones par statut : la lecture « combien reste-t-il ? ». */}
              <div className="si-statuts">
                {ORDRE_STATUTS.map((k) => (
                  <span key={k} className="si-statut">
                    <i style={{ background: STATUTS[k].color }} />
                    <b>{global.parStatut[k]}</b> {STATUTS[k].label.toLowerCase()}
                  </span>
                ))}
              </div>
              {/* Projection de fin : LE chiffre mobilisateur du mur. */}
              {eta && (
                <div
                  className="si-eta"
                  title="Projection PAR ÉTAPE : chaque étape (papillonnage, bipage, contrôle, vérification) a son propre rythme sur les 7 derniers jours (jours creux compris) — la fin estimée est celle de l'étape qui finira en DERNIER : l'étape limitante."
                >
                  {eta.terminee ? (
                    <>Toutes les zones sont complètes et vérifiées.</>
                  ) : eta.enAttente ? (
                    <>
                      Fin estimée : calculée dès les premières étapes
                      horodatées.
                    </>
                  ) : eta.horsPortee ? (
                    <>
                      Impossible d'estimer une fin :{" "}
                      <b>{eta.goulot?.label || "une étape"}</b> est à l'arrêt.
                    </>
                  ) : (
                    <>
                      Fin estimée{" "}
                      <b>
                        {eta.date.toLocaleDateString("fr-FR", {
                          weekday: "long",
                          day: "numeric",
                          month: "long",
                        })}{" "}
                        vers{" "}
                        {eta.date.toLocaleTimeString("fr-FR", {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </b>{" "}
                      — limitante : <b>{eta.goulot.label}</b> (
                      {eta.goulot.restantes} zone
                      {eta.goulot.restantes > 1 ? "s" : ""} à{" "}
                      {eta.goulot.rythme.toLocaleString("fr-FR", {
                        maximumFractionDigits: 1,
                      })}
                      /jour)
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* ── Avancement par emplacement ── */}
          <div className="si-empl-grid">
            {parEmplacement.map((t) => {
              // ETA de CET emplacement (sa vitesse à lui, calcul partagé).
              const etEmpl = etaParEmplacement.get(t.key) || null;
              return (
              <div key={t.key || "__sans__"} className="si-empl-card">
                <div className="si-empl-head">
                  <span className="si-empl-nom">
                    {t.key || "Sans emplacement"}
                  </span>
                  <span className="si-empl-pct">{t.pct}%</span>
                </div>
                <div className="si-track si-track-lg">
                  <div
                    className="si-fill"
                    style={{ width: `${t.pct}%` }}
                  />
                </div>
                <div className="si-empl-detail">
                  {t.faites}/{t.totalPhases} phases · {t.totalZones} zone
                  {t.totalZones > 1 ? "s" : ""}
                </div>
                {/* Fin estimée DE L'EMPLACEMENT (09/12/2026) : son étape
                    goulot, à sa vitesse propre. */}
                {etEmpl && (
                  <div className="si-empl-eta">
                    {etEmpl.terminee ? (
                      <>Terminé ✓</>
                    ) : etEmpl.enAttente ? (
                      <>En attente des premières étapes…</>
                    ) : etEmpl.goulot?.date ? (
                      <>
                        Fin estimée{" "}
                        <b>
                          {etEmpl.goulot.date.toLocaleDateString("fr-FR", {
                            day: "2-digit",
                            month: "2-digit",
                          })}
                        </b>{" "}
                        · limitante : {etEmpl.goulot.label}
                      </>
                    ) : (
                      <>
                        Fin inestimable — {etEmpl.goulot?.label || "une étape"}{" "}
                        à l'arrêt
                      </>
                    )}
                  </div>
                )}
                {/* Avancement PAR PHASE de l'emplacement, en POURCENTAGE avec
                    le même code couleur que le détail global (demande client
                    du 08/12/2026) : mini-barres au lieu des simples compteurs
                    « faites/total ». */}
                <div className="si-empl-phases">
                  {ETAPES.map((ph) => (
                    <div
                      key={ph}
                      className="si-empl-phase-ligne"
                      title={`${PHASE_META[ph].label} : ${t.parPhase[ph].faites}/${t.parPhase[ph].total} zone(s)`}
                    >
                      <span
                        className="si-empl-phase-nom"
                        style={{ color: PHASE_META[ph].color }}
                      >
                        {PHASE_META[ph].label}
                      </span>
                      <div className="si-track si-track-sm">
                        <div
                          className="si-fill"
                          style={{
                            width: `${t.parPhase[ph].pct}%`,
                            background: PHASE_META[ph].color,
                          }}
                        />
                      </div>
                      <span className="si-empl-phase-pct">
                        {t.parPhase[ph].pct}%
                      </span>
                      {/* Fin estimée de LA phase sur CET emplacement. */}
                      <span className="si-empl-phase-eta">
                        {(() => {
                          const e = etEmpl?.parEtape?.find(
                            (x) => x.cle === ph,
                          );
                          if (!e) return "";
                          if (e.restantes <= 0) return "✓";
                          if (e.date)
                            return `fin ${e.date.toLocaleDateString("fr-FR", {
                              day: "2-digit",
                              month: "2-digit",
                            })}`;
                          return "—";
                        })()}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              );
            })}
          </div>

          {/* ── Top 3 des agents par phase ──
              Un podium par phase (papillonnage / comptage / contrôle), compté
              en zones validées. L'émulation douce du mur d'affichage : chacun
              voit où il en est, personne n'est pointé du doigt — seuls les
              trois premiers apparaissent. */}
          <div className="si-top-section">
            <div className="si-live-titre">Top agents par phase</div>
            <div className="si-top-grid">
              {PHASES.map((ph) => (
                <div key={ph} className="si-top-card">
                  <div
                    className="si-top-head"
                    style={{ color: PHASE_META[ph].color }}
                  >
                    <i style={{ background: PHASE_META[ph].color }} />
                    {PHASE_META[ph].label}
                  </div>
                  {!topParPhase[ph]?.length ? (
                    <p className="si-live-vide">Personne pour l'instant.</p>
                  ) : (
                    <ol className="si-top-liste">
                      {topParPhase[ph].map((a, i) => (
                        <li key={a.nom} className={`si-top-rang-${i + 1}`}>
                          <span className="si-top-rang">{i + 1}</span>
                          <span className="si-top-nom">{a.nom}</span>
                          <span className="si-top-nb">
                            {a.nb} zone{a.nb > 1 ? "s" : ""}
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* ── Zones en cours de bipage (sous le classement, demande client) ──
              La vie du terrain en temps réel : pastille verte = ça bipe,
              ambre = pause, rouge = plus rien depuis 30 min (zone probablement
              oubliée, que son verrou empêche les autres de reprendre). La
              section reste affichée à vide : « personne en zone » est une
              information en soi sur un mur d'affichage. */}
          <div className="si-live-section">
            <div className="si-live-titre">
              Zones en cours de bipage
              {zonesEnCours.length > 0 && (
                <span className="si-live-nb">{zonesEnCours.length}</span>
              )}
            </div>
            {zonesEnCours.length === 0 ? (
              <p className="si-live-vide">
                Personne en zone pour l'instant — les collectes ouvertes
                s'afficheront ici.
              </p>
            ) : (
              <div className="si-live-grid">
                {zonesEnCours.map((z) => (
                  <div
                    key={z._id}
                    className={`si-live-card si-live-${z.etat}${
                      z.estComplement ? " si-live-ajout" : ""
                    }`}
                  >
                    <div className="si-live-zone">
                      {z.zoneCode}
                      {z.estComplement && (
                        <span
                          className="si-live-tag si-live-tag-ajout"
                          title="Bipage d'AJOUT : cette zone a déjà été déposée — ces bipages s'ajouteront au comptage existant"
                        >
                          AJOUT
                        </span>
                      )}
                    </div>
                    {(z.zoneLibelle || z.zoneType) && (
                      <div className="si-live-lib">
                        {z.zoneLibelle || ""}
                        {z.zoneLibelle && z.zoneType ? " · " : ""}
                        {z.zoneType || ""}
                      </div>
                    )}
                    <div className="si-live-agent">{z.agent?.nom || "—"}</div>
                    <div className="si-live-meta">
                      {z.totalArticles || 0} article
                      {(z.totalArticles || 0) > 1 ? "s" : ""} · ouverte depuis{" "}
                      {fmtDuree(z.ouvertureMs)}
                    </div>
                    {/* Rythme de CE bipage seulement : articles / minute
                        ACTIVE (pauses > 3 min exclues) — la base du calcul
                        est affichée à côté, sinon on divise mentalement par
                        le temps d'ouverture et le chiffre semble faux
                        (constaté client, 08/12/2026). */}
                    {z.rythmeParMin != null && (
                      <div
                        className="si-live-rythme"
                        title="Rythme de ce bipage : articles comptés par minute de SCAN RÉEL — les silences de plus de 3 minutes (pause, trajet, zone laissée ouverte) ne comptent pas, c'est la même règle que le temps effectif du Suivi bipage"
                      >
                        {z.rythmeParMin.toLocaleString("fr-FR", {
                          maximumFractionDigits: 1,
                        })}{" "}
                        art/min
                        <span className="si-live-rythme-base">
                          {" "}
                          · {fmtDuree(z.tempsActifMs)} de scan
                        </span>
                      </div>
                    )}
                    <div className="si-live-etat">
                      <i />
                      {z.etat === "actif"
                        ? "En activité"
                        : z.aScanne
                          ? `Dernier scan ${fmtDepuis(z.silenceMs)}`
                          : "Aucun scan depuis l'ouverture"}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
};

export default AdminSuiviInventaireScreen;
