// src/screens/admin/AdminInventaireDashboardScreen.jsx
//
// TABLEAU DE BORD DE L'INVENTAIRE EN COURS — la vue qu'on ouvre pour répondre
// à « où en est-on ? » sans avoir à visiter quatre écrans.
//
// La page recoupe des endpoints existants, chacun pour ce qu'il sait faire :
//   · /inventaires-zones/:id/active   → les zones et leurs 3 phases (état zone
//                                        par zone, d'où la répartition) ;
//   · /inventaires-collecte/agents-inventaire/:id → qui a travaillé, combien,
//                                        combien de temps ;
//   · /inventaires-collecte/suivi-bipage/:id      → les comptages déposés,
//                                        articles et unités ;
//   · /bipages/:id/ecarts?format=dashboard (16/12/2026) → la SYNTHÈSE de la
//     feuille d'écarts — LES MÊMES chiffres que le PDF/Excel générés (l'ancien
//     récap par zone soustrayait le stock total de l'article dans CHAQUE zone
//     où il était compté : les totaux divergeaient des feuilles).
//
// Les trois requêtes sont INDÉPENDANTES et s'affichent au fur et à mesure :
// le suivi bipage est le plus lourd (il relit les collectes), la progression
// arrive tout de suite. Une page qui attendrait tout resterait vide plusieurs
// secondes alors que l'essentiel est déjà connu.
import React, { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  HiChartPie,
  HiRefresh,
  HiUserGroup,
  HiClipboardList,
  HiCube,
  HiClock,
  HiArrowRight,
  HiPencilAlt,
  HiScale,
  HiLightningBolt,
  HiBadgeCheck,
  HiExclamation,
  HiFlag,
  HiTrendingUp,
  HiTrendingDown,
} from "react-icons/hi";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceLine,
  LabelList,
} from "recharts";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import useInventaireMaj from "../../hooks/useInventaireMaj";
import {
  PHASE_META,
  calculerEtaEtapes,
} from "../../utils/progressionInventaire";
// Convention vitrine partagée (plan Localisation inventaire, récap) : un code
// au segment final « V » / « V<n> » (I_1G_V1, B_1_V…).
import { estCodeVitrine } from "../../config/planMagasin";
import { useGetActiveSessionQuery } from "../../slices/inventaireZoneApiSlice";
import {
  useGetAgentsInventaireQuery,
  useGetSuiviBipageQuery,
} from "../../slices/inventaireCollecteApiSlice";
import {
  useGetStatsZonesRetoucheesQuery,
  useGetStatsProformasZonesQuery,
  useGetEcartsDashboardQuery,
} from "../../slices/bipageApiSlice";
import "./AdminInventaireDashboardScreen.css";

// Couleurs = CELLES DU MODULE (utils/progressionInventaire, 09/12/2026) :
// papillonnage violet, bipage bleu, contrôle vert — le dashboard portait un
// trio orange/violet/vert qui contredisait Progression et Récap. Validé au
// validateur data-viz (CVD pire paire violet↔bleu ΔE 11,7, contraste ≥ 3:1) ;
// l'identité est toujours doublée d'un libellé direct, jamais couleur seule.
const PHASES = ["papillonnage", "bipage", "controle"].map((cle) => ({
  cle,
  label: PHASE_META[cle].label,
  couleur: PHASE_META[cle].color,
}));
// VÉRIFICATION CONTRÔLE (01/12/2026) : 4e étape comptée dans l'avancement,
// mais HORS de PHASES — celui-ci pilote aussi les courbes d'historique, qui
// lisent les `at` portés par les ZONES, alors que la vérification vit au
// niveau session (paires code+type, marquées depuis le Détail des bipages).
const VERIF = {
  cle: "verification",
  label: PHASE_META.verification.label,
  couleur: PHASE_META.verification.color,
};

// Couleurs des graphiques — validées contre le fond sombre (#12121a) avec le
// validateur data-viz le 30/10/2026 :
//  · le trio de phases ci-dessus passe la séparation daltonisme (ΔE 31,8) ;
//  · états de zone : complète = BLEU, entamée = AMBRE (ΔE 29,9), pas
//    commencée = GRIS neutre — l'ancien vert/orange/rouge confondait vert et
//    orange en vision protan (ΔE 5,7), et une zone pas commencée n'est pas une
//    erreur, elle n'a pas à crier en rouge ;
//  · écarts : divergent manquant = ROUGE / excédent = BLEU (ΔE 19,2), jamais
//    vert/rouge.
const CH = {
  grille: "#2a2a3a",
  axe: "#a7a7b8",
  bleu: "#3987e5",
  complete: "#3987e5",
  entamee: "#f59e0b",
  vierge: "#55556b",
  manquant: "#e66767",
  excedent: "#3987e5",
};

const ETATS_ZONE = [
  { cle: "completes", label: "Complètes", couleur: CH.complete },
  { cle: "entamees", label: "Entamées", couleur: CH.entamee },
  { cle: "vierges", label: "Pas commencées", couleur: CH.vierge },
];

// Axe : milliers compactés pour rester lisible (12 400 → « 12,4 k »).
const fmtCompact = (n) => {
  if (typeof n !== "number") return "";
  const abs = Math.abs(n);
  if (abs >= 1e6) return `${(n / 1e6).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} M`;
  if (abs >= 1e3) return `${(n / 1e3).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} k`;
  return String(n);
};

const fmtJourCourt = (iso) => {
  const d = new Date(iso);
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
};

// Tooltip commun : fond carte sombre, une ligne par série, valeurs formatées
// selon l'unité portée par la série (`xpf`, `nb` par défaut).
const InvdTooltip = ({ active, payload, label }) => {
  if (!active || !payload || payload.length === 0) return null;
  return (
    <div className="invd-tooltip">
      {label != null && <div className="invd-tooltip-label">{label}</div>}
      {payload
        .filter((p) => p.value !== null && p.value !== undefined)
        .map((p) => (
          <div key={p.dataKey || p.name} className="invd-tooltip-row">
            <span
              className="invd-tooltip-dot"
              style={{ background: p.color || p.stroke || p.payload?.fill }}
            />
            {p.name} :{" "}
            <strong>
              {p.unit === "xpf"
                ? `${Math.round(p.value).toLocaleString("fr-FR")} F`
                : fmtInt(p.value)}
            </strong>
          </div>
        ))}
    </div>
  );
};

const fmtInt = (v) =>
  Number.isFinite(Number(v)) ? Math.round(Number(v)).toLocaleString("fr-FR") : "—";

// Durées : minutes tant que c'est lisible, puis heures. Même règle que les
// écrans de suivi — « 412 min » ne parle à personne au-delà d'une heure.
const fmtDuree = (ms) => {
  if (!ms || ms <= 0) return "—";
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const reste = min % 60;
  if (h < 24) return reste ? `${h} h ${reste} min` : `${h} h`;
  return `${Math.floor(h / 24)} j ${h % 24} h`;
};

// Durée relative « vivante » (carte Activité en direct) : en dessous de la
// minute, « il y a 0 min » n'a pas de sens — on dit « à l'instant ».
const fmtDepuis = (ms) =>
  !Number.isFinite(ms) || ms < 0
    ? "—"
    : ms < 60000
      ? "à l'instant"
      : `il y a ${fmtDuree(ms)}`;

// Montant en francs. Pas de décimale : le XPF n'en a pas, et un écart
// d'inventaire se lit en milliers, pas à la virgule près.
const fmtXpf = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  const signe = n > 0 ? "+" : "";
  return `${signe}${Math.round(n).toLocaleString("fr-FR")} F`;
};

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

/** Compteur principal. `ton` teinte la valeur (ok/warn).
 *  `sous` : ligne de contexte sous la valeur (« dont 212 aujourd'hui »).
 *  `tendance` : { sens: "up"|"down", bon: bool, label } — micro-tendance du
 *  jour, teintée selon qu'elle est bonne ou mauvaise (pas selon son sens). */
const Kpi = ({ label, valeur, ton = "", icone, aide, sous, tendance }) => (
  <div className={`invd-kpi ${ton ? `invd-kpi-${ton}` : ""}`.trim()} title={aide || ""}>
    <span className="invd-kpi-tete">
      <span className="invd-kpi-ico">{icone || <HiChartPie />}</span>
      <span className="invd-kpi-lbl">{label}</span>
    </span>
    <span className="invd-kpi-val">
      {valeur}
      {tendance && (
        <span
          className={`invd-kpi-tendance ${tendance.bon ? "bon" : "mauvais"}`}
          title="Aujourd'hui, comparé à la moyenne de l'inventaire"
        >
          {tendance.sens === "up" ? <HiTrendingUp /> : <HiTrendingDown />}
          {tendance.label}
        </span>
      )}
    </span>
    {sous && <span className="invd-kpi-sous">{sous}</span>}
  </div>
);

/* Anneau de progression du hero : QUATRE arcs concentriques, un par étape
   (papillonnage à l'extérieur → vérification au centre), aux couleurs des
   phases. Le % global reste au centre en HTML (le texte SVG se laisse mal
   aligner/thémer) ; le détail par étape est dans le title. */
const Anneau = ({ pct, parPhase, total }) => {
  const borne = Math.max(0, Math.min(100, pct));
  const etapes = [...PHASES, VERIF];
  const pctDe = (cle) =>
    total ? Math.max(0, Math.min(100, ((parPhase?.[cle] || 0) / total) * 100)) : 0;
  const detail = etapes
    .map((e) => `${e.label} ${Math.round(pctDe(e.cle))} %`)
    .join(" · ");
  return (
    <div
      className="invd-hero-jauge"
      role="img"
      aria-label={`Avancement global ${borne} % — ${detail}`}
      title={`Un arc par étape, de l'extérieur vers le centre : ${detail}.`}
    >
      <svg viewBox="0 0 96 96" className="invd-ring" aria-hidden="true">
        {etapes.map((e, i) => {
          const r = 43 - i * 7;
          const circ = 2 * Math.PI * r;
          return (
            <g key={e.cle}>
              <circle className="invd-ring-piste" cx="48" cy="48" r={r} />
              <circle
                className="invd-ring-val"
                cx="48"
                cy="48"
                r={r}
                stroke={e.couleur}
                strokeDasharray={circ}
                strokeDashoffset={circ * (1 - pctDe(e.cle) / 100)}
              />
            </g>
          );
        })}
      </svg>
      <span className="invd-ring-centre">
        <b>
          {borne}
          <i>%</i>
        </b>
      </span>
    </div>
  );
};

const Barre = ({ pct, couleur }) => (
  <span className="invd-bar">
    <span
      className="invd-bar-fill"
      style={{ width: `${Math.max(0, Math.min(100, pct))}%`, background: couleur }}
    />
  </span>
);

const AdminInventaireDashboardScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const skip = { skip: !entrepriseId };

  const session = useGetActiveSessionQuery(entrepriseId, skip);
  // Stats PAR AGENT (cadence art/min, temps, erreurs) : rafraîchies toutes
  // les 2 min (09/12/2026 — avant, seulement au bouton : les cadences par
  // agent restaient figées sur un écran laissé ouvert). Agrégation Mongo des
  // lignes bipées, pas de scan DBF — le polling est bon marché.
  const agents = useGetAgentsInventaireQuery(
    { entrepriseId },
    { skip: !entrepriseId, pollingInterval: 120_000 },
  );
  // Le suivi bipage alimente AUSSI la carte « Activité en direct » : sans
  // rafraîchissement automatique, un écran mural montrerait toute la journée
  // les zones ouvertes du matin. 60 s suffisent — c'est une lecture Mongo des
  // collectes, pas un scan DBF. Les requêtes lourdes (écarts) restent au bouton.
  const bipage = useGetSuiviBipageQuery(
    { entrepriseId },
    { skip: !entrepriseId, pollingInterval: 60_000 },
  );

  // Horloge locale (30 s) : les durées relatives (« dernier scan il y a
  // 4 min ») doivent vieillir entre deux arrivées de données, sinon elles
  // mentent la moitié du temps.
  const [maintenant, setMaintenant] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setMaintenant(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  // Agrégat à part : c'est un $group Mongo sur les lignes bipées, pas un
  // recoupement des autres réponses.
  const retouches = useGetStatsZonesRetoucheesQuery({ entrepriseId }, skip);
  // Proformas intégrées par zone (comptages sans collecteur).
  const proformas = useGetStatsProformasZonesQuery({ entrepriseId }, skip);
  // La plus lourde des requêtes. DEPUIS LE 16/12/2026 (demande client — « les
  // écarts du dashboard ne correspondent pas aux feuilles générées ») elle ne
  // passe plus par le récap par zone (qui comparait la qté bipée de CHAQUE
  // zone au stock TOTAL de l'article : stock soustrait deux fois dès qu'un
  // article était compté au magasin ET au dock) mais par la SYNTHÈSE de la
  // feuille d'écarts (?format=dashboard) : mêmes lignes, mêmes totaux que le
  // PDF/Excel — périmètre « articles comptés », seuil 0, exclusions,
  // corrections et stock figé appliqués. Son propre état de chargement, le
  // reste de la page n'attend pas.
  const ecarts = useGetEcartsDashboardQuery(entrepriseId, skip);

  const rafraichir = () => {
    session.refetch();
    agents.refetch();
    bipage.refetch();
    retouches.refetch();
    proformas.refetch();
    ecarts.refetch();
  };

  // TEMPS RÉEL (09/12/2026) : le dashboard écoute enfin le socket
  // `inventaire:maj` comme les autres écrans de suivi — dépôt de collecte,
  // phase validée, init… relancent session + bipage + agents à la seconde.
  // Les pollings ci-dessus restent le filet (watcher du print-agent sans
  // socket vers les navigateurs) ; les requêtes lourdes (écarts DBF) restent
  // au bouton Rafraîchir.
  useInventaireMaj(entrepriseId, () => {
    session.refetch();
    bipage.refetch();
    agents.refetch();
  });

  // ⚠️ La réponse de /active est { active, progress } — PAS { session }.
  // Lire à côté rendait `doc` toujours truthy (l'enveloppe elle-même) : l'état
  // « aucun inventaire actif » ne s'affichait jamais et le tableau de bord
  // montrait 0 zone sur un inventaire qui en compte 622.
  const doc = session.data?.active || null;
  // Les zones NEUTRALISÉES (rayon qui n'existe plus, écran Progression) sont
  // hors inventaire : exclues des compteurs, de la répartition et des courbes.
  const zones = useMemo(
    () => (doc?.zones || []).filter((z) => !z.neutralisee),
    [doc],
  );

  // Progression recalculée ICI à partir des zones : le serveur la renvoie déjà
  // (`/progress`), mais on tient de toute façon les zones pour la répartition —
  // une requête de moins, et un seul jeu de chiffres à l'écran.
  const stats = useMemo(() => {
    const total = zones.length;
    const parPhase = { papillonnage: 0, bipage: 0, controle: 0, verification: 0 };
    // Vérification contrôle : 4e étape, portée par la session (code+type).
    // « completes » / « entamées » restent sur les 3 phases scannées (terrain).
    const verifSet = new Set(
      (doc?.verificationsControle || []).map(
        (v) => `${v.code}||${v.type || ""}`,
      ),
    );
    let completes = 0;
    let entamees = 0;

    zones.forEach((z) => {
      let n = 0;
      PHASES.forEach((p) => {
        if (z[p.cle]?.fait) {
          parPhase[p.cle] += 1;
          n += 1;
        }
      });
      if (verifSet.has(`${z.code}||${z.type || ""}`))
        parPhase.verification += 1;
      if (n === PHASES.length) completes += 1;
      else if (n > 0) entamees += 1;
    });

    const faites =
      parPhase.papillonnage +
      parPhase.bipage +
      parPhase.controle +
      parPhase.verification;
    const totalPhases = total * (PHASES.length + 1);

    return {
      total,
      completes,
      entamees,
      vierges: total - completes - entamees,
      parPhase,
      pct: totalPhases ? Math.round((faites / totalPhases) * 100) : 0,
    };
  }, [zones, doc]);

  // ── Pipeline CONTRÔLE & VÉRIFICATION (09/12/2026, demande client) ──
  // Le flux APRÈS le bipage : combien de zones attendent leur contrôle, puis
  // leur vérification contrôle, en combien de temps en moyenne une zone bipée
  // est contrôlée puis vérifiée, et à quelle cadence l'équipe contrôle/vérifie
  // (7 derniers jours). Tout vient des horodatages déjà portés par les zones
  // (bipage.at, controle.at) et par session.verificationsControle[].at — les
  // entrées anciennes sans date sont simplement exclues des moyennes.
  const pipelineControle = useMemo(() => {
    const verifMap = new Map(
      (doc?.verificationsControle || []).map((v) => [
        `${v.code}||${v.type || ""}`,
        v,
      ]),
    );
    let aControler = 0;
    let aVerifier = 0;
    const delaisControle = [];
    const delaisVerif = [];
    const controlesParJour = new Map();
    const verifsParJour = new Map();
    for (const z of zones) {
      const bipAt =
        z.bipage?.fait && z.bipage?.at ? new Date(z.bipage.at).getTime() : null;
      const ctrlAt =
        z.controle?.fait && z.controle?.at
          ? new Date(z.controle.at).getTime()
          : null;
      const v = verifMap.get(`${z.code}||${z.type || ""}`);
      const verifAt = v?.at ? new Date(v.at).getTime() : null;
      if (z.bipage?.fait && !z.controle?.fait) aControler += 1;
      if (z.controle?.fait && !v) aVerifier += 1;
      if (bipAt && ctrlAt && ctrlAt >= bipAt)
        delaisControle.push(ctrlAt - bipAt);
      if (bipAt && v && verifAt && verifAt >= bipAt)
        delaisVerif.push(verifAt - bipAt);
      if (ctrlAt) {
        const j = new Date(ctrlAt).toISOString().slice(0, 10);
        controlesParJour.set(j, (controlesParJour.get(j) || 0) + 1);
      }
      if (verifAt) {
        const j = new Date(verifAt).toISOString().slice(0, 10);
        verifsParJour.set(j, (verifsParJour.get(j) || 0) + 1);
      }
    }
    const moyenne = (arr) =>
      arr.length ? arr.reduce((somme, x) => somme + x, 0) / arr.length : null;
    // Cadence = zones des 7 derniers jours calendaires ÷ 7, jours creux
    // compris (même convention que le rythme de l'ETA).
    const JOUR_MS = 24 * 3600 * 1000;
    const depuis = maintenant - 7 * JOUR_MS;
    const sur7j = (m) =>
      [...m.entries()].reduce(
        (somme, [j, n]) =>
          new Date(`${j}T00:00:00`).getTime() >= depuis ? somme + n : somme,
        0,
      );
    const arrondi1 = (n) => Math.round(n * 10) / 10;
    // QUI contrôle / QUI vérifie (09/12/2026) : les noms sont déjà portés par
    // la phase (agents[]/by, peuplés par le serveur) et par la vérification
    // (parNom). Top 4 de chaque, par nombre de zones.
    const nomDe = (u) =>
      u && typeof u === "object"
        ? `${u.prenom || ""} ${u.nom || ""}`.trim() || u.email || ""
        : "";
    const controleurs = new Map();
    for (const z of zones) {
      if (!z.controle?.fait) continue;
      const liste =
        Array.isArray(z.controle?.agents) && z.controle.agents.length
          ? z.controle.agents
          : z.controle?.by
            ? [z.controle.by]
            : [];
      for (const u of liste) {
        const nom = nomDe(u);
        if (nom) controleurs.set(nom, (controleurs.get(nom) || 0) + 1);
      }
    }
    const verificateurs = new Map();
    for (const v of doc?.verificationsControle || []) {
      const nom = String(v?.parNom || "").trim();
      if (nom) verificateurs.set(nom, (verificateurs.get(nom) || 0) + 1);
    }
    const top = (m) =>
      [...m.entries()]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 4)
        .map(([nom, nb]) => ({ nom, nb }));
    return {
      controleurs: top(controleurs),
      verificateurs: top(verificateurs),
      aControler,
      aVerifier,
      nbControlees: zones.filter((z) => z.controle?.fait).length,
      nbVerifiees: zones.filter((z) => verifMap.has(`${z.code}||${z.type || ""}`))
        .length,
      delaiControleMs: moyenne(delaisControle),
      nbDelaisControle: delaisControle.length,
      delaiVerifMs: moyenne(delaisVerif),
      nbDelaisVerif: delaisVerif.length,
      cadenceControle7j: arrondi1(sur7j(controlesParJour) / 7),
      cadenceVerif7j: arrondi1(sur7j(verifsParJour) / 7),
    };
  }, [zones, doc, maintenant]);

  // ── Projection de fin ──
  // Date de complétion d'une zone = le moment où sa DERNIÈRE phase a été faite
  // (max des trois `at`). Le rythme est pris sur les 7 derniers jours
  // calendaires, jours creux compris : c'est une date calendaire qu'on projette,
  // un week-end sans comptage retarde réellement la fin. Repli sur le rythme
  // depuis le début de l'inventaire quand la semaine écoulée est vide.
  // ── AFFINÉE le 09/12/2026 (demande client) : la fin n'arrive pas quand
  // les zones « complètes » s'alignent, elle arrive quand la DERNIÈRE ÉTAPE
  // termine. Chaque étape (papillonnage, bipage, contrôle, vérification) a
  // ses propres horodatages, donc son propre rythme 7 jours et sa propre date
  // de fin projetée — l'ETA est le MAX : l'étape GOULOT. Avant, la projection
  // ne regardait que les zones 3-phases/jour et ignorait la vérification :
  // un contrôle en retard était invisible tant que le bipage avançait.
  const eta = useMemo(() => {
    if (!stats.total) return null;
    const JOUR_MS = 24 * 3600 * 1000;
    // Par étape : logique PARTAGÉE avec le Suivi inventaire
    // (utils/progressionInventaire.calculerEtaEtapes).
    const { parEtape, goulot, terminee, enAttente } = calculerEtaEtapes(
      zones,
      doc?.verificationsControle,
      maintenant,
    );

    // Rythme HISTORIQUE des zones complètes (3 phases) : conservé pour la
    // jauge d'objectif (« il faut X zones/jour »), qui raisonne en zones.
    const completions = [];
    for (const z of zones) {
      let n = 0;
      let dernier = 0;
      for (const p of PHASES) {
        if (!z[p.cle]?.fait) continue;
        n += 1;
        const t = z[p.cle]?.at ? new Date(z[p.cle].at).getTime() : 0;
        if (t > dernier) dernier = t;
      }
      if (n === PHASES.length && dernier) completions.push(dernier);
    }
    let rythme = 0;
    if (completions.length) {
      const sur7 = completions.filter(
        (t) => t >= maintenant - 7 * JOUR_MS,
      ).length;
      rythme = sur7
        ? sur7 / 7
        : completions.length /
          Math.max(1, (maintenant - Math.min(...completions)) / JOUR_MS);
    }
    const rythmeControle =
      parEtape.find((e) => e.cle === "controle")?.rythme || 0;

    if (terminee) return { terminee: true, parEtape, rythme };
    if (enAttente) return { enAttente: true, parEtape, rythme };
    if (!goulot?.date)
      return { rythme, rythmeControle, parEtape, goulot, horsPortee: true };
    return { rythme, rythmeControle, parEtape, goulot, date: goulot.date };
  }, [zones, stats, doc, maintenant]);

  const tAgents = agents.data?.totaux;
  const tBipage = bipage.data?.totaux;
  // Top 5 : le serveur trie déjà par production décroissante.
  const topAgents = (agents.data?.agents || []).slice(0, 5);

  // ── Progression CUMULÉE dans le temps ──
  // Chaque phase faite porte son horodatage (`zone.<phase>.at`) : on en tire,
  // jour par jour depuis le début de l'inventaire, le nombre cumulé de zones
  // ayant franchi chaque phase. C'est la courbe « avance-t-on assez vite ? ».
  const serieCumulative = useMemo(() => {
    if (!zones.length) return [];
    const jour = (d) => new Date(d).toISOString().slice(0, 10);
    const evenements = { papillonnage: new Map(), bipage: new Map(), controle: new Map() };
    let premier = doc?.createdAt ? jour(doc.createdAt) : null;
    for (const z of zones) {
      for (const p of PHASES) {
        const at = z[p.cle]?.fait && z[p.cle]?.at;
        if (!at) continue;
        const j = jour(at);
        evenements[p.cle].set(j, (evenements[p.cle].get(j) || 0) + 1);
        if (!premier || j < premier) premier = j;
      }
    }
    if (!premier) return [];
    const points = [];
    const cumuls = { papillonnage: 0, bipage: 0, controle: 0 };
    const fin = jour(new Date());
    // Un point par jour calendaire, du début à aujourd'hui (90 j de garde-fou).
    for (
      let d = new Date(`${premier}T00:00:00`), n = 0;
      jour(d) <= fin && n < 90;
      d.setDate(d.getDate() + 1), n++
    ) {
      const j = jour(d);
      const point = { jour: fmtJourCourt(j) };
      for (const p of PHASES) {
        cumuls[p.cle] += evenements[p.cle].get(j) || 0;
        point[p.label] = cumuls[p.cle];
      }
      points.push(point);
    }
    return points;
  }, [zones, doc]);

  // ── Activité de comptage par jour ──
  // Unités comptées par jour de dépôt (ou d'ouverture si pas encore déposé) :
  // le rythme réel du terrain, pas seulement le total.
  const activiteParJour = useMemo(() => {
    const parJour = new Map();
    for (const b of bipage.data?.bipages || []) {
      const at = b.finAt || b.debutAt;
      if (!at) continue;
      const j = new Date(at).toISOString().slice(0, 10);
      const cur = parJour.get(j) || { jour: j, unites: 0, articles: 0, zones: 0 };
      cur.unites += b.totalQuantite || 0;
      cur.articles += b.totalArticles || 0;
      cur.zones += 1;
      parJour.set(j, cur);
    }
    return [...parJour.values()]
      .sort((a, b) => a.jour.localeCompare(b.jour))
      .map((x) => ({ ...x, label: fmtJourCourt(x.jour) }));
  }, [bipage.data]);

  // ── Activité du JOUR, heure par heure (09/12/2026) ──
  // Les articles comptés aujourd'hui, RÉPARTIS sur la durée de comptage de
  // chaque zone (on ne connaît pas l'heure de chaque scan, seulement début et
  // fin de collecte) : une estimation honnête du pouls de la journée — les
  // creux (pause, panne de collecteur) se voient immédiatement.
  const activiteParHeure = useMemo(() => {
    const d0 = new Date(maintenant);
    d0.setHours(0, 0, 0, 0);
    const t0 = d0.getTime();
    const t24 = t0 + 24 * 3600 * 1000;
    const heures = Array.from({ length: 24 }, (_, h) => ({
      label: `${String(h).padStart(2, "0")} h`,
      articles: 0,
    }));
    let vu = false;
    for (const b of bipage.data?.bipages || []) {
      if (b.annulee || !b.debutAt) continue;
      const deb = new Date(b.debutAt).getTime();
      const fin = b.finAt ? new Date(b.finAt).getTime() : maintenant;
      const a = Math.max(deb, t0);
      const z = Math.min(Math.max(fin, deb + 60000), t24);
      if (z <= a) continue;
      vu = true;
      const duree = Math.max(fin - deb, 60000);
      for (let h = 0; h < 24; h += 1) {
        const hs = t0 + h * 3600 * 1000;
        const ov = Math.min(z, hs + 3600 * 1000) - Math.max(a, hs);
        if (ov > 0) heures[h].articles += ((b.totalArticles || 0) * ov) / duree;
      }
    }
    if (!vu) return [];
    // Fenêtre resserrée sur les heures actives (±1 h de marge).
    let deb = heures.findIndex((h) => h.articles > 0);
    let fin = 23;
    while (fin > 0 && heures[fin].articles === 0) fin -= 1;
    deb = Math.max(0, deb - 1);
    fin = Math.min(23, fin + 1);
    return heures
      .slice(deb, fin + 1)
      .map((h) => ({ ...h, articles: Math.round(h.articles) }));
  }, [bipage.data, maintenant]);

  // ── Cadence de l'ÉQUIPE jour par jour (09/12/2026) ──
  // Articles ÷ minutes de temps effectif, par jour de dépôt : l'équipe
  // accélère-t-elle ou s'épuise-t-elle au fil de l'inventaire ?
  const cadenceParJour = useMemo(() => {
    const parJour = new Map();
    for (const b of bipage.data?.bipages || []) {
      if (b.annulee) continue;
      const at = b.finAt || b.debutAt;
      if (!at) continue;
      const j = new Date(at).toISOString().slice(0, 10);
      const cur = parJour.get(j) || { jour: j, articles: 0, ms: 0 };
      cur.articles += b.totalArticles || 0;
      cur.ms += b.tempsActifMs || 0;
      parJour.set(j, cur);
    }
    return [...parJour.values()]
      .filter((x) => x.ms > 0)
      .sort((a, b) => a.jour.localeCompare(b.jour))
      .map((x) => ({
        label: fmtJourCourt(x.jour),
        cadence: Math.round((x.articles / (x.ms / 60000)) * 10) / 10,
      }));
  }, [bipage.data]);

  // ── Cadence PAR AGENT (09/12/2026) ──
  // La lecture directe des « bipages/minute par agent » : une barre par
  // agent, du plus rapide au plus lent (le nuage rapidité × fiabilité reste
  // sur l'écran Agents pour l'analyse fine). Le serveur fournit déjà
  // articlesParMinute sur le temps effectif.
  const cadenceParAgent = useMemo(
    () =>
      (agents.data?.agents || [])
        .filter((a) => a.articlesParMinute != null && a.totalArticles > 0)
        .sort((a, b) => b.articlesParMinute - a.articlesParMinute)
        .slice(0, 12)
        .map((a) => ({
          nom: a.nom || "—",
          cadence: a.articlesParMinute,
          articles: a.totalArticles,
        })),
    [agents.data],
  );

  // ── Activité en direct ──
  // Les collectes encore OUVERTES sur un collecteur : qui est en zone, depuis
  // quand, et surtout depuis combien de temps plus rien n'a été scanné — une
  // zone longtemps silencieuse est souvent une zone oubliée (verrou qui
  // traîne). Triées par activité la plus récente d'abord.
  const zonesEnCours = useMemo(() => {
    return (bipage.data?.bipages || [])
      .filter((b) => b.status === "en_cours" && !b.annulee)
      .map((b) => {
        const dernierEvt = b.dernierScanAt || b.debutAt;
        return {
          ...b,
          ouvertureMs: b.debutAt ? maintenant - new Date(b.debutAt).getTime() : null,
          silenceMs: dernierEvt ? maintenant - new Date(dernierEvt).getTime() : null,
          aScanne: !!b.dernierScanAt,
        };
      })
      .sort((a, b) => (a.silenceMs ?? Infinity) - (b.silenceMs ?? Infinity));
  }, [bipage.data, maintenant]);

  // ── Avancement par emplacement (MAGASIN / DOCK / entrepôts) ──
  const parEmplacement = useMemo(() => {
    const groupes = new Map();
    for (const z of zones) {
      const t = String(z.type || "").trim().toUpperCase() || "—";
      const g = groupes.get(t) || { emplacement: t, completes: 0, entamees: 0, vierges: 0, total: 0 };
      let n = 0;
      for (const p of PHASES) if (z[p.cle]?.fait) n += 1;
      if (n === PHASES.length) g.completes += 1;
      else if (n > 0) g.entamees += 1;
      else g.vierges += 1;
      g.total += 1;
      groupes.set(t, g);
    }
    return [...groupes.values()].sort((a, b) => b.total - a.total);
  }, [zones]);

  // ── Écarts : top des zones par AMPLEUR (Σ|écart| attribué) ──
  // Divergent : manquants à gauche, excédents à droite — une zone peut porter
  // LES DEUX (le serveur sépare les sens, plus seulement le net qui pouvait
  // cacher ±2 M qui se compensent). Les zones arrivent déjà triées par
  // ampleur ; les articles comptés dans PLUSIEURS zones sont à part
  // (multiZones) : leur écart est global, l'attribuer à un rayon mentirait.
  const ecartsChart = useMemo(() => {
    const zonesEc = ecarts.data?.zones || [];
    return zonesEc
      .filter((z) => Number(z.ampleurXpf) !== 0)
      .slice(0, 12)
      .map((z) => ({
        label: `${z.zoneCode}${z.zoneType ? ` · ${z.zoneType}` : ""}`,
        excedent: z.excedentsXpf > 0 ? z.excedentsXpf : null,
        manquant: z.manquantsXpf < 0 ? z.manquantsXpf : null,
      }));
  }, [ecarts.data]);

  // ── Activité d'AUJOURD'HUI (bipages du jour) ──
  // Base des micro-tendances : articles/unités bipés aujourd'hui, temps actif
  // du jour, agents distincts, et le top du jour. Les collectes annulées
  // (« Recommencer la zone ») sont exclues — leur comptage a été jeté.
  const aujourdhui = useMemo(() => {
    const aujISO = new Date(maintenant).toISOString().slice(0, 10);
    const parAgent = new Map();
    let articles = 0;
    let unites = 0;
    let tempsMs = 0;
    for (const b of bipage.data?.bipages || []) {
      if (b.annulee) continue;
      const at = b.finAt || b.debutAt;
      if (!at || new Date(at).toISOString().slice(0, 10) !== aujISO) continue;
      articles += b.totalArticles || 0;
      unites += b.totalQuantite || 0;
      tempsMs += b.tempsActifMs || 0;
      const nom = b.agent?.nom || "";
      if (nom) {
        const cur = parAgent.get(nom) || { nom, articles: 0, zones: 0 };
        cur.articles += b.totalArticles || 0;
        cur.zones += 1;
        parAgent.set(nom, cur);
      }
    }
    return {
      articles,
      unites,
      tempsMs,
      nbAgents: parAgent.size,
      top: [...parAgent.values()]
        .sort((a, b) => b.articles - a.articles)
        .slice(0, 3),
    };
  }, [bipage.data, maintenant]);

  // ── Cadence (articles/min de temps effectif) : globale + aujourd'hui ──
  const cadences = useMemo(() => {
    const t = bipage.data?.totaux;
    const globale =
      t?.tempsActifMs > 0
        ? Math.round((t.totalArticles / (t.tempsActifMs / 60000)) * 10) / 10
        : null;
    const jour =
      aujourdhui.tempsMs > 0
        ? Math.round((aujourdhui.articles / (aujourdhui.tempsMs / 60000)) * 10) / 10
        : null;
    return { globale, jour };
  }, [bipage.data, aujourdhui]);

  // ── Fiabilité du comptage ──
  // Lignes corrigées après coup (attribuées ou non) + codes inconnus, en part
  // des lignes bipées ; les deltas point rouge comptent à part — c'est
  // l'erreur confirmée physiquement au scotch.
  const fiab = useMemo(() => {
    const t = agents.data?.totaux;
    if (!t) return null;
    const corrigees = (t.nbErreurs || 0) + (t.erreursNonAttribuees || 0);
    const inconnus = t.nbInconnus || 0;
    const lignes = bipage.data?.totaux?.totalArticles || 0;
    return {
      corrigees,
      inconnus,
      deltas: t.nbDeltasVerif || 0,
      taux:
        lignes > 0
          ? Math.round(((corrigees + inconnus) / lignes) * 1000) / 10
          : null,
    };
  }, [agents.data, bipage.data]);

  // ── Reste à biper, en TEMPS ──
  // Zones dont la phase bipage n'est pas faite × temps effectif moyen d'une
  // zone bipée (analyse zones de l'endpoint agents). Estimation, pas une
  // promesse — les zones restantes ne font pas toutes la même taille.
  const resteBipage = useMemo(() => {
    const zonesAnalyse = (agents.data?.zones || []).filter(
      (z) => z.tempsActifMs > 0,
    );
    if (!zonesAnalyse.length || !stats.total) return null;
    const moyenneMs =
      zonesAnalyse.reduce((s, z) => s + z.tempsActifMs, 0) / zonesAnalyse.length;
    const restantes = Math.max(0, stats.total - (stats.parPhase.bipage || 0));
    return {
      restantes,
      ms: restantes * moyenneMs,
      moyenneMs,
    };
  }, [agents.data, stats]);

  // ── Vitrines (codes …_V / …_V<n>) : leur avancement se noie dans le % ──
  const vitrines = useMemo(() => {
    const liste = zones.filter((z) => estCodeVitrine(z.code));
    if (!liste.length) return null;
    let completes = 0;
    for (const z of liste) {
      let n = 0;
      for (const p of PHASES) if (z[p.cle]?.fait) n += 1;
      if (n === PHASES.length) completes += 1;
    }
    return { total: liste.length, completes };
  }, [zones]);

  // ── Taux d'occupation global (temps effectif / temps brut) ──
  const occupation = useMemo(() => {
    const liste = agents.data?.agents || [];
    const actif = liste.reduce((s, a) => s + (a.tempsActifMs || 0), 0);
    const brut = liste.reduce((s, a) => s + (a.tempsBrutMs || 0), 0);
    return brut > 0 ? Math.round((actif / brut) * 100) : null;
  }, [agents.data]);

  // ── Écarts séparés : un net proche de 0 peut cacher ±2 M qui se compensent.
  // Totaux SERVEUR de la synthèse feuille — les mêmes que le PDF/Excel.
  const ecartsSplit = useMemo(() => {
    const t = ecarts.data?.totaux;
    return {
      manquants: Number(t?.manquantsXpf) || 0,
      excedents: Number(t?.excedentsXpf) || 0,
    };
  }, [ecarts.data]);

  // ── Objectif de date (dateCible posée à l'initialisation) ──
  // Rythme NÉCESSAIRE = zones restantes / jours restants, comparé au rythme
  // réel de l'ETA. C'est la jauge « est-ce qu'on tient la date ? ».
  const objectif = useMemo(() => {
    if (!doc?.dateCible || !stats.total) return null;
    const cible = new Date(doc.dateCible);
    if (isNaN(cible.getTime())) return null;
    const restantes = stats.total - stats.completes;
    const joursRestants = Math.max(
      0,
      Math.ceil((cible.getTime() - maintenant) / (24 * 3600 * 1000)),
    );
    const necessaire = joursRestants > 0 ? restantes / joursRestants : Infinity;
    const rythmeReel = eta?.rythme || 0;
    return {
      cible,
      joursRestants,
      restantes,
      necessaire,
      rythmeReel,
      tenable:
        restantes <= 0 ||
        (joursRestants > 0 && rythmeReel >= necessaire),
      depassee: joursRestants <= 0 && restantes > 0,
    };
  }, [doc, stats, eta, maintenant]);

  // ── Projection vers la date cible (09/12/2026) ──
  // ⚠️ DOIT rester déclaré APRÈS le memo `objectif` qu'il lit : placé plus
  // haut, c'est un ReferenceError TDZ au rendu (« Cannot access before
  // initialization ») — constaté en prod le 09/12.
  // La courbe « Contrôle » (zones au bout du parcours scanné) prolongée en
  // POINTILLÉ au rythme réel (zones complètes/jour de l'ETA) : on VOIT si la
  // trajectoire atteint le total avant la date cible, au lieu de le lire dans
  // une phrase. Cap à 45 jours — au-delà la projection n'informe plus.
  const serieProjetee = useMemo(() => {
    if (serieCumulative.length < 2) {
      return { points: serieCumulative, labelCible: null };
    }
    const points = serieCumulative.map((pt) => ({ ...pt }));
    const labelControle = PHASES[PHASES.length - 1].label;
    const dernier = points[points.length - 1];
    const depart = Number(dernier[labelControle]) || 0;
    // Rythme de l'ÉTAPE contrôle (affinage 09/12) : c'est SA courbe qu'on
    // prolonge — le rythme des zones complètes mélangeait les phases.
    const rythme = eta?.rythmeControle || eta?.rythme || 0;
    const cible = objectif?.cible || null;
    if (eta?.terminee || !rythme || depart >= stats.total) {
      return { points, labelCible: null };
    }
    const JOUR_MS = 24 * 3600 * 1000;
    const joursCible = cible
      ? Math.ceil((cible.getTime() - maintenant) / JOUR_MS) + 1
      : 0;
    const joursFin = Math.ceil((stats.total - depart) / rythme) + 1;
    const nbJours = Math.min(45, Math.max(joursCible, Math.min(joursFin, 45)));
    if (nbJours <= 0) return { points, labelCible: null };
    dernier.Projection = depart;
    let labelCible = null;
    for (let i = 1; i <= nbJours; i += 1) {
      const d = new Date(maintenant + i * JOUR_MS);
      const label = fmtJourCourt(d.toISOString().slice(0, 10));
      points.push({
        jour: label,
        Projection: Math.min(stats.total, Math.round(depart + rythme * i)),
      });
      if (
        cible &&
        d.toISOString().slice(0, 10) === cible.toISOString().slice(0, 10)
      ) {
        labelCible = label;
      }
    }
    return { points, labelCible };
  }, [serieCumulative, eta, objectif, stats.total, maintenant]);

  // ── Bandeau « à surveiller » : les anomalies déjà calculées, réunies ──
  const alertes = useMemo(() => {
    const liste = [];
    const silencieuses = zonesEnCours.filter(
      (b) => (b.silenceMs ?? 0) > 30 * 60000,
    );
    if (silencieuses.length) {
      liste.push({
        cle: "silence",
        texte: `${silencieuses.length} zone${silencieuses.length > 1 ? "s" : ""} ouverte${
          silencieuses.length > 1 ? "s" : ""
        } sans scan depuis +30 min`,
        lien: "/admin/suivi-bipage",
      });
    }
    // Zones RE-BIPÉES EN AJOUT après leur dépôt : des articles avaient été
    // oubliés au premier passage. Compté sur les zones (nbComplements), pas
    // en sommant les compteurs par agent — une zone à plusieurs bipeurs
    // sortait sinon deux fois.
    const reprises = (agents.data?.zones || []).filter(
      (z) => (z.nbComplements || 0) > 0,
    ).length;
    if (reprises) {
      liste.push({
        cle: "reprises",
        texte: `${reprises} zone${reprises > 1 ? "s" : ""} re-bipée${
          reprises > 1 ? "s" : ""
        } en ajout : des articles avaient été oubliés au 1er passage`,
        lien: "/admin/agents-inventaire",
      });
    }
    if (fiab?.deltas) {
      liste.push({
        cle: "deltas",
        texte: `${fiab.deltas} delta${fiab.deltas > 1 ? "s" : ""} relevé${
          fiab.deltas > 1 ? "s" : ""
        } à la vérification point rouge`,
        lien: "/admin/verification-point-rouge",
      });
    }
    const zonesPb = [...(agents.data?.zones || [])]
      .map((z) => ({
        z,
        pb: (z.nbErreurs || 0) + (z.nbInconnus || 0) + (z.nbDeltasVerif || 0),
      }))
      .filter((x) => x.pb > 0)
      .sort((a, b) => b.pb - a.pb);
    if (zonesPb.length) {
      const { z, pb } = zonesPb[0];
      liste.push({
        cle: "zonePb",
        texte: `Zone la plus problématique : ${z.code}${
          z.type ? ` · ${z.type}` : ""
        } (${pb} anomalie${pb > 1 ? "s" : ""})`,
        lien: "/admin/agents-inventaire",
      });
    }
    return liste;
  }, [zonesEnCours, agents.data, fiab]);

  if (!entrepriseId) {
    return (
      <div className="invd-screen">
        <div className="invd-vide">
          <HiChartPie />
          <p>Sélectionnez une société dans l'en-tête.</p>
        </div>
      </div>
    );
  }

  if (session.isLoading) {
    return (
      <div className="invd-screen">
        <div className="invd-vide">
          <p>Chargement…</p>
        </div>
      </div>
    );
  }

  if (!doc) {
    return (
      <div className="invd-screen">
        <div className="invd-vide">
          <HiChartPie />
          <p>
            Aucun inventaire actif. Démarrez-en un depuis «&nbsp;Progression
            inventaire&nbsp;».
          </p>
          <Link className="invd-lien" to="/admin/inventaire-progression">
            Aller à la progression <HiArrowRight />
          </Link>
        </div>
      </div>
    );
  }

  // ⚠️ Le serveur renvoie un bloc par emplacement même quand aucune zone n'y
  // a été retouchée (il porte les totaux) : on ne garde ici que ceux qui ont
  // quelque chose à montrer, sinon la carte affiche des colonnes vides.
  const emplacements = (retouches.data?.emplacements || []).filter(
    (e) => e.zones.length > 0,
  );
  const tRetouches = retouches.data?.totaux;

  const zonesEcart = ecarts.data?.zones || [];
  const tEcarts = ecarts.data?.totaux;
  const fournEcart = ecarts.data?.fournisseurs || [];
  const multiEcart = ecarts.data?.multiZones;
  // « Le rayon / fournisseur le moins touché » : parmi CEUX QUI ONT un écart
  // (les absents du classement n'en ont aucun — on le dit en clair).
  const zonesPropres = zonesEcart.length > 5 ? zonesEcart.slice(-3) : [];
  const fournPropres = fournEcart.length > 8 ? fournEcart.slice(-3) : [];

  const tProformas = proformas.data?.totaux;
  const zonesProformas = proformas.data?.zones || [];

  const enCours =
    session.isFetching ||
    agents.isFetching ||
    bipage.isFetching ||
    retouches.isFetching ||
    proformas.isFetching ||
    ecarts.isFetching;

  return (
    <div className="invd-screen">
      {/* ── Hero : identité de l'inventaire + avancement global ──────────────
          Le NOM de l'inventaire est le titre — c'est lui que l'écran mural doit
          faire lire, pas « Tableau de bord ». L'avancement global est porté par
          un anneau à droite (le %), la projection de fin par le bandeau du bas. */}
      <header className="invd-hero">
        <div className="invd-hero-corps">
          <div className="invd-hero-textes">
            <p className="invd-surtitre">Tableau de bord · Inventaire</p>
            <h1>{doc.nom || "Inventaire en cours"}</h1>
            <p className="invd-sous">
              Démarré le {fmtDate(doc.createdAt)} ·{" "}
              {fmtInt(stats.total)} zone{stats.total > 1 ? "s" : ""}
            </p>
          </div>
          <button
            className="invd-icon-btn"
            onClick={rafraichir}
            title="Rafraîchir"
            aria-label="Rafraîchir"
          >
            <HiRefresh className={enCours ? "invd-spin" : ""} />
          </button>
          <Anneau pct={stats.pct} parPhase={stats.parPhase} total={stats.total} />
        </div>
        {/* Légende de l'anneau : un arc par étape, couleur = celle des
            graphiques de phases plus bas. */}
        <div className="invd-hero-anneau-legende">
          {[...PHASES, VERIF].map((p) => (
            <span key={p.cle}>
              <i style={{ background: p.couleur }} />
              {p.label}{" "}
              {stats.total
                ? Math.round(((stats.parPhase[p.cle] || 0) / stats.total) * 100)
                : 0}
              %
            </span>
          ))}
        </div>
        {/* Bandeau de statut : projection de fin + objectif côte à côte sur
            écran large — les deux phrases que le hero doit faire retenir. */}
        <div className="invd-hero-strips">
        {/* Projection de fin : LE chiffre mobilisateur sur un écran partagé.
            Rythme = zones complètes des 7 derniers jours (voir le useMemo). */}
        {eta && (
          <p
            className="invd-hero-eta"
            title="Projection PAR ÉTAPE (09/12/2026) : chaque étape — papillonnage, bipage, contrôle, vérification — a son propre rythme sur les 7 derniers jours (jours creux compris, repli depuis son début), et la fin estimée est celle de l'étape qui finira en DERNIER au rythme actuel : l'étape limitante."
          >
            <HiClock aria-hidden="true" />
            {eta.terminee ? (
              <>Toutes les étapes sont terminées sur toutes les zones.</>
            ) : eta.enAttente ? (
              <>Fin estimée : calculée dès les premières étapes horodatées.</>
            ) : eta.horsPortee ? (
              <>
                Impossible d'estimer une fin :{" "}
                <b>{eta.goulot?.label || "une étape"}</b> est à l'arrêt (
                {fmtInt(eta.goulot?.restantes)} zone
                {eta.goulot?.restantes > 1 ? "s" : ""} restante
                {eta.goulot?.restantes > 1 ? "s" : ""}).
              </>
            ) : (
              <>
                Fin estimée{" "}
                <b>
                  {eta.date.toLocaleDateString("fr-FR", {
                    weekday: "long",
                    day: "numeric",
                    month: "long",
                  })}
                </b>{" "}
                — étape limitante : <b>{eta.goulot.label}</b> (
                {fmtInt(eta.goulot.restantes)} zone
                {eta.goulot.restantes > 1 ? "s" : ""} à{" "}
                {eta.goulot.rythme.toLocaleString("fr-FR", {
                  maximumFractionDigits: 1,
                })}
                /jour)
              </>
            )}
          </p>
        )}
        {/* Objectif de date : rythme NÉCESSAIRE vs rythme réel. N'apparaît
            que si une date cible a été posée à l'initialisation. */}
        {objectif && (
          <p
            className={`invd-hero-eta invd-hero-objectif ${
              objectif.depassee || !objectif.tenable ? "retard" : "ok"
            }`}
            title="Rythme nécessaire = zones restantes ÷ jours restants jusqu'à la date cible, comparé au rythme réel des 7 derniers jours."
          >
            <HiFlag aria-hidden="true" />
            {objectif.restantes <= 0 ? (
              <>Objectif atteint : toutes les zones sont complètes.</>
            ) : objectif.depassee ? (
              <>
                Date cible{" "}
                <b>{objectif.cible.toLocaleDateString("fr-FR")}</b> dépassée —{" "}
                {fmtInt(objectif.restantes)} zone
                {objectif.restantes > 1 ? "s" : ""} restante
                {objectif.restantes > 1 ? "s" : ""}.
              </>
            ) : (
              <>
                Objectif <b>{objectif.cible.toLocaleDateString("fr-FR")}</b> :
                il faut{" "}
                <b>
                  {objectif.necessaire.toLocaleString("fr-FR", {
                    maximumFractionDigits: 1,
                  })}
                </b>{" "}
                zones/jour — rythme actuel{" "}
                <b>
                  {objectif.rythmeReel.toLocaleString("fr-FR", {
                    maximumFractionDigits: 1,
                  })}
                </b>
                {objectif.tenable ? " · tenable" : " · insuffisant"}
              </>
            )}
          </p>
        )}
        </div>
      </header>

      {/* ── À surveiller : les anomalies du moment, avec le lien qui va bien ── */}
      {alertes.length > 0 && (
        <div className="invd-alertes">
          <span className="invd-alertes-titre">
            <HiExclamation /> À surveiller
          </span>
          {alertes.map((a) => (
            <Link key={a.cle} to={a.lien} className="invd-alerte">
              {a.texte} <HiArrowRight />
            </Link>
          ))}
        </div>
      )}

      {/* ── Sommaire collant (refonte 09/12/2026) : trois sections, un clic
          scrolle vers la bande — l'écran reste entièrement déroulable (écran
          mural), mais on sait toujours où aller. ── */}
      <nav className="invd-sommaire" aria-label="Sections du tableau de bord">
        {[
          ["sec-avancement", "Avancement"],
          ["sec-activite", "Activité & agents"],
          ["sec-qualite", "Qualité & écarts"],
        ].map(([id, lbl]) => (
          <button
            key={id}
            type="button"
            onClick={() =>
              document
                .getElementById(id)
                ?.scrollIntoView({ behavior: "smooth", block: "start" })
            }
          >
            {lbl}
          </button>
        ))}
      </nav>

      {/* ── Compteurs principaux, en TROIS familles : où en est-on, combien a
          été produit, quelle en est la qualité. Huit cartes identiques en rang
          d'oignons se lisaient mal — trois groupes racontent une histoire. ── */}
      <div className="invd-kpi-groupe invd-kpi-groupe-avancement">
        <h3 className="invd-groupe">Avancement</h3>
        <div className="invd-kpis">
          <Kpi
            label="Zones complètes"
            valeur={`${fmtInt(stats.completes)} / ${fmtInt(stats.total)}`}
            ton="ok"
            icone={<HiClipboardList />}
            sous={
              stats.entamees
                ? `${fmtInt(stats.entamees)} entamée${stats.entamees > 1 ? "s" : ""}`
                : null
            }
          />
          <Kpi
            label="Reste à biper"
            valeur={resteBipage ? `≈ ${fmtDuree(resteBipage.ms)}` : "—"}
            icone={<HiClock />}
            aide="Zones dont le bipage n'est pas fait × temps effectif moyen d'une zone bipée. Une estimation, pas une promesse."
            sous={
              resteBipage
                ? `${fmtInt(resteBipage.restantes)} zone${
                    resteBipage.restantes > 1 ? "s" : ""
                  } à biper${
                    aujourdhui.nbAgents
                      ? ` · ${aujourdhui.nbAgents} agent${
                          aujourdhui.nbAgents > 1 ? "s" : ""
                        } actif${aujourdhui.nbAgents > 1 ? "s" : ""} aujourd'hui`
                      : ""
                  }`
                : null
            }
          />
          {vitrines && (
            <Kpi
              label="Vitrines"
              valeur={`${fmtInt(vitrines.completes)} / ${fmtInt(vitrines.total)}`}
              icone={<HiClipboardList />}
              aide="Zones au code vitrine (…_V) : petites et nombreuses, leur avancement se noie dans le pourcentage global."
            />
          )}
          <Kpi
            label="Agents"
            valeur={fmtInt(tAgents?.nbAgents)}
            icone={<HiUserGroup />}
            aide="Personnes ayant travaillé sur cet inventaire."
            sous={
              aujourdhui.nbAgents
                ? `${aujourdhui.nbAgents} aujourd'hui`
                : null
            }
          />
        </div>
      </div>

      <div className="invd-kpi-groupe invd-kpi-groupe-volume">
        <h3 className="invd-groupe">Volume</h3>
        <div className="invd-kpis">
          <Kpi
            label="Articles comptés"
            valeur={fmtInt(tBipage?.totalArticles)}
            icone={<HiCube />}
            aide="Références distinctes bipées, toutes zones confondues."
            sous={
              aujourdhui.articles
                ? `dont ${fmtInt(aujourdhui.articles)} aujourd'hui`
                : null
            }
          />
          <Kpi
            label="Unités"
            valeur={fmtInt(tBipage?.totalQuantite)}
            icone={<HiCube />}
            sous={
              aujourdhui.unites
                ? `dont ${fmtInt(aujourdhui.unites)} aujourd'hui`
                : null
            }
          />
          <Kpi
            label="Cadence"
            valeur={
              cadences.globale != null
                ? `${cadences.globale.toLocaleString("fr-FR", {
                    maximumFractionDigits: 1,
                  })} art/min`
                : "—"
            }
            icone={<HiLightningBolt />}
            aide="Articles bipés par minute de temps effectif, sur tout l'inventaire."
            tendance={
              cadences.jour != null && cadences.globale != null
                ? {
                    sens: cadences.jour >= cadences.globale ? "up" : "down",
                    bon: cadences.jour >= cadences.globale,
                    label: `${cadences.jour.toLocaleString("fr-FR", {
                      maximumFractionDigits: 1,
                    })} auj.`,
                  }
                : null
            }
          />
          <Kpi
            label="Temps effectif"
            valeur={fmtDuree(tAgents?.tempsActifMs)}
            icone={<HiClock />}
            aide="Cumul du temps réellement passé, silences longs exclus."
          />
          <Kpi
            label="Proformas intégrées"
            valeur={fmtInt(tProformas?.nbProformas)}
            icone={<HiClipboardList />}
            aide="Documents de l'ERP intégrés comme comptage (zones comptées sans collecteur)."
          />
        </div>
      </div>

      <div className="invd-kpi-groupe invd-kpi-groupe-qualite">
        <h3 className="invd-groupe">Qualité</h3>
        <div className="invd-kpis">
          <Kpi
            label="Fiabilité du comptage"
            valeur={fiab?.taux != null ? `${fiab.taux.toLocaleString("fr-FR")} % d'erreurs` : "—"}
            ton={fiab?.taux ? "warn" : "ok"}
            icone={<HiBadgeCheck />}
            aide="Lignes corrigées après coup + codes inconnus, en part des lignes bipées."
            sous={
              fiab
                ? `${fmtInt(fiab.corrigees)} corrigée${
                    fiab.corrigees > 1 ? "s" : ""
                  } · ${fmtInt(fiab.inconnus)} code${
                    fiab.inconnus > 1 ? "s" : ""
                  } inconnu${fiab.inconnus > 1 ? "s" : ""}`
                : null
            }
          />
          <Kpi
            label="Deltas point rouge"
            valeur={fmtInt(fiab?.deltas ?? 0)}
            ton={fiab?.deltas ? "warn" : "ok"}
            icone={<HiExclamation />}
            aide="Écarts confirmés physiquement à la vérification scotch : le comptage était faux dans le rayon."
          />
          <Kpi
            label="Manquants"
            valeur={fmtXpf(ecartsSplit.manquants)}
            ton={ecartsSplit.manquants ? "warn" : ""}
            icone={<HiScale />}
            aide="Somme des écarts négatifs (compté < stock de référence), valorisée au prix de revient — les MÊMES chiffres que la feuille d'écarts générée (articles comptés, seuil 0, exclusions appliquées)."
            sous={
              tEcarts ? `${fmtInt(tEcarts.nbManquants)} article(s)` : null
            }
          />
          <Kpi
            label="Excédents"
            valeur={fmtXpf(ecartsSplit.excedents)}
            icone={<HiScale />}
            aide="Somme des écarts positifs (compté > stock de référence), valorisée au prix de revient — les MÊMES chiffres que la feuille d'écarts générée."
            sous={tEcarts ? `net : ${fmtXpf(tEcarts.netXpf)}` : null}
          />
          <Kpi
            label="Reprises manuelles"
            valeur={fmtInt(tRetouches?.touchees)}
            ton={tRetouches?.touchees ? "warn" : ""}
            icone={<HiPencilAlt />}
            aide="Lignes ajoutées ou corrigées à la main depuis l'écran des bipages."
          />
          <Kpi
            label="Occupation"
            valeur={occupation != null ? `${occupation} %` : "—"}
            icone={<HiClock />}
            aide="Temps effectif ÷ temps brut : la part du temps en zone réellement passée à biper."
          />
        </div>
      </div>

      <div className="invd-grille">
        <h3 id="sec-avancement" className="invd-groupe invd-section">Avancement de l’inventaire</h3>

        {/* ── Progression dans le temps ─────────────────────────────────────
            La question du pilotage : avance-t-on, et à quel rythme ? Trois
            courbes cumulées (une par phase), un point par jour. Un plateau se
            voit immédiatement ; l'écart entre les courbes dit quelle phase
            prend du retard sur les autres. */}
        {serieCumulative.length > 1 && (
          <section className="invd-carte invd-carte-large">
            <header className="invd-carte-tete">
              <h2>Progression dans le temps</h2>
            </header>
            <p className="invd-carte-aide">
              Nombre cumulé de zones ayant franchi chaque phase, jour par jour
              (sur {fmtInt(stats.total)} zones).
            </p>
            <ResponsiveContainer width="100%" height={260}>
              <LineChart data={serieProjetee.points} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid stroke={CH.grille} vertical={false} />
                <XAxis dataKey="jour" fontSize={11} stroke={CH.axe} tickLine={false} />
                <YAxis
                  fontSize={11}
                  stroke={CH.axe}
                  tickFormatter={fmtCompact}
                  width={44}
                  tickLine={false}
                  domain={[0, stats.total || "auto"]}
                />
                <Tooltip content={<InvdTooltip />} />
                <Legend wrapperStyle={{ fontSize: "11px" }} />
                {/* Repère : le total de zones à atteindre. */}
                <ReferenceLine y={stats.total} stroke={CH.axe} strokeOpacity={0.5} />
                {PHASES.map((p) => (
                  <Line
                    key={p.cle}
                    type="monotone"
                    dataKey={p.label}
                    stroke={p.couleur}
                    strokeWidth={2}
                    dot={false}
                  />
                ))}
                {/* Prolongement POINTILLÉ de la courbe Contrôle au rythme
                    réel : la trajectoire, pas une promesse. */}
                <Line
                  type="monotone"
                  dataKey="Projection"
                  name="Projection (rythme actuel)"
                  stroke={PHASES[PHASES.length - 1].couleur}
                  strokeWidth={2}
                  strokeDasharray="6 5"
                  strokeOpacity={0.75}
                  dot={false}
                  connectNulls
                />
                {/* Repère vertical : la date cible posée à l'initialisation. */}
                {serieProjetee.labelCible && (
                  <ReferenceLine
                    x={serieProjetee.labelCible}
                    stroke="#e66767"
                    strokeDasharray="4 4"
                    label={{
                      value: "Objectif",
                      fontSize: 10,
                      fill: "#e66767",
                      position: "insideTopRight",
                    }}
                  />
                )}
              </LineChart>
            </ResponsiveContainer>
          </section>
        )}

        {/* ── Avancement par phase ──────────────────────────────────────── */}
        <section className="invd-carte">
          <header className="invd-carte-tete">
            <h2>Avancement par phase</h2>
          </header>
          <p className="invd-carte-aide">
            Les trois phases sont indépendantes : une zone peut être contrôlée
            avant d'être papillonnée. La vérification contrôle se marque depuis
            le Détail des bipages (zone filtrée), sans code-barres.
          </p>
          <div className="invd-phases">
            {[...PHASES, VERIF].map((p) => {
              const faites = stats.parPhase[p.cle];
              const pct = stats.total
                ? Math.round((faites / stats.total) * 100)
                : 0;
              return (
                <div key={p.cle} className="invd-phase">
                  <div className="invd-phase-tete">
                    <span className="invd-phase-nom" style={{ color: p.couleur }}>
                      {p.label}
                    </span>
                    <span className="invd-phase-chiffre">
                      {fmtInt(faites)} / {fmtInt(stats.total)}
                      <span className="invd-phase-pct"> · {pct} %</span>
                    </span>
                  </div>
                  <Barre pct={pct} couleur={p.couleur} />
                </div>
              );
            })}
          </div>
        </section>

        {/* ── État des zones ────────────────────────────────────────────── */}
        <section className="invd-carte">
          <header className="invd-carte-tete">
            <h2>Zones</h2>
            <Link className="invd-lien" to="/admin/recap-zones">
              Récap par zone <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Une zone est <b>complète</b> quand ses trois phases sont faites.
          </p>
          <div className="invd-repartition">
            {ETATS_ZONE.map((e) => (
              <div key={e.cle} className="invd-rep">
                <span className="invd-rep-val" style={{ color: e.couleur }}>
                  {fmtInt(stats[e.cle])}
                </span>
                <span className="invd-rep-lbl">{e.label}</span>
              </div>
            ))}
          </div>
          {/* Barre empilée : la proportion se lit mieux que trois nombres.
              Le gris « pas commencée » reste volontairement discret : c'est de
              l'absence de progrès, pas une alerte. */}
          <span className="invd-bar invd-bar-empilee">
            {ETATS_ZONE.map((e) => (
              <span
                key={e.cle}
                className="invd-bar-fill"
                style={{
                  width: stats.total ? `${(stats[e.cle] / stats.total) * 100}%` : "0%",
                  background: e.couleur,
                }}
              />
            ))}
          </span>

          {/* Même lecture, détaillée par emplacement : où le retard se niche. */}
          {parEmplacement.length > 1 && (
            <ResponsiveContainer
              width="100%"
              height={Math.max(96, parEmplacement.length * 34 + 56)}
            >
              <BarChart
                data={parEmplacement}
                layout="vertical"
                margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
                barCategoryGap="30%"
              >
                <CartesianGrid stroke={CH.grille} horizontal={false} />
                <XAxis type="number" fontSize={10} stroke={CH.axe} tickFormatter={fmtCompact} tickLine={false} />
                <YAxis
                  type="category"
                  dataKey="emplacement"
                  width={76}
                  fontSize={10}
                  stroke={CH.axe}
                  tickLine={false}
                />
                <Tooltip content={<InvdTooltip />} />
                <Legend wrapperStyle={{ fontSize: "10px" }} />
                {ETATS_ZONE.map((e, i) => (
                  <Bar
                    key={e.cle}
                    dataKey={e.cle}
                    name={e.label}
                    stackId="z"
                    fill={e.couleur}
                    maxBarSize={18}
                    stroke="var(--admin-bg-secondary)"
                    strokeWidth={1}
                    radius={i === ETATS_ZONE.length - 1 ? [0, 4, 4, 0] : 0}
                  />
                ))}
              </BarChart>
            </ResponsiveContainer>
          )}
        </section>

        {/* ── Contrôle & vérification (09/12/2026, demande client) : le flux
            APRÈS le bipage — ce qui attend, en combien de temps ça avance, à
            quelle cadence. ── */}
        <section className="invd-carte invd-carte-large">
          <header className="invd-carte-tete">
            <h2>Contrôle &amp; vérification</h2>
            <Link className="invd-lien" to="/admin/bipages">
              Détail des bipages <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Le parcours d'une zone après son bipage : <b>contrôle</b> (coupon
            scanné) puis <b>vérification contrôle</b> (marquée depuis le Détail
            des bipages). Délais moyens calculés sur les zones horodatées ;
            cadences sur les 7 derniers jours, jours creux compris.
          </p>
          <div className="invd-repartition">
            <div className="invd-rep">
              <span
                className="invd-rep-val"
                style={{ color: pipelineControle.aControler ? "#f59e0b" : "#22c55e" }}
              >
                {fmtInt(pipelineControle.aControler)}
              </span>
              <span className="invd-rep-lbl">bipées à contrôler</span>
            </div>
            <div className="invd-rep">
              <span
                className="invd-rep-val"
                style={{ color: pipelineControle.aVerifier ? "#f59e0b" : "#22c55e" }}
              >
                {fmtInt(pipelineControle.aVerifier)}
              </span>
              <span className="invd-rep-lbl">contrôlées à vérifier</span>
            </div>
            <div className="invd-rep">
              <span className="invd-rep-val">
                {pipelineControle.delaiControleMs != null
                  ? fmtDuree(pipelineControle.delaiControleMs)
                  : "—"}
              </span>
              <span className="invd-rep-lbl">
                bipage → contrôle (moyenne
                {pipelineControle.nbDelaisControle
                  ? ` sur ${fmtInt(pipelineControle.nbDelaisControle)} zones`
                  : ""}
                )
              </span>
            </div>
            <div className="invd-rep">
              <span className="invd-rep-val">
                {pipelineControle.delaiVerifMs != null
                  ? fmtDuree(pipelineControle.delaiVerifMs)
                  : "—"}
              </span>
              <span className="invd-rep-lbl">
                bipage → vérifiée (moyenne
                {pipelineControle.nbDelaisVerif
                  ? ` sur ${fmtInt(pipelineControle.nbDelaisVerif)} zones`
                  : ""}
                )
              </span>
            </div>
          </div>
          <p className="invd-carte-aide">
            Cadence (7 derniers jours) :{" "}
            <b>
              {pipelineControle.cadenceControle7j.toLocaleString("fr-FR")}{" "}
              contrôle{pipelineControle.cadenceControle7j >= 2 ? "s" : ""}/jour
            </b>{" "}
            ·{" "}
            <b>
              {pipelineControle.cadenceVerif7j.toLocaleString("fr-FR")}{" "}
              vérification{pipelineControle.cadenceVerif7j >= 2 ? "s" : ""}/jour
            </b>{" "}
            — {fmtInt(pipelineControle.nbControlees)} zone
            {pipelineControle.nbControlees > 1 ? "s" : ""} contrôlée
            {pipelineControle.nbControlees > 1 ? "s" : ""} et{" "}
            {fmtInt(pipelineControle.nbVerifiees)} vérifiée
            {pipelineControle.nbVerifiees > 1 ? "s" : ""} au total.
          </p>
          {/* QUI fait quoi (09/12/2026) : l'utilisateur qui valide l'action
              est celui qui l'a effectuée. */}
          {(pipelineControle.controleurs.length > 0 ||
            pipelineControle.verificateurs.length > 0) && (
            <p className="invd-carte-aide">
              {pipelineControle.controleurs.length > 0 && (
                <>
                  Contrôlé par :{" "}
                  {pipelineControle.controleurs.map((a, i) => (
                    <React.Fragment key={a.nom}>
                      {i > 0 && " · "}
                      <b>{a.nom}</b> ({fmtInt(a.nb)})
                    </React.Fragment>
                  ))}
                </>
              )}
              {pipelineControle.controleurs.length > 0 &&
                pipelineControle.verificateurs.length > 0 && <br />}
              {pipelineControle.verificateurs.length > 0 && (
                <>
                  Vérifié par :{" "}
                  {pipelineControle.verificateurs.map((a, i) => (
                    <React.Fragment key={a.nom}>
                      {i > 0 && " · "}
                      <b>{a.nom}</b> ({fmtInt(a.nb)})
                    </React.Fragment>
                  ))}
                </>
              )}
            </p>
          )}
        </section>

        <h3 id="sec-activite" className="invd-groupe invd-section">Activité &amp; agents</h3>
        {/* ── Activité en direct ────────────────────────────────────────────
            Les zones ouvertes MAINTENANT sur un collecteur. C'est la carte qui
            rend l'écran mural vivant : pastille verte = ça bipe, ambre = pause,
            rouge = plus rien depuis 30 min (zone probablement oubliée, le
            verrou empêche les autres de la reprendre). Données rafraîchies par
            le polling du suivi bipage (60 s), libellés par l'horloge locale. */}
        
        <section className="invd-carte invd-carte-large">
          <header className="invd-carte-tete">
            <h2>
              Activité en direct
              <span className="invd-live-compte">
                {zonesEnCours.length
                  ? `${fmtInt(zonesEnCours.length)} zone${
                      zonesEnCours.length > 1 ? "s" : ""
                    } ouverte${zonesEnCours.length > 1 ? "s" : ""}`
                  : "actualisé toutes les 60 s"}
              </span>
            </h2>
            <Link className="invd-lien" to="/admin/suivi-bipage">
              Suivi du bipage <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Zones actuellement ouvertes sur un collecteur, activité la plus
            récente d'abord. Une zone <b>silencieuse</b> n'a rien scanné depuis
            plus de 30 min : souvent une zone oubliée, que son verrou empêche
            les autres de reprendre. Actualisé automatiquement toutes les 60 s.
          </p>
          {bipage.isLoading ? (
            <p className="invd-attente">Chargement…</p>
          ) : zonesEnCours.length === 0 ? (
            <p className="invd-attente">
              Aucune zone ouverte sur un collecteur en ce moment.
            </p>
          ) : (
            <table className="invd-table">
              <thead>
                <tr>
                  <th>Zone</th>
                  <th>Agent</th>
                  <th className="invd-num">Articles</th>
                  <th className="invd-num">Unités</th>
                  <th className="invd-num">Ouverte depuis</th>
                  <th>Dernière activité</th>
                </tr>
              </thead>
              <tbody>
                {zonesEnCours.map((z) => {
                  const etat =
                    z.silenceMs == null
                      ? "pause"
                      : z.silenceMs < 5 * 60000
                        ? "actif"
                        : z.silenceMs < 30 * 60000
                          ? "pause"
                          : "silence";
                  return (
                    <tr key={z._id}>
                      <td>
                        <span className="invd-zone-code">
                          {z.zoneCode}
                          {z.estComplement && (
                            <span className="invd-live-tag">complément</span>
                          )}
                        </span>
                        {(z.zoneLibelle || z.zoneType) && (
                          <span className="invd-zone-lib">
                            {z.zoneLibelle || ""}
                            {z.zoneLibelle && z.zoneType ? " · " : ""}
                            {z.zoneType || ""}
                          </span>
                        )}
                      </td>
                      <td>
                        <span className="invd-agent">{z.agent?.nom || "—"}</span>
                      </td>
                      <td className="invd-num">{fmtInt(z.totalArticles)}</td>
                      <td className="invd-num">{fmtInt(z.totalQuantite)}</td>
                      <td className="invd-num">{fmtDuree(z.ouvertureMs)}</td>
                      <td>
                        <span className={`invd-live-etat invd-live-${etat}`}>
                          <span className="invd-live-dot" />
                          {etat === "actif"
                            ? "En activité"
                            : z.aScanne
                              ? `Dernier scan ${fmtDepuis(z.silenceMs)}`
                              : "Aucun scan depuis l'ouverture"}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>

        {/* ── Top du jour : qui a le plus bipé AUJOURD'HUI. Sur un écran
            partagé, c'est la carte qui motive — le podium global vit sur
            l'écran Agents, ici c'est la photo de la journée. ── */}
        {aujourdhui.top.length > 0 && (
          <section className="invd-carte invd-carte-large invd-carte-topjour">
            <header className="invd-carte-tete">
              <h2>Top du jour</h2>
              <Link to="/admin/agents-inventaire" className="invd-carte-lien">
                Agents <HiArrowRight />
              </Link>
            </header>
            <ol className="invd-topjour">
              {aujourdhui.top.map((t, i) => (
                <li key={t.nom}>
                  <span className="invd-topjour-rang">
                    {["🥇", "🥈", "🥉"][i]}
                  </span>
                  <span className="invd-topjour-nom">{t.nom}</span>
                  <span className="invd-topjour-val">
                    {fmtInt(t.articles)} art. · {fmtInt(t.zones)} zone
                    {t.zones > 1 ? "s" : ""}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        )}

        {/* ── Activité du jour, heure par heure (09/12/2026) ─────────────── */}
        {activiteParHeure.length > 0 && (
          <section className="invd-carte invd-carte-large">
            <header className="invd-carte-tete">
              <h2>Activité du jour, heure par heure</h2>
            </header>
            <p className="invd-carte-aide">
              Articles comptés aujourd'hui, répartis sur la durée de comptage
              de chaque zone (estimation — l'heure exacte de chaque scan n'est
              pas connue). Les creux sont des pauses… ou des collecteurs en
              panne.
            </p>
            <ResponsiveContainer width="100%" height={130}>
              <BarChart
                data={activiteParHeure}
                margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
              >
                <CartesianGrid stroke={CH.grille} vertical={false} />
                <XAxis dataKey="label" fontSize={10} stroke={CH.axe} tickLine={false} />
                <YAxis fontSize={10} stroke={CH.axe} tickFormatter={fmtCompact} width={40} tickLine={false} />
                <Tooltip content={<InvdTooltip />} />
                <Bar dataKey="articles" name="Articles comptés" fill={CH.bleu} maxBarSize={22} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </section>
        )}

        {/* ── Comptages déposés ─────────────────────────────────────────── */}
        <section className="invd-carte">
          <header className="invd-carte-tete">
            <h2>Comptages</h2>
            <Link className="invd-lien" to="/admin/suivi-bipage">
              Suivi du bipage <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Zones ouvertes au collecteur. Une zone « en cours » n'a pas encore
            été déposée.
          </p>
          {bipage.isLoading ? (
            <p className="invd-attente">Chargement…</p>
          ) : (
            <div className="invd-repartition">
              <div className="invd-rep">
                <span className="invd-rep-val" style={{ color: "#22c55e" }}>
                  {fmtInt(tBipage?.nbTermines)}
                </span>
                <span className="invd-rep-lbl">Déposés</span>
              </div>
              <div className="invd-rep">
                <span className="invd-rep-val" style={{ color: "#3b82f6" }}>
                  {fmtInt(tBipage?.nbEnCours)}
                </span>
                <span className="invd-rep-lbl">En cours</span>
              </div>
              <div className="invd-rep">
                <span className="invd-rep-val">
                  {fmtDuree(tBipage?.tempsActifMs)}
                </span>
                <span className="invd-rep-lbl">Temps de comptage</span>
              </div>
            </div>
          )}
          {/* Rythme : unités comptées par jour de dépôt. Une seule série, donc
              une seule couleur et pas de légende — le titre dit tout. */}
          {activiteParJour.length > 1 && (
            <ResponsiveContainer width="100%" height={140}>
              <BarChart data={activiteParJour} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
                <CartesianGrid stroke={CH.grille} vertical={false} />
                <XAxis dataKey="label" fontSize={10} stroke={CH.axe} tickLine={false} />
                <YAxis fontSize={10} stroke={CH.axe} tickFormatter={fmtCompact} width={40} tickLine={false} />
                <Tooltip content={<InvdTooltip />} />
                <Bar dataKey="unites" name="Unités comptées" fill={CH.bleu} maxBarSize={24} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          )}
          {/* Cadence de l'équipe jour par jour (09/12/2026) : articles/min de
              temps effectif — une équipe qui ralentit se voit ici avant de se
              voir sur la date de fin. Une seule série : pas de légende. */}
          {cadenceParJour.length > 1 && (
            <>
              <p className="invd-carte-aide">
                Cadence moyenne de l'équipe (articles par minute de temps
                effectif), jour par jour.
              </p>
              <ResponsiveContainer width="100%" height={120}>
                <LineChart
                  data={cadenceParJour}
                  margin={{ top: 8, right: 8, left: 0, bottom: 0 }}
                >
                  <CartesianGrid stroke={CH.grille} vertical={false} />
                  <XAxis dataKey="label" fontSize={10} stroke={CH.axe} tickLine={false} />
                  <YAxis fontSize={10} stroke={CH.axe} width={40} tickLine={false} />
                  <Tooltip content={<InvdTooltip />} />
                  <Line
                    type="monotone"
                    dataKey="cadence"
                    name="art/min"
                    stroke={CH.bleu}
                    strokeWidth={2}
                    dot={{ r: 2.5 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            </>
          )}
        </section>

        {/* ── Agents de l'inventaire ────────────────────────────────────── */}
        <section className="invd-carte invd-carte-large">
          <header className="invd-carte-tete">
            <h2>Agents de l'inventaire</h2>
            <Link className="invd-lien" to="/admin/agents-inventaire">
              Tous les agents <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Classés par production — zones comptées et coupons scannés confondus.
            Le <b>temps effectif</b> ignore les silences longs.
          </p>
          {/* Cadence par agent (09/12/2026) : LA lecture directe des
              bipages/minute — une barre par agent, du plus rapide au plus
              lent, volume bipé rappelé au bout. Mise à jour par le socket
              inventaire:maj + polling 2 min. Le nuage rapidité × fiabilité
              vit sur l'écran Agents. */}
          {cadenceParAgent.length > 1 && (
            <>
              <p className="invd-carte-aide">
                Cadence par agent : articles par minute de <b>temps effectif</b>{" "}
                (les pauses de plus de 3 min ne comptent pas).
              </p>
              <ResponsiveContainer
                width="100%"
                height={cadenceParAgent.length * 30 + 48}
              >
                <BarChart
                  layout="vertical"
                  data={cadenceParAgent}
                  margin={{ top: 4, right: 86, left: 0, bottom: 0 }}
                  barCategoryGap="28%"
                >
                  <CartesianGrid stroke={CH.grille} horizontal={false} />
                  <XAxis type="number" fontSize={10} stroke={CH.axe} tickLine={false} />
                  <YAxis
                    type="category"
                    dataKey="nom"
                    width={120}
                    fontSize={11}
                    stroke={CH.axe}
                    tickLine={false}
                  />
                  <Tooltip content={<InvdTooltip />} />
                  <Bar dataKey="cadence" name="art/min" fill={CH.bleu} maxBarSize={16} radius={[0, 4, 4, 0]}>
                    <LabelList
                      dataKey="cadence"
                      position="right"
                      formatter={(v, _n, props) => {
                        const art = props?.payload?.articles;
                        return `${Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 1 })} art/min${art ? ` · ${fmtCompact(art)} art` : ""}`;
                      }}
                      style={{ fill: "#a7a7b8", fontSize: 10 }}
                    />
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </>
          )}
          {agents.isLoading ? (
            <p className="invd-attente">Chargement des agents…</p>
          ) : topAgents.length === 0 ? (
            <p className="invd-attente">
              Personne n'a encore travaillé sur cet inventaire.
            </p>
          ) : (
            <table className="invd-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th className="invd-num">Zones</th>
                  <th className="invd-num">Coupons</th>
                  <th className="invd-num">Articles</th>
                  <th className="invd-num">Unités</th>
                  <th className="invd-num">Temps effectif</th>
                </tr>
              </thead>
              <tbody>
                {topAgents.map((a) => (
                  <tr key={a.id || a.nom}>
                    <td>
                      <span className="invd-agent">{a.nom || "—"}</span>
                      {a.email && (
                        <span className="invd-agent-mail">{a.email}</span>
                      )}
                    </td>
                    <td className="invd-num">{fmtInt(a.nbZones)}</td>
                    <td className="invd-num">{fmtInt(a.totalPhases)}</td>
                    <td className="invd-num">{fmtInt(a.totalArticles)}</td>
                    <td className="invd-num">{fmtInt(a.totalQuantite)}</td>
                    <td className="invd-num">{fmtDuree(a.tempsActifMs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <h3 id="sec-qualite" className="invd-groupe invd-section">Qualité &amp; écarts</h3>

        {/* ── Zones les plus retouchées ─────────────────────────────────────
            Ce que l'écran cherche : où le comptage a demandé le plus de
            reprises à la main. Beaucoup d'ajouts ou de corrections sur une
            zone, c'est un comptage à refaire ou un rayon mal tenu — et le
            regroupement par emplacement dit si le problème est au DOCK ou au
            MAGASIN. */}
        <section className="invd-carte invd-carte-large">
          <header className="invd-carte-tete">
            <h2>Zones les plus retouchées</h2>
          </header>
          <p className="invd-carte-aide">
            Lignes <b>ajoutées</b> depuis l'écran ou <b>corrigées</b> (NART ou
            quantité), par emplacement. La <b>part</b> compte autant que le
            nombre : 3 reprises sur 5 lignes est plus inquiétant que 3 sur 500.
            Les zones sans aucune reprise ne sont pas listées.
          </p>

          {retouches.isLoading ? (
            <p className="invd-attente">Chargement…</p>
          ) : !emplacements.length ? (
            <p className="invd-attente">
              Aucune ligne retouchée à la main pour l'instant.
            </p>
          ) : (
            <div className="invd-empl-grille">
              {emplacements.map((e) => (
                <div key={e.emplacement} className="invd-empl">
                  <div className="invd-empl-tete">
                    <span className="invd-empl-nom">{e.emplacement}</span>
                    <span className="invd-empl-chiffre">
                      {fmtInt(e.touchees)} ligne{e.touchees > 1 ? "s" : ""} sur{" "}
                      {fmtInt(e.lignes)}
                      <span className="invd-empl-detail">
                        {" "}
                        · {fmtInt(e.ajoutees)} ajout
                        {e.ajoutees > 1 ? "s" : ""} · {fmtInt(e.modifiees)}{" "}
                        correction{e.modifiees > 1 ? "s" : ""}
                      </span>
                    </span>
                  </div>
                  <p className="invd-empl-zones">
                    {fmtInt(e.nbZonesTouchees)} zone
                    {e.nbZonesTouchees > 1 ? "s" : ""} concernée
                    {e.nbZonesTouchees > 1 ? "s" : ""} sur{" "}
                    {fmtInt(e.nbZonesComptees)} comptée
                    {e.nbZonesComptees > 1 ? "s" : ""}
                  </p>

                  <table className="invd-table">
                    <thead>
                      <tr>
                        <th>Zone</th>
                        <th className="invd-num">Ajoutées</th>
                        <th className="invd-num">Corrigées</th>
                        <th className="invd-num">Part</th>
                      </tr>
                    </thead>
                    <tbody>
                      {e.zones.slice(0, 8).map((z) => (
                        <tr key={z.code}>
                          <td>
                            <span className="invd-zone-code">{z.code}</span>
                            {z.libelle && (
                              <span className="invd-zone-lib">{z.libelle}</span>
                            )}
                          </td>
                          <td className="invd-num">{fmtInt(z.ajoutees)}</td>
                          <td className="invd-num">{fmtInt(z.modifiees)}</td>
                          <td className="invd-num">
                            {/* Au-delà d'un quart de la zone reprise à la main,
                                le comptage mérite qu'on aille voir. */}
                            <span
                              className={`invd-part${
                                z.pct >= 25 ? " invd-part-fort" : ""
                              }`}
                            >
                              {z.pct} %
                            </span>
                            <span className="invd-part-sur">
                              {" "}
                              ({fmtInt(z.touchees)}/{fmtInt(z.lignes)})
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>

                  {e.zones.length > 8 && (
                    <p className="invd-empl-reste">
                      + {fmtInt(e.zones.length - 8)} autre
                      {e.zones.length - 8 > 1 ? "s" : ""} zone
                      {e.zones.length - 8 > 1 ? "s" : ""} concernée
                      {e.zones.length - 8 > 1 ? "s" : ""}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          <div className="invd-liens">
            <Link className="invd-lien" to="/admin/zones-retouchees">
              Classement de toutes les zones <HiArrowRight />
            </Link>
            <Link className="invd-lien" to="/admin/bipages">
              Voir le détail des bipages <HiArrowRight />
            </Link>
          </div>
        </section>

        {/* ── Écarts de stock (alignés sur la FEUILLE D'ÉCARTS) ─────────────
            Depuis le 16/12/2026 (demande client), cette section affiche la
            SYNTHÈSE de la feuille d'écarts (?format=dashboard) : mêmes lignes,
            mêmes totaux que le PDF/Excel générés — cumul PAR ARTICLE toutes
            zones confondues, stock figé si actif, corrections et exclusions
            appliquées, périmètre « articles comptés », seuil 0. L'ancien
            calcul par zone soustrayait le stock TOTAL de l'article dans
            CHAQUE zone où il était compté : manquants fantômes massifs.
            ⚠️ Requête la plus lourde de la page : son propre état de
            chargement, le reste n'attend pas. */}
        <section className="invd-carte invd-carte-large">
          <header className="invd-carte-tete">
            <h2>Écarts de stock — synthèse de la feuille d'écarts</h2>
          </header>
          <p className="invd-carte-aide">
            <b>Écart</b> = quantité totale comptée (toutes zones confondues) −
            stock de référence ({ecarts.data?.stockFige?.actif
              ? "photo du stock figé"
              : "stock ERP"}), valorisé au prix de revient — exactement les
            chiffres de la <b>feuille d'écarts</b> générée (articles comptés,
            seuil 0{ecarts.data?.exclusionsActives ? ", exclusions appliquées" : ""}).
            Un <span className="invd-ec-moins">manquant</span> est négatif, un{" "}
            <span className="invd-ec-plus">excédent</span> positif. Un article
            compté dans <b>plusieurs zones</b> a un écart global : il est classé
            à part (« multi-zones »), pas attribué à un rayon.
          </p>

          {ecarts.isLoading ? (
            <p className="invd-attente">
              Calcul des écarts… (la feuille complète est recalculée)
            </p>
          ) : !tEcarts || !tEcarts.nbEnEcart ? (
            <p className="invd-attente">
              Aucun article en écart avec ces règles (ou aucun comptage
              déposé).
            </p>
          ) : (
            <>
              <div className="invd-repartition invd-ec-totaux">
                <div className="invd-rep">
                  <span
                    className={`invd-rep-val ${
                      (tEcarts?.netXpf || 0) < 0
                        ? "invd-ec-moins"
                        : "invd-ec-plus"
                    }`}
                  >
                    {fmtXpf(tEcarts?.netXpf)}
                  </span>
                  <span className="invd-rep-lbl">Écart net valorisé</span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val invd-ec-moins">
                    {fmtXpf(tEcarts?.manquantsXpf)}
                  </span>
                  <span className="invd-rep-lbl">
                    Manquants ({fmtInt(tEcarts?.nbManquants)} art.)
                  </span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val invd-ec-plus">
                    {fmtXpf(tEcarts?.excedentsXpf)}
                  </span>
                  <span className="invd-rep-lbl">
                    Excédents ({fmtInt(tEcarts?.nbExcedents)} art.)
                  </span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val">
                    {fmtXpf(tEcarts?.ampleurXpf)}
                  </span>
                  <span className="invd-rep-lbl">Ampleur (Σ|écart|)</span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val">
                    {fmtInt(tEcarts?.nbEnEcart)}
                  </span>
                  <span className="invd-rep-lbl">Articles en écart</span>
                </div>
                {multiEcart && multiEcart.nb > 0 && (
                  <div className="invd-rep">
                    <span className="invd-rep-val">
                      {fmtXpf(multiEcart.netXpf)}
                    </span>
                    <span className="invd-rep-lbl">
                      Multi-zones ({fmtInt(multiEcart.nb)} art.)
                    </span>
                  </div>
                )}
              </div>

              {/* Divergent : manquant à gauche en rouge, excédent à droite en
                  bleu (jamais vert/rouge : illisible en vision daltonienne),
                  zéro au centre. Classement par montant, signe ignoré. */}
              {ecartsChart.length > 0 && (
                <ResponsiveContainer
                  width="100%"
                  height={Math.max(140, ecartsChart.length * 30 + 56)}
                >
                  <BarChart
                    data={ecartsChart}
                    layout="vertical"
                    margin={{ top: 4, right: 24, left: 8, bottom: 0 }}
                    stackOffset="sign"
                    barCategoryGap="25%"
                  >
                    <CartesianGrid stroke={CH.grille} horizontal={false} />
                    <XAxis
                      type="number"
                      fontSize={10}
                      stroke={CH.axe}
                      tickFormatter={fmtCompact}
                      tickLine={false}
                    />
                    <YAxis
                      type="category"
                      dataKey="label"
                      width={118}
                      fontSize={10}
                      stroke={CH.axe}
                      tickLine={false}
                    />
                    <Tooltip content={<InvdTooltip />} />
                    <Legend wrapperStyle={{ fontSize: "10px" }} />
                    <ReferenceLine x={0} stroke={CH.axe} strokeOpacity={0.6} />
                    <Bar
                      dataKey="manquant"
                      name="Manquant"
                      stackId="e"
                      fill={CH.manquant}
                      maxBarSize={16}
                      radius={[4, 0, 0, 4]}
                      unit="xpf"
                    />
                    <Bar
                      dataKey="excedent"
                      name="Excédent"
                      stackId="e"
                      fill={CH.excedent}
                      maxBarSize={16}
                      radius={[0, 4, 4, 0]}
                      unit="xpf"
                    />
                  </BarChart>
                </ResponsiveContainer>
              )}

              {/* Top 10 des RAYONS par ampleur — manquants et excédents
                  séparés, net en dernier. Une zone absente de ce classement
                  n'a AUCUN article en écart qui lui soit attribué. */}
              <table className="invd-table invd-ec-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th>Emplacement</th>
                    <th className="invd-num">Articles en écart</th>
                    <th className="invd-num">Manquants</th>
                    <th className="invd-num">Excédents</th>
                    <th className="invd-num">Écart net</th>
                  </tr>
                </thead>
                <tbody>
                  {zonesEcart.slice(0, 10).map((z) => (
                    <tr key={`${z.zoneCode}-${z.zoneType}`}>
                      <td>
                        <span className="invd-zone-code">{z.zoneCode}</span>
                        {z.libelle && (
                          <span className="invd-zone-lib">{z.libelle}</span>
                        )}
                      </td>
                      <td className="invd-ec-empl">{z.zoneType || "—"}</td>
                      <td className="invd-num">{fmtInt(z.nb)}</td>
                      <td className="invd-num invd-ec-moins">
                        {z.manquantsXpf ? fmtXpf(z.manquantsXpf) : "—"}
                      </td>
                      <td className="invd-num invd-ec-plus">
                        {z.excedentsXpf ? fmtXpf(z.excedentsXpf) : "—"}
                      </td>
                      <td
                        className={`invd-num invd-ec-val ${
                          z.netXpf < 0
                            ? "invd-ec-moins"
                            : z.netXpf > 0
                              ? "invd-ec-plus"
                              : ""
                        }`}
                      >
                        {fmtXpf(z.netXpf)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              {zonesEcart.length > 10 && (
                <p className="invd-empl-reste">
                  + {fmtInt(zonesEcart.length - 10)} autre
                  {zonesEcart.length - 10 > 1 ? "s" : ""} zone
                  {zonesEcart.length - 10 > 1 ? "s" : ""} en écart — les zones
                  comptées absentes de ce classement n'ont aucun écart attribué
                </p>
              )}
              {zonesPropres.length > 0 && (
                <p className="invd-carte-aide">
                  <b>Rayons les moins touchés</b> (parmi ceux en écart) :{" "}
                  {zonesPropres
                    .map(
                      (z) =>
                        `${z.zoneCode}${z.zoneType ? ` (${z.zoneType})` : ""} — ${fmtXpf(z.netXpf)}`,
                    )
                    .join(" · ")}
                </p>
              )}

              {/* ── Fournisseurs : qui concentre les écarts ────────────────
                  Mêmes lignes que la feuille, agrégées par code fournisseur
                  de la fiche article — l'équivalent du « PDF fournisseurs ». */}
              {fournEcart.length > 0 && (
                <>
                  <h3 className="invd-ss-titre">
                    Fournisseurs les plus en écart
                  </h3>
                  <table className="invd-table invd-ec-table">
                    <thead>
                      <tr>
                        <th>Fourn.</th>
                        <th>Fournisseur</th>
                        <th className="invd-num">Articles en écart</th>
                        <th className="invd-num">Manquants</th>
                        <th className="invd-num">Excédents</th>
                        <th className="invd-num">Écart net</th>
                      </tr>
                    </thead>
                    <tbody>
                      {fournEcart.slice(0, 8).map((f) => (
                        <tr key={f.code}>
                          <td className="invd-zone-code">{f.code}</td>
                          <td>{f.nom || "—"}</td>
                          <td className="invd-num">{fmtInt(f.nb)}</td>
                          <td className="invd-num invd-ec-moins">
                            {f.manquantsXpf ? fmtXpf(f.manquantsXpf) : "—"}
                          </td>
                          <td className="invd-num invd-ec-plus">
                            {f.excedentsXpf ? fmtXpf(f.excedentsXpf) : "—"}
                          </td>
                          <td
                            className={`invd-num invd-ec-val ${
                              f.netXpf < 0
                                ? "invd-ec-moins"
                                : f.netXpf > 0
                                  ? "invd-ec-plus"
                                  : ""
                            }`}
                          >
                            {fmtXpf(f.netXpf)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {fournPropres.length > 0 && (
                    <p className="invd-carte-aide">
                      <b>Fournisseurs les moins touchés</b> (parmi ceux en
                      écart) :{" "}
                      {fournPropres
                        .map((f) => `${f.nom || f.code} — ${fmtXpf(f.netXpf)}`)
                        .join(" · ")}
                      {fournEcart.length > 8
                        ? ` · ${fmtInt(fournEcart.length)} fournisseurs en écart au total`
                        : ""}
                    </p>
                  )}
                </>
              )}
            </>
          )}

          <div className="invd-liens">
            <Link className="invd-lien" to="/admin/ecarts-zones">
              Classement de tous les écarts <HiArrowRight />
            </Link>
            <Link className="invd-lien" to="/admin/recap-zones">
              Voir le récap détaillé par zone <HiArrowRight />
            </Link>
          </div>
        </section>

        {/* ── Proformas intégrées par zone ──────────────────────────────────
            Les zones comptées SANS collecteur (papier → proforma ERP → import).
            Une zone qui n'apparaît qu'ici n'a jamais vu de douchette : bon à
            savoir au moment de juger ses écarts. */}
        <section className="invd-carte">
          <header className="invd-carte-tete">
            <h2>Proformas intégrées</h2>
            <Link className="invd-lien" to="/admin/inventaire-progression">
              Importer (Progression) <HiArrowRight />
            </Link>
          </header>
          <p className="invd-carte-aide">
            Comptages importés depuis une proforma de l'ERP (zones comptées sans
            collecteur). Les déductions comptent en négatif dans les unités.
          </p>
          {proformas.isLoading ? (
            <p className="invd-attente">Chargement…</p>
          ) : !zonesProformas.length ? (
            <p className="invd-attente">
              Aucune proforma intégrée sur cet inventaire pour l'instant.
            </p>
          ) : (
            <>
              <div className="invd-repartition">
                <div className="invd-rep">
                  <span className="invd-rep-val">
                    {fmtInt(tProformas?.nbProformas)}
                  </span>
                  <span className="invd-rep-lbl">Proformas</span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val">
                    {fmtInt(tProformas?.nbZones)}
                  </span>
                  <span className="invd-rep-lbl">Zones servies</span>
                </div>
                <div className="invd-rep">
                  <span className="invd-rep-val">
                    {fmtInt(tProformas?.unites)}
                  </span>
                  <span className="invd-rep-lbl">Unités (net)</span>
                </div>
              </div>
              <table className="invd-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th className="invd-num">Proformas</th>
                    <th className="invd-num">Lignes</th>
                    <th className="invd-num">Unités</th>
                  </tr>
                </thead>
                <tbody>
                  {zonesProformas.slice(0, 8).map((z) => (
                    <tr key={`${z.zoneCode}-${z.zoneType}`}>
                      <td>
                        <span className="invd-zone-code">{z.zoneCode}</span>
                        {z.zoneType && (
                          <span className="invd-zone-lib">{z.zoneType}</span>
                        )}
                      </td>
                      <td
                        className="invd-num"
                        title={
                          z.numfacts?.length
                            ? `N° : ${z.numfacts.join(", ")}`
                            : undefined
                        }
                      >
                        {fmtInt(z.nbProformas)}
                      </td>
                      <td className="invd-num">{fmtInt(z.lignes)}</td>
                      <td
                        className={`invd-num${z.unites < 0 ? " invd-ec-moins" : ""}`}
                      >
                        {Number(z.unites).toLocaleString("fr-FR", {
                          maximumFractionDigits: 3,
                        })}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {zonesProformas.length > 8 && (
                <p className="invd-empl-reste">
                  + {fmtInt(zonesProformas.length - 8)} autre
                  {zonesProformas.length - 8 > 1 ? "s" : ""} zone
                  {zonesProformas.length - 8 > 1 ? "s" : ""}
                </p>
              )}
            </>
          )}
        </section>

      </div>
    </div>
  );
};

export default AdminInventaireDashboardScreen;
