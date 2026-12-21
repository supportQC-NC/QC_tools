// src/screens/admin/AdminBipagesScreen.jsx
import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
  startTransition,
} from "react";
import {
  HiClipboardList,
  HiClipboardCheck,
  HiBadgeCheck,
  HiDownload,
  HiDocumentReport,
  HiTable,
  HiRefresh,
  HiSearch,
  HiTrash,
  HiInformationCircle,
  HiPencilAlt,
  HiPlusCircle,
  HiPlus,
  HiX,
  HiArrowUp,
  HiDocumentText,
  HiAdjustments,
  HiChevronDown,
  HiChevronUp,
} from "react-icons/hi";
import {
  useGetBipagesQuery,
  useUpdateBipageMutation,
  useAjouterLigneBipageMutation,
  useAjouterLignesBipageMutation,
  useSetVerificationZoneMutation,
  useSetStockFigeMutation,
  useGetEcartsBipageQuery,
  useSetEcartQteZoneMutation,
  useGetEcartsExclusionsQuery,
  useSetEcartsExclusionsMutation,
  usePurgerCorrectionsEcartsMutation,
  useGetArtplusGroupesQuery,
  useGetFiltresArticlesEcartsQuery,
  getBipagesCsvUrl,
} from "../../slices/bipageApiSlice";
import { useSelector } from "react-redux";
import { Link } from "react-router-dom";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { BASE_URL } from "../../constants";
import AideBulle from "../../components/ui/AideBulle/AideBulle";
// Palette UNIQUE provenances / marques / anomalies des écrans d'inventaire
// (08/12/2026) : mêmes couleurs ici, sur Danger, Doublons et Fiches.
import {
  PROVENANCE_META,
  provenanceDe,
  MARQUE_META,
  ANOMALIE_META,
} from "../../config/inventaireVisuel";
import "./InventaireZonesCommun.css";
import "./AdminBipagesScreen.css";

/**
 * Trois points animés, affichés le temps que le serveur re-résolve un article
 * après un changement de NART. Sans ça, l'ancienne désignation reste à l'écran
 * pendant l'aller-retour et on croit que la saisie n'a rien fait.
 */
const PointsChargement = () => (
  <span className="cell-loading" aria-label="Recherche de l'article…">
    <i />
    <i />
    <i />
  </span>
);

/**
 * Texte d'infobulle d'une ligne corrigée : ce qui a changé, et par qui.
 * Les valeurs d'origine sont figées à la PREMIÈRE correction côté serveur, donc
 * ce résumé compare toujours à ce que l'agent avait réellement compté, même
 * après plusieurs passes de correction.
 */
const resumeCorrection = (l) => {
  const bouts = [];
  if (l.nartOrigine != null && l.nartOrigine !== l.nart) {
    bouts.push(`NART ${l.nartOrigine || "(vide)"} → ${l.nart || "(vide)"}`);
  }
  if (l.qteScanOrigine != null && Number(l.qteScanOrigine) !== Number(l.qteScan)) {
    bouts.push(`Qté ${l.qteScanOrigine} → ${l.qteScan}`);
  }
  const quoi = bouts.length ? bouts.join(" · ") : "Ligne corrigée";
  const qui = l.modifieParNom ? ` — ${l.modifieParNom}` : "";
  return `${quoi}${qui}`;
};

/**
 * Cellule « Code bipé » : CE QUE L'AGENT A FAIT, sans interprétation — le
 * code-barres s'il a douché une étiquette, le NART s'il l'a saisi à la main.
 *
 * C'est la seule prise quand une ligne est fausse : un code d'un autre
 * article, un zéro de tête manquant ou un renvoi GENDOUBL suivi se voient
 * ici, et nulle part ailleurs. Les lignes bipées avant l'ajout du champ
 * `codeScanne` n'ont que `eanArticle` (le code de la fiche) : on l'affiche
 * en repli, signalé par l'infobulle pour ne pas le faire passer pour une
 * trace fiable du terrain.
 */
const CelluleCodeBipe = ({ ligne }) => {
  const scanne = (ligne.codeScanne || "").trim();
  if (scanne) {
    return (
      <span
        className="code-scanne"
        title={
          ligne.source === "manuel"
            ? "Saisi à la main depuis cet écran"
            : ligne.source === "controle"
              ? "Saisi depuis l'écran Ajout contrôle inventaire"
              : ligne.source === "verification"
                ? "Bipé pendant la Vérification point rouge (scotch sans point)"
                : "Code réellement bipé par le collecteur"
        }
      >
        {scanne}
      </span>
    );
  }
  const repli = (ligne.eanArticle || "").trim();
  if (!repli) return "—";
  return (
    <span
      className="code-scanne code-scanne-repli"
      title="Bipage antérieur à l'enregistrement du code bipé : valeur reconstituée depuis la fiche, ce n'est pas forcément ce qui a été douché."
    >
      {repli}
    </span>
  );
};

/**
 * Cellule « Gencode » : le code-barres du CATALOGUE, obtenu par RÉSOLUTION du
 * code bipé (NART, ou renvoi GENDOUBL suivi vers la fiche active).
 *
 * Il n'y a plus de repli sur le code bipé : celui-ci a sa propre colonne,
 * juste avant. Afficher ici un code qui ne vient pas du catalogue reviendrait
 * à dupliquer la colonne précédente en laissant croire que l'article a été
 * retrouvé. « — » dit la vérité : aucun gencode connu pour cette ligne.
 */
const CelluleGencode = ({ ligne }) => {
  if (ligne.gencod) return ligne.gencod;
  return (
    <span
      className="code-absent"
      title={
        ligne.found
          ? "L'article du catalogue n'a pas de code-barres"
          : "Aucun article du catalogue ne porte ce code"
      }
    >
      —
    </span>
  );
};

/**
 * UNE ligne du tableau des bipages, mémoïsée (27/11/2026).
 *
 * L'écran peut porter jusqu'à 5 000 lignes : sans `React.memo`, chaque frappe
 * dans une cellule reconstruisait les 5 000 `<tr>` (updateLocal remplace le
 * tableau d'état) et la saisie devenait poussive. `updateLocal` préserve
 * l'identité des objets non touchés (`prev.map` ne recrée QUE la ligne
 * éditée) : seul le `<tr>` édité re-rend, à condition que les callbacks
 * passés ici soient STABLES (useCallback côté parent) et que `resolution`
 * soit un booléen (pas le Set entier).
 */
const LigneTableau = React.memo(function LigneTableau({
  l,
  // Nombre total de lignes de LA zone de cette ligne (NL affiché « 3/13 »).
  // Primitive, pour ne pas casser la mémoïsation.
  nlTotal,
  resolution,
  // Anomalies de la ligne, en CHAÎNE « inconnu|doublon » (primitive pour la
  // mémoïsation) — "" = aucune. Voir ANOMALIE_META.
  anomalies,
  onChange,
  onSave,
  onKeyDown,
}) {
  return (
    <>
    <tr
      className={`${l.found ? "" : "row-unknown"} ${
        l.modeImport === "deduction" ? "row-deduction" : ""
      } ${
        l.source === "manuel" ||
        l.source === "controle" ||
        l.source === "verification"
          ? "row-manuelle"
          : ""
      } ${l.modifie ? "row-modifiee" : ""}`.trim()}
    >
      {/* Repères de la ligne. L'infobulle de la correction dit CE QUI a
          changé : « corrigée » seul obligerait à rouvrir le .DAT pour le
          savoir. */}
      <td className="marq-cell">
        {l.source === "manuel" && (
          <HiPlusCircle
            className="marq"
            style={{ color: PROVENANCE_META.manuel.color }}
            title={`Ligne ajoutée à la main${
              l.agentNom ? ` par ${l.agentNom}` : ""
            }`}
          />
        )}
        {l.source === "controle" && (
          <HiClipboardCheck
            className="marq"
            style={{ color: PROVENANCE_META.controle.color }}
            title={`Bipage ajouté au CONTRÔLE (écran Ajout contrôle inventaire)${
              l.agentNom ? ` par ${l.agentNom}` : ""
            }`}
          />
        )}
        {l.source === "verification" && (
          <HiBadgeCheck
            className="marq"
            style={{ color: PROVENANCE_META.verification.color }}
            title={`VÉRIF POINT ROUGE : scotch sans point rouge, le scotch fait foi (${
              l.sourceRef || "allée ?"
            })${l.agentNom ? ` — ${l.agentNom}` : ""}. Ni fiche ni .dat régénérés.`}
          />
        )}
        {l.estAjout && (
          <span
            className="marq marq-ajout"
            style={{
              color: MARQUE_META.AJ.color,
              borderColor: MARQUE_META.AJ.color,
            }}
            title={`Bipage d'AJOUT : zone complétée après un premier dépôt${
              l.agentNom ? ` par ${l.agentNom}` : ""
            } — ligne en fin de fiche de contrôle, repère AJ`}
          >
            AJ
          </span>
        )}
        {l.modifie && (
          <HiPencilAlt
            className="marq"
            style={{ color: MARQUE_META.C.color }}
            title={resumeCorrection(l)}
          />
        )}
        {/* Anomalies : LES MÊMES LETTRES que la colonne ATT de la fiche de
            contrôle (A / X / D). Une lettre suffixée « * » est une anomalie
            D'ORIGINE (le terrain la portait, la ligne a été corrigée
            depuis) : estompée, mais toujours là — et le filtre Anomalie la
            retient (13/12/2026). */}
        {anomalies &&
          anomalies.split("|").map((a) => {
            const lettre = a.replace("*", "");
            const dOrigine = a.endsWith("*");
            return (
              <span
                key={a}
                className={`marq marq-anomalie${
                  dOrigine ? " marq-anomalie-origine" : ""
                }`}
                style={{
                  color: ANOMALIE_META[lettre]?.color,
                  borderColor: ANOMALIE_META[lettre]?.color,
                }}
                title={`${ANOMALIE_META[lettre]?.label || lettre}${
                  dOrigine
                    ? " — anomalie du comptage d'origine, corrigée depuis"
                    : ""
                }`}
              >
                {lettre}
              </span>
            );
          })}
      </td>
      {/* Code de zone CLIQUABLE (15/12/2026, demande client) : ouvre dans un
          NOUVEL ONGLET le détail des bipages filtré sur CE rayon — même lien
          croisé ?zone=&type= que les écrans Progression / Écarts / Suivi. */}
      <td className="zone-cell">
        {l.zoneCode ? (
          <a
            className="zone-lien"
            href={`/admin/bipages?zone=${encodeURIComponent(l.zoneCode)}${
              l.zoneType ? `&type=${encodeURIComponent(l.zoneType)}` : ""
            }`}
            target="_blank"
            rel="noopener noreferrer"
            title={`Ouvrir le détail des bipages du rayon ${l.zoneCode} dans un nouvel onglet`}
          >
            {l.zoneCode}
          </a>
        ) : (
          "—"
        )}
      </td>
      <td className="zone-cell">{l.zoneType || "—"}</td>
      {/* NL = `ordre`, posé par le watcher depuis la numérotation de
          construireLignes (n = index + 1) : c'est LE numéro imprimé sur la
          fiche de contrôle — affiché « 3/13 » avec le total de lignes de la
          zone (demande client du 30/11/2026). Les anciennes lignes sans ordre
          affichent « — » plutôt qu'un faux 0. */}
      <td className="nl-cell">
        {Number(l.ordre) > 0
          ? nlTotal > 0
            ? `${l.ordre}/${nlTotal}`
            : l.ordre
          : "—"}
      </td>
      <td className="mono">
        <CelluleCodeBipe ligne={l} />
      </td>
      <td className="mono">
        {resolution ? <PointsChargement /> : <CelluleGencode ligne={l} />}
      </td>
      <td>
        <input
          className="cell-input num"
          type="number"
          step="any"
          value={l.qteScan ?? ""}
          onChange={(e) => onChange(l._id, "qteScan", e.target.value)}
          onBlur={() => onSave(l._id)}
          onKeyDown={onKeyDown}
        />
      </td>
      <td>
        <input
          className="cell-input"
          type="text"
          value={l.nart ?? ""}
          onChange={(e) => onChange(l._id, "nart", e.target.value)}
          onBlur={() => onSave(l._id)}
          onKeyDown={onKeyDown}
        />
      </td>
      <td className="desig-cell">
        {resolution ? <PointsChargement /> : l.designation}
      </td>
      <td className="agent-cell">
        {l.agentNom || l.agentCode ? (
          <>
            {l.agentNom || `Code ${l.agentCode}`}
            {l.source && l.source !== "dat" && (
              <span
                className="src-badge"
                style={{
                  color: PROVENANCE_META[provenanceDe(l)].color,
                  borderColor: PROVENANCE_META[provenanceDe(l)].color,
                }}
              >
                {PROVENANCE_META[provenanceDe(l)].label.toLowerCase()}
              </span>
            )}
            {l.modeImport === "deduction" && (
              <span className="src-badge deduction">déduction</span>
            )}
          </>
        ) : (
          "—"
        )}
      </td>
      <td>
        <input
          className="cell-input"
          type="text"
          value={l.observation ?? ""}
          onChange={(e) => onChange(l._id, "observation", e.target.value)}
          onBlur={() => onSave(l._id)}
          onKeyDown={onKeyDown}
        />
      </td>
      <td className="num-cell">
        {l.stock === null || l.stock === undefined ? "—" : l.stock}
      </td>
    </tr>
    {/* SOUS-LIGNE D'AUDIT VÉRIF POINT ROUGE (13/12/2026, demande client) :
        la ligne ne porte que le DELTA écrit — ici le GESTE complet de l'agent
        au collecteur, relu depuis le journal VerificationInventaire : quantité
        lue sur le scotch, total déjà bipé trouvé dans le rayon AU MOMENT du
        bip, verdict, allée, heure exacte. Indispensable pour rejouer/rattraper
        une vérification douteuse (les lignes des autres provenances n'ont pas
        de journal : pas de sous-ligne). */}
    {l.verif && (
      <tr className="row-verif-detail">
        <td className="marq-cell" />
        <td colSpan={11}>
          <HiBadgeCheck className="verif-detail-ico" />
          <strong>Modif bipage</strong>
          {l.verif.allee ? ` — allée ${l.verif.allee}` : ""} · scotch lu :{" "}
          <strong>
            {l.verif.qteScotch == null ? "—" : fmtQteE(l.verif.qteScotch)}
          </strong>{" "}
          · déjà bipé dans ce rayon au moment du bip :{" "}
          <strong>{fmtQteE(l.verif.qteTrouvee)}</strong> · delta écrit :{" "}
          <strong>{fmtQteE(l.verif.delta)}</strong>
          {l.verif.verdict === "ajout"
            ? " (article absent des bipages du rayon)"
            : " (quantité différente — le scotch fait foi)"}
          {l.verif.at
            ? ` · le ${new Date(l.verif.at).toLocaleString("fr-FR", {
                dateStyle: "short",
                timeStyle: "short",
              })}`
            : ""}
          {l.verif.agentNom ? ` · par ${l.verif.agentNom}` : ""}
        </td>
      </tr>
    )}
    </>
  );
});

// ── Formatage du mode « Calcul des écarts » ─────────────────────────────────
// Quantités à 3 décimales max (articles au mètre), montants XPF entiers —
// mêmes règles que le document imprimé (fmtQteDoc / fmtNum côté serveur).
const fmtQteE = (n) =>
  Number.isFinite(Number(n))
    ? new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 }).format(
        Number(n),
      )
    : "—";
const fmtXpfE = (n) =>
  new Intl.NumberFormat("fr-FR").format(Math.round(Number(n) || 0));
const signeEcart = (n) => (n > 0 ? "ecart-pos" : n < 0 ? "ecart-neg" : "ecart-zero");

// Chip d'un filtre ACTIF (08/12/2026) : on voit ce qui est appliqué, et la
// croix le retire — fini le « pourquoi la liste est courte ? ».
const ChipFiltre = ({ children, onRetirer }) => (
  <button
    type="button"
    className="filtre-chip"
    onClick={onRetirer}
    title="Retirer ce filtre"
  >
    {children}
    <span aria-hidden="true">✕</span>
  </button>
);

// Libellés du filtre de provenance (mêmes textes que le menu déroulant).
const MARQUE_LABELS = {
  ajout: "Bipages d'ajout (AJ)",
  ajoutees: "Ajoutées à la main",
  controle: "Ajouts contrôle",
  verification: "Modif bipage",
  pointrouge_src: "Point rouge",
  modifiees: "Modifiées",
  touchees: "Ajoutées + modifiées",
};

// Parse du mode d'ajout MULTI : une ligne de texte par article, « NART / qté ».
// Séparateurs acceptés entre NART et quantité : « / », « ; », tabulation ou
// espace(s) — PAS la virgule, réservée aux quantités décimales (« 2,5 »,
// articles au mètre). Quantité 0 refusée (le négatif reste permis, convention
// des déductions). Les lignes vides sont ignorées, les illisibles numérotées.
const parserLignesMulti = (texte) => {
  const valides = [];
  const erreurs = [];
  String(texte || "")
    .split(/\r?\n/)
    .forEach((brute, i) => {
      const l = brute.trim();
      if (!l) return;
      const m = /^([^\s/;]+)\s*[/;\s]\s*(-?\d+(?:[.,]\d+)?)$/.exec(l);
      const qte = m ? Number(m[2].replace(",", ".")) : NaN;
      if (!m || !Number.isFinite(qte) || qte === 0) {
        erreurs.push({ ligne: i + 1, texte: l });
        return;
      }
      valides.push({ nart: m[1], qte });
    });
  return { valides, erreurs };
};

// Libellés pluriels du SOUS-FILTRE de regroupement (bouton + résumé).
const LIBELLES_SOUSFILTRE = {
  famille: "familles",
  fournisseur: "fournisseurs",
  ap_groupe: "groupes",
  ap_famille: "familles (artplus)",
  ap_sousfamille: "sous-familles",
};

const AdminBipagesScreen = () => {
  // Société active : lue depuis la sélection GLOBALE (Header).
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";
  // Arrivée par LIEN CROISÉ (Lot 2 du chantier ergonomie, 09/12/2026) : les
  // codes de zone des écrans Progression / Écarts / Suivi bipage pointent ici
  // avec ?zone=&type= — les filtres s'initialisent dessus, puis l'écran reste
  // maître de son état (l'URL n'est pas resynchronisée ensuite).
  const paramsUrl = new URLSearchParams(window.location.search);
  const [type, setType] = useState(paramsUrl.get("type") || "");
  const [zone, setZone] = useState(paramsUrl.get("zone") || "");
  // Recherche SÉPARÉE NART / GENCODE (12/12/2026, demande client — remplace le
  // champ unique « NART ou GENCODE ») : deux inputs empilés, chacun débouncé.
  // Les deux se CUMULENT (ET) quand les deux sont remplis.
  const [searchNartInput, setSearchNartInput] = useState("");
  const [searchGencodInput, setSearchGencodInput] = useState("");
  // Provenance : "" (tout) | ajoutees | modifiees | touchees.
  // Répond à la question de fin d'inventaire : « qu'est-ce qui n'est pas brut
  // de collecteur ? » — c'est ce qu'un contrôleur veut relire en priorité.
  const [marque, setMarque] = useState("");
  // Sur-comptage : somme bipée par article (toutes zones) > stock théorique.
  const [surstock, setSurstock] = useState(false);
  // AUDIT POINT ROUGE (12/12/2026) : isole, parmi les bipages MAGASIN, les
  // lignes de vérification point rouge NÉGATIVES et les bipages d'origine des
  // mêmes NART — pour diagnostiquer les deltas négatifs du module vérification.
  const [pointrouge, setPointrouge] = useState(false);
  // Filtre ANOMALIE (13/12/2026) : mêmes lettres que la fiche de contrôle —
  // les lettres d'origine (« * ») comptent : une ligne corrigée RESTE dans
  // son filtre. "toutes" = au moins une anomalie, "" = pas de filtre.
  // Envoyé AU SERVEUR (toute la session, plafond après) depuis le correctif
  // du 13/12/2026 — déclaré ici car il nourrit useGetBipagesQuery.
  const [anomalieFiltre, setAnomalieFiltre] = useState("");
  // VÉRIFICATION CONTRÔLE (01/12/2026) : étape manuelle qui suit le contrôle,
  // sans code-barres. "" (tout) | non (à vérifier) | oui (vérifiées) — le mode
  // « À vérifier » purge le tableau des zones déjà marquées.
  const [verif, setVerif] = useState("");
  // ANOMALIES SEULES (08/12/2026) : n'afficher que les lignes à anomalie —
  // article inconnu, doublon de zone, quantité négative hors déduction.
  // Filtre d'AFFICHAGE, calculé sur les lignes chargées.
  // (Le FILTRE « anomalies seules » a été RETIRÉ le 09/12/2026 à la demande
  // du client : une ligne corrigée sortait du filtre pendant la correction,
  // la liste bougeait sous les doigts. Les PASTILLES d'anomalie sur les
  // lignes restent — c'est le filtre qui perturbait, pas le repère.)
  // Valeurs APPLIQUÉES des deux recherches (débouncées depuis les inputs).
  const [searchNart, setSearchNart] = useState("");
  const [searchGencod, setSearchGencod] = useState("");
  const [msg, setMsg] = useState("");
  const [exporting, setExporting] = useState(false);
  // Feuille d'écarts : mêmes réglages que l'écran Inventaire proforma, le
  // document produit étant le même (générateur commun côté serveur).
  // famille | fournisseur | ap_groupe | ap_famille | ap_sousfamille (artplus,
  // options affichées seulement quand la société a l'attribut correspondant).
  const [groupBy, setGroupBy] = useState("famille");
  // Regroupement « Liste de NART » (04/12/2026) : l'utilisateur saisit les
  // NART à contrôler, et la feuille ne porte QUE ceux-là — la liste remplace
  // le périmètre (un NART jamais bipé sort avec qté 0 et tout son stock en
  // écart négatif). `nartsInput` = la saisie brute (textarea) ; `nartsListe`
  // = la liste normalisée (séparateur virgule), débouncée pour ne pas
  // relancer le calcul à chaque frappe.
  const [nartsInput, setNartsInput] = useState("");
  const [nartsListe, setNartsListe] = useState("");
  // Seuil |écart| en XPF. SAISIE DÉBOUNCÉE (08/12/2026) : chaque frappe
  // relançait le calcul COMPLET de la feuille côté serveur — taper « 1000 »
  // lançait quatre calculs (1, 10, 100, 1000). La valeur APPLIQUÉE suit la
  // saisie après 500 ms, ou immédiatement à la sortie du champ.
  const [seuilInput, setSeuilInput] = useState("");
  const [seuil, setSeuil] = useState(""); // valeur appliquée à la requête
  const [perimetre, setPerimetre] = useState("comptes"); // comptes | stock | nonbipes
  // Filtres « par fiche article » Stock XL (13/12/2026, demande client) :
  // ne garder que les articles de CE groupe (article.GROUPE) et/ou de CE
  // gisement (GISM1 rayon ou GISM2 dock). "" = pas de filtre.
  const [groupeFiltre, setGroupeFiltre] = useState("");
  const [gisementFiltre, setGisementFiltre] = useState("");
  // Tri DANS les groupes (document ET mode écarts) : NART ou désignation.
  // Tri DANS les groupes : DÉSIGNATION par défaut (demande client 17/11/2026).
  const [ordre, setOrdre] = useState("design"); // design | nart
  // SOUS-FILTRE DU REGROUPEMENT (15/12/2026, demande client) : une fois le
  // regroupement choisi, cocher LES valeurs à exporter (5 fournisseurs sur
  // 40…). `valeursDispo` = la liste servie par le serveur (format=valeurs,
  // mêmes filtres que la feuille) ; `valeursSel` = les clés cochées (null =
  // liste pas encore chargée → tout passe, aucun filtre envoyé).
  const [valeursDispo, setValeursDispo] = useState(null);
  const [valeursSel, setValeursSel] = useState(null);
  const [valeursLoading, setValeursLoading] = useState(false);
  // Recherche DANS la liste du sous-filtre (40 fournisseurs ne se parcourent
  // pas à l'œil) : filtre sur le code ET le nom, et « tout / aucun »
  // n'agissent que sur les lignes affichées.
  const [valeursRecherche, setValeursRecherche] = useState("");
  // Le sous-filtre est lié AU regroupement : en changer (ou changer de
  // société) remet la liste à zéro — ses valeurs n'auraient plus de sens.
  useEffect(() => {
    setValeursDispo(null);
    setValeursSel(null);
    setValeursRecherche("");
  }, [groupBy, selectedEntreprise]);
  const valeursVisibles = useMemo(() => {
    const toutes = valeursDispo?.valeurs || [];
    const q = valeursRecherche.trim().toLowerCase();
    if (!q) return toutes;
    return toutes.filter(
      (v) =>
        String(v.cle).toLowerCase().includes(q) ||
        String(v.nom || "")
          .toLowerCase()
          .includes(q),
    );
  }, [valeursDispo, valeursRecherche]);
  // Clés cochées → paramètre `valeurs` des requêtes/exports. "" = pas de
  // filtre (liste non chargée, ou tout coché — inutile d'alourdir l'URL).
  const valeursParam = useMemo(() => {
    if (!valeursDispo || !valeursSel) return "";
    if (
      valeursSel.size === 0 ||
      valeursSel.size >= (valeursDispo.valeurs || []).length
    )
      return "";
    return [...valeursSel].join(",");
  }, [valeursDispo, valeursSel]);
  // Filtre par TYPE D'ANOMALIE, appliqué côté serveur : écran, sous-totaux et
  // document imprimé disent la même chose.
  // "" | manquant | excedent | multizone | inconnu
  const [anomalie, setAnomalie] = useState("");
  // EXCLUSIONS mémorisées (12/12/2026, demande client) : liste de NART
  // enregistrée SUR L'INVENTAIRE (serveur, pas localStorage — elle vaut pour
  // tous les utilisateurs et pour le PDF/Excel) + interrupteur. Quand la case
  // est cochée, ces articles ne sortent JAMAIS sur la feuille d'écarts, même
  // s'ils passent tous les autres filtres. `exclusInput`/`exclusActif` =
  // l'état local de saisie, hydraté depuis le serveur ; l'enregistrement se
  // fait à la sortie du champ et au clic sur la case.
  const [exclusInput, setExclusInput] = useState("");
  const [exclusActif, setExclusActif] = useState(false);
  // Mode « Calcul des écarts » : le tableau des lignes laisse place à la
  // feuille d'écarts elle-même (mêmes filtres, mêmes groupes que le document),
  // relisible et corrigible AVANT impression.
  const [modeEcarts, setModeEcarts] = useState(false);
  // RÉGLAGES DU DOCUMENT REPLIABLES (Lot 3 du chantier ergonomie,
  // 09/12/2026) : la barre d'écarts portait ~15 contrôles en permanence.
  // Repliés par défaut (les défauts servent 90 % des générations), un résumé
  // rappelle les réglages courants ; les boutons PDF/Excel restent visibles.
  const [reglagesOuverts, setReglagesOuverts] = useState(false);
  const [ecartsLoading, setEcartsLoading] = useState("");
  // Bulle d'aide du périmètre : la distinction « comptés / stock complet »
  // change complètement le document, elle mérite mieux qu'une infobulle native.
  const [aidePerimetre, setAidePerimetre] = useState(false);

  // Ajout manuel d'une ligne. Ouvert seulement quand l'écran est filtré sur UN
  // emplacement ET UNE zone : la ligne héritera de ce couple, l'utilisateur ne
  // le saisit pas (voir `peutAjouter` plus bas).
  const [ajoutOuvert, setAjoutOuvert] = useState(false);
  const [ajoutNart, setAjoutNart] = useState("");
  const [ajoutQte, setAjoutQte] = useState("");
  const [ajoutObs, setAjoutObs] = useState("");
  const [ajoutErreur, setAjoutErreur] = useState("");
  // Mode MULTI (08/12/2026) : plusieurs articles d'un bloc, une ligne par
  // article « NART / qté » — l'ajout unitaire répété prenait trop de temps.
  const [ajoutMulti, setAjoutMulti] = useState(false);
  const [ajoutMultiTexte, setAjoutMultiTexte] = useState("");

  // Bouton « revenir en haut » : l'écran est long (feuille d'écarts + tableau
  // + intégration) et c'est le CONTENEUR DU LAYOUT (.main-content, overflow-y)
  // qui défile — pas la fenêtre. On accroche donc l'écoute sur cet ancêtre,
  // retrouvé depuis la racine de l'écran.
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
    // Défilement instantané si l'utilisateur a demandé moins d'animations.
    const reduit = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    )?.matches;
    scroller.scrollTo({ top: 0, behavior: reduit ? "auto" : "smooth" });
  };

  const dirty = useRef(new Set());
  // Lignes dont le NART vient d'être modifié : leur désignation et leur
  // code-barres sont re-résolus par le serveur, on l'affiche pendant l'attente.
  const nartModifie = useRef(new Set());
  const [enResolution, setEnResolution] = useState(() => new Set());

  // debounce des deux recherches (NART / GENCODE)
  useEffect(() => {
    const t = setTimeout(() => setSearchNart(searchNartInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchNartInput]);
  useEffect(() => {
    const t = setTimeout(() => setSearchGencod(searchGencodInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchGencodInput]);

  // debounce de la liste de NART : saisie libre (retour à la ligne, virgule,
  // point-virgule, espace), normalisée en liste à virgules pour l'API.
  useEffect(() => {
    const t = setTimeout(
      () =>
        setNartsListe(
          nartsInput
            .split(/[\s,;]+/)
            .map((s) => s.trim())
            .filter(Boolean)
            .join(","),
        ),
      500,
    );
    return () => clearTimeout(t);
  }, [nartsInput]);

  // debounce du seuil d'écart (voir la déclaration de seuilInput).
  useEffect(() => {
    const t = setTimeout(() => setSeuil(seuilInput.trim()), 500);
    return () => clearTimeout(t);
  }, [seuilInput]);

  // La bulle d'aide se ferme au clic ailleurs et à Échap, comme tout popover.
  useEffect(() => {
    if (!aidePerimetre) return undefined;
    const fermer = (e) => {
      if (!e.target.closest?.(".ecarts-aide")) setAidePerimetre(false);
    };
    const parEchap = (e) => {
      if (e.key === "Escape") setAidePerimetre(false);
    };
    document.addEventListener("mousedown", fermer);
    document.addEventListener("keydown", parEchap);
    return () => {
      document.removeEventListener("mousedown", fermer);
      document.removeEventListener("keydown", parEchap);
    };
  }, [aidePerimetre]);

  // efface le message d'info après quelques secondes
  useEffect(() => {
    if (!msg) return;
    const t = setTimeout(() => setMsg(""), 5000);
    return () => clearTimeout(t);
  }, [msg]);

  const { data, isLoading, isFetching, error: queryError, refetch } =
    useGetBipagesQuery(
      {
        entrepriseId: selectedEntreprise,
        zone,
        type,
        nart: searchNart,
        gencod: searchGencod,
        marque,
        surstock: surstock ? "1" : "",
        verif,
        pointrouge: pointrouge ? "1" : "",
        // Filtre ANOMALIE côté SERVEUR (13/12/2026) : calculé sur TOUTE la
        // session, le plafond de 5 000 lignes s'applique APRÈS — le filtre
        // local ci-dessous reste en secours (ancien backend) et est sans
        // effet sur un résultat déjà filtré.
        anomalie: anomalieFiltre,
      },
      {
        skip: !selectedEntreprise,
        // ⚠️ Les corrections de lignes sont des mises à jour LOCALES
        // (updateBipage n'invalide pas la liste, décision perf du 27/11) :
        // revenir sur une combinaison de filtres DÉJÀ visitée resservait son
        // cache d'AVANT les corrections, et `setLignes(data.lignes)`
        // écrasait l'état local — les corrections semblaient perdues
        // (constaté client, 08/12/2026 : corriger sous filtre « zone +
        // anomalies » puis retirer le filtre). On refetch à chaque
        // changement d'arguments : le cache sert d'affichage immédiat, le
        // réseau resynchronise avec les valeurs corrigées.
        refetchOnMountOrArgChange: true,
      },
    );

  // Feuille d'écarts en JSON (mode « Calcul des écarts ») : mêmes réglages et
  // mêmes filtres que le document imprimé — ce qu'on voit est ce qu'on imprime.
  // ⚠️ `data` (RTK Query) garde le DERNIER résultat même quand les arguments
  // changent : on lit AUSSI `currentData` pour savoir si le tableau affiché
  // correspond aux filtres courants — sans ça, changer le seuil laissait
  // l'ancienne feuille à l'écran sans aucun signe pendant tout le recalcul,
  // et on croyait les filtres sans effet (constaté client, 08/12/2026).
  const {
    data: ecartsData,
    currentData: ecartsCurrent,
    isFetching: ecartsFetching,
    error: ecartsError,
    refetch: refetchEcarts,
  } = useGetEcartsBipageQuery(
    {
      entrepriseId: selectedEntreprise,
      groupBy,
      seuil,
      perimetre,
      ordre,
      anomalie,
      narts: groupBy === "narts" ? nartsListe : "",
      zone,
      type,
      nart: searchNart,
      gencod: searchGencod,
      marque,
      groupe: groupeFiltre,
      gisement: gisementFiltre,
      // Sous-filtre du regroupement : l'écran affiche ce que le PDF sortira.
      valeurs: valeursParam,
    },
    {
      // En « Liste de NART », pas de calcul tant que rien n'est saisi.
      skip:
        !selectedEntreprise ||
        !modeEcarts ||
        (groupBy === "narts" && !nartsListe),
      // Revenir sur une combinaison de filtres DÉJÀ visitée servait le cache
      // sans recalcul : les dépôts et corrections survenus entre-temps
      // restaient invisibles jusqu'au rechargement de la page. On recalcule à
      // chaque changement d'arguments — le cache sert d'affichage immédiat
      // pendant que le serveur rafraîchit.
      refetchOnMountOrArgChange: true,
    },
  );
  const [setEcartQteZone] = useSetEcartQteZoneMutation();
  const [purgerCorrections, { isLoading: purgeEnCours }] =
    usePurgerCorrectionsEcartsMutation();

  // EXCLUSIONS mémorisées : hydratation depuis l'inventaire (et à chaque
  // changement de société), enregistrement à la sortie du champ / au clic sur
  // la case. L'invalidation « ECARTS » de la mutation recalcule la feuille.
  const { data: exclusionsData } = useGetEcartsExclusionsQuery(
    { entrepriseId: selectedEntreprise },
    { skip: !selectedEntreprise },
  );
  const [setEcartsExclusions] = useSetEcartsExclusionsMutation();
  useEffect(() => {
    setExclusInput((exclusionsData?.narts || []).join(", "));
    setExclusActif(!!exclusionsData?.actif);
  }, [exclusionsData]);
  const enregistrerExclusions = async (actif, narts) => {
    if (!selectedEntreprise) return;
    try {
      await setEcartsExclusions({
        entrepriseId: selectedEntreprise,
        narts,
        actif,
      }).unwrap();
    } catch (e) {
      alert(e?.data?.message || "Enregistrement des exclusions impossible");
    }
  };

  // Attributs artplus de la société : conditionne les options « Regrouper
  // par » (groupe / famille / sous-famille artplus). Tout à false sans
  // artplus.dbf — seules famille (NART) et fournisseur restent proposées.
  const { data: artplusDispo } = useGetArtplusGroupesQuery(selectedEntreprise, {
    skip: !selectedEntreprise,
  });
  // Valeurs des filtres « par fiche article » (groupes + gisements du fichier
  // articles) : chargées dès que le panneau Réglages est OUVERT ou que le
  // mode écarts est actif — ⚠️ pas seulement en mode écarts : les réglages
  // servent aussi aux exports PDF/Excel sans passer par « Calcul des
  // écarts » (constaté en prod le 13/12/2026 : dropdowns vides, seuls
  // « Tous les groupes / gisements » affichés). Cache 10 min.
  const { data: filtresArticles } = useGetFiltresArticlesEcartsQuery(
    selectedEntreprise,
    { skip: !selectedEntreprise || !(modeEcarts || reglagesOuverts) },
  );
  useEffect(() => {
    // Changement de société : un regroupement artplus qui n'existe plus
    // retombe sur la famille NART plutôt que de produire une erreur 400.
    if (!groupBy.startsWith("ap_") || !artplusDispo) return;
    // (suite de l'effet artplus ci-dessous)
    const ok = {
      ap_groupe: artplusDispo.groupe,
      ap_famille: artplusDispo.famille,
      ap_sousfamille: artplusDispo.sousFamille,
    }[groupBy];
    if (!ok) setGroupBy("famille");
  }, [artplusDispo, groupBy]);

  const [updateBipage] = useUpdateBipageMutation();
  const [ajouterLigne, { isLoading: ajoutEnCours }] =
    useAjouterLigneBipageMutation();
  const [ajouterLignes, { isLoading: ajoutMultiEnCours }] =
    useAjouterLignesBipageMutation();
  const [setVerificationZone, { isLoading: verifEnCours }] =
    useSetVerificationZoneMutation();
  const [setStockFige, { isLoading: figeEnCours }] = useSetStockFigeMutation();

  // Noms des entrepôts (fiche société, onglet Entrepôts) : affichés PARTOUT à
  // la place des codes bruts S1..S5 — « MECALAC » plutôt que « S3 ».
  // (Le MAPPING emplacement → dépôt et la génération des .dat ont suivi
  // l'Intégration Stock XL sur l'écran Danger, 16/12/2026.)
  const nomsEntrepots = data?.nomsEntrepots || {};
  const nomDepot = (d) => {
    const nom = String(nomsEntrepots[d] || "").trim();
    return nom && nom.toUpperCase() !== d ? `${nom} (${d})` : d;
  };
  // Libellé d'un EMPLACEMENT de zone : S3/S4/S5 prennent leur nom d'entrepôt,
  // MAGASIN/DOCK et les autres types restent tels quels.
  const nomEmplacement = (t) => {
    const up = String(t || "").toUpperCase();
    if (/^S[1-5]$/.test(up)) return nomDepot(up);
    return t || "Sans emplacement";
  };

  // Figer / défiger / reprendre le stock (photo de la base article pour les
  // écarts). Depuis le 16/11/2026, défiger CONSERVE la photo : on repasse au
  // stock live, et « Reprendre » réactive la photo telle quelle (figer reprend
  // toujours une photo NEUVE). Un `at` non nul avec `actif: false` = photo
  // conservée disponible.
  const stockFige = data?.session?.stockFige;
  const datePhotoFige = stockFige?.at
    ? new Date(stockFige.at).toLocaleString("fr-FR", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "";
  const changerStockFige = async (mode) => {
    const confirmations = {
      figer: stockFige?.at
        ? `Figer le stock (NOUVELLE photo) ?\n\nLe stock de TOUS les articles est photographié maintenant et REMPLACE la photo du ${datePhotoFige}. La feuille d'écarts comparera les comptages à cette nouvelle photo.`
        : "Figer le stock ?\n\nLe stock de TOUS les articles est photographié maintenant : la feuille d'écarts comparera les comptages à cette photo, même si des ventes ou réceptions modifient le stock réel pendant l'inventaire.",
      defiger:
        "Défiger le stock ?\n\nLa feuille d'écarts repart du stock réel (live). La photo est CONSERVÉE : « Reprendre le stock figé » la réactivera telle quelle, et « Figer » en prendra une nouvelle.",
      reprendre: `Reprendre le stock figé ?\n\nLa feuille d'écarts comparera de nouveau les comptages à la photo conservée du ${datePhotoFige} (aucune nouvelle photo n'est prise).`,
    };
    // eslint-disable-next-line no-alert
    if (!window.confirm(confirmations[mode])) return;
    try {
      const res = await setStockFige({
        entrepriseId: selectedEntreprise,
        mode,
      }).unwrap();
      setMsg(res?.message || "État du stock figé mis à jour.");
    } catch (e) {
      alert(e?.data?.message || "Échec du changement d'état du stock figé");
    }
  };

  const [lignes, setLignes] = useState([]);
  useEffect(() => {
    // Swap NON BLOQUANT (perf 13/12/2026, mesuré en prod) : remplacer les
    // 5 000 lignes re-rend tout le tableau et gelait l'interface 1,4-2,4 s à
    // chaque réponse serveur — et DEUX fois par changement de filtre (le
    // cache s'affiche, puis le réseau resynchronise). startTransition rend ce
    // re-rendu interruptible : la frappe, le défilement et les menus restent
    // fluides pendant que React monte le nouveau tableau par tranches.
    // Mêmes données, même ordre, aucun changement visuel.
    startTransition(() => {
      setLignes(data?.lignes || []);
    });
    dirty.current = new Set();
  }, [data]);
  // Miroir de `lignes` lisible par des callbacks STABLES : `saveLine` ne doit
  // pas dépendre de `lignes` (il serait recréé à chaque frappe et casserait le
  // React.memo des <LigneTableau>).
  const lignesRef = useRef([]);
  lignesRef.current = lignes;

  // ── ANOMALIES par ligne : LES MÊMES QUE LA FICHE DE CONTRÔLE ────────────
  // (demande client du 08/12/2026 — mêmes règles que `construireLignes`,
  // ficheControleService, et SEULEMENT elles) :
  //   A = article inconnu du catalogue (found = false) ;
  //   X = surplus : le TOTAL bipé de l'article DANS LA ZONE (somme de toutes
  //       ses lignes, clé = NART résolu) dépasse son stock théorique — jamais
  //       posé sur un article inconnu (A prime, comme sur la fiche) ;
  //   D = même article (NART résolu, repli gencod/code) présent sur AU MOINS
  //       DEUX lignes de la zone — la QUANTITÉ est IGNORÉE, contrairement à
  //       l'écran Détection doublons (même article + même quantité), qui est
  //       une sécurité SUPPLÉMENTAIRE, indépendante de cette vue.
  // Map id → « A|X|D » (chaîne : primitive pour React.memo). Une lettre
  // suffixée « * » est une anomalie D'ORIGINE : le comptage du terrain la
  // portait, mais la ligne a été CORRIGÉE depuis (13/12/2026, demande
  // client — « je veux voir les anomalies même corrigées ») : affichée
  // estompée, et le filtre Anomalie la retient comme les autres.
  const anomaliesParId = useMemo(() => {
    // dupKey = la même clé de doublon que la fiche : NART résolu, sinon
    // gencod, sinon le code brut. `origine: true` → valeurs AVANT correction
    // (nartOrigine / qteScanOrigine, figées à la première correction).
    const dupKeyDe = (l, origine) => {
      const nart = String(
        (origine && l.nartOrigine !== null && l.nartOrigine !== undefined
          ? l.nartOrigine
          : l.nart) || "",
      ).trim();
      if (nart) return `NART:${nart.toUpperCase()}`;
      const gencod = String(l.gencod || "").trim();
      if (gencod) return `GENCOD:${gencod}`;
      return `CODE:${String(l.codeScanne || l.eanArticle || "").trim()}`;
    };
    const qteDe = (l, origine) =>
      Number(
        origine && l.qteScanOrigine !== null && l.qteScanOrigine !== undefined
          ? l.qteScanOrigine
          : l.qteScan,
      ) || 0;
    const foundDe = (l, origine) =>
      origine && l.foundOrigine !== undefined ? l.foundOrigine : l.found;

    // Comptes et sommes dans LES DEUX états : courant et d'origine.
    const compter = (origine) => {
      const counts = new Map();
      const sommes = new Map();
      for (const l of lignes) {
        const cle = `${l.zoneCode}|${l.zoneType || ""}|${dupKeyDe(l, origine)}`;
        counts.set(cle, (counts.get(cle) || 0) + 1);
        sommes.set(cle, (sommes.get(cle) || 0) + qteDe(l, origine));
      }
      return { counts, sommes };
    };
    const courant = compter(false);
    const origine = compter(true);

    const lettresDe = (l, etat, surOrigine) => {
      const cle = `${l.zoneCode}|${l.zoneType || ""}|${dupKeyDe(l, surOrigine)}`;
      const liste = [];
      if (!foundDe(l, surOrigine)) liste.push("A");
      else if (
        Number.isFinite(Number(l.stock)) &&
        (etat.sommes.get(cle) ?? 0) > Number(l.stock)
      )
        liste.push("X");
      if ((etat.counts.get(cle) || 0) > 1) liste.push("D");
      return liste;
    };

    const m = new Map();
    for (const l of lignes) {
      const actuelles = lettresDe(l, courant, false);
      // Lettres d'origine SEULEMENT en plus des actuelles : une ligne jamais
      // corrigée a des valeurs d'origine identiques, rien ne change pour elle.
      const dOrigine = lettresDe(l, origine, true).filter(
        (a) => !actuelles.includes(a),
      );
      const liste = [...actuelles, ...dOrigine.map((a) => `${a}*`)];
      if (liste.length) m.set(l._id, liste.join("|"));
    }
    return m;
  }, [lignes]);

  // Filtre ANOMALIE : voir la déclaration de `anomalieFiltre` plus haut
  // (avec les autres filtres — elle doit précéder useGetBipagesQuery).
  // Filtre LOCAL de secours : le serveur filtre déjà (?anomalie=, toute la
  // session) — sur un backend à jour ce filtrage est un no-op.
  const lignesAffichees = useMemo(() => {
    if (!anomalieFiltre) return lignes;
    return lignes.filter((l) => {
      const a = anomaliesParId.get(l._id) || "";
      if (!a) return false;
      if (anomalieFiltre === "toutes") return true;
      return a
        .split("|")
        .some((x) => x.replace("*", "") === anomalieFiltre);
    });
  }, [lignes, anomaliesParId, anomalieFiltre]);

  // Imports (proformas / Excel) présents dans les lignes AFFICHÉES de la zone
  // filtrée : répond à « quelles proformas ont été intégrées dans cette
  // zone ? » sans requête de plus. ⚠️ Calculé sur les lignes chargées : une
  // recherche texte active peut en masquer une partie — l'encart suit ce que
  // le tableau montre.
  const importsZoneFiltree = useMemo(() => {
    if (!zone) return [];
    const parCle = new Map();
    for (const l of lignes) {
      if (l.source !== "proforma" && l.source !== "excel") continue;
      const cle = `${l.source}|${l.sourceRef || ""}|${l.modeImport || ""}`;
      const e = parCle.get(cle) || {
        cle,
        source: l.source,
        sourceRef: l.sourceRef || "?",
        deduction: l.modeImport === "deduction",
        nb: 0,
      };
      e.nb += 1;
      parCle.set(cle, e);
    }
    return [...parCle.values()].sort(
      (a, b) =>
        a.source.localeCompare(b.source) ||
        String(a.sourceRef).localeCompare(String(b.sourceRef), "fr", {
          numeric: true,
        }),
    );
  }, [zone, lignes]);

  // Total de lignes PAR ZONE, pour afficher le NL en « 3/13 ». On prend le
  // max(nb de lignes chargées, plus grand ordre) : identique quand la zone est
  // complète à l'écran, et jamais inférieur au NL affiché quand un filtre de
  // recherche cache une partie des lignes.
  const totauxParZone = useMemo(() => {
    const m = new Map();
    lignes.forEach((l) => {
      const cle = `${l.zoneCode}||${l.zoneType || ""}`;
      const e = m.get(cle) || { nb: 0, maxOrdre: 0 };
      e.nb += 1;
      const o = Number(l.ordre) || 0;
      if (o > e.maxOrdre) e.maxOrdre = o;
      m.set(cle, e);
    });
    const totaux = new Map();
    m.forEach((e, cle) => totaux.set(cle, Math.max(e.nb, e.maxOrdre)));
    return totaux;
  }, [lignes]);

  const active = data?.active;
  const types = data?.types || [];
  const zonesMeta = data?.zonesMeta;

  // Options de zones filtrées par le type sélectionné (codes distincts).
  // Liste de BASE : le filtre « Vérif. » s'applique ensuite (zoneOptions,
  // plus bas — il a besoin de codesVerifies, calculé après).
  const zoneOptionsBase = useMemo(
    () => [
      ...new Set(
        (type
          ? (zonesMeta || []).filter((z) => z.type === type)
          : zonesMeta || []
        ).map((z) => z.code),
      ),
    ],
    [zonesMeta, type],
  );

  // Nombre d'ARTICLES DISTINCTS bipés par code de zone (13/12/2026, demande
  // client — même repère que le dropdown de l'import « comptage sans
  // collecteur » : la cohérence se voit d'un coup d'œil). Suit le filtre
  // d'emplacement : sans filtre, les paires d'un même code se cumulent.
  // null = backend pas encore déployé (nbArticles absent) → rien d'affiché.
  const nbArticlesParZone = useMemo(() => {
    const meta = zonesMeta || [];
    if (!meta.some((z) => z.nbArticles !== undefined)) return null;
    const m = new Map();
    for (const z of meta) {
      if (type && z.type !== type) continue;
      m.set(z.code, (m.get(z.code) || 0) + (Number(z.nbArticles) || 0));
    }
    return m;
  }, [zonesMeta, type]);

  const onTypeChange = (e) => {
    setType(e.target.value);
    setZone(""); // une zone choisie peut ne plus appartenir au nouveau type
  };

  // ── VÉRIFICATION CONTRÔLE ─────────────────────────────────────────────────
  // Paires (code, type) marquées vérifiées sur la session, renvoyées par le
  // serveur. Le marquage vise LA zone filtrée : si le même code existe à deux
  // emplacements, l'emplacement doit être filtré aussi pour lever l'ambiguïté.
  // Mémoïsée : elle nourrit verifSet (l'expression `|| []` recréait un
  // tableau à chaque rendu et invalidait le useMemo pour rien).
  const verifications = useMemo(() => data?.verifications || [], [data]);
  const verifSet = useMemo(
    () => new Set(verifications.map((v) => `${v.code}||${v.type || ""}`)),
    [verifications],
  );
  const pairesZoneFiltree = useMemo(() => {
    if (!zone) return [];
    return (zonesMeta || []).filter(
      (z) => z.code === zone && (!type || (z.type || "") === type),
    );
  }, [zonesMeta, zone, type]);
  const paireVerif =
    pairesZoneFiltree.length === 1 ? pairesZoneFiltree[0] : null;
  const verifActuelle = paireVerif
    ? verifications.find(
        (v) =>
          v.code === paireVerif.code &&
          (v.type || "") === (paireVerif.type || ""),
      )
    : null;
  // Zones du menu déroulant entièrement vérifiées (toutes leurs paires dans le
  // type filtré) : précalculé, le menu peut porter des centaines de codes.
  const codesVerifies = useMemo(() => {
    const parCode = new Map();
    (zonesMeta || []).forEach((m) => {
      if (type && (m.type || "") !== type) return;
      const ok = verifSet.has(`${m.code}||${m.type || ""}`);
      const cur = parCode.get(m.code);
      parCode.set(m.code, cur === undefined ? ok : cur && ok);
    });
    return parCode;
  }, [zonesMeta, type, verifSet]);

  // Le menu des zones SUIT le filtre « Vérif. » (demande client du
  // 01/12/2026) : en « À vérifier » il ne liste que les zones restant à
  // vérifier, en « Vérifiées » que les zones marquées — plus lisible que la
  // liste complète où seul le ✓ distinguait. La zone déjà sélectionnée reste
  // listée même quand elle sort du filtre (on vient par exemple de la marquer
  // vérifiée) : sans ça le <select> afficherait une valeur fantôme.
  const zoneOptions = useMemo(() => {
    let codes = zoneOptionsBase;
    if (verif === "oui") codes = codes.filter((z) => codesVerifies.get(z));
    else if (verif === "non")
      codes = codes.filter((z) => !codesVerifies.get(z));
    if (zone && !codes.includes(zone)) codes = [...codes, zone];
    return codes;
  }, [zoneOptionsBase, verif, codesVerifies, zone]);

  const basculerVerification = async () => {
    if (!paireVerif) return;
    try {
      const res = await setVerificationZone({
        entrepriseId: selectedEntreprise,
        zoneCode: paireVerif.code,
        zoneType: paireVerif.type || "",
        verifie: !verifActuelle,
      }).unwrap();
      setMsg(res?.message || "Vérification mise à jour.");
    } catch (e) {
      alert(e?.data?.message || "Échec du marquage de vérification");
    }
  };

  const updateLocal = useCallback((id, field, value) => {
    dirty.current.add(id);
    // Seul le NART entraîne une re-résolution côté serveur : changer la
    // quantité ou l'observation ne doit pas faire clignoter les colonnes.
    if (field === "nart") nartModifie.current.add(id);
    setLignes((prev) =>
      prev.map((l) => (l._id === id ? { ...l, [field]: value } : l)),
    );
  }, []);

  const marquerResolution = useCallback(
    (id, actif) =>
      setEnResolution((prev) => {
        const n = new Set(prev);
        if (actif) n.add(id);
        else n.delete(id);
        return n;
      }),
    [],
  );

  const saveLine = useCallback(
    async (id) => {
      if (!dirty.current.has(id)) return;
      dirty.current.delete(id);
      const ligne = lignesRef.current.find((l) => l._id === id);
      if (!ligne) return;
      // Le NART a changé : désignation et code-barres vont être re-résolus dans
      // le catalogue. On le montre plutôt que de laisser l'ancienne valeur à
      // l'écran, qui donnerait l'impression que rien ne s'est passé.
      const resout = nartModifie.current.delete(id);
      if (resout) marquerResolution(id, true);
      try {
        const res = await updateBipage({
          entrepriseId: selectedEntreprise,
          id,
          body: {
            qteScan: ligne.qteScan,
            nart: ligne.nart,
            observation: ligne.observation,
          },
        }).unwrap();
        setLignes((prev) => prev.map((l) => (l._id === id ? res : l)));
      } catch {
        /* on garde la saisie locale ; l'admin peut réessayer */
      } finally {
        if (resout) marquerResolution(id, false);
      }
    },
    [selectedEntreprise, updateBipage, marquerResolution],
  );

  const onCellKeyDown = useCallback((e) => {
    if (e.key === "Enter") e.target.blur();
  }, []);

  // ── Ajout manuel ─────────────────────────────────────────────────────────
  // Règle métier : on n'ajoute une ligne QUE dans une zone déjà filtrée, avec
  // son emplacement. Le couple (zone, emplacement) identifie la fiche rayon —
  // un même code existe en MAGASIN et en DOCK — et le laisser saisir à la main
  // reviendrait à autoriser des lignes rattachées à une zone inexistante.
  const peutAjouter = !!(type && zone);

  const fermerAjout = () => {
    setAjoutOuvert(false);
    setAjoutNart("");
    setAjoutQte("");
    setAjoutObs("");
    setAjoutErreur("");
    setAjoutMulti(false);
    setAjoutMultiTexte("");
  };

  // Parse LIVE de la saisie multi : compteur « N reconnues, M illisibles »
  // sous la zone de texte, et bouton bloqué tant qu'il reste une ligne
  // illisible — on n'ajoute jamais « presque tout » en silence.
  const multiParse = useMemo(
    () => parserLignesMulti(ajoutMultiTexte),
    [ajoutMultiTexte],
  );

  const validerAjoutMulti = async () => {
    setAjoutErreur("");
    if (!multiParse.valides.length) {
      setAjoutErreur(
        "Saisissez au moins une ligne « NART / quantité » (une par article).",
      );
      return;
    }
    if (multiParse.erreurs.length) {
      setAjoutErreur(
        `Lignes illisibles : ${multiParse.erreurs
          .slice(0, 6)
          .map((e) => `l.${e.ligne}`)
          .join(", ")}${multiParse.erreurs.length > 6 ? "…" : ""} — format attendu : NART / quantité.`,
      );
      return;
    }
    try {
      const res = await ajouterLignes({
        entrepriseId: selectedEntreprise,
        body: {
          zoneCode: zone,
          zoneType: type,
          observation: ajoutObs.trim(),
          lignes: multiParse.valides,
        },
      }).unwrap();
      fermerAjout();
      setMsg(res?.message || `${multiParse.valides.length} ligne(s) ajoutée(s) dans ${zone} (${type}).`);
    } catch (err) {
      setAjoutErreur(
        err?.data?.message || "Ajout impossible. Vérifiez la saisie.",
      );
    }
  };

  const validerAjout = async () => {
    setAjoutErreur("");
    const nart = ajoutNart.trim();
    const qte = Number(ajoutQte);
    if (!nart) {
      setAjoutErreur("Saisissez le NART de l'article.");
      return;
    }
    if (!Number.isFinite(qte) || qte === 0) {
      setAjoutErreur("Saisissez une quantité différente de 0.");
      return;
    }
    try {
      await ajouterLigne({
        entrepriseId: selectedEntreprise,
        body: {
          zoneCode: zone,
          zoneType: type,
          nart,
          qteScan: qte,
          observation: ajoutObs.trim(),
        },
      }).unwrap();
      fermerAjout();
      setMsg(`Ligne ajoutée dans ${zone} (${type}).`);
    } catch (err) {
      setAjoutErreur(
        err?.data?.message || "Ajout impossible. Vérifiez la saisie.",
      );
    }
  };

  // Les RÉGLAGES COURANTS de la feuille d'écarts, en paramètres d'URL —
  // partagés entre les exports, le chargement des valeurs du sous-filtre et
  // rien d'autre (le mode écran passe par RTK Query).
  const construireParamsEcarts = () => {
    const params = new URLSearchParams();
    params.set("groupBy", groupBy);
    params.set("perimetre", perimetre);
    params.set("ordre", ordre);
    if (anomalie) params.set("anomalie", anomalie);
    if (groupBy === "narts") params.set("narts", nartsListe);
    // L'export suit la SAISIE du champ seuil (ce que l'utilisateur voit
    // dans le champ) : le débounce (500 ms) peut ne pas encore avoir
    // appliqué la dernière frappe au moment du clic — champ vidé compris.
    const seuilExport = seuilInput.trim();
    if (seuilExport) params.set("seuil", seuilExport);
    // Les filtres de l'écran cadrent le document : on exporte ce qu'on voit.
    if (zone) params.set("zone", zone);
    if (type) params.set("type", type);
    // Recherches SAISIES (pas les valeurs débouncées) : même règle que le
    // seuil, le clic peut précéder l'application de la dernière frappe.
    if (searchNartInput.trim()) params.set("nart", searchNartInput.trim());
    if (searchGencodInput.trim())
      params.set("gencod", searchGencodInput.trim());
    if (marque) params.set("marque", marque);
    // Filtres « par fiche article » (groupe / gisement Stock XL).
    if (groupeFiltre) params.set("groupe", groupeFiltre);
    if (gisementFiltre) params.set("gisement", gisementFiltre);
    return params;
  };

  // Télécharge la réponse d'un export (nom du Content-Disposition en priorité).
  const telechargerReponse = async (res, nomDefaut) => {
    if (!res.ok) {
      let m = `Génération échouée (${res.status})`;
      try {
        const j = await res.json();
        if (j?.message) m = j.message;
      } catch {
        /* réponse non JSON */
      }
      throw new Error(m);
    }
    const blob = await res.blob();
    let filename = nomDefaut;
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
  };

  // Feuille d'écarts (format = "pdf" | "xlsx" | "xlsx-brut"). PDF et Excel :
  // même document que « Inventaire proforma » (même générateur serveur, seule
  // la source du comptage change). "xlsx-brut" : les mêmes articles à plat,
  // une ligne par gisement, sans fusion — triable par autofiltre dans Excel.
  const exporterEcarts = async (format) => {
    if (!selectedEntreprise) return;
    // Regroupement « Liste de NART » : rien à générer sans saisie.
    if (groupBy === "narts" && !nartsListe) {
      setMsg("Liste de NART : saisissez au moins un NART avant de générer.");
      return;
    }
    // Sous-filtre chargé mais tout décoché : rien à exporter, le dire.
    if (valeursDispo && valeursSel && valeursSel.size === 0) {
      setMsg("Sous-filtre : cochez au moins une valeur à exporter.");
      return;
    }
    setEcartsLoading(format);
    try {
      const params = construireParamsEcarts();
      params.set("format", format);
      if (valeursParam) params.set("valeurs", valeursParam);
      const url = `${BASE_URL}/api/bipages/${selectedEntreprise}/ecarts?${params.toString()}`;
      const res = await fetch(url, { credentials: "include" });
      await telechargerReponse(
        res,
        format === "xlsx-brut"
          ? "ecarts_brut.xlsx"
          : format === "csv"
            ? "ecarts_brut.csv"
            : format === "xlsx"
              ? "ecarts.xlsx"
              : "ecarts.pdf",
      );
    } catch (e) {
      setMsg(e.message || "Génération impossible");
    } finally {
      setEcartsLoading("");
    }
  };

  // PDF « ÉCARTS PAR FOURNISSEUR » (synthèse, 15/12/2026, demande client) :
  // UNE LIGNE PAR FOURNISSEUR avec le TOTAL de ses écarts (nb d'articles,
  // quantités ±, valeur XPF) — pas de détail article. Réglages FIGÉS voulus
  // par le client : articles comptés, sans seuil, tous les écarts — les
  // réglages et filtres de l'écran sont volontairement ignorés.
  const exporterSyntheseFournisseurs = async () => {
    if (!selectedEntreprise) return;
    setEcartsLoading("pdf-synthese");
    try {
      const res = await fetch(
        `${BASE_URL}/api/bipages/${selectedEntreprise}/ecarts?groupBy=fournisseur&format=pdf-synthese&perimetre=comptes`,
        { credentials: "include" },
      );
      await telechargerReponse(res, "ecarts_synthese_fournisseurs.pdf");
    } catch (e) {
      setMsg(e.message || "Génération impossible");
    } finally {
      setEcartsLoading("");
    }
  };

  // Charge (ou recharge) les VALEURS du regroupement courant pour le
  // sous-filtre — mêmes réglages que la feuille : la liste reflète ce que
  // l'export contiendrait sans sous-filtre.
  const chargerValeurs = async () => {
    if (!selectedEntreprise || groupBy === "narts") return;
    setValeursLoading(true);
    try {
      const params = construireParamsEcarts();
      params.set("format", "valeurs");
      const res = await fetch(
        `${BASE_URL}/api/bipages/${selectedEntreprise}/ecarts?${params.toString()}`,
        { credentials: "include" },
      );
      if (!res.ok) {
        let m = `Chargement impossible (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) m = j.message;
        } catch {
          /* réponse non JSON */
        }
        throw new Error(m);
      }
      const data = await res.json();
      setValeursDispo(data);
      // Tout coché par défaut : l'utilisateur DÉCOCHE ce qu'il ne veut pas.
      setValeursSel(new Set((data.valeurs || []).map((v) => String(v.cle))));
    } catch (e) {
      setMsg(e.message || "Chargement des valeurs impossible");
    } finally {
      setValeursLoading(false);
    }
  };

  // Correction d'une quantité PAR LIGNE BIPÉE depuis le mode écarts
  // (12/12/2026, feuille sans fusion) : chaque sous-ligne EST une LigneBipage
  // — `ligneId` cible la ligne précise, la valeur saisie remplace SA quantité,
  // avec la traçabilité d'une correction. Le refetch (invalidation « Bipage »)
  // recale la feuille.
  const corrigerQteZone = async (row, z, valeur) => {
    const qte = Number(String(valeur ?? "").replace(",", "."));
    if (!Number.isFinite(qte) || qte === Number(z.qte)) return;
    try {
      await setEcartQteZone({
        entrepriseId: selectedEntreprise,
        cle: row.cle,
        zoneCode: z.code,
        zoneType: z.type || "",
        ligneId: z.ligneId || "",
        qte,
      }).unwrap();
      setMsg(
        `${row.nart} — gisement ${z.code}${z.type ? ` (${z.type})` : ""} : quantité corrigée à ${qte}.`,
      );
    } catch (e) {
      alert(e?.data?.message || "Correction impossible");
    }
  };

  // Purge de l'affichage « corrigé » : les lignes corrigées (gardées visibles
  // même sous le seuil) redeviennent soumises aux filtres normaux. La trace de
  // correction (repère crayon du mode lignes, valeurs d'origine) est conservée.
  const purgerAffichageCorrections = async () => {
    if (
      !window.confirm(
        "Purger l'affichage des corrections ?\n\nLes lignes corrigées ne seront plus forcées sur la feuille : celles repassées sous le seuil disparaîtront. La trace des corrections (mode lignes, valeurs d'origine) est conservée.",
      )
    )
      return;
    try {
      const r = await purgerCorrections({
        entrepriseId: selectedEntreprise,
        zone,
        type,
        nart: searchNart,
        gencod: searchGencod,
        marque,
      }).unwrap();
      setMsg(
        r.purgees
          ? `${r.purgees} correction(s) purgée(s) de la feuille d'écarts.`
          : "Aucune correction à purger avec ces filtres.",
      );
    } catch (e) {
      alert(e?.data?.message || "Purge impossible");
    }
  };

  // Export CSV authentifié : fetch avec cookie (credentials) → blob → download.
  // (window.open ne transmet pas correctement la requête API et casse en dev.)
  const exportCsv = async () => {
    if (!selectedEntreprise) return;
    setExporting(true);
    try {
      const url = `${BASE_URL}${getBipagesCsvUrl(selectedEntreprise, {
        zone,
        type,
        nart: searchNart,
        gencod: searchGencod,
        marque,
        verif,
        pointrouge: pointrouge ? "1" : "",
      })}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) throw new Error(`Export échoué (${res.status})`);

      const blob = await res.blob();

      // Nom de fichier depuis l'en-tête, sinon défaut.
      let filename = "bipages.csv";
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
      alert(e.message || "Export impossible");
    } finally {
      setExporting(false);
    }
  };

  // « Recommencer la zone » (table rase du comptage d'une zone) : DÉPLACÉ vers
  // l'écran « Danger » (/admin/danger, super-admin seulement, 07/12/2026) —
  // la route serveur est gardée par le middleware superAdmin.

  // Résumé des réglages de la feuille d'écarts, affiché quand le panneau est
  // replié : l'utilisateur sait ce que PDF/Excel vont produire sans l'ouvrir.
  const resumeReglages = [
    groupBy === "narts"
      ? `liste de NART (${nartsListe ? nartsListe.split(",").length : 0})`
      : {
          famille: "par famille",
          fournisseur: "par fournisseur",
          ap_groupe: "par groupe (artplus)",
          ap_famille: "par famille (artplus)",
          ap_sousfamille: "par sous-famille (artplus)",
        }[groupBy] || "par famille",
    ordre === "nart" ? "tri NART" : "tri désignation",
    anomalie === "excedent"
      ? "écarts positifs seuls"
      : anomalie === "manquant"
        ? "écarts négatifs seuls"
        : null,
    seuilInput.trim() ? `seuil ${seuilInput.trim()} F` : null,
    // En Liste de NART le périmètre filtre la liste : seul « non bipés »
    // change le document, et il doit se lire panneau replié.
    groupBy === "narts"
      ? perimetre === "nonbipes"
        ? "non bipés de la liste"
        : perimetre === "bipes"
          ? "bipés de la liste"
          : null
      : perimetre === "stock"
        ? "stock complet"
        : perimetre === "nonbipes"
          ? "non bipés"
          : "articles comptés",
    groupeFiltre ? `groupe ${groupeFiltre}` : null,
    gisementFiltre ? `gisement ${gisementFiltre}` : null,
    // Exclusion active : panneau replié, l'utilisateur doit savoir que des
    // articles sont volontairement retirés du document.
    exclusActif && exclusInput.trim()
      ? `${exclusInput.split(/[\s,;]+/).filter((s) => s.trim()).length} NART exclu(s)`
      : null,
    // Sous-filtre du regroupement actif : le document ne portera que les
    // valeurs cochées — à dire quand le panneau est replié.
    valeursParam
      ? `${valeursSel.size}/${(valeursDispo?.valeurs || []).length} ${
          LIBELLES_SOUSFILTRE[groupBy] || "valeurs"
        } coché(s)`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="admin-bipages inv-screen" ref={racineRef}>
      <div className="admin-bipages-header inv-head">
        <h1>
          <HiClipboardList /> Détail des bipages
        </h1>
        <div className="admin-bipages-actions inv-head-actions">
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
        <div className="admin-bipages-placeholder">
          <HiClipboardList />
          <p>Sélectionnez une entreprise pour voir le détail des bipages.</p>
        </div>
      ) : isLoading ? (
        <div className="admin-loading inv-chargement">Chargement…</div>
      ) : queryError ? (
        /* Une requête en ÉCHEC (serveur arrêté, droit manquant…) n'est PAS
           « aucun inventaire actif » : afficher la vraie cause, sinon on
           cherche le problème du mauvais côté. */
        <div className="admin-bipages-placeholder">
          <HiClipboardList />
          <p>
            Impossible de joindre le serveur :{" "}
            {queryError?.data?.message ||
              queryError?.error ||
              `erreur ${queryError?.status || "inconnue"}`}
          </p>
          <button className="btn-secondary" onClick={refetch}>
            <HiRefresh /> Réessayer
          </button>
        </div>
      ) : !active ? (
        <div className="admin-bipages-placeholder">
          <HiClipboardList />
          <p>
            Aucun inventaire actif. Initialisez-en un depuis l'écran
            « Progression d'inventaire ».
          </p>
        </div>
      ) : (
        <>
          {/* Feuilles d'écarts — en tête d'écran (rétabli le 01/12/2026, le
              passage en pied de page n'a pas convenu) : c'est la sortie qu'on
              vient chercher ici en fin de comptage, et le bouton « Calcul des
              écarts » pilote l'affichage du tableau en dessous. Réglages
              identiques à l'écran Inventaire proforma, documents identiques. */}
          <div className="ecarts-bar">
            <span className="ecarts-titre">
              <HiDocumentReport /> Feuille d'écarts
            </span>

            {/* Réglages repliables (Lot 3) : bouton + résumé des réglages
                courants quand le panneau est fermé. `display: contents` sur
                .ecarts-reglages — ouverts, les filtres se replacent dans le
                flux de la barre exactement comme avant. */}
            <button
              type="button"
              className={`btn-secondary ecarts-toggle ${reglagesOuverts ? "on" : ""}`}
              onClick={() => setReglagesOuverts((v) => !v)}
              aria-expanded={reglagesOuverts}
              title={
                reglagesOuverts
                  ? "Masquer les réglages du document"
                  : "Régler le document : regroupement, tri, sens des écarts, seuil, périmètre"
              }
            >
              <HiAdjustments /> Réglages{" "}
              {reglagesOuverts ? <HiChevronUp /> : <HiChevronDown />}
            </button>
            {!reglagesOuverts && (
              <span className="ecarts-resume" title="Réglages courants du document">
                {resumeReglages}
              </span>
            )}

            {reglagesOuverts && (
            <div className="ecarts-reglages">
            <label>
              Regrouper par
              <select
                className="filter-select"
                value={groupBy}
                onChange={(e) => {
                  const suivant = e.target.value;
                  setGroupBy(suivant);
                  // Les deux listes d'options ne sont pas les mêmes :
                  // « Stock complet » n'existe qu'HORS liste de NART (il y
                  // donnerait le même document que « Toute la liste »), et
                  // « Bipés seuls » QU'EN liste (hors liste, « Articles
                  // comptés » le fait déjà). Sans ce recalage le <select>
                  // resterait sur une valeur sans option, donc vide à l'écran.
                  if (suivant === "narts" && perimetre === "stock")
                    setPerimetre("comptes");
                  if (suivant !== "narts" && perimetre === "bipes")
                    setPerimetre("comptes");
                }}
              >
                <option value="famille">Famille (2 1ers car. NART)</option>
                <option value="fournisseur">Fournisseur</option>
                {artplusDispo?.groupe && (
                  <option value="ap_groupe">Groupe (artplus)</option>
                )}
                {artplusDispo?.famille && (
                  <option value="ap_famille">Famille (artplus)</option>
                )}
                {artplusDispo?.sousFamille && (
                  <option value="ap_sousfamille">Sous-famille (artplus)</option>
                )}
                <option value="narts">Liste de NART</option>
              </select>
            </label>

            {/* Liste de NART : la feuille ne porte QUE les NART saisis ici
                (un NART jamais bipé sort avec une quantité 0 et tout son
                stock en écart négatif). Le sélecteur « Périmètre » reste
                actif et FILTRE cette liste — voir son aide. */}
            {groupBy === "narts" && (
              <label className="ecarts-narts">
                Liste de NART
                {nartsListe
                  ? ` (${nartsListe.split(",").length})`
                  : ""}
                <textarea
                  className="ecarts-narts-saisie"
                  value={nartsInput}
                  onChange={(e) => setNartsInput(e.target.value)}
                  placeholder={"Un NART par ligne,\nou virgule / espace"}
                  rows={2}
                  spellCheck={false}
                  title="La feuille ne portera QUE ces NART : un NART jamais bipé sort avec une quantité 0 et tout son stock en écart négatif. Séparateurs acceptés : retour à la ligne, virgule, point-virgule, espace."
                />
              </label>
            )}

            {/* SOUS-FILTRE DU REGROUPEMENT (15/12/2026, demande client) :
                cocher LES valeurs du regroupement à exporter (5 fournisseurs
                sur 40…). La liste se charge à la demande — c'est le même
                calcul que la feuille, inutile de le payer à chaque réglage.
                S'applique à l'écran (Calcul des écarts) ET aux exports. */}
            {groupBy !== "narts" && (
              <div className="ecarts-sousfiltre">
                <div className="ecarts-sousfiltre-tete">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={chargerValeurs}
                    disabled={valeursLoading || !selectedEntreprise}
                    title="Calcule la feuille avec les réglages courants et liste ses valeurs : cochez ensuite celles à garder dans l'export"
                  >
                    {valeursLoading
                      ? "Calcul…"
                      : valeursDispo
                        ? "Recharger la liste"
                        : `Choisir les ${
                            LIBELLES_SOUSFILTRE[groupBy] || "valeurs"
                          } à exporter…`}
                  </button>
                  {valeursDispo && (
                    <>
                      <span className="ecarts-sousfiltre-compte">
                        {valeursSel?.size || 0}/
                        {(valeursDispo.valeurs || []).length} coché(s)
                      </span>
                      {/* « tout / aucun » agissent sur les lignes AFFICHÉES :
                          chercher « DEWALT » puis « tout » coche les DEWALT. */}
                      <button
                        type="button"
                        className="ecarts-sousfiltre-action"
                        title="Cocher toutes les lignes affichées"
                        onClick={() =>
                          setValeursSel(
                            (prec) =>
                              new Set([
                                ...(prec || []),
                                ...valeursVisibles.map((v) => String(v.cle)),
                              ]),
                          )
                        }
                      >
                        tout cocher
                      </button>
                      <button
                        type="button"
                        className="ecarts-sousfiltre-action"
                        title="Décocher toutes les lignes affichées"
                        onClick={() =>
                          setValeursSel((prec) => {
                            const suivant = new Set(prec);
                            for (const v of valeursVisibles)
                              suivant.delete(String(v.cle));
                            return suivant;
                          })
                        }
                      >
                        tout décocher
                      </button>
                    </>
                  )}
                </div>
                {valeursDispo && (valeursDispo.valeurs || []).length > 0 && (
                  <input
                    type="text"
                    className="ecarts-sousfiltre-recherche"
                    placeholder="Filtrer la liste (code ou nom)…"
                    value={valeursRecherche}
                    onChange={(e) => setValeursRecherche(e.target.value)}
                    spellCheck={false}
                  />
                )}
                {valeursDispo &&
                  ((valeursDispo.valeurs || []).length ? (
                    valeursVisibles.length ? (
                      <div className="ecarts-sousfiltre-liste">
                        {valeursVisibles.map((v) => {
                          const cle = String(v.cle);
                          const coche = !!valeursSel?.has(cle);
                          return (
                            <label
                              key={cle}
                              className={`ecarts-sousfiltre-ligne ${
                                coche ? "on" : ""
                              }`}
                            >
                              <input
                                type="checkbox"
                                checked={coche}
                                onChange={() =>
                                  setValeursSel((prec) => {
                                    const suivant = new Set(prec);
                                    if (suivant.has(cle)) suivant.delete(cle);
                                    else suivant.add(cle);
                                    return suivant;
                                  })
                                }
                              />
                              <b>{cle}</b>
                              <span>{v.nom || "—"}</span>
                              <em>
                                {v.nbArticles} art.
                              </em>
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="ecarts-sousfiltre-vide">
                        Aucune valeur ne correspond à « {valeursRecherche} ».
                      </p>
                    )
                  ) : (
                    <p className="ecarts-sousfiltre-vide">
                      Aucun écart avec ces réglages.
                    </p>
                  ))}
              </div>
            )}

            <label>
              Trier par
              <select
                className="filter-select"
                value={ordre}
                onChange={(e) => setOrdre(e.target.value)}
                title="Ordre des articles À L'INTÉRIEUR de chaque groupe, à l'écran comme sur le document"
              >
                <option value="nart">NART</option>
                <option value="design">Désignation (A→Z)</option>
              </select>
            </label>

            {/* Sens de l'écart (demande client du 01/12/2026) : Tous /
                Positifs / Négatifs, RIEN D'AUTRE — les entrées multi-zones et
                articles inconnus ont été retirées du menu à la demande
                explicite du client (le serveur accepte toujours ces valeurs,
                seul le menu les propose plus). Se COMBINE au seuil : le
                serveur applique le seuil puis le sens. S'applique à l'écran
                (mode « Calcul des écarts ») ET au PDF/Excel. */}
            <label>
              Écarts
              <select
                className="filter-select"
                value={anomalie}
                onChange={(e) => setAnomalie(e.target.value)}
                title="Ne garder que les écarts positifs (excédents) ou négatifs (manquants), en combinaison avec le seuil — à l'écran comme sur le document imprimé"
              >
                <option value="">Tous</option>
                <option value="excedent">Positifs (diff &gt; 0)</option>
                <option value="manquant">Négatifs (diff &lt; 0)</option>
              </select>
            </label>

            <label>
              Seuil écart (XPF)
              <input
                type="number"
                min="0"
                step="1"
                className="ecarts-seuil"
                value={seuilInput}
                onChange={(e) => setSeuilInput(e.target.value)}
                onBlur={() => setSeuil(seuilInput.trim())}
                placeholder="0"
                title="Les articles dont l'écart en valeur absolue est inférieur ou égal au seuil sont exclus du document. La feuille se recalcule une demi-seconde après la saisie."
              />
            </label>

            <label>
              <span className="ecarts-label-aide">
                Périmètre
                <span className="ecarts-aide">
                  <button
                    type="button"
                    className="ecarts-aide-btn"
                    onClick={(e) => {
                      // Le bouton vit dans un <label> : sans ça, le clic
                      // déclencherait aussi l'ouverture du <select> associé.
                      e.preventDefault();
                      e.stopPropagation();
                      setAidePerimetre((o) => !o);
                    }}
                    aria-expanded={aidePerimetre}
                    aria-label="À quoi sert le périmètre ?"
                    title="À quoi sert le périmètre ?"
                  >
                    <HiInformationCircle />
                  </button>
                  {aidePerimetre && (
                    <div
                      className="ecarts-aide-bulle"
                      role="tooltip"
                      onClick={(e) => e.preventDefault()}
                    >
                      <b>Quels articles entrent dans le document ?</b>
                      <p>
                        <b>Articles comptés</b> — seulement ceux qui ont été
                        bipés. Un article en stock que personne n'a compté
                        n'apparaît pas.
                      </p>
                      <p>
                        <b>Stock complet</b> — les articles comptés <i>plus</i>{" "}
                        tous ceux dont l'ERP dit qu'il reste du stock. Ceux qui
                        n'ont jamais été comptés sortent avec une quantité de 0
                        et un écart négatif égal à tout leur stock.
                      </p>
                      <p>
                        <b>Non bipés</b> — UNIQUEMENT les articles à stock
                        jamais comptés sur l'inventaire (le complément de
                        « Articles comptés ») : la liste de ce qui reste à
                        faire, ou de ce qui a disparu.
                      </p>
                      <p>
                        <b>En « Liste de NART »</b> — la liste saisie reste
                        l'univers de la feuille, et le périmètre la filtre en
                        trois : <b>Toute la liste</b> (les NART saisis, comptés
                        ou non), <b>Bipés seuls</b> (ceux qui ont été comptés)
                        et <b>Non bipés seuls</b> (ceux que personne n'a
                        comptés). Dans ce mode, un NART saisi apparaît{" "}
                        <b>même si son écart est nul</b> : vous l'avez désigné,
                        la feuille le montre. (« Stock complet » n'y figure pas :
                        la liste force déjà les articles non comptés sur la
                        feuille, il donnerait le même document.)
                      </p>
                      <p className="ecarts-aide-regle">
                        <b>Pendant l'inventaire</b>, gardez « Articles comptés » :
                        les rayons pas encore faits rempliraient le document
                        d'écarts négatifs qui ne veulent rien dire.{" "}
                        <b>Une fois tous les rayons comptés</b>, passez à « Stock
                        complet » : ce qui ressort à 0 a été oublié, ou a
                        réellement disparu.
                      </p>
                    </div>
                  )}
                </span>
              </span>
              <select
                className="filter-select"
                value={perimetre}
                onChange={(e) => setPerimetre(e.target.value)}
                title={
                  groupBy === "narts"
                    ? "En « Liste de NART » le périmètre FILTRE la liste saisie : toute la liste, seulement les NART comptés, ou seulement ceux que personne n'a comptés."
                    : undefined
                }
              >
                {/* LISTE DE NART (17/12/2026, demande client — le sélecteur
                    était verrouillé) : la liste saisie reste l'univers de la
                    feuille, le périmètre la FILTRE en TROIS choix — toute la
                    liste, les bipés seuls, les non bipés seuls.
                    « Stock complet » n'y a pas de sens (la liste force déjà
                    les articles non comptés sur la feuille, il donnerait mot
                    pour mot le même document) : l'option disparaît plutôt que
                    de ne rien faire. */}
                <option value="comptes">
                  {groupBy === "narts"
                    ? "Toute la liste (bipés + non bipés)"
                    : "Articles comptés"}
                </option>
                {groupBy === "narts" && (
                  <option value="bipes">Bipés de la liste seuls</option>
                )}
                {groupBy !== "narts" && (
                  <option value="stock">Stock complet</option>
                )}
                {/* NON BIPÉS (13/12/2026, demande client) : le complément
                    exact — uniquement les articles à stock jamais comptés. */}
                <option value="nonbipes">
                  {groupBy === "narts"
                    ? "Non bipés de la liste seuls"
                    : "Non bipés"}
                </option>
              </select>
            </label>

            {/* Filtres « par fiche article » Stock XL (13/12/2026, demande
                client) : la feuille ne garde que les articles de CE groupe
                (article.GROUPE) et/ou de CE gisement (GISM1 rayon ou GISM2
                dock). Combinés au périmètre : « Non bipés » + un gisement =
                ce qui manque dans un rayon. */}
            <label>
              Groupe (fiche article)
              <select
                className="filter-select"
                value={groupeFiltre}
                onChange={(e) => setGroupeFiltre(e.target.value)}
                title="Ne garder que les articles de ce groupe (champ GROUPE de la fiche article Stock XL) — à l'écran comme sur le document imprimé"
              >
                <option value="">Tous les groupes</option>
                {(filtresArticles?.groupes || []).map((g) => (
                  <option key={g.code} value={g.code}>
                    {g.code} · {g.nb} art.
                  </option>
                ))}
              </select>
            </label>

            <label>
              Gisement (fiche article)
              <select
                className="filter-select"
                value={gisementFiltre}
                onChange={(e) => setGisementFiltre(e.target.value)}
                title="Ne garder que les articles dont la fiche article Stock XL porte ce gisement (GISM1 rayon ou GISM2 dock) — à l'écran comme sur le document imprimé"
              >
                <option value="">Tous les gisements</option>
                {(filtresArticles?.gisements || []).map((g) => (
                  <option key={g.code} value={g.code}>
                    {g.code} · {g.nb} art.
                  </option>
                ))}
              </select>
            </label>

            {/* EXCLUSIONS mémorisées (12/12/2026) : liste de NART enregistrée
                sur l'inventaire (serveur, partagée entre utilisateurs) + case
                « Exclure ». Cochée, ces articles ne sortent JAMAIS sur la
                feuille — écran, PDF, Excel, Excel brut — même s'ils passent
                tous les autres filtres. Décocher conserve la liste. */}
            <label className="ecarts-narts ecarts-exclusions">
              NART exclus
              {(() => {
                const n = exclusInput
                  .split(/[\s,;]+/)
                  .filter((s) => s.trim()).length;
                return n ? ` (${n})` : "";
              })()}
              <textarea
                className="ecarts-narts-saisie"
                value={exclusInput}
                onChange={(e) => setExclusInput(e.target.value)}
                onBlur={() => enregistrerExclusions(exclusActif, exclusInput)}
                placeholder={"NART à exclure,\nvirgule / espace / ligne"}
                rows={2}
                spellCheck={false}
                title="Liste mémorisée sur l'inventaire (partagée entre utilisateurs, conservée au rechargement). Avec la case « Exclure ces NART » cochée, ces articles ne sortent jamais sur la feuille d'écarts — écran, PDF, Excel — même s'ils passent tous les autres filtres. Zéros de tête tolérés."
              />
            </label>
            <label
              className="ecarts-exclure-case"
              title="Cochée : les NART de la liste sont retirés de la feuille d'écarts (écran ET documents), quels que soient les autres filtres. Décocher conserve la liste — pratique pour comparer avec/sans."
            >
              <input
                type="checkbox"
                checked={exclusActif}
                onChange={(e) => {
                  setExclusActif(e.target.checked);
                  enregistrerExclusions(e.target.checked, exclusInput);
                }}
              />
              Exclure ces NART
            </label>
            </div>
            )}

            <div className="ecarts-actions">
              {/* Mode « Calcul des écarts » : la feuille s'affiche À L'ÉCRAN
                  (mêmes groupes, mêmes filtres que le document), relisible et
                  corrigible gisement par gisement avant d'imprimer. */}
              <button
                className={modeEcarts ? "btn-primary mode-ecarts-actif" : "btn-secondary"}
                onClick={() => setModeEcarts((v) => !v)}
                title={
                  modeEcarts
                    ? "Revenir au tableau des lignes bipées"
                    : "Afficher la feuille d'écarts à l'écran, pour la relire et la corriger avant impression"
                }
              >
                <HiTable />{" "}
                {modeEcarts ? "Retour aux lignes" : "Calcul des écarts"}
              </button>
              <button
                className="btn-primary"
                onClick={() => exporterEcarts("pdf")}
                disabled={!!ecartsLoading}
                title="Feuille d'écarts (PDF paysage)"
              >
                <HiDocumentReport />{" "}
                {ecartsLoading === "pdf" ? "Génération…" : "PDF"}
              </button>
              {/* SYNTHÈSE PAR FOURNISSEUR (15/12/2026, demande client) : une
                  ligne de TOTAUX par fournisseur, sans détail article —
                  réglages figés (articles comptés, sans seuil), les réglages
                  et filtres de l'écran sont volontairement ignorés. */}
              <button
                className="btn-primary"
                onClick={exporterSyntheseFournisseurs}
                disabled={!!ecartsLoading}
                title="Synthèse PDF : une ligne par fournisseur avec le total de ses écarts (nb d'articles, quantités ±, valeur XPF). Réglages figés : articles comptés, sans seuil — indépendant des réglages et filtres de l'écran."
              >
                <HiDocumentReport />{" "}
                {ecartsLoading === "pdf-synthese"
                  ? "Génération…"
                  : "PDF fournisseurs"}
              </button>
              <button
                className="btn-primary"
                onClick={() => exporterEcarts("xlsx")}
                disabled={!!ecartsLoading}
                title="Feuille d'écarts (classeur Excel)"
              >
                <HiTable />{" "}
                {ecartsLoading === "xlsx" ? "Génération…" : "Excel"}
              </button>
              {/* Excel BRUT (demande client du 09/12/2026) : les mêmes
                  articles et filtres que la feuille, mais à plat — une ligne
                  par ARTICLE (total de tous ses bipages, revu le
                  15/12/2026), sans fusion, triable par
                  autofiltre dans Excel. */}
              <button
                className="btn-primary"
                onClick={() => exporterEcarts("xlsx-brut")}
                disabled={!!ecartsLoading}
                title="Classeur Excel à plat : UNE ligne par article, avec le total de tous ses bipages — sans colonnes de gisement ni cellule fusionnée, triable et filtrable dans Excel"
              >
                <HiTable />{" "}
                {ecartsLoading === "xlsx-brut" ? "Génération…" : "Excel brut"}
              </button>
              {/* CSV brut (21/12/2026) : le même contenu que l'Excel brut en
                  CSV « ; » — avec le périmètre « Tout le stock », il couvre
                  TOUS les articles (jamais bipés à quantité 0). */}
              <button
                className="btn-primary"
                onClick={() => exporterEcarts("csv")}
                disabled={!!ecartsLoading}
                title="CSV (séparateur ;) à plat : une ligne par article — en périmètre « Tout le stock », tous les articles de la société, y compris jamais comptés"
              >
                <HiDownload />{" "}
                {ecartsLoading === "csv" ? "Génération…" : "CSV"}
              </button>
              {/* Recalcul MANUEL : les filtres recalculent déjà tout seuls, ce
                  bouton sert quand les DONNÉES ont bougé (dépôt, correction)
                  sans qu'aucun filtre n'ait changé. */}
              {modeEcarts && (
                <button
                  type="button"
                  className="btn-icon ecarts-recalculer"
                  onClick={refetchEcarts}
                  disabled={ecartsFetching}
                  title="Recalculer la feuille maintenant (si des bipages ont été déposés ou corrigés depuis l'affichage)"
                  aria-label="Recalculer la feuille d'écarts"
                >
                  <HiRefresh className={ecartsFetching ? "ecarts-spin" : ""} />
                </button>
              )}
              {/* Les lignes corrigées restent affichées même sous le seuil
                  (repère C) ; ce bouton lève ce forçage — portée = les filtres
                  courants de l'écran. La trace de correction est conservée. */}
              {modeEcarts && (
                <button
                  className="btn-secondary"
                  onClick={purgerAffichageCorrections}
                  disabled={purgeEnCours}
                  title="Les lignes corrigées (repère C) ne seront plus forcées sur la feuille : celles sous le seuil disparaîtront. La trace des corrections est conservée (mode lignes)."
                >
                  <HiTrash />{" "}
                  {purgeEnCours ? "Purge…" : "Purger les corrections"}
                </button>
              )}
              {/* Stock figé : la feuille d'écarts compare à la PHOTO du stock
                  prise au gel (colonne STOCK FIGÉ + colonne STOCK LIVE
                  indicative), pas au stock réel qui bouge pendant
                  l'inventaire. Défiger CONSERVE la photo (retour au live) ;
                  « Reprendre » la réactive telle quelle ; « Figer » prend
                  toujours une photo neuve.
                  Groupe ANCRÉ À DROITE de la rangée d'actions : les boutons
                  conditionnels (Recalculer, Purger) qui apparaissent en mode
                  écarts ne le font plus bouger. */}
              <span className="ecarts-fige-groupe">
              {stockFige?.actif ? (
                <button
                  className="btn-danger"
                  onClick={() => changerStockFige("defiger")}
                  disabled={figeEnCours}
                  title="Défiger : les écarts repartent du stock réel (live). La photo est conservée et pourra être reprise."
                >
                  {figeEnCours ? "En cours…" : "Défiger"}
                </button>
              ) : (
                <>
                  <button
                    className="btn-secondary"
                    onClick={() => changerStockFige("figer")}
                    disabled={figeEnCours}
                    title={
                      stockFige?.at
                        ? "Figer : prend une NOUVELLE photo du stock actuel (remplace la photo conservée)"
                        : "Figer : photographie le stock actuel, les écarts compareront à cette photo"
                    }
                  >
                    {figeEnCours
                      ? "En cours…"
                      : stockFige?.at
                        ? "Figer (nouvelle photo)"
                        : "Figer le stock"}
                  </button>
                  {stockFige?.at && (
                    <button
                      className="btn-secondary"
                      onClick={() => changerStockFige("reprendre")}
                      disabled={figeEnCours}
                      title={`Reprendre : les écarts comparent de nouveau à la photo conservée du ${datePhotoFige} (aucune nouvelle photo)`}
                    >
                      {figeEnCours
                        ? "En cours…"
                        : `Reprendre la photo (${datePhotoFige})`}
                    </button>
                  )}
                </>
              )}
              {stockFige?.at && (
                <span
                  className="ecarts-fige-info"
                  title={
                    stockFige.actif
                      ? "Tout le catalogue est couvert par la photo : les articles sans stock au moment du gel y valent 0. Les documents d'écarts portent aussi le stock live, à titre indicatif."
                      : "Photo conservée mais NON utilisée : les écarts comparent au stock réel (live). « Reprendre le stock figé » la réactive."
                  }
                >
                  Photo du {datePhotoFige}
                  {stockFige.actif ? "" : " (conservée, écarts sur le stock live)"}
                  {" — "}
                  {stockFige.nbCatalogue
                    ? `${new Intl.NumberFormat("fr-FR").format(stockFige.nbCatalogue)} articles couverts, dont ${new Intl.NumberFormat("fr-FR").format(stockFige.nbArticles)} en stock`
                    : `${new Intl.NumberFormat("fr-FR").format(stockFige.nbArticles)} articles en stock photographiés`}
                </span>
              )}
              </span>
            </div>

            <span className="ecarts-hint">
              Les filtres ci-dessous cadrent aussi le document.
              <AideBulle titre="Quels filtres s'appliquent au document ?">
                <p>
                  Emplacement, zone, provenance et recherche cadrent la feuille
                  d'écarts (écran, PDF, Excel et Excel brut) en plus de la
                  liste des lignes.
                </p>
                <p>
                  Exception : le filtre « Vérif. » ne joue que sur la liste des
                  lignes et l'export CSV — la feuille d'écarts couvre toujours
                  les zones vérifiées.
                </p>
              </AideBulle>
            </span>
          </div>

          <div className="bipages-toolbar">
            <select
              className="filter-select"
              value={type}
              onChange={onTypeChange}
            >
              <option value="">Tous les types</option>
              {types.map((t) => (
                <option key={t} value={t}>
                  {nomEmplacement(t)}
                </option>
              ))}
            </select>

            <select
              className="filter-select"
              value={zone}
              onChange={(e) => setZone(e.target.value)}
            >
              <option value="">Toutes les zones</option>
              {zoneOptions.map((z) => (
                <option key={z} value={z}>
                  {codesVerifies.get(z) ? `✓ ${z}` : z}
                  {/* Articles distincts bipés dans la zone : la cohérence se
                      voit avant même de filtrer (13/12/2026). */}
                  {nbArticlesParZone
                    ? nbArticlesParZone.get(z)
                      ? ` · ${nbArticlesParZone.get(z)} art.`
                      : " · aucun bipage"
                    : ""}
                </option>
              ))}
            </select>

            {/* VÉRIFICATION CONTRÔLE : étape manuelle après le contrôle.
                « À vérifier » purge le tableau des zones déjà marquées. */}
            <select
              className="filter-select"
              value={verif}
              onChange={(e) => setVerif(e.target.value)}
              title="Étape « Vérification contrôle » : ne montrer que les zones restant à vérifier, ou les zones déjà marquées vérifiées (✓)"
            >
              <option value="">Vérif. : toutes</option>
              <option value="non">À vérifier</option>
              <option value="oui">Vérifiées ✓</option>
            </select>

            {/* Provenance de la ligne. « Ajoutées + modifiées » est la vue
                de contrôle : tout ce qui ne vient pas brut du collecteur. */}
            <select
              className="filter-select"
              value={marque}
              onChange={(e) => setMarque(e.target.value)}
              title="Ne montrer que les lignes touchées à la main"
            >
              <option value="">Toutes les lignes</option>
              <option value="ajout">Bipages d'ajout (AJ)</option>
              <option value="ajoutees">Ajoutées à la main</option>
              <option value="controle">Ajouts contrôle</option>
              <option value="verification">Modif bipage</option>
              <option value="pointrouge_src">Point rouge</option>
              <option value="modifiees">Modifiées</option>
              <option value="touchees">Ajoutées + modifiées</option>
            </select>

            {/* Filtre ANOMALIE (13/12/2026, demande client) : les mêmes
                lettres que la fiche de contrôle — et une ligne CORRIGÉE reste
                dans son filtre (anomalie d'origine, lettre estompée) : le
                filtre sert justement à relire ce qui a été traité. Filtre
                LOCAL, sur les lignes chargées (comme les badges). */}
            <select
              className="filter-select"
              value={anomalieFiltre}
              onChange={(e) => setAnomalieFiltre(e.target.value)}
              title="Ne montrer que les lignes portant une anomalie (A / X / D) — les lignes corrigées restent dans le filtre (anomalie d'origine)"
            >
              <option value="">Anomalies : toutes lignes</option>
              <option value="toutes">Toutes les anomalies</option>
              <option value="A">A — Article inconnu</option>
              <option value="X">X — Surplus (qté &gt; stock)</option>
              <option value="D">D — Doublon</option>
            </select>

            {/* Sur-comptage : articles dont la SOMME bipée (toutes zones de la
                session confondues) dépasse le stock théorique — figé si la
                photo est active, réel sinon. */}
            <label
              className="surstock-filtre"
              title="N'afficher que les articles dont le total bipé (toutes zones confondues) dépasse le stock théorique (photo figée si active)"
            >
              <input
                type="checkbox"
                checked={surstock}
                onChange={(e) => setSurstock(e.target.checked)}
              />
              Qté bipée &gt; stock
            </label>

            {/* AUDIT POINT ROUGE (12/12/2026) : lignes de vérification point
                rouge NÉGATIVES + bipages d'origine des mêmes NART, en MAGASIN.
                Cocher force l'emplacement MAGASIN (le serveur l'impose aussi). */}
            <label
              className="surstock-filtre"
              title="Diagnostic : parmi les bipages MAGASIN, isole les points rouges NÉGATIFS (deltas du module vérification) et tout ce qui a été bipé avant pour les mêmes NART"
            >
              <input
                type="checkbox"
                checked={pointrouge}
                onChange={(e) => {
                  setPointrouge(e.target.checked);
                  if (e.target.checked) setType("MAGASIN");
                }}
              />
              Modif bipage négatif (magasin)
            </label>

            {/* Recherche SÉPARÉE NART / GENCODE (12/12/2026, demande client) :
                deux champs empilés — remplis tous les deux, ils se cumulent. */}
            <div className="search-col">
              <div className="search-box">
                <HiSearch />
                <input
                  type="text"
                  placeholder="Rechercher par NART…"
                  value={searchNartInput}
                  onChange={(e) => setSearchNartInput(e.target.value)}
                  title="Recherche UNIQUEMENT sur le NART (référence interne)"
                />
              </div>
              <div className="search-box">
                <HiSearch />
                <input
                  type="text"
                  placeholder="Rechercher par GENCODE…"
                  value={searchGencodInput}
                  onChange={(e) => setSearchGencodInput(e.target.value)}
                  title="Recherche UNIQUEMENT sur les codes-barres : gencode du catalogue, EAN de la fiche et code réellement bipé"
                />
              </div>
            </div>

            <span className="bipages-count">
              {modeEcarts
                ? `${(ecartsData?.groupes || []).reduce(
                    (s, g) => s + g.rows.length,
                    0,
                  )} article(s) en écart${ecartsFetching ? " …" : ""}`
                : `${lignesAffichees.length} ligne${
                    lignesAffichees.length > 1 ? "s" : ""
                  }${isFetching ? " …" : ""}`}
            </span>

            {/* VÉRIFICATION CONTRÔLE de la zone filtrée. La paire (code,
                emplacement) doit être sans ambiguïté : si le même code existe
                à deux emplacements, filtrer aussi l'emplacement. */}
            <button
              className={verifActuelle ? "btn-secondary" : "btn-primary"}
              onClick={basculerVerification}
              disabled={!paireVerif || verifEnCours}
              title={
                !zone
                  ? "Sélectionnez une zone pour la marquer vérifiée (étape Vérification contrôle, sans code-barres)"
                  : !paireVerif
                    ? "Ce code existe à plusieurs emplacements : filtrez aussi l'emplacement pour marquer la bonne zone"
                    : verifActuelle
                      ? `Vérifiée${verifActuelle.parNom ? ` par ${verifActuelle.parNom}` : ""}${
                          verifActuelle.at
                            ? ` le ${new Date(verifActuelle.at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}`
                            : ""
                        } — cliquer pour annuler le marquage`
                      : `Marquer la zone ${zone} vérifiée : elle sortira du filtre « À vérifier »`
              }
            >
              <HiBadgeCheck />{" "}
              {verifEnCours
                ? "…"
                : verifActuelle
                  ? "Zone vérifiée ✓ (annuler)"
                  : "Marquer vérifiée"}
            </button>

            {/* « Recommencer la zone » vit désormais sur l'écran « Danger »
                (super-admin seulement). */}

            <button
              className="btn-primary"
              onClick={exportCsv}
              disabled={lignes.length === 0 || exporting}
            >
              <HiDownload /> {exporting ? "Export…" : "Export CSV"}
            </button>
          </div>

          {/* FILTRES ACTIFS en chips (08/12/2026) : chaque filtre appliqué est
              une chip avec sa croix — on voit d'un coup d'œil POURQUOI la
              liste est courte, et on retire un filtre d'un clic. */}
          {(type ||
            zone ||
            verif ||
            marque ||
            anomalieFiltre ||
            surstock ||
            pointrouge ||
            searchNart ||
            searchGencod) && (
            <div className="filtres-actifs">
              <span className="filtres-actifs-titre">Filtres :</span>
              {type && (
                <ChipFiltre
                  onRetirer={() => {
                    setType("");
                    setZone("");
                  }}
                >
                  {nomEmplacement(type)}
                </ChipFiltre>
              )}
              {zone && (
                <ChipFiltre onRetirer={() => setZone("")}>
                  Zone {zone}
                </ChipFiltre>
              )}
              {verif && (
                <ChipFiltre onRetirer={() => setVerif("")}>
                  {verif === "non" ? "À vérifier" : "Vérifiées ✓"}
                </ChipFiltre>
              )}
              {marque && (
                <ChipFiltre onRetirer={() => setMarque("")}>
                  {MARQUE_LABELS[marque] || marque}
                </ChipFiltre>
              )}
              {anomalieFiltre && (
                <ChipFiltre onRetirer={() => setAnomalieFiltre("")}>
                  {anomalieFiltre === "toutes"
                    ? "Toutes les anomalies"
                    : `Anomalie ${anomalieFiltre}`}
                </ChipFiltre>
              )}
              {surstock && (
                <ChipFiltre onRetirer={() => setSurstock(false)}>
                  Qté bipée &gt; stock
                </ChipFiltre>
              )}
              {pointrouge && (
                <ChipFiltre onRetirer={() => setPointrouge(false)}>
                  Modif bipage négatif (magasin)
                </ChipFiltre>
              )}
              {searchNart && (
                <ChipFiltre
                  onRetirer={() => {
                    setSearchNart("");
                    setSearchNartInput("");
                  }}
                >
                  NART « {searchNart} »
                </ChipFiltre>
              )}
              {searchGencod && (
                <ChipFiltre
                  onRetirer={() => {
                    setSearchGencod("");
                    setSearchGencodInput("");
                  }}
                >
                  Gencode « {searchGencod} »
                </ChipFiltre>
              )}
              <button
                type="button"
                className="filtres-actifs-tout"
                onClick={() => {
                  setType("");
                  setZone("");
                  setVerif("");
                  setMarque("");
                  setAnomalieFiltre("");
                  setSurstock(false);
                  setPointrouge(false);
                  setSearchNart("");
                  setSearchNartInput("");
                  setSearchGencod("");
                  setSearchGencodInput("");
                }}
              >
                Tout effacer
              </button>
            </div>
          )}

          {/* LÉGENDE unique (couleurs partagées avec Danger / Doublons /
              Fiches), repliée par défaut : une ligne, pas un paragraphe. */}
          {!modeEcarts && (
            <details className="legende-inv">
              <summary>Légende des repères et provenances</summary>
              <div className="legende-inv-corps">
                {Object.entries(PROVENANCE_META).map(([k, m]) => (
                  <span
                    key={k}
                    className="legende-inv-item"
                    style={{ color: m.color, borderColor: m.color }}
                  >
                    {m.label}
                  </span>
                ))}
                {/* C et AJ seulement : A / X / D sont déjà listés juste
                    après, avec la définition exacte de la fiche. */}
                {[MARQUE_META.C, MARQUE_META.AJ].map((m) => (
                  <span
                    key={m.court}
                    className="legende-inv-item"
                    style={{ color: m.color, borderColor: m.color }}
                    title={m.aide}
                  >
                    {m.label}
                  </span>
                ))}
                {Object.entries(ANOMALIE_META).map(([k, m]) => (
                  <span
                    key={k}
                    className="legende-inv-item"
                    style={{ color: m.color, borderColor: m.color }}
                    title="Anomalie de la fiche de contrôle (colonne ATT)"
                  >
                    {m.label}
                  </span>
                ))}
              </div>
            </details>
          )}

          {/* L'intégration d'un comptage fait hors collecteur (Excel ou
              proforma) a déménagé dans « Progression inventaire » : on y
              choisit la zone AVANT d'importer, au lieu de la deviner dans le
              nom du fichier ou l'observation. Cet écran reste celui de la
              consultation et de la correction des lignes. */}

          {/* Imports intégrés sur la zone filtrée (demande client du
              08/12/2026) : les n° de proformas et fichiers Excel qui
              composent son comptage, visibles sans ouvrir la fenêtre
              d'import. */}
          {!modeEcarts && zone && importsZoneFiltree.length > 0 && (
            <div className="bipages-imports-zone">
              <HiDocumentText aria-hidden="true" />
              <span>
                Intégré sur <b>{zone}</b>
                {type ? ` (${nomEmplacement(type)})` : ""} :
              </span>
              {importsZoneFiltree.map((i) => (
                <span
                  key={i.cle}
                  className={`bipages-import-badge${i.deduction ? " deduction" : ""}`}
                  title={`${i.nb} ligne${i.nb > 1 ? "s" : ""}${
                    i.deduction ? " — importé en déduction" : ""
                  }`}
                >
                  {i.source === "proforma" ? "Proforma" : "Excel"}{" "}
                  {i.sourceRef}
                  {i.deduction ? " −" : ""}
                </span>
              ))}
            </div>
          )}

          {msg ? <div className="bipages-msg">{msg}</div> : null}

          {/* Le serveur plafonne à 5 000 lignes par réponse : au-delà, la fin
              de l'inventaire était masquée EN SILENCE. On le dit, avec la
              parade (filtrer resserre la fenêtre sous le plafond). */}
          {data?.tronque && !modeEcarts && (
            <div className="bipages-msg warn">
              <HiInformationCircle /> Affichage limité aux 5 000 premières
              lignes — l'inventaire en compte davantage. Filtrez par
              emplacement ou par zone pour voir le reste ; l'export CSV, lui,
              est complet.
            </div>
          )}

          {/* ── Ajout manuel d'une ligne ──────────────────────────────────
              Le bouton n'apparaît QUE si l'écran est filtré sur un
              emplacement ET une zone : la ligne créée appartiendra à ce
              couple, que l'utilisateur ne saisit donc jamais. Quand le filtre
              n'est pas assez précis, on explique ce qu'il manque plutôt que
              d'afficher un bouton inerte. */}
          {!modeEcarts && (
          <div className="ajout-bar">
            {peutAjouter ? (
              !ajoutOuvert && (
                <>
                  <button
                    className="btn-secondary"
                    onClick={() => {
                      setAjoutMulti(false);
                      setAjoutOuvert(true);
                    }}
                  >
                    <HiPlus /> Ajouter une ligne dans {zone} ({type})
                  </button>
                  <button
                    className="btn-secondary"
                    title="Saisir plusieurs articles d'un bloc : une ligne par article, « NART / quantité »"
                    onClick={() => {
                      setAjoutMulti(true);
                      setAjoutOuvert(true);
                    }}
                  >
                    <HiPlus /> Plusieurs articles…
                  </button>
                </>
              )
            ) : (
              <span className="ajout-hint">
                <HiInformationCircle /> Pour ajouter une ligne à la main,
                filtrez d'abord sur un <b>emplacement</b> et une <b>zone</b> :
                la ligne leur sera rattachée.
              </span>
            )}
          </div>
          )}

          {!modeEcarts && peutAjouter && ajoutOuvert && (
            <div className="ajout-form">
              <div className="ajout-form-head">
                <span className="ajout-cible">
                  {ajoutMulti ? "Plusieurs articles" : "Nouvelle ligne"} —{" "}
                  <b>{zone}</b> · {type}
                </span>
                <button
                  className="ajout-close"
                  onClick={fermerAjout}
                  title="Annuler"
                  aria-label="Annuler l'ajout"
                >
                  <HiX />
                </button>
              </div>
              {ajoutMulti ? (
                /* ── Mode MULTI : un article par ligne, « NART / qté ». ── */
                <div className="ajout-multi">
                  <textarea
                    className="ajout-multi-texte"
                    value={ajoutMultiTexte}
                    onChange={(e) => setAjoutMultiTexte(e.target.value)}
                    placeholder={"Un article par ligne :\n123456 / 4\n781172 / 2,5\n654321 / 1"}
                    rows={8}
                    autoFocus
                  />
                  <div className="ajout-multi-pied">
                    <span
                      className={
                        multiParse.erreurs.length ? "ajout-multi-ko" : ""
                      }
                    >
                      {multiParse.valides.length} ligne
                      {multiParse.valides.length > 1 ? "s" : ""} reconnue
                      {multiParse.valides.length > 1 ? "s" : ""}
                      {multiParse.erreurs.length > 0 &&
                        ` · ${multiParse.erreurs.length} illisible${
                          multiParse.erreurs.length > 1 ? "s" : ""
                        } (${multiParse.erreurs
                          .slice(0, 5)
                          .map((e) => `l.${e.ligne}`)
                          .join(", ")}${multiParse.erreurs.length > 5 ? "…" : ""})`}
                    </span>
                    <label className="ajout-obs">
                      <span>Observation (commune)</span>
                      <input
                        type="text"
                        value={ajoutObs}
                        onChange={(e) => setAjoutObs(e.target.value)}
                        placeholder="Facultatif"
                      />
                    </label>
                    <button
                      className="btn-primary"
                      onClick={validerAjoutMulti}
                      disabled={
                        ajoutMultiEnCours ||
                        !multiParse.valides.length ||
                        multiParse.erreurs.length > 0
                      }
                      title={
                        multiParse.erreurs.length
                          ? "Corrigez d'abord les lignes illisibles : rien n'est ajouté « presque »."
                          : undefined
                      }
                    >
                      {ajoutMultiEnCours
                        ? "Ajout…"
                        : `Ajouter ${multiParse.valides.length} ligne${
                            multiParse.valides.length > 1 ? "s" : ""
                          }`}
                    </button>
                  </div>
                  {/* Rappel du format : séparateur « / », « ; » ou espace ;
                      la virgule reste la décimale (articles au mètre). */}
                  <div className="ajout-multi-aide">
                    Format : <code>NART / quantité</code> (ou « ; », ou un
                    espace) — décimales avec virgule ou point, négatif permis
                    (déduction), 0 refusé. Les NART inconnus sont ajoutés
                    « Article non trouvé », comme l'ajout unitaire.
                  </div>
                </div>
              ) : (
              <div className="ajout-champs">
                <label>
                  <span>NART</span>
                  <input
                    type="text"
                    value={ajoutNart}
                    onChange={(e) => setAjoutNart(e.target.value)}
                    placeholder="Code article"
                    autoFocus
                  />
                </label>
                <label>
                  <span>Quantité</span>
                  <input
                    type="number"
                    value={ajoutQte}
                    onChange={(e) => setAjoutQte(e.target.value)}
                    placeholder="0"
                  />
                </label>
                <label className="ajout-obs">
                  <span>Observation</span>
                  <input
                    type="text"
                    value={ajoutObs}
                    onChange={(e) => setAjoutObs(e.target.value)}
                    placeholder="Facultatif"
                  />
                </label>
                <button
                  className="btn-primary"
                  onClick={validerAjout}
                  disabled={ajoutEnCours}
                >
                  {ajoutEnCours ? "Ajout…" : "Ajouter"}
                </button>
              </div>
              )}
              {/* La désignation n'est pas demandée : elle est résolue par le
                  serveur depuis le NART, comme lors d'une correction. Un NART
                  inconnu donne « Article non trouvé » — la ligne est créée
                  quand même, pour ne pas perdre un comptage. */}
              {ajoutErreur ? (
                <div className="ajout-erreur">{ajoutErreur}</div>
              ) : null}
            </div>
          )}

          {modeEcarts ? (
            /* ── Mode « Calcul des écarts » : la feuille à l'écran ──────────
               Mêmes groupes, mêmes totaux et mêmes filtres que le PDF/Excel.
               Sous chaque article : ses gisements bipés avec la quantité de
               chacun — modifiable (corrigée sur la ligne la plus récente du
               gisement), pour ajuster la feuille AVANT de l'imprimer. */
            <div className="admin-bipages-table-container">
              {ecartsFetching && !ecartsData ? (
                <div className="admin-loading inv-chargement">Calcul des écarts…</div>
              ) : ecartsError && !ecartsData ? (
                <div className="ecarts-vide">
                  {ecartsError?.data?.message ||
                    "Impossible de calculer les écarts."}
                </div>
              ) : (
                (() => {
                  const groupes = ecartsData?.groupes || [];
                  const avecLive = !!ecartsData?.stockFige?.actif;
                  const nbCols = avecLive ? 12 : 11;
                  // La feuille affichée correspond-elle aux filtres COURANTS ?
                  // RTK Query garde l'ancien résultat (`data`) pendant le
                  // recalcul : on la laisse lisible mais GRISÉE sous un
                  // bandeau, sinon on croit les filtres sans effet.
                  const perimee = ecartsFetching && !ecartsCurrent;
                  return (
                    <>
                      {perimee && (
                        <div className="ecarts-bandeau-recalcul" role="status">
                          <HiRefresh className="ecarts-spin" /> Recalcul avec
                          les nouveaux filtres… la feuille ci-dessous est
                          l'ANCIEN résultat.
                        </div>
                      )}
                      {ecartsError && (
                        <div className="ecarts-vide">
                          {ecartsError?.data?.message ||
                            "Impossible de recalculer les écarts — la feuille affichée est l'ancien résultat."}
                        </div>
                      )}
                      <div
                        className={`ecarts-feuille${perimee ? " ecarts-perime" : ""}`}
                      >
                        {/* LOADER superposé pendant TOUT recalcul (filtres
                            modifiés, bouton Recalculer, retour sur une
                            combinaison déjà visitée) : il bloque aussi les
                            clics — pas de correction sur une feuille en cours
                            de rafraîchissement. */}
                        {ecartsFetching && (
                          <div
                            className="ecarts-loader"
                            role="status"
                            aria-live="polite"
                          >
                            <div className="ecarts-loader-contenu">
                              <HiRefresh className="ecarts-spin" />
                              <span>Recalcul des écarts…</span>
                            </div>
                          </div>
                        )}
                    <table className="admin-table ecarts-table">
                      <thead>
                        <tr>
                          <th>NART</th>
                          <th title="D = compté en plusieurs lignes (plusieurs zones, ou plusieurs fois dans le même rayon) · XX = quantité excédentaire (qté > stock) · C = corrigée (reste affichée même sous le seuil) · AJ = comprend un bipage d'ajout (zone complétée)">
                            ATT
                          </th>
                          <th>Désignation</th>
                          <th>Référence</th>
                          <th>Gencode</th>
                          <th>Fourn.</th>
                          <th>Fournisseur</th>
                          <th
                            className="num-cell"
                            title={
                              avecLive
                                ? "Photo du stock au gel — la RÉFÉRENCE du calcul d'écart"
                                : "Stock théorique (ERP)"
                            }
                          >
                            {avecLive ? "Stock figé" : "Stock"}
                          </th>
                          {avecLive && (
                            <th
                              className="num-cell"
                              title="Stock réel actuel (continue de bouger avec les ventes) — indicatif, pas la référence du calcul"
                            >
                              Stock live
                            </th>
                          )}
                          <th className="num-cell">Qté bipée</th>
                          <th className="num-cell">Diff</th>
                          <th className="num-cell">Diff (XPF)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {groupes.length === 0 ? (
                          <tr>
                            <td colSpan={nbCols} className="no-data">
                              {groupBy === "narts" && !nartsListe
                                ? "Saisissez les NART à contrôler dans la barre « Feuille d'écarts » ci-dessus."
                                : "Aucun article au-dessus du seuil avec ces filtres."}
                            </td>
                          </tr>
                        ) : (
                          <>
                            {groupes.map((g) => (
                              <React.Fragment key={g.key}>
                                <tr className="ecart-groupe">
                                  <td colSpan={nbCols}>
                                    {ecartsData.groupLabel} {g.key}
                                    {g.nom ? ` — ${g.nom}` : ""} ({g.rows.length})
                                  </td>
                                </tr>
                                {g.rows.map((r, idx) => (
                                  <React.Fragment key={r.cle || r.nart}>
                                    <tr
                                      className={`ecart-row ${
                                        idx % 2 ? "pair" : ""
                                      } ${r.nonTrouve ? "row-unknown" : ""} ${
                                        r.corrige ? "row-modifiee" : ""
                                      }`.trim()}
                                    >
                                      <td className="mono ecart-nart">
                                        {r.nart}
                                      </td>
                                      <td className="ecart-att">
                                        {r.att
                                          ? r.att.split(" ").map((flag) => (
                                              <span
                                                key={flag}
                                                className={
                                                  flag === "C"
                                                    ? "att-chip att-chip-corrige"
                                                    : flag === "AJ"
                                                      ? "att-chip att-chip-ajout"
                                                      : "att-chip"
                                                }
                                                title={
                                                  flag === "D"
                                                    ? "Compté en plusieurs lignes (plusieurs zones, ou plusieurs fois dans le même rayon)"
                                                    : flag === "C"
                                                      ? `Corrigée${
                                                          r.corrigeParNom
                                                            ? ` par ${r.corrigeParNom}`
                                                            : ""
                                                        } — reste affichée même sous le seuil, jusqu'à « Purger les corrections »`
                                                      : flag === "AJ"
                                                        ? "Comprend un bipage d'AJOUT (zone complétée après un premier dépôt)"
                                                        : "Quantité excédentaire (qté > stock)"
                                                }
                                              >
                                                {flag}
                                              </span>
                                            ))
                                          : ""}
                                      </td>
                                      <td className="desig-cell" title={r.design}>
                                        {r.design}
                                      </td>
                                      <td>{r.refer}</td>
                                      <td className="mono">{r.gencod}</td>
                                      <td>{r.fourn}</td>
                                      <td className="ecart-fournnom" title={r.fournNom}>
                                        {r.fournNom}
                                      </td>
                                      <td className="num-cell">
                                        {fmtQteE(r.stock)}
                                      </td>
                                      {avecLive && (
                                        <td className="num-cell ecart-live">
                                          {fmtQteE(r.stockLive)}
                                        </td>
                                      )}
                                      <td className="num-cell col-qte">
                                        {fmtQteE(r.qte)}
                                      </td>
                                      <td
                                        className={`num-cell ${signeEcart(r.diff)}`}
                                      >
                                        {fmtQteE(r.diff)}
                                      </td>
                                      <td
                                        className={`num-cell ${signeEcart(r.diffval)}`}
                                      >
                                        {fmtXpfE(r.diffval)}
                                      </td>
                                    </tr>
                                    {(r.zonesBipees || []).map((z, zi) => (
                                      <tr
                                        key={
                                          z.ligneId ||
                                          `${r.cle}|${z.code}|${z.type}|${zi}`
                                        }
                                        className={`ecart-zone ${
                                          z.corrige ? "row-modifiee" : ""
                                        }`.trim()}
                                      >
                                        <td />
                                        <td />
                                        <td
                                          className="ecart-zone-lib"
                                          colSpan={avecLive ? 7 : 6}
                                        >
                                          ↳ Gisement <b>{z.code}</b>
                                          {z.libelle ? (
                                            <span
                                              className="ecart-zone-rayon"
                                              title="Libellé du rayon (dictionnaire des rayons)"
                                            >
                                              {" "}
                                              — {z.libelle}
                                            </span>
                                          ) : null}
                                          {z.type ? ` · ${z.type}` : ""}
                                          {z.ligne ? (
                                            <span
                                              className="ecart-zone-ligne"
                                              title="Position de l'article sur la fiche de contrôle bipage de cette zone"
                                            >
                                              {" "}
                                              · ligne {z.ligne}
                                              {z.lignesFiche
                                                ? `/${z.lignesFiche}`
                                                : ""}
                                            </span>
                                          ) : null}
                                          {z.ajout && (
                                            <span
                                              className="ecart-zone-ajout"
                                              title="Ce gisement comprend un bipage d'AJOUT (zone complétée après un premier dépôt)"
                                            >
                                              {" "}
                                              ajout
                                            </span>
                                          )}
                                          {z.corrige && (
                                            <span
                                              className="ecart-zone-corrigee"
                                              title="Quantité corrigée dans ce gisement"
                                            >
                                              {" "}
                                              corrigée
                                            </span>
                                          )}
                                        </td>
                                        <td className="num-cell">
                                          <input
                                            key={`${z.ligneId || `${r.cle}|${z.code}|${z.type}|${zi}`}|${z.qte}`}
                                            className="cell-input num ecart-zone-qte"
                                            type="number"
                                            step="any"
                                            defaultValue={z.qte}
                                            onBlur={(e) =>
                                              corrigerQteZone(
                                                r,
                                                z,
                                                e.target.value,
                                              )
                                            }
                                            onKeyDown={onCellKeyDown}
                                            title="Quantité de CETTE ligne de bipage — modifiable : la correction remplace la quantité de cette ligne, les autres lignes du rayon ne bougent pas"
                                          />
                                        </td>
                                        <td colSpan={2} />
                                      </tr>
                                    ))}
                                  </React.Fragment>
                                ))}
                                <tr className="ecart-soustotal">
                                  <td colSpan={nbCols - 1}>
                                    Sous-total {ecartsData.groupLabel} {g.key}
                                  </td>
                                  <td
                                    className={`num-cell ${signeEcart(g.subtotal)}`}
                                  >
                                    {fmtXpfE(g.subtotal)}
                                  </td>
                                </tr>
                              </React.Fragment>
                            ))}
                            <tr className="ecart-total">
                              <td colSpan={nbCols - 1}>TOTAL GÉNÉRAL</td>
                              <td
                                className={`num-cell ${signeEcart(ecartsData.grandTotal)}`}
                              >
                                {fmtXpfE(ecartsData.grandTotal)}
                              </td>
                            </tr>
                          </>
                        )}
                      </tbody>
                    </table>
                      </div>
                    </>
                  );
                })()
              )}
            </div>
          ) : (
          <div className="admin-bipages-table-container">
            <table className="admin-table">
              <thead>
                <tr>
                  {/* Colonne de repères : corrigée / ajoutée à la main. */}
                  <th className="marq-col" aria-label="Repères" />
                  <th>Zone</th>
                  <th>Emplacement</th>
                  <th
                    className="nl-col"
                    title="Numéro de ligne sur la fiche de contrôle : la colonne NL du PDF. Il recommence à 1 à chaque zone."
                  >
                    NL
                  </th>
                  <th title="Ce que le collecteur a réellement bipé : le code-barres s'il a douché une étiquette, le NART s'il l'a saisi. Aucune résolution.">
                    Code bipé
                  </th>
                  <th title="Code-barres de l'article dans le catalogue, obtenu en résolvant le code bipé (NART ou renvoi GENDOUBL), et re-résolu quand le NART change.">
                    Gencode
                  </th>
                  <th>Qté scan</th>
                  <th>NART</th>
                  <th>Désignation</th>
                  <th>Agent</th>
                  <th>Observation</th>
                  <th>Stock</th>
                </tr>
              </thead>
              <tbody>
                {lignesAffichees.length === 0 ? (
                  <tr>
                    <td colSpan={12} className="no-data">
                      Aucune ligne. Les bipages apparaissent ici dès qu'un
                      .DAT est traité.
                    </td>
                  </tr>
                ) : (
                  lignesAffichees.map((l) => (
                    <LigneTableau
                      key={l._id}
                      l={l}
                      nlTotal={
                        totauxParZone.get(
                          `${l.zoneCode}||${l.zoneType || ""}`,
                        ) || 0
                      }
                      resolution={enResolution.has(l._id)}
                      anomalies={anomaliesParId.get(l._id) || ""}
                      onChange={updateLocal}
                      onSave={saveLine}
                      onKeyDown={onCellKeyDown}
                    />
                  ))
                )}
              </tbody>
            </table>
          </div>
          )}

          {/* ── L'INTÉGRATION STOCK XL (génération des .dat par dépôt) a été
              DÉPLACÉE vers l'écran Danger le 16/12/2026 (demande client) :
              c'est le geste de fin d'inventaire, il a sa place avec les autres
              actions sensibles, réservées au super-admin. Cet écran reste
              celui de la consultation, de la correction des lignes et de la
              feuille d'écarts. */}
        </>
      )}

      {/* Retour en haut de page : n'apparaît qu'après un vrai défilement
          (400 px) du conteneur du layout. Fixe en bas à droite, au-dessus du
          contenu mais sous les modales (leur z-index est à 1000). */}
      <button
        type="button"
        className={`bip-retour-haut${montrerRetourHaut ? " visible" : ""}`}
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

export default AdminBipagesScreen;
