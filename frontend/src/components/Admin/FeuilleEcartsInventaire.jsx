// ─────────────────────────────────────────────────────────────────────────────
// FEUILLE D'ÉCARTS DE L'INVENTAIRE — bloc complet, DÉPLACÉ de l'écran
// « Détail des bipages » vers la ZONE DE DANGER (16/12/2026, demande client :
// « sortir le mode contrôle des écarts du Détail des bipages et le mettre
// dans la zone de danger en premier »).
//
// Le bloc reprend TEL QUEL ce que portait le Détail des bipages :
//   - la barre « Feuille d'écarts » : réglages du document repliables
//     (regroupement, liste de NART, sous-filtre du regroupement, tri, sens,
//     seuil, périmètre, filtres par fiche article, NART exclus) ;
//   - les exports : PDF, PDF synthèse fournisseurs, Excel, Excel brut ;
//   - le stock figé (figer / défiger / reprendre la photo) ;
//   - le mode « Calcul des écarts » : la feuille À L'ÉCRAN, avec correction
//     des quantités ligne par ligne (setEcartQteZone) et purge de l'affichage
//     des corrections.
//
// Les filtres que l'écran Détail des bipages partageait avec la feuille
// (emplacement, zone, recherche NART / GENCODE, provenance) vivent désormais
// ICI, dans une rangée propre au bloc — mêmes paramètres envoyés au serveur.
// Les options de zones viennent du SNAPSHOT de la session active
// (getActiveSession), pas de getBipages : inutile de charger 5 000 lignes
// pour remplir deux menus déroulants.
//
// ⚠️ Les routes serveur ne changent pas (module bipage) : elles servent aussi
// l'écran Écarts zones. Le déplacement est purement UI — l'accès à CE bloc
// suit l'écran qui l'héberge (Danger = super-admin).
// ─────────────────────────────────────────────────────────────────────────────
import React, { useState, useEffect, useMemo } from "react";
import {
  HiDocumentReport,
  HiTable,
  HiRefresh,
  HiTrash,
  HiInformationCircle,
  HiAdjustments,
  HiChevronDown,
  HiChevronUp,
  HiSearch,
} from "react-icons/hi";
import { useGetActiveSessionQuery } from "../../slices/inventaireZoneApiSlice";
import {
  useGetEcartsBipageQuery,
  useSetEcartQteZoneMutation,
  useGetEcartsExclusionsQuery,
  useSetEcartsExclusionsMutation,
  usePurgerCorrectionsEcartsMutation,
  useGetArtplusGroupesQuery,
  useGetFiltresArticlesEcartsQuery,
  useSetStockFigeMutation,
} from "../../slices/bipageApiSlice";
import AideBulle from "../ui/AideBulle/AideBulle";
import { BASE_URL } from "../../constants";
import "../../screens/admin/InventaireZonesCommun.css";
// Styles ecarts-* : ils restent dans la feuille de style du Détail des
// bipages (sa barre Intégration les réutilise) ; le composant les importe.
import "../../screens/admin/AdminBipagesScreen.css";
import "./FeuilleEcartsInventaire.css";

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
const signeEcart = (n) =>
  n > 0 ? "ecart-pos" : n < 0 ? "ecart-neg" : "ecart-zero";

// Libellés pluriels du SOUS-FILTRE de regroupement (bouton + résumé).
const LIBELLES_SOUSFILTRE = {
  famille: "familles",
  fournisseur: "fournisseurs",
  ap_groupe: "groupes",
  ap_famille: "familles (artplus)",
  ap_sousfamille: "sous-familles",
};

const FeuilleEcartsInventaire = ({ entrepriseId }) => {
  // Session ACTIVE : zones du snapshot (options des filtres), stock figé et
  // nom — la requête est déjà en cache sur l'écran Danger (RTK la dédupe).
  const { data: activeData } = useGetActiveSessionQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const active = activeData?.active || null;
  const stockFige = active?.stockFige;

  // ── Filtres du document (ex-barre d'outils du Détail des bipages) ──────
  const [type, setType] = useState("");
  const [zone, setZone] = useState("");
  const [marque, setMarque] = useState("");
  const [searchNartInput, setSearchNartInput] = useState("");
  const [searchGencodInput, setSearchGencodInput] = useState("");
  const [searchNart, setSearchNart] = useState("");
  const [searchGencod, setSearchGencod] = useState("");

  // ── Réglages du document (identiques au Détail des bipages) ────────────
  const [groupBy, setGroupBy] = useState("famille");
  const [nartsInput, setNartsInput] = useState("");
  const [nartsListe, setNartsListe] = useState("");
  const [seuilInput, setSeuilInput] = useState("");
  const [seuil, setSeuil] = useState("");
  const [perimetre, setPerimetre] = useState("comptes"); // comptes | stock | nonbipes
  const [groupeFiltre, setGroupeFiltre] = useState("");
  const [gisementFiltre, setGisementFiltre] = useState("");
  const [ordre, setOrdre] = useState("design"); // design | nart
  const [anomalie, setAnomalie] = useState(""); // "" | excedent | manquant
  const [valeursDispo, setValeursDispo] = useState(null);
  const [valeursSel, setValeursSel] = useState(null);
  const [valeursLoading, setValeursLoading] = useState(false);
  const [valeursRecherche, setValeursRecherche] = useState("");
  const [exclusInput, setExclusInput] = useState("");
  const [exclusActif, setExclusActif] = useState(false);
  // Mode « Calcul des écarts » : la feuille s'affiche à l'écran, relisible et
  // corrigible avant impression. Fermé par défaut : le calcul complet côté
  // serveur ne se paie qu'à la demande.
  const [modeEcarts, setModeEcarts] = useState(false);
  const [reglagesOuverts, setReglagesOuverts] = useState(false);
  const [ecartsLoading, setEcartsLoading] = useState("");
  const [aidePerimetre, setAidePerimetre] = useState(false);
  const [msg, setMsg] = useState("");

  // Le sous-filtre est lié AU regroupement : en changer (ou changer de
  // société) remet la liste à zéro — ses valeurs n'auraient plus de sens.
  useEffect(() => {
    setValeursDispo(null);
    setValeursSel(null);
    setValeursRecherche("");
  }, [groupBy, entrepriseId]);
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
  const valeursParam = useMemo(() => {
    if (!valeursDispo || !valeursSel) return "";
    if (
      valeursSel.size === 0 ||
      valeursSel.size >= (valeursDispo.valeurs || []).length
    )
      return "";
    return [...valeursSel].join(",");
  }, [valeursDispo, valeursSel]);

  // debounce des recherches NART / GENCODE (mêmes délais que l'écran
  // d'origine), de la liste de NART et du seuil.
  useEffect(() => {
    const t = setTimeout(() => setSearchNart(searchNartInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchNartInput]);
  useEffect(() => {
    const t = setTimeout(() => setSearchGencod(searchGencodInput.trim()), 300);
    return () => clearTimeout(t);
  }, [searchGencodInput]);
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

  // ── Options de zones / emplacements depuis le snapshot de la session ───
  const zonesSnapshot = useMemo(() => active?.zones || [], [active]);
  const typesOptions = useMemo(
    () =>
      [...new Set(zonesSnapshot.map((z) => z.type || ""))]
        .filter(Boolean)
        .sort((a, b) => a.localeCompare(b)),
    [zonesSnapshot],
  );
  const zoneOptions = useMemo(
    () =>
      [
        ...new Set(
          (type
            ? zonesSnapshot.filter((z) => (z.type || "") === type)
            : zonesSnapshot
          ).map((z) => z.code),
        ),
      ].sort((a, b) => String(a).localeCompare(String(b), "fr", { numeric: true })),
    [zonesSnapshot, type],
  );

  // ── Données serveur ─────────────────────────────────────────────────────
  // Feuille d'écarts en JSON (mode « Calcul des écarts ») : mêmes réglages et
  // mêmes filtres que le document imprimé — ce qu'on voit est ce qu'on
  // imprime. ⚠️ `data` (RTK Query) garde le DERNIER résultat quand les
  // arguments changent : `currentData` dit si le tableau affiché correspond
  // aux filtres courants (sans ça, changer le seuil laissait l'ancienne
  // feuille à l'écran sans aucun signe pendant le recalcul).
  const {
    data: ecartsData,
    currentData: ecartsCurrent,
    isFetching: ecartsFetching,
    error: ecartsError,
    refetch: refetchEcarts,
  } = useGetEcartsBipageQuery(
    {
      entrepriseId,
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
      valeurs: valeursParam,
    },
    {
      skip:
        !entrepriseId || !modeEcarts || (groupBy === "narts" && !nartsListe),
      // Revenir sur une combinaison déjà visitée servait le cache sans
      // recalcul : les dépôts et corrections survenus entre-temps restaient
      // invisibles. On recalcule à chaque changement d'arguments.
      refetchOnMountOrArgChange: true,
    },
  );
  const [setEcartQteZone] = useSetEcartQteZoneMutation();
  const [purgerCorrections, { isLoading: purgeEnCours }] =
    usePurgerCorrectionsEcartsMutation();
  const [setStockFige, { isLoading: figeEnCours }] = useSetStockFigeMutation();

  // EXCLUSIONS mémorisées : hydratation depuis l'inventaire, enregistrement à
  // la sortie du champ / au clic sur la case.
  const { data: exclusionsData } = useGetEcartsExclusionsQuery(
    { entrepriseId },
    { skip: !entrepriseId },
  );
  const [setEcartsExclusions] = useSetEcartsExclusionsMutation();
  useEffect(() => {
    setExclusInput((exclusionsData?.narts || []).join(", "));
    setExclusActif(!!exclusionsData?.actif);
  }, [exclusionsData]);
  const enregistrerExclusions = async (actif, narts) => {
    if (!entrepriseId) return;
    try {
      await setEcartsExclusions({ entrepriseId, narts, actif }).unwrap();
    } catch (e) {
      alert(e?.data?.message || "Enregistrement des exclusions impossible");
    }
  };

  // Attributs artplus de la société : conditionne les options « Regrouper
  // par ». Valeurs des filtres « par fiche article » : chargées dès que le
  // panneau Réglages est ouvert ou que la feuille est affichée.
  const { data: artplusDispo } = useGetArtplusGroupesQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const { data: filtresArticles } = useGetFiltresArticlesEcartsQuery(
    entrepriseId,
    { skip: !entrepriseId || !(modeEcarts || reglagesOuverts) },
  );
  useEffect(() => {
    // Changement de société : un regroupement artplus qui n'existe plus
    // retombe sur la famille NART plutôt que de produire une erreur 400.
    if (!groupBy.startsWith("ap_") || !artplusDispo) return;
    const ok = {
      ap_groupe: artplusDispo.groupe,
      ap_famille: artplusDispo.famille,
      ap_sousfamille: artplusDispo.sousFamille,
    }[groupBy];
    if (!ok) setGroupBy("famille");
  }, [artplusDispo, groupBy]);

  // ── Stock figé (photo de la base article pour les écarts) ──────────────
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
      const res = await setStockFige({ entrepriseId, mode }).unwrap();
      setMsg(res?.message || "État du stock figé mis à jour.");
    } catch (e) {
      alert(e?.data?.message || "Échec du changement d'état du stock figé");
    }
  };

  // ── Exports (PDF / Excel) — mêmes paramètres que l'écran d'origine ──────
  const construireParamsEcarts = () => {
    const params = new URLSearchParams();
    params.set("groupBy", groupBy);
    params.set("perimetre", perimetre);
    params.set("ordre", ordre);
    if (anomalie) params.set("anomalie", anomalie);
    if (groupBy === "narts") params.set("narts", nartsListe);
    // L'export suit la SAISIE du champ seuil : le débounce (500 ms) peut ne
    // pas encore avoir appliqué la dernière frappe au moment du clic.
    const seuilExport = seuilInput.trim();
    if (seuilExport) params.set("seuil", seuilExport);
    if (zone) params.set("zone", zone);
    if (type) params.set("type", type);
    if (searchNartInput.trim()) params.set("nart", searchNartInput.trim());
    if (searchGencodInput.trim())
      params.set("gencod", searchGencodInput.trim());
    if (marque) params.set("marque", marque);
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

  const exporterEcarts = async (format) => {
    if (!entrepriseId) return;
    if (groupBy === "narts" && !nartsListe) {
      setMsg("Liste de NART : saisissez au moins un NART avant de générer.");
      return;
    }
    if (valeursDispo && valeursSel && valeursSel.size === 0) {
      setMsg("Sous-filtre : cochez au moins une valeur à exporter.");
      return;
    }
    setEcartsLoading(format);
    try {
      const params = construireParamsEcarts();
      params.set("format", format);
      if (valeursParam) params.set("valeurs", valeursParam);
      const url = `${BASE_URL}/api/bipages/${entrepriseId}/ecarts?${params.toString()}`;
      const res = await fetch(url, { credentials: "include" });
      await telechargerReponse(
        res,
        format === "xlsx-brut"
          ? "ecarts_brut.xlsx"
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

  // PDF « ÉCARTS PAR FOURNISSEUR » (synthèse) : une ligne de TOTAUX par
  // fournisseur, réglages FIGÉS (articles comptés, sans seuil) — les réglages
  // et filtres du bloc sont volontairement ignorés.
  const exporterSyntheseFournisseurs = async () => {
    if (!entrepriseId) return;
    setEcartsLoading("pdf-synthese");
    try {
      const res = await fetch(
        `${BASE_URL}/api/bipages/${entrepriseId}/ecarts?groupBy=fournisseur&format=pdf-synthese&perimetre=comptes`,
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
  // sous-filtre — mêmes réglages que la feuille.
  const chargerValeurs = async () => {
    if (!entrepriseId || groupBy === "narts") return;
    setValeursLoading(true);
    try {
      const params = construireParamsEcarts();
      params.set("format", "valeurs");
      const res = await fetch(
        `${BASE_URL}/api/bipages/${entrepriseId}/ecarts?${params.toString()}`,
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

  // Correction d'une quantité PAR LIGNE BIPÉE depuis la feuille : chaque
  // sous-ligne EST une LigneBipage — `ligneId` cible la ligne précise, la
  // valeur saisie remplace SA quantité, avec la traçabilité d'une correction.
  const corrigerQteZone = async (row, z, valeur) => {
    const qte = Number(String(valeur ?? "").replace(",", "."));
    if (!Number.isFinite(qte) || qte === Number(z.qte)) return;
    try {
      await setEcartQteZone({
        entrepriseId,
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
  // correction (repère crayon du Détail des bipages, valeurs d'origine) est
  // conservée.
  const purgerAffichageCorrections = async () => {
    if (
      !window.confirm(
        "Purger l'affichage des corrections ?\n\nLes lignes corrigées ne seront plus forcées sur la feuille : celles repassées sous le seuil disparaîtront. La trace des corrections (Détail des bipages, valeurs d'origine) est conservée.",
      )
    )
      return;
    try {
      const r = await purgerCorrections({
        entrepriseId,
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

  const onCellKeyDown = (e) => {
    if (e.key === "Enter") e.target.blur();
  };

  // Résumé des réglages, affiché quand le panneau est replié.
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
    groupBy === "narts"
      ? null
      : perimetre === "stock"
        ? "stock complet"
        : perimetre === "nonbipes"
          ? "non bipés"
          : "articles comptés",
    groupeFiltre ? `groupe ${groupeFiltre}` : null,
    gisementFiltre ? `gisement ${gisementFiltre}` : null,
    exclusActif && exclusInput.trim()
      ? `${exclusInput.split(/[\s,;]+/).filter((s) => s.trim()).length} NART exclu(s)`
      : null,
    valeursParam
      ? `${valeursSel.size}/${(valeursDispo?.valeurs || []).length} ${
          LIBELLES_SOUSFILTRE[groupBy] || "valeurs"
        } coché(s)`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (!entrepriseId) return null;
  if (!active) {
    return (
      <p className="fe-vide">
        Aucun inventaire actif : la feuille d'écarts n'a rien à calculer.
      </p>
    );
  }

  return (
    <div className="inv-screen feuille-ecarts">
      <div className="ecarts-bar">
        <span className="ecarts-titre">
          <HiDocumentReport /> Feuille d'écarts
        </span>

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
                onChange={(e) => setGroupBy(e.target.value)}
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

            {/* Liste de NART : la feuille ne porte QUE les NART saisis ici —
                la liste remplace le périmètre. */}
            {groupBy === "narts" && (
              <label className="ecarts-narts">
                Liste de NART
                {nartsListe ? ` (${nartsListe.split(",").length})` : ""}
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

            {/* SOUS-FILTRE DU REGROUPEMENT : cocher LES valeurs à exporter
                (5 fournisseurs sur 40…). S'applique à l'écran ET aux exports. */}
            {groupBy !== "narts" && (
              <div className="ecarts-sousfiltre">
                <div className="ecarts-sousfiltre-tete">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={chargerValeurs}
                    disabled={valeursLoading || !entrepriseId}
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
                              <em>{v.nbArticles} art.</em>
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
                      <p className="ecarts-aide-regle">
                        <b>Pendant l'inventaire</b>, gardez « Articles
                        comptés » : les rayons pas encore faits rempliraient le
                        document d'écarts négatifs qui ne veulent rien dire.{" "}
                        <b>Une fois tous les rayons comptés</b>, passez à
                        « Stock complet » : ce qui ressort à 0 a été oublié, ou
                        a réellement disparu.
                      </p>
                    </div>
                  )}
                </span>
              </span>
              <select
                className="filter-select"
                value={perimetre}
                onChange={(e) => setPerimetre(e.target.value)}
                disabled={groupBy === "narts"}
                title={
                  groupBy === "narts"
                    ? "Sans effet en « Liste de NART » : la liste saisie est le périmètre de la feuille."
                    : undefined
                }
              >
                <option value="comptes">Articles comptés</option>
                <option value="stock">Stock complet</option>
                <option value="nonbipes">Non bipés</option>
              </select>
            </label>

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

            {/* EXCLUSIONS mémorisées : liste de NART enregistrée sur
                l'inventaire (serveur, partagée entre utilisateurs) + case
                « Exclure ». */}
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
          <button
            className={
              modeEcarts ? "btn-primary mode-ecarts-actif" : "btn-secondary"
            }
            onClick={() => setModeEcarts((v) => !v)}
            title={
              modeEcarts
                ? "Masquer la feuille d'écarts"
                : "Afficher la feuille d'écarts à l'écran, pour la relire et la corriger avant impression"
            }
          >
            <HiTable /> {modeEcarts ? "Masquer la feuille" : "Calcul des écarts"}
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
          <button
            className="btn-primary"
            onClick={exporterSyntheseFournisseurs}
            disabled={!!ecartsLoading}
            title="Synthèse PDF : une ligne par fournisseur avec le total de ses écarts (nb d'articles, quantités ±, valeur XPF). Réglages figés : articles comptés, sans seuil — indépendant des réglages et filtres du bloc."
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
            <HiTable /> {ecartsLoading === "xlsx" ? "Génération…" : "Excel"}
          </button>
          <button
            className="btn-primary"
            onClick={() => exporterEcarts("xlsx-brut")}
            disabled={!!ecartsLoading}
            title="Classeur Excel à plat : UNE ligne par article, avec le total de tous ses bipages — sans colonnes de gisement ni cellule fusionnée, triable et filtrable dans Excel"
          >
            <HiTable />{" "}
            {ecartsLoading === "xlsx-brut" ? "Génération…" : "Excel brut"}
          </button>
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
          {modeEcarts && (
            <button
              className="btn-secondary"
              onClick={purgerAffichageCorrections}
              disabled={purgeEnCours}
              title="Les lignes corrigées (repère C) ne seront plus forcées sur la feuille : celles sous le seuil disparaîtront. La trace des corrections est conservée (Détail des bipages)."
            >
              <HiTrash /> {purgeEnCours ? "Purge…" : "Purger les corrections"}
            </button>
          )}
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
          Les filtres ci-dessous cadrent le document.
          <AideBulle titre="Quels filtres s'appliquent au document ?">
            <p>
              Emplacement, zone, provenance et recherches NART / GENCODE
              cadrent la feuille d'écarts : à l'écran (Calcul des écarts) comme
              sur le PDF, l'Excel et l'Excel brut.
            </p>
            <p>
              Ils s'ajoutent aux réglages du document (regroupement, seuil,
              périmètre, exclusions…).
            </p>
          </AideBulle>
        </span>
      </div>

      {/* ── Filtres du document (ex-barre d'outils du Détail des bipages) ── */}
      <div className="fe-filtres">
        <select
          className="filter-select"
          value={type}
          onChange={(e) => {
            setType(e.target.value);
            setZone(""); // une zone choisie peut ne plus appartenir au type
          }}
        >
          <option value="">Tous les emplacements</option>
          {typesOptions.map((t) => (
            <option key={t} value={t}>
              {t}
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
              {z}
            </option>
          ))}
        </select>

        <select
          className="filter-select"
          value={marque}
          onChange={(e) => setMarque(e.target.value)}
          title="Ne garder que les lignes de cette provenance dans le calcul"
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

        <span className="fe-recherche">
          <HiSearch aria-hidden="true" />
          <input
            type="text"
            placeholder="Rechercher par NART…"
            value={searchNartInput}
            onChange={(e) => setSearchNartInput(e.target.value)}
            title="Recherche UNIQUEMENT sur le NART (référence interne)"
          />
        </span>
        <span className="fe-recherche">
          <HiSearch aria-hidden="true" />
          <input
            type="text"
            placeholder="Rechercher par GENCODE…"
            value={searchGencodInput}
            onChange={(e) => setSearchGencodInput(e.target.value)}
            title="Recherche UNIQUEMENT sur les codes-barres : gencode du catalogue, EAN de la fiche et code réellement bipé"
          />
        </span>

        {modeEcarts && (
          <span className="fe-compteur">
            {(ecartsData?.groupes || []).reduce(
              (s, g) => s + g.rows.length,
              0,
            )}{" "}
            article(s) en écart{ecartsFetching ? " …" : ""}
          </span>
        )}
      </div>

      {msg ? <div className="fe-msg">{msg}</div> : null}

      {/* ── La feuille à l'écran (mode « Calcul des écarts ») ────────────── */}
      {modeEcarts && (
        <div className="fe-table-container">
          {ecartsFetching && !ecartsData ? (
            <div className="inv-chargement">Calcul des écarts…</div>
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
              const perimee = ecartsFetching && !ecartsCurrent;
              return (
                <>
                  {perimee && (
                    <div className="ecarts-bandeau-recalcul" role="status">
                      <HiRefresh className="ecarts-spin" /> Recalcul avec les
                      nouveaux filtres… la feuille ci-dessous est l'ANCIEN
                      résultat.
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
                                    {g.nom ? ` — ${g.nom}` : ""} (
                                    {g.rows.length})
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
                                      <td
                                        className="ecart-fournnom"
                                        title={r.fournNom}
                                      >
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
      )}
    </div>
  );
};

export default FeuilleEcartsInventaire;
