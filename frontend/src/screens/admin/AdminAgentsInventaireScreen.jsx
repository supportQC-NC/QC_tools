// src/screens/admin/AdminAgentsInventaireScreen.jsx
//
// Agents de l'inventaire — la liste des personnes qui ont travaillé sur
// l'inventaire, et ce que chacune a produit.
//
// L'écran réunit les DEUX façons de participer, jusque-là invisibles l'une
// pour l'autre :
//   · le collecteur (zones bipées, articles, unités, temps effectif) ;
//   · les coupons détachables rapportés au poste (papillonnage / bipage /
//     contrôle), dont l'agent est désigné au moment du scan.
// Un renfort venu d'une autre société du groupe apparaît donc ici comme les
// autres : la liste des agents n'est pas bornée à la société de l'inventaire.
import React, { useMemo, useState } from "react";
import { useSelector } from "react-redux";
import { Link } from "react-router-dom";
import {
  HiUserGroup,
  HiRefresh,
  HiDownload,
  HiSearch,
  HiChevronRight,
  HiChevronDown,
  HiClipboardCheck,
} from "react-icons/hi";
import * as XLSX from "xlsx";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetAgentsInventaireQuery } from "../../slices/inventaireCollecteApiSlice";
import RetourHaut from "../../components/ui/RetourHaut/RetourHaut";
import "./InventaireZonesCommun.css";
import "./AdminAgentsInventaireScreen.css";

// Même formateur de durée que le suivi bipage et les stats réappro : un seul
// vocabulaire dans toute l'application.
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

// Libellés et couleurs des phases attestées par un coupon détachable
// (mêmes couleurs que les pastilles de l'écran Progression d'inventaire).
const PHASE_LABEL = {
  papillonnage: "Papillonnage",
  bipage: "Bipage",
  controle: "Contrôle",
};
const PHASE_COLOR = {
  papillonnage: "#f59e0b",
  bipage: "#4da6ff",
  controle: "#4ade80",
};

const fmtDateHeure = (v) =>
  v
    ? new Date(v).toLocaleString("fr-FR", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "—";

// Cadence de bipage : articles par minute de temps EFFECTIF. `null` tant
// qu'aucun temps n'est mesuré — afficher « — » plutôt qu'un 0 trompeur.
const fmtCadence = (v) =>
  v == null
    ? "—"
    : Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 1 });

// Quantités à 3 décimales (articles au mètre), zéros de fin supprimés.
const fmtQte = (v) =>
  v == null
    ? "—"
    : Number(v).toLocaleString("fr-FR", { maximumFractionDigits: 3 });

// Cadence d'UNE zone, calculée depuis ses propres champs.
const cadenceZone = (z) =>
  z.tempsActifMs > 0
    ? Math.round((z.totalArticles / (z.tempsActifMs / 60000)) * 10) / 10
    : null;

const fmtPct = (v) => (v == null ? "—" : `${fmtCadence(v)} %`);

// Initiales d'un agent pour les points du graphique (« Jean Dupont » → JD).
const initiales = (nom) =>
  String(nom || "?")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((m) => m[0].toUpperCase())
    .join("");

// ── Graphique rapidité × fiabilité ─────────────────────────────────────────
// Un point par agent : X = articles/min (plus à droite = plus rapide),
// Y = taux d'erreur combiné en % (axe STANDARD : plus haut = plus d'erreurs).
// Le bon coin est donc en BAS À DROITE — les quatre quadrants, découpés par
// les médianes, sont nommés sur le fond. La taille du point suit le volume
// bipé, et chaque point porte le nom de l'agent (anti-collision simple).
export const ScatterAgents = ({ agents }) => {
  const pts = agents.filter(
    (a) => a.articlesParMinute != null && a.totalArticles > 0,
  );
  if (pts.length < 2) return null;

  const W = 760;
  const H = 400;
  // Marge droite élargie (09/12/2026) : la valeur de la médiane horizontale
  // s'écrit HORS du cadre — aucune collision possible avec un point.
  const P = { l: 58, r: 72, t: 24, b: 52 };
  const IW = W - P.l - P.r;
  const IH = H - P.t - P.b;

  // Pas « rond » (1/2/5 × 10^n) pour des graduations lisibles.
  const pasRond = (max, nCible) => {
    const brut = max / Math.max(1, nCible);
    const p = Math.pow(10, Math.floor(Math.log10(brut || 1)));
    const m = brut / p;
    return (m > 5 ? 10 : m > 2 ? 5 : m > 1 ? 2 : 1) * p;
  };
  const xs = pts.map((p) => p.articlesParMinute);
  const ys = pts.map((p) => p.tauxErreurCombine ?? 0);
  // Domaine calé sur les données (petite marge), graduations « rondes »
  // seulement jusqu'au max — pas de grand vide à droite du nuage.
  const xMax = (Math.max(...xs) || 1) * 1.12;
  const yMax = Math.max(1.5, Math.max(...ys) * 1.25);
  const pasX = pasRond(xMax, 6);
  const pasY = pasRond(yMax, 4);
  const X = (v) => P.l + (v / xMax) * IW;
  // Axe standard : 0 % d'erreur EN BAS, le taux monte vers le haut. Retraits
  // internes : 24 px en bas et 12 px en haut, pour que les points extrêmes ne
  // touchent ni l'axe ni les noms de quadrants écrits dans les coins.
  const Y = (v) => P.t + 12 + (IH - 36) * (1 - v / yMax);
  const ticksX = [];
  for (let v = 0; v <= xMax + 1e-9; v += pasX) ticksX.push(Math.round(v * 100) / 100);
  const ticksY = [];
  for (let v = 0; v <= yMax + 1e-9; v += pasY) ticksY.push(Math.round(v * 100) / 100);

  const mediane = (arr) => {
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  const mx = mediane(xs);
  const my = mediane(ys);

  // Taille du point = volume bipé (aire ∝ lignes, bornée 6-14 px de rayon).
  const volMax = Math.max(...pts.map((p) => p.totalArticles));
  const rayon = (a) =>
    6 + 8 * Math.sqrt((a.totalArticles || 0) / (volMax || 1));

  // Nom court : « Nicolas Leroux » → « Nicolas L. »
  const nomCourt = (nom) => {
    const mots = String(nom || "?").split(/\s+/).filter(Boolean);
    if (mots.length <= 1) return mots[0] || "?";
    return `${mots[0]} ${mots[mots.length - 1][0].toUpperCase()}.`;
  };

  // Position des étiquettes : à droite du point (à gauche près du bord),
  // puis anti-collision verticale — deux étiquettes qui se chevauchent sont
  // écartées l'une sous l'autre.
  const labels = pts
    .map((a) => {
      const r = rayon(a);
      const cx = X(a.articlesParMinute);
      const cy = Y(a.tauxErreurCombine ?? 0);
      const texte = nomCourt(a.nom);
      const wTexte = texte.length * 6.4;
      const droite = cx + r + 6 + wTexte <= W - P.r;
      return {
        a,
        cx,
        cy,
        r,
        texte,
        x: droite ? cx + r + 6 : cx - r - 6,
        ancre: droite ? "start" : "end",
        y: cy + 3.5,
        wTexte,
      };
    })
    .sort((l1, l2) => l1.y - l2.y);
  for (let i = 1; i < labels.length; i += 1) {
    const prev = labels[i - 1];
    const cur = labels[i];
    const x1 = prev.ancre === "start" ? prev.x : prev.x - prev.wTexte;
    const x2 = cur.ancre === "start" ? cur.x : cur.x - cur.wTexte;
    const seChevauchent =
      Math.max(x1, x2) <
      Math.min(
        x1 + prev.wTexte,
        x2 + cur.wTexte,
      );
    if (seChevauchent && cur.y - prev.y < 13) cur.y = prev.y + 13;
  }

  const quadrants = [
    // [x, y, ancre, baseline, libellé, classe]
    [W - P.r - 8, P.t + IH - 8, "end", "sc-q-bon", "RAPIDES & FIABLES"],
    [P.l + 8, P.t + IH - 8, "start", "sc-q", "fiables mais lents"],
    [W - P.r - 8, P.t + 14, "end", "sc-q", "rapides mais imprécis"],
    [P.l + 8, P.t + 14, "start", "sc-q", "lents & imprécis"],
  ];

  return (
    <div className="agents-scatter">
      <div className="agents-scatter-titre">
        Rapidité × fiabilité
        <span className="agents-scatter-medianes">
          médianes de l'équipe : {fmtCadence(mx)} art/min ·{" "}
          {fmtCadence(my)} % d'erreurs
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Rapidité × fiabilité">
        {/* Fond du bon quadrant (bas-droit : rapide ET peu d'erreurs). */}
        <rect
          x={X(mx)}
          y={Y(my)}
          width={W - P.r - X(mx)}
          height={P.t + IH - Y(my)}
          className="sc-zone-bonne"
        />
        {/* Grille discrète + graduations. */}
        {ticksX.map((v) => (
          <g key={`gx${v}`}>
            <line x1={X(v)} y1={P.t} x2={X(v)} y2={P.t + IH} className="sc-grille" />
            <text x={X(v)} y={P.t + IH + 16} textAnchor="middle" className="sc-grad">
              {fmtCadence(v)}
            </text>
          </g>
        ))}
        {ticksY.map((v) => (
          <g key={`gy${v}`}>
            <line x1={P.l} y1={Y(v)} x2={W - P.r} y2={Y(v)} className="sc-grille" />
            <text x={P.l - 8} y={Y(v) + 3.5} textAnchor="end" className="sc-grad">
              {fmtCadence(v)} %
            </text>
          </g>
        ))}
        <rect x={P.l} y={P.t} width={IW} height={IH} className="sc-cadre" />

        {/* Médianes : la frontière des quadrants. Leurs VALEURS s'écrivent
            HORS du cadre (au-dessus pour la verticale, à droite pour
            l'horizontale) : lisibles sur le graphe, zéro collision avec un
            point (09/12/2026 — avant, elles n'étaient que dans le titre). */}
        <line x1={X(mx)} y1={P.t} x2={X(mx)} y2={P.t + IH} className="sc-med" />
        <line x1={P.l} y1={Y(my)} x2={W - P.r} y2={Y(my)} className="sc-med" />
        <text x={X(mx)} y={P.t - 8} textAnchor="middle" className="sc-med-lbl">
          méd. {fmtCadence(mx)} art/min
        </text>
        <text
          x={W - P.r + 6}
          y={Y(my) + 3.5}
          textAnchor="start"
          className="sc-med-lbl"
        >
          méd. {fmtCadence(my)} %
        </text>

        {/* Noms des quadrants. */}
        {quadrants.map(([x, y, ancre, classe, texte]) => (
          <text key={texte} x={x} y={y} textAnchor={ancre} className={classe}>
            {texte}
          </text>
        ))}

        {/* Titres d'axes. */}
        <text x={P.l + IW / 2} y={H - 10} textAnchor="middle" className="sc-axe">
          Rapidité — articles bipés / min →
        </text>
        <text
          x={16}
          y={P.t + IH / 2}
          textAnchor="middle"
          className="sc-axe"
          transform={`rotate(-90 16 ${P.t + IH / 2})`}
        >
          Taux d'erreur (%) ↑
        </text>

        {/* Points (volume bipé = taille) puis étiquettes nominatives. */}
        {labels.map((l) => (
          <g
            key={String(l.a.user || l.a.nom)}
            className={`sc-pt ${
              l.a.scoreEfficacite == null ? "sc-pt-horsclassement" : ""
            }`}
          >
            <title>
              {`${l.a.nom}\n${fmtCadence(l.a.articlesParMinute)} articles/min · ${fmtCadence(
                l.a.tauxErreurCombine ?? 0,
              )} % d'erreurs\n${l.a.totalArticles} lignes bipées · ${
                l.a.nbErreurs
              } corrigée${l.a.nbErreurs > 1 ? "s" : ""} · ${
                l.a.nbInconnus || 0
              } code${l.a.nbInconnus > 1 ? "s" : ""} inconnu${
                l.a.nbInconnus > 1 ? "s" : ""
              }${
                l.a.scoreEfficacite == null
                  ? "\nVolume insuffisant pour le classement"
                  : `\nScore : ${l.a.scoreEfficacite}/100`
              }`}
            </title>
            <circle cx={l.cx} cy={l.cy} r={l.r} />
            <text x={l.x} y={l.y} textAnchor={l.ancre} className="sc-nom">
              {l.texte}
            </text>
          </g>
        ))}
      </svg>
      <div className="agents-scatter-legende">
        Chaque point est un agent — <b>taille du point = volume bipé</b> ; les
        pointillés sont les médianes de l'équipe ; le coin vert (bas-droit) =
        rapide et peu d'erreurs. Un point estompé n'a pas le volume minimum
        pour être classé. Survolez un point pour le détail.
      </div>
    </div>
  );
};

const AdminAgentsInventaireScreen = () => {
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";

  const [session, setSession] = useState("active");
  const [search, setSearch] = useState("");
  const [ouverts, setOuverts] = useState({});
  // Deux vues : l'analyse PAR AGENT (podium, graphique, tableau) et
  // l'analyse PAR ZONE (les rayons les plus longs / les plus problématiques).
  const [vue, setVue] = useState("agents");
  const [triZone, setTriZone] = useState({ champ: "tempsActifMs", sens: -1 });
  // Tri du tableau des agents — « defaut » = l'ordre serveur (production :
  // zones + coupons), sinon la colonne cliquée.
  const [triAgents, setTriAgents] = useState({ champ: "defaut", sens: -1 });

  const { data, isLoading, isFetching, refetch } = useGetAgentsInventaireQuery(
    { entrepriseId: selectedEntreprise, session },
    { skip: !selectedEntreprise, pollingInterval: 30000 },
  );

  const agents = useMemo(() => {
    const liste = data?.agents || [];
    const q = search.trim().toLowerCase();
    const filtres = q
      ? liste.filter(
          (a) =>
            (a.nom || "").toLowerCase().includes(q) ||
            (a.email || "").toLowerCase().includes(q),
        )
      : liste;
    const { champ, sens } = triAgents;
    if (champ === "defaut") return filtres;
    // Les valeurs absentes (score hors classement, cadence sans temps) vont
    // toujours en fin de liste, quel que soit le sens.
    return [...filtres].sort((a, b) => {
      const va = champ === "nom" ? a.nom || "" : a[champ];
      const vb = champ === "nom" ? b.nom || "" : b[champ];
      if (va == null && vb == null) return 0;
      if (va == null) return 1;
      if (vb == null) return -1;
      if (va === vb) return (a.nom || "").localeCompare(b.nom || "");
      if (champ === "nom") return va.localeCompare(vb, "fr") * -sens;
      // sens -1 = décroissant (le plus grand d'abord), 1 = croissant.
      return va < vb ? -sens : sens;
    });
  }, [data, search, triAgents]);

  const trierAgents = (champ) =>
    setTriAgents((t) =>
      t.champ === champ ? { champ, sens: -t.sens } : { champ, sens: -1 },
    );

  const totaux = data?.totaux;

  // Zones de l'analyse : filtrées par la même recherche (code, libellé ou
  // agent), triées par la colonne cliquée — « les plus longues » par défaut.
  const zones = useMemo(() => {
    const liste = data?.zones || [];
    const q = search.trim().toLowerCase();
    const filtrees = q
      ? liste.filter(
          (z) =>
            (z.code || "").toLowerCase().includes(q) ||
            (z.libelle || "").toLowerCase().includes(q) ||
            (z.agents || []).some((n) => n.toLowerCase().includes(q)),
        )
      : liste;
    const { champ, sens } = triZone;
    return [...filtrees].sort((a, b) => {
      const va = a[champ] ?? -Infinity;
      const vb = b[champ] ?? -Infinity;
      if (va === vb) return (a.code || "").localeCompare(b.code || "");
      // sens -1 = décroissant (le plus grand d'abord), 1 = croissant.
      return va < vb ? -sens : sens;
    });
  }, [data, search, triZone]);

  const trierZones = (champ) =>
    setTriZone((t) =>
      t.champ === champ ? { champ, sens: -t.sens } : { champ, sens: -1 },
    );

  // Problèmes d'une zone : corrections + codes inconnus + deltas point rouge.
  const problemesZone = (z) =>
    (z.nbErreurs || 0) + (z.nbInconnus || 0) + (z.nbDeltasVerif || 0);

  // Podium : les 3 meilleurs scores d'efficacité (volume minimum atteint).
  const podium = useMemo(
    () =>
      (data?.agents || [])
        .filter((a) => a.scoreEfficacite != null)
        .sort((a, b) => b.scoreEfficacite - a.scoreEfficacite)
        .slice(0, 3),
    [data],
  );

  const basculer = (cle) => setOuverts((p) => ({ ...p, [cle]: !p[cle] }));

  const exporterExcel = () => {
    if (!agents.length) return;
    const lignes = agents.map((a) => ({
      Agent: a.nom,
      "E-mail": a.email || "",
      "Zones bipées": a.nbZones,
      Terminées: a.nbTermines,
      "En cours": a.nbEnCours,
      Papillonnage: a.phases?.papillonnage || 0,
      "Bipage (coupon)": a.phases?.bipage || 0,
      Contrôle: a.phases?.controle || 0,
      "Coupons validés": a.totalPhases,
      Articles: a.totalArticles,
      Unités: a.totalQuantite,
      "Temps effectif": fmtDuree(a.tempsActifMs),
      "Temps effectif (s)": Math.round((a.tempsActifMs || 0) / 1000),
      "Temps brut": fmtDuree(a.tempsBrutMs),
      "Moyenne / zone": fmtDuree(a.moyenneParZoneMs),
      "Articles / min": a.articlesParMinute ?? "",
      "Unités / min": a.unitesParMinute ?? "",
      "Secondes / ligne": a.secondesParLigne ?? "",
      "Occupation (%)": a.tauxOccupation ?? "",
      "Erreurs (lignes corrigées)": a.nbErreurs,
      "Taux d'erreur (%)": a.tauxErreur ?? "",
      "Gravité moyenne": a.graviteMoyenne ?? "",
      "Codes inconnus": a.nbInconnus ?? 0,
      "Zones reprises par un autre": a.zonesReprises ?? 0,
      "Deltas point rouge": a.nbDeltasVerif ?? 0,
      "Score efficacité": a.scoreEfficacite ?? "",
      "Comptage zones/h": a.statsPapillonnage?.zonesParHeure ?? "",
      "Comptage réfs/h": a.statsPapillonnage?.refsParHeure ?? "",
      "Contrôle zones/h": a.statsControle?.zonesParHeure ?? "",
      "Contrôle réfs/h": a.statsControle?.refsParHeure ?? "",
      "Erreurs attrapées (contrôle)": a.erreursAttrapees ?? 0,
      "Deltas après contrôle": a.deltasApresControle ?? 0,
      "Efficacité contrôle (%)": a.efficaciteControle ?? "",
      "Première activité": fmtDateHeure(a.premiereActiviteAt),
      "Dernière activité": fmtDateHeure(a.derniereActiviteAt),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(lignes), "Agents");
    // Deuxième feuille : le détail zone par zone, qui justifie les totaux.
    const detail = agents.flatMap((a) =>
      (a.zones || []).map((z) => ({
        Agent: a.nom,
        Zone: z.code,
        Libellé: z.libelle || "",
        Emplacement: z.type || "",
        État: z.status === "exporte" ? "Terminé" : "En cours",
        Ajout: z.estComplement ? "oui" : "",
        Articles: z.totalArticles,
        "Temps effectif": fmtDuree(z.tempsActifMs),
        "Articles / min": cadenceZone(z) ?? "",
        Quand: fmtDateHeure(z.at),
      })),
    );
    if (detail.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(detail),
        "Zones par agent",
      );
    }
    // Troisième feuille : les coupons (papillonnage / contrôle compris), qui
    // n'ont ni temps ni articles — les mélanger aux zones bipées ferait croire
    // à des lignes incomplètes.
    const coupons = agents.flatMap((a) =>
      (a.zonesPhases || []).map((z) => ({
        Agent: a.nom,
        Zone: z.code,
        Libellé: z.libelle || "",
        Emplacement: z.type || "",
        Phase: PHASE_LABEL[z.phase] || z.phase,
        Quand: fmtDateHeure(z.at),
      })),
    );
    if (coupons.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(coupons),
        "Coupons par agent",
      );
    }
    // Quatrième feuille : les erreurs de comptage — chaque ligne bipée puis
    // corrigée au contrôle, avec ce que l'agent avait compté.
    const erreurs = agents.flatMap((a) =>
      (a.erreurs || []).map((e) => ({
        Agent: a.nom,
        Zone: e.zoneCode,
        Emplacement: e.zoneType || "",
        NART: e.nart,
        Désignation: e.designation || "",
        "Qté bipée": e.qteOrigine ?? "",
        "Qté corrigée": e.qteCorrigee ?? "",
        "NART d'origine":
          e.nartOrigine && e.nartOrigine !== e.nart ? e.nartOrigine : "",
        "Corrigée par": e.corrigePar || "",
        Quand: fmtDateHeure(e.at),
        Inventaire: e.sessionNom || "",
      })),
    );
    if (erreurs.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(erreurs),
        "Erreurs par agent",
      );
    }
    // Cinquième feuille : l'analyse PAR ZONE (taille, temps, problèmes).
    const zonesXls = (data?.zones || []).map((z) => ({
      Zone: z.code,
      Libellé: z.libelle || "",
      Emplacement: z.type || "",
      Inventaire: z.sessionNom || "",
      "Réfs bipées": z.nbRefs,
      Unités: z.unites,
      "Temps effectif": fmtDuree(z.tempsActifMs),
      "Temps effectif (s)": Math.round((z.tempsActifMs || 0) / 1000),
      "Articles / min": z.cadence ?? "",
      Agents: (z.agents || []).join(", "),
      Compléments: z.nbComplements,
      "Lignes corrigées": z.nbErreurs,
      "Gravité cumulée": z.graviteTotale,
      "Codes inconnus": z.nbInconnus,
      "Deltas point rouge": z.nbDeltasVerif,
      "Qté des deltas": z.qteDeltasVerif,
      "Dernier dépôt": fmtDateHeure(z.dernierDepotAt),
    }));
    if (zonesXls.length) {
      XLSX.utils.book_append_sheet(
        wb,
        XLSX.utils.json_to_sheet(zonesXls),
        "Zones",
      );
    }
    const stamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `agents_inventaire_${stamp}.xlsx`);
  };

  return (
    <div className="agents-inv inv-screen">
      <div className="agents-inv-header inv-head">
        <h1>
          <HiUserGroup /> Agents de l'inventaire
        </h1>
        <div className="agents-inv-actions inv-head-actions">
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
        <div className="agents-inv-placeholder">
          <HiUserGroup />
          <p>Sélectionnez une société pour voir les agents de l'inventaire.</p>
        </div>
      ) : isLoading ? (
        <div className="admin-loading inv-chargement">Chargement…</div>
      ) : (
        <>
          <div className="agents-inv-toolbar">
            <div className="agents-inv-vues">
              <button
                className={`vue-chip ${vue === "agents" ? "actif" : ""}`}
                onClick={() => setVue("agents")}
              >
                Agents
              </button>
              <button
                className={`vue-chip ${vue === "zones" ? "actif" : ""}`}
                onClick={() => setVue("zones")}
                title="Les zones les plus longues à biper et les plus problématiques"
              >
                Zones
              </button>
            </div>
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

            <div className="search-box">
              <HiSearch />
              <input
                type="text"
                placeholder="Nom, e-mail…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <span className="agents-inv-count">
              {agents.length} agent{agents.length > 1 ? "s" : ""}
              {isFetching ? " …" : ""}
            </span>

            <button
              className="btn-primary"
              onClick={exporterExcel}
              disabled={!agents.length}
            >
              <HiDownload /> Excel
            </button>
          </div>

          {totaux && (
            <div className="agents-inv-kpis">
              <div className="kpi">
                <span className="kpi-val">{totaux.nbAgents}</span>
                <span className="kpi-lbl">agents</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">{totaux.nbZones}</span>
                <span className="kpi-lbl">zones bipées</span>
              </div>
              <div className="kpi">
                <span className="kpi-val">
                  <HiClipboardCheck /> {totaux.nbPhases}
                </span>
                <span className="kpi-lbl">coupons validés</span>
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
              <div
                className={`kpi ${totaux.nbErreurs ? "kpi-erreur" : ""}`}
                title={
                  totaux.erreursNonAttribuees
                    ? `${totaux.erreursNonAttribuees} correction(s) sur des lignes sans agent identifié (non comptées ici)`
                    : "Lignes bipées puis corrigées au contrôle"
                }
              >
                <span className="kpi-val">{totaux.nbErreurs ?? 0}</span>
                <span className="kpi-lbl">
                  erreurs relevées
                  {totaux.erreursNonAttribuees
                    ? ` (+${totaux.erreursNonAttribuees} sans agent)`
                    : ""}
                </span>
              </div>
            </div>
          )}

          {vue === "agents" && (
            <>
              {/* Podium + graphique côte à côte : la synthèse d'un coup
                  d'œil, le tableau pour le détail. */}
              <div className="agents-apercu">
              {/* ── Podium : les 3 meilleurs scores d'efficacité ── */}
              {podium.length > 0 && (
                <div className="agents-podium">
                  {podium.map((a, i) => (
                    <div
                      className={`podium-carte rang-${i + 1}`}
                      key={String(a.user || a.nom)}
                      title={`${fmtCadence(a.articlesParMinute)} art/min · ${fmtCadence(
                        a.tauxErreurCombine ?? 0,
                      )} % d'erreurs`}
                    >
                      <span className="podium-rang">
                        {["🥇", "🥈", "🥉"][i]}
                      </span>
                      <span className="podium-nom">{a.nom}</span>
                      <span className="podium-score">
                        {a.scoreEfficacite}
                        <i>/100</i>
                      </span>
                      <span className="podium-detail">
                        {fmtCadence(a.articlesParMinute)} art/min ·{" "}
                        {a.nbErreurs} erreur{a.nbErreurs > 1 ? "s" : ""}
                      </span>
                    </div>
                  ))}
                  <span className="podium-note">
                    Score = rapidité × fiabilité (50/50), agents d'au moins{" "}
                    {data?.minLignesScore ?? 50} lignes bipées.
                  </span>
                </div>
              )}

              <ScatterAgents agents={agents} />
              </div>

          <div className="agents-inv-tablewrap">
            <table className="admin-table agents-inv-table">
              <thead>
                <tr>
                  {[
                    ["nom", "Agent", "", "col-agent"],
                    [
                      "scoreEfficacite",
                      "Score",
                      `Score d'efficacité 0-100 : rapidité × fiabilité à parts égales, agents d'au moins ${
                        data?.minLignesScore ?? 50
                      } lignes bipées`,
                      "num",
                    ],
                    [
                      "articlesParMinute",
                      "Art./min",
                      "Rapidité : articles bipés par minute de temps effectif",
                      "num",
                    ],
                    [
                      "nbErreurs",
                      "Erreurs",
                      "Fiabilité : lignes bipées puis corrigées au contrôle (l'agent n'avait pas compté la bonne quantité)",
                      "num",
                    ],
                    ["nbZones", "Zones bipées", "", "num"],
                    [
                      "totalPhases",
                      "Coupons",
                      "Coupons papillonnage / bipage / contrôle validés à son nom",
                      "num",
                    ],
                    ["totalArticles", "Articles", "", "num"],
                    [
                      "tempsActifMs",
                      "Temps effectif",
                      "Somme des intervalles de travail, pauses exclues",
                      "num",
                    ],
                  ].map(([champ, label, title, classe]) => (
                    <th
                      key={champ}
                      className={`${classe} triable`}
                      title={title || `Trier par ${label.toLowerCase()}`}
                      onClick={() => trierAgents(champ)}
                    >
                      {label}
                      {triAgents.champ === champ && (
                        <span className="tri-fleche">
                          {triAgents.sens === -1 ? "▼" : "▲"}
                        </span>
                      )}
                    </th>
                  ))}
                  <th>Activité</th>
                </tr>
              </thead>
              <tbody>
                {agents.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="vide">
                      Personne n'a encore travaillé sur cet inventaire. Les agents
                      apparaissent dès qu'une zone est ouverte sur le collecteur
                      ou qu'un coupon est scanné à leur nom.
                    </td>
                  </tr>
                ) : (
                  agents.map((a) => {
                    const cle = String(a.user || a.nom);
                    const ouvert = !!ouverts[cle];
                    const depliable = !!(
                      a.zones?.length ||
                      a.zonesPhases?.length ||
                      a.erreurs?.length
                    );
                    return (
                      <React.Fragment key={cle}>
                        <tr
                          className={`agent-row ${ouvert ? "ouvert" : ""} ${
                            depliable ? "depliable" : ""
                          }`}
                          onClick={() => depliable && basculer(cle)}
                        >
                          <td className="col-agent">
                            <div className="agent-nom">
                              {depliable ? (
                                ouvert ? (
                                  <HiChevronDown />
                                ) : (
                                  <HiChevronRight />
                                )
                              ) : (
                                <span className="chevron-vide" />
                              )}
                              {a.nom}
                            </div>
                            {a.email && (
                              <div className="agent-mail">{a.email}</div>
                            )}
                          </td>
                          <td className="num">
                            {a.scoreEfficacite != null ? (
                              <span className="badge-score">
                                {a.scoreEfficacite}
                              </span>
                            ) : (
                              <span
                                className="dim"
                                title={`Moins de ${
                                  data?.minLignesScore ?? 50
                                } lignes bipées : hors classement`}
                              >
                                —
                              </span>
                            )}
                          </td>
                          <td className="num strong">
                            {fmtCadence(a.articlesParMinute)}
                          </td>
                          <td className="num">
                            {a.nbErreurs > 0 ? (
                              <span
                                className="badge-erreur"
                                title={`${a.nbErreurs} ligne${
                                  a.nbErreurs > 1 ? "s" : ""
                                } corrigée${
                                  a.nbErreurs > 1 ? "s" : ""
                                } au contrôle${
                                  a.tauxErreur != null
                                    ? ` · ${fmtCadence(a.tauxErreur)} % des lignes bipées`
                                    : ""
                                }`}
                              >
                                {a.nbErreurs}
                                {a.tauxErreur != null && (
                                  <i>{fmtCadence(a.tauxErreur)} %</i>
                                )}
                              </span>
                            ) : a.totalArticles > 0 ? (
                              <span
                                className="badge-fiable"
                                title="Aucune ligne corrigée sur ses bipages"
                              >
                                0
                              </span>
                            ) : (
                              <span className="dim">—</span>
                            )}
                          </td>
                          <td className="num strong">
                            {a.nbZones}
                            {a.nbEnCours > 0 && (
                              <span
                                className="badge-encours"
                                title="Zones encore ouvertes sur le collecteur"
                              >
                                {a.nbEnCours} en cours
                              </span>
                            )}
                          </td>
                          <td className="num">
                            {a.totalPhases}
                            {a.totalPhases > 0 && (
                              <span className="phases-detail">
                                {a.phases.papillonnage}P · {a.phases.bipage}B ·{" "}
                                {a.phases.controle}C
                              </span>
                            )}
                          </td>
                          <td className="num">{a.totalArticles}</td>
                          <td className="num strong">
                            {fmtDuree(a.tempsActifMs)}
                          </td>
                          <td className="col-activite">
                            <div>{fmtDateHeure(a.premiereActiviteAt)}</div>
                            <div className="dim">
                              → {fmtDateHeure(a.derniereActiviteAt)}
                            </div>
                          </td>
                        </tr>
                        {ouvert && (
                          <tr className="agent-detail">
                            <td colSpan={9}>
                              {/* ── Qualité / rapidité PAR PHASE : comptage,
                                  bipage, contrôle — un agent peut être bon
                                  bipeur et contrôleur moyen. ── */}
                              {(a.totalPhases > 0 || a.nbZones > 0) && (
                                <div className="detail-bloc">
                                  <h3>Qualité / rapidité par phase</h3>
                                  <div className="phases-cartes">
                                    <div
                                      className="phase-carte"
                                      style={{
                                        borderColor: PHASE_COLOR.papillonnage,
                                      }}
                                    >
                                      <span
                                        className="pc-titre"
                                        style={{
                                          color: PHASE_COLOR.papillonnage,
                                        }}
                                      >
                                        Comptage (papillonnage)
                                      </span>
                                      <span className="pc-ligne">
                                        <b>{a.phases?.papillonnage || 0}</b>{" "}
                                        zone
                                        {(a.phases?.papillonnage || 0) > 1
                                          ? "s"
                                          : ""}{" "}
                                        comptée
                                        {(a.phases?.papillonnage || 0) > 1
                                          ? "s"
                                          : ""}
                                      </span>
                                      <span className="pc-ligne">
                                        {a.statsPapillonnage?.zonesParHeure !=
                                        null ? (
                                          <>
                                            <b>
                                              {fmtCadence(
                                                a.statsPapillonnage
                                                  .zonesParHeure,
                                              )}
                                            </b>{" "}
                                            zones/h
                                            {a.statsPapillonnage
                                              .refsParHeure != null && (
                                              <>
                                                {" · "}
                                                <b>
                                                  {
                                                    a.statsPapillonnage
                                                      .refsParHeure
                                                  }
                                                </b>{" "}
                                                réfs/h
                                              </>
                                            )}
                                          </>
                                        ) : (
                                          <span className="dim">
                                            cadence — (zones isolées)
                                          </span>
                                        )}
                                      </span>
                                    </div>

                                    <div
                                      className="phase-carte"
                                      style={{
                                        borderColor: PHASE_COLOR.bipage,
                                      }}
                                    >
                                      <span
                                        className="pc-titre"
                                        style={{ color: PHASE_COLOR.bipage }}
                                      >
                                        Bipage
                                      </span>
                                      <span className="pc-ligne">
                                        <b>{a.nbZones}</b> zone
                                        {a.nbZones > 1 ? "s" : ""} ·{" "}
                                        <b>{a.totalArticles}</b> lignes
                                      </span>
                                      <span className="pc-ligne">
                                        <b>
                                          {fmtCadence(a.articlesParMinute)}
                                        </b>{" "}
                                        art/min ·{" "}
                                        <b
                                          className={
                                            a.nbErreurs ? "pc-rouge" : ""
                                          }
                                        >
                                          {a.nbErreurs}
                                        </b>{" "}
                                        erreur{a.nbErreurs > 1 ? "s" : ""}
                                        {a.tauxErreur != null &&
                                          a.nbErreurs > 0 && (
                                            <> ({fmtCadence(a.tauxErreur)} %)</>
                                          )}
                                      </span>
                                    </div>

                                    <div
                                      className="phase-carte"
                                      style={{
                                        borderColor: PHASE_COLOR.controle,
                                      }}
                                    >
                                      <span
                                        className="pc-titre"
                                        style={{ color: PHASE_COLOR.controle }}
                                      >
                                        Contrôle
                                      </span>
                                      <span className="pc-ligne">
                                        <b>{a.phases?.controle || 0}</b> zone
                                        {(a.phases?.controle || 0) > 1
                                          ? "s"
                                          : ""}{" "}
                                        contrôlée
                                        {(a.phases?.controle || 0) > 1
                                          ? "s"
                                          : ""}
                                        {a.statsControle?.zonesParHeure !=
                                          null && (
                                          <>
                                            {" · "}
                                            <b>
                                              {fmtCadence(
                                                a.statsControle.zonesParHeure,
                                              )}
                                            </b>{" "}
                                            zones/h
                                          </>
                                        )}
                                      </span>
                                      <span
                                        className="pc-ligne"
                                        title="Attrapées = lignes corrigées sur ses zones contrôlées · Ratées = deltas point rouge découverts APRÈS son contrôle"
                                      >
                                        <b>{a.erreursAttrapees || 0}</b>{" "}
                                        attrapée
                                        {(a.erreursAttrapees || 0) > 1
                                          ? "s"
                                          : ""}{" "}
                                        ·{" "}
                                        <b
                                          className={
                                            a.deltasApresControle
                                              ? "pc-rouge"
                                              : ""
                                          }
                                        >
                                          {a.deltasApresControle || 0}
                                        </b>{" "}
                                        ratée
                                        {(a.deltasApresControle || 0) > 1
                                          ? "s"
                                          : ""}
                                        {a.efficaciteControle != null && (
                                          <>
                                            {" → "}
                                            <b>{a.efficaciteControle} %</b>{" "}
                                            d'efficacité
                                          </>
                                        )}
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* L'analyse complète de l'agent : les
                                  indicateurs secondaires qui n'ont pas leur
                                  colonne dans le tableau. */}
                              {a.totalArticles > 0 && (
                                <div className="detail-bloc">
                                  <h3>Indicateurs détaillés</h3>
                                  <div className="indicateurs-grid">
                                    <div className="ind">
                                      <span className="ind-val">
                                        {a.totalQuantite}
                                      </span>
                                      <span className="ind-lbl">
                                        unités comptées
                                      </span>
                                    </div>
                                    <div
                                      className="ind"
                                      title="De l'entrée dans la zone au dépôt, pauses comprises"
                                    >
                                      <span className="ind-val">
                                        {fmtDuree(a.tempsBrutMs)}
                                      </span>
                                      <span className="ind-lbl">
                                        temps brut
                                      </span>
                                    </div>
                                    <div className="ind">
                                      <span className="ind-val">
                                        {fmtDuree(a.moyenneParZoneMs)}
                                      </span>
                                      <span className="ind-lbl">
                                        moyenne / zone
                                      </span>
                                    </div>
                                    <div className="ind">
                                      <span className="ind-val">
                                        {a.secondesParLigne != null
                                          ? `${a.secondesParLigne} s`
                                          : "—"}
                                      </span>
                                      <span className="ind-lbl">par ligne bipée</span>
                                    </div>
                                    <div className="ind">
                                      <span className="ind-val">
                                        {fmtCadence(a.unitesParMinute)}
                                      </span>
                                      <span className="ind-lbl">unités / min</span>
                                    </div>
                                    <div
                                      className="ind"
                                      title="Temps effectif ÷ temps brut : la part du temps en zone réellement passée à biper"
                                    >
                                      <span className="ind-val">
                                        {fmtPct(a.tauxOccupation)}
                                      </span>
                                      <span className="ind-lbl">occupation</span>
                                    </div>
                                    <div
                                      className="ind"
                                      title="De combien le comptage était faux, en moyenne, sur les lignes corrigées"
                                    >
                                      <span className="ind-val">
                                        {a.graviteMoyenne != null
                                          ? `±${fmtCadence(a.graviteMoyenne)}`
                                          : "—"}
                                      </span>
                                      <span className="ind-lbl">
                                        gravité moyenne d'une erreur
                                      </span>
                                    </div>
                                    <div
                                      className={`ind ${a.nbInconnus ? "ind-alerte" : ""}`}
                                      title="Lignes bipées dont le code n'a trouvé aucun article du catalogue"
                                    >
                                      <span className="ind-val">
                                        {a.nbInconnus || 0}
                                        {a.tauxInconnus != null && a.nbInconnus > 0 && (
                                          <i> ({fmtCadence(a.tauxInconnus)} %)</i>
                                        )}
                                      </span>
                                      <span className="ind-lbl">codes inconnus</span>
                                    </div>
                                    <div
                                      className={`ind ${a.zonesReprises ? "ind-alerte" : ""}`}
                                      title="Zones qu'il a bipées puis qu'un AUTRE agent a dû compléter (références oubliées)"
                                    >
                                      <span className="ind-val">
                                        {a.zonesReprises || 0}
                                      </span>
                                      <span className="ind-lbl">
                                        zones reprises par un autre
                                      </span>
                                    </div>
                                    <div
                                      className={`ind ${a.nbDeltasVerif ? "ind-alerte" : ""}`}
                                      title="Écarts relevés à la vérification point rouge sur des zones qu'il a bipées"
                                    >
                                      <span className="ind-val">
                                        {a.nbDeltasVerif || 0}
                                        {a.zonesAvecDelta > 0 && (
                                          <i>
                                            {" "}
                                            (sur {a.zonesAvecDelta} zone
                                            {a.zonesAvecDelta > 1 ? "s" : ""})
                                          </i>
                                        )}
                                      </span>
                                      <span className="ind-lbl">
                                        deltas point rouge
                                      </span>
                                    </div>
                                  </div>
                                </div>
                              )}

                              {/* Deux détails séparés, jamais fusionnés : le
                                  collecteur mesure un temps de travail, le
                                  coupon n'atteste que d'un passage. */}
                              {a.zones?.length > 0 && (
                                <div className="detail-bloc">
                                  <h3>
                                    Zones bipées au collecteur ({a.zones.length}
                                    )
                                  </h3>
                                  <table className="detail-table">
                                    <thead>
                                      <tr>
                                        <th>Zone</th>
                                        <th>Emplacement</th>
                                        <th>État</th>
                                        <th className="num">Articles</th>
                                        <th className="num">Temps effectif</th>
                                        <th
                                          className="num"
                                          title="Articles bipés par minute de temps effectif"
                                        >
                                          Art./min
                                        </th>
                                        <th>Quand</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {a.zones.map((z, i) => (
                                        <tr key={`${z.code}-${i}`}>
                                          <td>
                                            <b>{z.code}</b>
                                            {z.libelle ? ` · ${z.libelle}` : ""}
                                            {z.estComplement && (
                                              <span
                                                className="badge-ajout"
                                                title="Bipage d'ajout : la zone avait déjà été déposée, ce passage complète le comptage"
                                              >
                                                AJOUT
                                              </span>
                                            )}
                                          </td>
                                          <td>{z.type || "—"}</td>
                                          <td>
                                            {z.status === "exporte" ? (
                                              "Terminé"
                                            ) : (
                                              <span className="badge-encours">
                                                en cours
                                              </span>
                                            )}
                                          </td>
                                          <td className="num">
                                            {z.totalArticles}
                                          </td>
                                          <td className="num">
                                            {fmtDuree(z.tempsActifMs)}
                                          </td>
                                          <td className="num">
                                            {fmtCadence(cadenceZone(z))}
                                          </td>
                                          <td>{fmtDateHeure(z.at)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}

                              {/* Les erreurs de comptage : chaque ligne bipée
                                  par l'agent puis CORRIGÉE au contrôle, avec
                                  ce qu'il avait compté et ce que le contrôle
                                  a établi. */}
                              {a.erreurs?.length > 0 && (
                                <div className="detail-bloc">
                                  <h3 className="titre-erreurs">
                                    Erreurs relevées au contrôle (
                                    {a.erreurs.length})
                                  </h3>
                                  <table className="detail-table">
                                    <thead>
                                      <tr>
                                        <th>Zone</th>
                                        <th>Emplacement</th>
                                        <th>Article</th>
                                        <th className="num">Qté bipée</th>
                                        <th className="num">Qté corrigée</th>
                                        <th>Corrigée par</th>
                                        <th>Quand</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {a.erreurs.map((e, i) => (
                                        <tr key={`${e.zoneCode}-${e.nart}-${i}`}>
                                          <td>
                                            <b>{e.zoneCode || "—"}</b>
                                            {session === "toutes" &&
                                            e.sessionNom
                                              ? ` · ${e.sessionNom}`
                                              : ""}
                                          </td>
                                          <td>{e.zoneType || "—"}</td>
                                          <td>
                                            <b>{e.nart || "?"}</b>
                                            {e.designation
                                              ? ` · ${e.designation}`
                                              : ""}
                                            {e.nartOrigine &&
                                              e.nartOrigine !== e.nart && (
                                                <span
                                                  className="nart-corrige"
                                                  title="L'article lui-même a été corrigé"
                                                >
                                                  {" "}
                                                  (bipé : {e.nartOrigine})
                                                </span>
                                              )}
                                          </td>
                                          <td className="num">
                                            {fmtQte(e.qteOrigine)}
                                          </td>
                                          <td className="num strong">
                                            {fmtQte(e.qteCorrigee)}
                                          </td>
                                          <td>{e.corrigePar || "—"}</td>
                                          <td>{fmtDateHeure(e.at)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}

                              {a.zonesPhases?.length > 0 && (
                                <div className="detail-bloc">
                                  <h3>
                                    Coupons validés à son nom (
                                    {a.zonesPhases.length})
                                  </h3>
                                  <table className="detail-table">
                                    <thead>
                                      <tr>
                                        <th>Zone</th>
                                        <th>Emplacement</th>
                                        <th>Phase</th>
                                        <th>Quand</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {a.zonesPhases.map((z, i) => (
                                        <tr key={`${z.code}-${z.phase}-${i}`}>
                                          <td>
                                            <b>{z.code}</b>
                                            {z.libelle ? ` · ${z.libelle}` : ""}
                                          </td>
                                          <td>{z.type || "—"}</td>
                                          <td>
                                            <span
                                              className="phase-pastille"
                                              style={{
                                                borderColor:
                                                  PHASE_COLOR[z.phase],
                                                color: PHASE_COLOR[z.phase],
                                              }}
                                            >
                                              {PHASE_LABEL[z.phase] || z.phase}
                                            </span>
                                          </td>
                                          <td>{fmtDateHeure(z.at)}</td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <p className="agents-inv-legende">
            Les <b>zones bipées</b> et les temps viennent du collecteur ; les{" "}
            <b>coupons</b> (P = papillonnage, B = bipage, C = contrôle) viennent
            des coupons détachables scannés sur l'écran « Progression
            d'inventaire », où l'agent est désigné au moment du scan. Le{" "}
            <b>temps effectif</b> ignore les silences de plus de{" "}
            {Math.round((data?.seuilPauseMs || 0) / 60000)} minutes, considérés
            comme des pauses. <b>Art./min</b> mesure la rapidité : articles
            bipés par minute de temps effectif. <b>Erreurs</b> mesure la
            fiabilité : les lignes bipées par l'agent puis <b>corrigées</b>{" "}
            depuis le web (Détail des bipages ou feuille d'écarts) — une ligne
            corrigée au contrôle signifie que la quantité bipée n'était pas la
            bonne. En dépliant un agent, le bloc <b>par phase</b> donne sa
            rapidité et sa qualité sur les trois étapes : comptage et contrôle
            sont chronométrés en enchaînant ses coupons (un silence de plus de{" "}
            {Math.round((data?.seuilPausePhaseMs || 1800000) / 60000)} minutes
            est une pause, la première zone d'une série n'a pas de durée) ; la
            qualité du contrôle oppose les erreurs <b>attrapées</b> (lignes
            corrigées sur ses zones contrôlées) aux erreurs <b>ratées</b>{" "}
            (deltas point rouge découverts après son contrôle).
          </p>
            </>
          )}

          {vue === "zones" && (
            <>
              {/* ── Les zones qui méritent l'attention ── */}
              {zones.length > 0 && (
                <div className="zones-cartes">
                  {(() => {
                    const plusLongue = [...zones].sort(
                      (a, b) => b.tempsActifMs - a.tempsActifMs,
                    )[0];
                    const plusGrosse = [...zones].sort(
                      (a, b) => b.nbRefs - a.nbRefs,
                    )[0];
                    const plusProblematique = [...zones].sort(
                      (a, b) => problemesZone(b) - problemesZone(a),
                    )[0];
                    return (
                      <>
                        <div className="zone-carte">
                          <span className="zc-titre">La plus longue à biper</span>
                          <span className="zc-zone">
                            {plusLongue.code}
                            {plusLongue.type ? ` · ${plusLongue.type}` : ""}
                          </span>
                          <span className="zc-detail">
                            {fmtDuree(plusLongue.tempsActifMs)} ·{" "}
                            {plusLongue.nbRefs} réfs
                          </span>
                        </div>
                        <div className="zone-carte">
                          <span className="zc-titre">La plus grosse (réfs)</span>
                          <span className="zc-zone">
                            {plusGrosse.code}
                            {plusGrosse.type ? ` · ${plusGrosse.type}` : ""}
                          </span>
                          <span className="zc-detail">
                            {plusGrosse.nbRefs} réfs ·{" "}
                            {fmtDuree(plusGrosse.tempsActifMs)}
                          </span>
                        </div>
                        {problemesZone(plusProblematique) > 0 && (
                          <div className="zone-carte zc-rouge">
                            <span className="zc-titre">
                              La plus problématique
                            </span>
                            <span className="zc-zone">
                              {plusProblematique.code}
                              {plusProblematique.type
                                ? ` · ${plusProblematique.type}`
                                : ""}
                            </span>
                            <span className="zc-detail">
                              {plusProblematique.nbErreurs} corrigée
                              {plusProblematique.nbErreurs > 1 ? "s" : ""} ·{" "}
                              {plusProblematique.nbInconnus} inconnu
                              {plusProblematique.nbInconnus > 1 ? "s" : ""} ·{" "}
                              {plusProblematique.nbDeltasVerif} delta
                              {plusProblematique.nbDeltasVerif > 1 ? "s" : ""}
                            </span>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </div>
              )}

              <div className="agents-inv-tablewrap">
                <table className="admin-table agents-inv-table zones-table">
                  <thead>
                    <tr>
                      <th onClick={() => trierZones("code")} className="triable">
                        Zone
                      </th>
                      <th>Emplacement</th>
                      {session === "toutes" && <th>Inventaire</th>}
                      <th
                        className="num triable"
                        onClick={() => trierZones("nbRefs")}
                        title="Nombre de références (lignes) bipées — la taille du rayon"
                      >
                        Réfs{" "}
                        {triZone.champ === "nbRefs" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("unites")}
                      >
                        Unités{" "}
                        {triZone.champ === "unites" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("tempsActifMs")}
                        title="Temps de bipage effectif cumulé (toutes collectes de la zone)"
                      >
                        Temps{" "}
                        {triZone.champ === "tempsActifMs" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("cadence")}
                        title="Articles par minute sur cette zone"
                      >
                        Art./min{" "}
                        {triZone.champ === "cadence" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th title="Les agents qui ont bipé la zone">Agents</th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("nbErreurs")}
                        title="Lignes corrigées après coup sur cette zone"
                      >
                        Corrigées{" "}
                        {triZone.champ === "nbErreurs" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("nbInconnus")}
                        title="Codes bipés sans article au catalogue"
                      >
                        Inconnus{" "}
                        {triZone.champ === "nbInconnus" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th
                        className="num triable"
                        onClick={() => trierZones("nbDeltasVerif")}
                        title="Écarts relevés à la vérification point rouge"
                      >
                        Deltas{" "}
                        {triZone.champ === "nbDeltasVerif" &&
                          (triZone.sens === -1 ? "▼" : "▲")}
                      </th>
                      <th>Dernier dépôt</th>
                    </tr>
                  </thead>
                  <tbody>
                    {zones.length === 0 ? (
                      <tr>
                        <td
                          colSpan={session === "toutes" ? 12 : 11}
                          className="vide"
                        >
                          Aucune zone bipée sur cet inventaire.
                        </td>
                      </tr>
                    ) : (
                      zones.map((z) => (
                        <tr
                          key={`${z.sessionId}-${z.code}-${z.type}`}
                          className={problemesZone(z) > 0 ? "zone-pb" : ""}
                        >
                          <td>
                            <b>{z.code}</b>
                            {z.libelle ? ` · ${z.libelle}` : ""}
                            {z.nbComplements > 0 && (
                              <span
                                className="badge-encours"
                                title="La zone a été complétée après un premier dépôt"
                              >
                                +{z.nbComplements} ajout
                                {z.nbComplements > 1 ? "s" : ""}
                              </span>
                            )}
                          </td>
                          <td>{z.type || "—"}</td>
                          {session === "toutes" && (
                            <td className="dim">{z.sessionNom || "—"}</td>
                          )}
                          <td className="num strong">{z.nbRefs}</td>
                          <td className="num">{fmtCadence(z.unites)}</td>
                          <td className="num strong">
                            {fmtDuree(z.tempsActifMs)}
                          </td>
                          <td className="num">{fmtCadence(z.cadence)}</td>
                          <td className="zone-agents">
                            {(z.agents || []).join(", ") || "—"}
                          </td>
                          <td className="num">
                            {z.nbErreurs > 0 ? (
                              <span
                                className="badge-erreur"
                                title={
                                  z.graviteTotale
                                    ? `Gravité cumulée : ±${fmtCadence(z.graviteTotale)}`
                                    : undefined
                                }
                              >
                                {z.nbErreurs}
                              </span>
                            ) : (
                              <span className="dim">0</span>
                            )}
                          </td>
                          <td className="num">
                            {z.nbInconnus > 0 ? (
                              <span className="badge-erreur">{z.nbInconnus}</span>
                            ) : (
                              <span className="dim">0</span>
                            )}
                          </td>
                          <td className="num">
                            {z.nbDeltasVerif > 0 ? (
                              <span
                                className="badge-erreur"
                                title={`Quantité des deltas : ${fmtCadence(z.qteDeltasVerif)}`}
                              >
                                {z.nbDeltasVerif}
                              </span>
                            ) : (
                              <span className="dim">0</span>
                            )}
                          </td>
                          <td>{fmtDateHeure(z.dernierDepotAt)}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>

              <p className="agents-inv-legende">
                Une ligne par zone bipée (les collectes annulées par
                « Recommencer la zone » sont exclues). <b>Réfs</b> = le nombre
                de références bipées — c'est la taille réelle du rayon, à
                mettre en face du <b>temps</b> : triez l'une ou l'autre colonne
                pour voir les zones les plus longues. <b>Corrigées</b>,{" "}
                <b>Inconnus</b> et <b>Deltas</b> (vérification point rouge)
                désignent les zones les plus problématiques — lignes
                surlignées.
              </p>
            </>
          )}
        </>
      )}
      <RetourHaut />
    </div>
  );
};

export default AdminAgentsInventaireScreen;
