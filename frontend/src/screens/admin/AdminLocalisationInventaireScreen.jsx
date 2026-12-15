// src/screens/admin/AdminLocalisationInventaireScreen.jsx
//
// LOCALISATION INVENTAIRE (module à part entière, dossier Terrain) : où
// trouver un article en magasin, d'après les bipages d'un inventaire — l'actif
// ou un archivé (« Localisation inventaire 2026 », 2027…).
//
// Trois façons de répondre, dans cet ordre :
//   1. le PLAN — les zones de l'inventaire rangées par emplacement et par
//      allée, l'article épinglé là où il a été compté. C'est la vue d'arrivée
//      par défaut : « c'est dans l'allée A, troisième rayon ».
//      ⚠️ Plan SCHÉMATIQUE, déduit des codes de rayon (allée + repère) : la
//      géométrie réelle du magasin n'existe nulle part dans les données, et
//      l'écran doit le dire plutôt que laisser croire à une carte fidèle.
//   2. les SÉQUENCES de bipage — l'article au milieu des 3 articles comptés
//      avant et après lui : ses voisins physiques de rayon, pour le retrouver
//      des yeux quand l'étiquette manque.
//   3. le détail des zones, avec les quantités comptées.
//
// La recherche accepte un code (NART / code-barres, zéros de tête tolérés)
// MAIS AUSSI des mots de la désignation (« marteau pein ») : l'agent a souvent
// le produit en main sans étiquette lisible. Les suggestions arrivent à la
// frappe et portent déjà les zones — la réponse est souvent lisible sans même
// valider.
//
// Le filtre par EMPLACEMENT (MAGASIN/DOCK…) s'applique SUR les résultats, en
// un clic, sans relancer la recherche.

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  HiLocationMarker,
  HiSearch,
  HiPencil,
  HiCheck,
  HiX,
  HiExclamationCircle,
  HiMap,
  HiViewList,
  HiClock,
  HiCube,
  HiLightBulb,
  HiRefresh,
  HiChartBar,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetMyEntreprisesQuery } from "../../slices/entrepriseApiSlice";
import {
  useGetEntrepriseKiosqueQuery,
  useGetInventairesLocalisationQuery,
  useLazyRechercherLocalisationQuery,
  useGetSuggestionsLocalisationQuery,
  useGetPlanLocalisationQuery,
  useGetStatsLocalisationQuery,
  useRenommerInventaireLocalisationMutation,
} from "../../slices/localisationInventaireApiSlice";
import {
  getPlanEmplacement,
  codeBaseRayon,
  estCodeVitrine,
  infoVitrine,
} from "../../config/planMagasin";
import PlanMagasinSvg from "../../components/Admin/PlanMagasinSvg";
import { fmtNombreLarge } from "../../utils/format";
import "./InventaireZonesCommun.css";
import "./AdminLocalisationInventaireScreen.css";

const fmtDateHeure = (d) =>
  d
    ? new Date(d).toLocaleString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "";

// Quantités DÉCIMALES : beaucoup d'articles se vendent au mètre (tuyau, câble).
// 3 décimales, zéros de fin supprimés — jamais d'arrondi à l'unité.
const fmtQte = (n) => fmtNombreLarge(Number(n) || 0, 3);

// Provenance d'une ligne : un bipage de terrain ne se lit pas comme un ajout
// saisi au contrôle ou un delta de vérification point rouge.
const LIBELLE_SOURCE = {
  proforma: "Import proforma",
  excel: "Import Excel",
  manuel: "Ajout manuel",
  controle: "Ajout au contrôle",
  verification: "Modif bipage",
  pointrouge: "Point rouge",
};

// Historique de recherche, par société : la même référence est souvent
// cherchée plusieurs fois dans la journée (un agent au téléphone avec le
// comptoir). Purement local au navigateur.
const CLE_RECENTS = "locInv.recents.v1";
const MAX_RECENTS = 6;

const lireRecents = (entrepriseId) => {
  if (!entrepriseId) return [];
  try {
    const tout = JSON.parse(localStorage.getItem(CLE_RECENTS) || "{}");
    return Array.isArray(tout[entrepriseId]) ? tout[entrepriseId] : [];
  } catch {
    return [];
  }
};

const ecrireRecents = (entrepriseId, liste) => {
  if (!entrepriseId) return;
  try {
    const tout = JSON.parse(localStorage.getItem(CLE_RECENTS) || "{}");
    tout[entrepriseId] = liste.slice(0, MAX_RECENTS);
    localStorage.setItem(CLE_RECENTS, JSON.stringify(tout));
  } catch {
    /* navigation privée, stockage refusé : l'historique est un confort */
  }
};

const cleZone = (code, type) => `${code}||${type}`;

// MODE KIOSQUE (15/12/2026) : le même écran sert la page publique
// /localisation-kiosque (postes du magasin, SANS connexion — société QC
// uniquement, servie par /api/localisation-kiosque). En kiosque : la société
// vient du serveur (pas du sélecteur d'en-tête, il n'y a pas de session), les
// lectures passent par la base publique, et le renommage — une écriture —
// n'est pas proposé.
const AdminLocalisationInventaireScreen = ({ kiosque = false }) => {
  const entrepriseGlobaleId = useSelector(selectGlobalEntrepriseId) || "";
  const { data: entreprises } = useGetMyEntreprisesQuery(undefined, {
    skip: kiosque,
  });
  const { data: entrepriseKiosque, isLoading: chargtKiosque } =
    useGetEntrepriseKiosqueQuery(undefined, { skip: !kiosque });
  const entrepriseId =
    (kiosque ? entrepriseKiosque?._id : entrepriseGlobaleId) || "";
  const entrepriseObj = kiosque
    ? entrepriseKiosque
    : entreprises?.find((e) => e._id === entrepriseId);

  const [sessionId, setSessionId] = useState("");
  const [code, setCode] = useState("");
  // Saisie STABILISÉE (300 ms) : c'est elle qui déclenche les suggestions.
  const [codeDiffere, setCodeDiffere] = useState("");
  const [suggestionsOuvertes, setSuggestionsOuvertes] = useState(false);
  const [indexSurligne, setIndexSurligne] = useState(-1);
  // Vue des résultats : le PLAN d'abord (« c'est où ? »), les séquences
  // ensuite (« à quoi ça ressemble autour ? »).
  const [vue, setVue] = useState("plan");
  // Filtre d'emplacement APPLIQUÉ AUX RÉSULTATS (pas à la requête).
  const [emplFiltre, setEmplFiltre] = useState("tous");
  const [renommage, setRenommage] = useState(null); // null | texte en cours
  const [erreur, setErreur] = useState("");
  const [recents, setRecents] = useState([]);
  const [zoneFocus, setZoneFocus] = useState(""); // zone mise en avant au clic
  // Photo de l'article (15/12/2026) : masquée au premier 404 — le flag
  // fiche.foto évite l'essentiel des requêtes inutiles, pas toutes (photo
  // annoncée par l'ERP mais absente du partage).
  const [photoKo, setPhotoKo] = useState(false);
  // Compteur d'usage (admin seulement) : panneau replié par défaut.
  const [statsOuvertes, setStatsOuvertes] = useState(false);
  const [statsJours, setStatsJours] = useState(30);
  const inputRef = useRef(null);
  const refsZones = useRef({});

  const { data: inventaires, isLoading: chargtInv } =
    useGetInventairesLocalisationQuery(
      { entrepriseId, kiosque },
      { skip: !entrepriseId },
    );

  // Sélection par défaut : l'inventaire ACTIF, sinon le plus récent qui a des
  // lignes. Resélectionnée au changement de société.
  useEffect(() => {
    setSessionId("");
    setEmplFiltre("tous");
    setErreur("");
    setRecents(lireRecents(entrepriseId));
  }, [entrepriseId]);
  useEffect(() => {
    if (sessionId || !inventaires?.length) return;
    const actif = inventaires.find((i) => i.statut === "actif" && i.nbLignes);
    const defaut =
      actif || inventaires.find((i) => i.nbLignes) || inventaires[0];
    if (defaut) setSessionId(defaut._id);
  }, [inventaires, sessionId]);

  const inventaire = useMemo(
    () => (inventaires || []).find((i) => i._id === sessionId) || null,
    [inventaires, sessionId],
  );

  const [lancerRecherche, { data: resultat, isFetching: recherche }] =
    useLazyRechercherLocalisationQuery();
  const [renommer, { isLoading: renommageEnCours }] =
    useRenommerInventaireLocalisationMutation();

  // Un nouveau résultat remet l'écran dans son état d'arrivée : le PLAN
  // (« c'est où ? ») et des ancres de scroll propres — les refs des zones de
  // la recherche précédente pointeraient sur des cartes démontées.
  useEffect(() => {
    refsZones.current = {};
    setZoneFocus("");
    setVue("plan");
    setPhotoKo(false);
  }, [resultat]);

  // ── Plan de l'inventaire : chargé dès qu'un inventaire est choisi, il sert
  //    aussi de vue d'exploration avant toute recherche. ──
  const {
    data: plan,
    isFetching: planEnCours,
    refetch: refetchPlan,
  } = useGetPlanLocalisationQuery(
    { entrepriseId, sessionId, kiosque },
    { skip: !entrepriseId || !sessionId },
  );

  // ── Suggestions à la frappe ──
  useEffect(() => {
    const t = setTimeout(() => setCodeDiffere(code.trim()), 300);
    return () => clearTimeout(t);
  }, [code]);

  const qSuggestions = codeDiffere.length >= 2 ? codeDiffere : "";
  const { data: suggestionsData, isFetching: suggestionsEnCours } =
    useGetSuggestionsLocalisationQuery(
      { entrepriseId, sessionId, q: qSuggestions, kiosque },
      { skip: !entrepriseId || !sessionId || !qSuggestions },
    );
  const suggestions = suggestionsData?.suggestions || [];

  const memoriserRecent = useCallback(
    (terme, article) => {
      const entree = {
        terme,
        designation: article?.designation || "",
        nart: article?.nart || "",
      };
      setRecents((prec) => {
        const liste = [
          entree,
          ...prec.filter((r) => r.terme !== terme),
        ].slice(0, MAX_RECENTS);
        ecrireRecents(entrepriseId, liste);
        return liste;
      });
    },
    [entrepriseId],
  );

  const chercher = useCallback(
    async (terme, article) => {
      const c = String(terme ?? code).trim();
      setErreur("");
      setSuggestionsOuvertes(false);
      setIndexSurligne(-1);
      if (!c || !sessionId) return;
      setEmplFiltre("tous");
      setZoneFocus("");
      if (c !== code) setCode(c);
      try {
        const res = await lancerRecherche({
          entrepriseId,
          sessionId,
          code: c,
          kiosque,
        }).unwrap();
        // On ne retient que les recherches QUI ONT ABOUTI : un code tapé de
        // travers n'a rien à faire dans les raccourcis.
        if (res?.occurrences?.length) memoriserRecent(c, article || res.occurrences[0]);
        // BIPAGE EN CHAÎNE (09/12/2026) : article trouvé (bipé OU fiche ERP)
        // — ou RAYON résolu (recherche inverse) — → le champ se VIDE et garde
        // le focus — le scan suivant part immédiatement, sans toucher la
        // souris. Introuvable → la saisie reste sélectionnée pour correction.
        if (res?.occurrences?.length || res?.fiche || res?.rayons?.length) {
          setCode("");
          setTimeout(() => inputRef.current?.focus(), 0);
        } else {
          inputRef.current?.select();
        }
      } catch (err) {
        setErreur(err?.data?.message || "Recherche impossible.");
        inputRef.current?.select();
      }
    },
    [code, entrepriseId, sessionId, kiosque, lancerRecherche, memoriserRecent],
  );

  // Choisir une suggestion = localiser son NART (jamais le texte tapé : deux
  // articles peuvent partager des mots de désignation).
  const choisirSuggestion = (s) => {
    setCode(s.nart || s.gencod || "");
    chercher(s.nart || s.gencod || "", s);
  };

  const auClavier = (e) => {
    if (!suggestionsOuvertes || !suggestions.length) {
      if (e.key === "Enter") chercher();
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setIndexSurligne((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setIndexSurligne(
        (i) => (i - 1 + suggestions.length) % suggestions.length,
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (indexSurligne >= 0) choisirSuggestion(suggestions[indexSurligne]);
      else chercher();
    } else if (e.key === "Escape") {
      setSuggestionsOuvertes(false);
      setIndexSurligne(-1);
    }
  };

  // Suppression d'un inventaire archivé : DÉPLACÉE vers l'écran « Danger »
  // (/admin/danger, super-admin seulement, 07/12/2026) — la route serveur est
  // gardée par le middleware superAdmin.

  const validerRenommage = async () => {
    const nom = (renommage || "").trim();
    if (!nom || !inventaire) {
      setRenommage(null);
      return;
    }
    setErreur("");
    try {
      await renommer({ entrepriseId, sessionId, nom }).unwrap();
      setRenommage(null);
    } catch (err) {
      setErreur(err?.data?.message || "Renommage refusé.");
    }
  };

  // ── Filtrage des résultats par emplacement (instantané, côté client) ──
  // Mémoïsé : `|| []` créerait un tableau neuf à chaque rendu et relancerait
  // tous les useMemo qui en dépendent.
  const occurrences = useMemo(() => resultat?.occurrences || [], [resultat]);
  const emplacementsResultat = useMemo(() => {
    // Un bouton par emplacement présent dans les résultats, avec le nombre
    // de ZONES concernées (pas de séquences : c'est la question de l'agent).
    const parEmpl = new Map();
    for (const z of resultat?.totalParZone || []) {
      parEmpl.set(z.zoneType, (parEmpl.get(z.zoneType) || 0) + 1);
    }
    return [...parEmpl.entries()].sort((a, b) =>
      a[0].localeCompare(b[0], "fr"),
    );
  }, [resultat]);

  const zonesAffichees = useMemo(
    () =>
      (resultat?.totalParZone || []).filter(
        (z) => emplFiltre === "tous" || z.zoneType === emplFiltre,
      ),
    [resultat, emplFiltre],
  );
  const occurrencesAffichees = useMemo(
    () =>
      occurrences.filter(
        (o) => emplFiltre === "tous" || o.zoneType === emplFiltre,
      ),
    [occurrences, emplFiltre],
  );

  // Index des zones TROUVÉES, pour épingler le plan : clé « code||type » →
  // total compté dans cette zone.
  const zonesTrouvees = useMemo(() => {
    const m = new Map();
    for (const z of resultat?.totalParZone || []) {
      m.set(cleZone(z.zoneCode, z.zoneType), z);
    }
    return m;
  }, [resultat]);

  // Quantité totale comptée, toutes zones : la question « combien en tout ? »
  const totalCompte = useMemo(
    () =>
      (resultat?.totalParZone || []).reduce(
        (s, z) => s + (Number(z.totalQte) || 0),
        0,
      ),
    [resultat],
  );

  // ── LA RÉPONSE, groupée par emplacement (refonte 09/12/2026) ──
  // MAGASIN d'abord, DOCK ensuite, le reste après : l'ordre dans lequel on
  // cherche physiquement. Chaque groupe porte ses zones dans l'ordre de
  // parcours (totalParZone est déjà trié) — c'est la carte que l'agent lit
  // sans toucher au plan.
  const reponseParEmplacement = useMemo(() => {
    const rang = (t) =>
      t === "MAGASIN" ? 0 : t === "DOCK" ? 1 : t === "—" ? 3 : 2;
    const grp = new Map();
    for (const z of resultat?.totalParZone || []) {
      if (!grp.has(z.zoneType)) grp.set(z.zoneType, []);
      grp.get(z.zoneType).push(z);
    }
    return [...grp.entries()]
      .map(([type, zones]) => ({
        type,
        zones,
        totalQte: zones.reduce((s, z) => s + (Number(z.totalQte) || 0), 0),
      }))
      .sort(
        (a, b) =>
          rang(a.type) - rang(b.type) || a.type.localeCompare(b.type, "fr"),
      );
  }, [resultat]);

  // Gisement de FICHE concordant avec une zone bipée : l'agent sait que le
  // rangement théorique et le comptage disent la même chose.
  const fiche = resultat?.fiche || null;

  // Photos d'articles (15/12/2026) : le kiosque passe par sa route publique
  // (société imposée) ; l'écran admin par /api/photos (cookie envoyé avec
  // l'image, même origine). Sert la carte-réponse, les vignettes des voisins
  // de séquence et le contenu d'un rayon.
  const urlPhotoArticle = useCallback(
    (nart) =>
      !nart
        ? ""
        : kiosque
          ? `/api/localisation-kiosque/photo/${encodeURIComponent(nart)}`
          : entrepriseObj?.trigramme
            ? `/api/photos/${entrepriseObj.trigramme}/${encodeURIComponent(nart)}`
            : "",
    [kiosque, entrepriseObj],
  );
  const photoUrl =
    fiche?.foto && fiche?.nart && !photoKo ? urlPhotoArticle(fiche.nart) : "";
  // Vignette au fil d'une liste : masquée d'elle-même si le fichier manque.
  const vignette = (l) =>
    l.foto ? (
      <img
        className="li-v-photo"
        src={urlPhotoArticle(l.nart)}
        alt=""
        loading="lazy"
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
      />
    ) : null;

  // Recherche INVERSE : la saisie était l'étiquette d'un rayon.
  const rayons = resultat?.rayons || [];

  // Compteur d'usage : chargé seulement quand le panneau est ouvert, et
  // jamais sur le kiosque (la route n'existe pas sur la base publique).
  const { data: stats, isFetching: statsEnCours } =
    useGetStatsLocalisationQuery(
      { entrepriseId, jours: statsJours },
      { skip: kiosque || !statsOuvertes || !entrepriseId },
    );
  const codesBipes = useMemo(
    () =>
      new Set(
        (resultat?.totalParZone || []).map((z) =>
          String(z.zoneCode).toUpperCase(),
        ),
      ),
    [resultat],
  );

  // ── MODE DOUCHETTE / COMPTOIR (09/12/2026) : taper ou scanner n'importe
  // où ramène le focus sur la recherche — l'écran est toujours prêt à
  // recevoir un code, comme un écran de caisse. On ne vole jamais le focus
  // d'un autre champ (renommage, filtre…). ──
  useEffect(() => {
    const surTouche = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      const tag = (t?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (t?.isContentEditable) return;
      // Caractère imprimable (une douchette tape des chiffres très vite).
      if (e.key.length !== 1) return;
      inputRef.current?.focus();
    };
    window.addEventListener("keydown", surTouche);
    return () => window.removeEventListener("keydown", surTouche);
  }, []);

  // Clic sur une zone du plan → on bascule sur ses séquences de bipage et on
  // l'amène sous les yeux. Le plan répond « où », les séquences « à côté de
  // quoi » : l'enchaînement des deux est le parcours naturel.
  const allerAuxSequences = (zoneCode, zoneType) => {
    if (!zonesTrouvees.has(cleZone(zoneCode, zoneType))) return;
    setVue("sequences");
    setZoneFocus(cleZone(zoneCode, zoneType));
    // Le rendu de la vue « séquences » doit avoir eu lieu avant le scroll.
    setTimeout(() => {
      refsZones.current[cleZone(zoneCode, zoneType)]?.scrollIntoView({
        behavior: "smooth",
        block: "center",
      });
    }, 60);
  };

  const libelleInventaire = (i) =>
    `${i.nom || "Inventaire"} — ${i.annee}${
      i.statut === "actif" ? " (en cours)" : ""
    }${i.nbLignes ? "" : " — aucune ligne"}`;

  const aCherche = Boolean(resultat) && !recherche;
  const articleTrouve = occurrences[0] || null;

  // ── Plan : blocs filtrés par l'emplacement sélectionné ──
  const emplacementsPlan = useMemo(
    () =>
      (plan?.emplacements || []).filter(
        (e) => emplFiltre === "tous" || e.emplacement === emplFiltre,
      ),
    [plan, emplFiltre],
  );

  // ── Rendu PARTAGÉ du plan ──
  // Le même chip de zone sert aux trois dispositions (grille « plan réel »,
  // chaîne de mezzanines du dock, rangées génériques) : états et clic
  // identiques partout, seule la mise en page change.
  const alleePorteArticle = (a) =>
    a.zones.some((z) => zonesTrouvees.has(cleZone(z.zoneCode, z.zoneType)));

  const renderZone = (z) => {
    const hit = zonesTrouvees.get(cleZone(z.zoneCode, z.zoneType));
    const classes = [
      "li-zone",
      hit ? "trouve" : "",
      z.neutralisee ? "neutre" : "",
      !z.neutralisee && !z.nbLignes ? "vide" : "",
      // On n'estompe QUE s'il y a une cible à faire ressortir : une recherche
      // sans résultat grisait tout le plan, alors que c'est justement là
      // qu'il faut pouvoir lire les zones non comptées.
      aCherche && articleTrouve && !hit ? "estompe" : "",
    ]
      .filter(Boolean)
      .join(" ");
    return (
      <button
        type="button"
        className={classes}
        key={cleZone(z.zoneCode, z.zoneType)}
        onClick={() => allerAuxSequences(z.zoneCode, z.zoneType)}
        // Infobulle (09/12/2026, demande client) : la QUANTITÉ comptée et la
        // DATE du comptage — plus le nombre de lignes bipées, qui ne disait
        // rien au comptoir.
        title={[
          z.zoneCode,
          z.zoneLibelle,
          z.neutralisee
            ? "zone neutralisée"
            : z.nbLignes
              ? `compté : ${fmtQte(z.totalQte)}${
                  z.dernierBipage
                    ? ` le ${new Date(z.dernierBipage).toLocaleDateString("fr-FR")}`
                    : ""
                }`
              : "aucun bipage enregistré",
          hit ? `Article compté ici : ${fmtQte(hit.totalQte)}` : "",
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        {hit && (
          <span className="li-zone-pin">
            <HiLocationMarker />
          </span>
        )}
        <span className="li-zone-code">{z.zoneCode}</span>
        <span className="li-zone-lib">{z.zoneLibelle || "—"}</span>
        {hit ? (
          <span className="li-zone-qte">{fmtQte(hit.totalQte)}</span>
        ) : (
          /* Quantité COMPTÉE de la zone (09/12/2026 — remplace le nombre de
             lignes bipées, qui ne parlait à personne au comptoir). */
          !aCherche && (
            <span className="li-zone-n">{fmtQte(z.totalQte || 0)}</span>
          )
        )}
      </button>
    );
  };

  // Rangée générique « étiquette d'allée + zones » (disposition historique,
  // et bloc « hors plan » sous la grille réelle).
  const renderAlleeRangee = (a) => (
    <div
      className={`li-allee ${alleePorteArticle(a) ? "porte-article" : ""}`}
      key={a.allee}
    >
      <div className="li-allee-lbl">
        <b>{a.allee}</b>
        <span>
          {a.nbZones} zone{a.nbZones > 1 ? "s" : ""}
        </span>
      </div>
      <div className="li-allee-zones">{a.zones.map(renderZone)}</div>
    </div>
  );

  return (
    <div className="loc-inv inv-screen">
      {/* ── En-tête : titre + inventaire interrogé, sur une seule ligne ── */}
      <div className="li-header inv-head">
        <h1>
          <HiLocationMarker /> Localisation inventaire
          {/* En kiosque, dire la société servie : il n'y a pas d'en-tête
              d'application pour la rappeler. */}
          {kiosque && entrepriseObj?.trigramme
            ? ` — ${entrepriseObj.trigramme}`
            : ""}
        </h1>

        {entrepriseId && (
          <div className="li-inv-select">
            {renommage === null ? (
              <>
                <select
                  value={sessionId}
                  onChange={(e) => setSessionId(e.target.value)}
                  disabled={chargtInv || !inventaires?.length}
                  aria-label="Inventaire interrogé"
                >
                  {(inventaires || []).map((i) => (
                    <option key={i._id} value={i._id}>
                      {libelleInventaire(i)}
                    </option>
                  ))}
                </select>
                {/* Renommer = une ÉCRITURE : jamais proposé sur le kiosque
                    public, qui est en lecture seule. */}
                {inventaire && !kiosque && (
                  <button
                    className="li-btn-ico"
                    title="Renommer cet inventaire (ex. « QC 2026 ») — le dossier d'archive ne change pas"
                    onClick={() => setRenommage(inventaire.nom || "")}
                  >
                    <HiPencil />
                  </button>
                )}
                {/* La suppression d'un inventaire archivé vit désormais sur
                    l'écran « Danger » (super-admin seulement). */}
              </>
            ) : (
              <>
                <input
                  type="text"
                  value={renommage}
                  maxLength={80}
                  autoFocus
                  onChange={(e) => setRenommage(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") validerRenommage();
                    if (e.key === "Escape") setRenommage(null);
                  }}
                />
                <button
                  className="li-btn-ico li-ok"
                  title="Enregistrer le nom"
                  disabled={renommageEnCours}
                  onClick={validerRenommage}
                >
                  <HiCheck />
                </button>
                <button
                  className="li-btn-ico"
                  title="Abandonner"
                  onClick={() => setRenommage(null)}
                >
                  <HiX />
                </button>
              </>
            )}
            {/* (lien « Tableau de bord » retiré le 09/12/2026 à la demande du
                client : cet écran est un poste de scan, pas un écran de
                pilotage.) */}
            {/* Rafraîchir le plan (Lot 1 du chantier ergonomie) : cet écran
                était l'un des deux du module sans ce bouton. */}
            <button
              className="btn-icon"
              onClick={refetchPlan}
              disabled={!sessionId || planEnCours}
              title="Rafraîchir le plan de l'inventaire"
              aria-label="Rafraîchir"
            >
              <HiRefresh className={planEnCours ? "inv-spin" : ""} />
            </button>
            {/* Compteur d'usage (15/12/2026) — pilotage, donc jamais sur le
                kiosque : articles les plus cherchés, zones demandées,
                codes introuvables. */}
            {!kiosque && (
              <button
                className={`btn-icon ${statsOuvertes ? "li-stats-on" : ""}`}
                onClick={() => setStatsOuvertes((v) => !v)}
                title="Statistiques d'usage de la localisation"
                aria-label="Statistiques d'usage"
                aria-expanded={statsOuvertes}
              >
                <HiChartBar />
              </button>
            )}
          </div>
        )}
      </div>

      {!entrepriseId ? (
        <div className="li-placeholder">
          <HiLocationMarker />
          {/* En kiosque il n'y a pas de sélecteur : la société arrive du
              serveur — ou le kiosque est fermé côté backend. */}
          <p>
            {kiosque
              ? chargtKiosque
                ? "Connexion au kiosque…"
                : "Kiosque indisponible — contactez le support."
              : "Sélectionnez une société dans l'en-tête."}
          </p>
        </div>
      ) : (
        <>
          {/* ── Compteur d'usage (admin) : replié par défaut ── */}
          {!kiosque && statsOuvertes && (
            <div className="li-stats">
              <div className="li-stats-head">
                <h2>
                  <HiChartBar /> Usage de la localisation
                </h2>
                <select
                  value={statsJours}
                  onChange={(e) => setStatsJours(Number(e.target.value))}
                  aria-label="Fenêtre des statistiques"
                >
                  <option value={7}>7 derniers jours</option>
                  <option value={30}>30 derniers jours</option>
                  <option value={90}>90 derniers jours</option>
                  <option value={365}>12 derniers mois</option>
                </select>
              </div>
              {statsEnCours && !stats ? (
                <p className="li-stats-vide">Chargement…</p>
              ) : !stats?.total ? (
                <p className="li-stats-vide">
                  Aucune recherche enregistrée sur cette période (le compteur
                  démarre avec la mise en place de la fonctionnalité).
                </p>
              ) : (
                <>
                  <div className="li-synthese-chiffres li-stats-kpis">
                    <div className="li-kpi">
                      <b>{fmtNombreLarge(stats.total)}</b>
                      <span>recherches</span>
                    </div>
                    <div className="li-kpi">
                      <b>{fmtNombreLarge(stats.trouves)}</b>
                      <span>trouvées (bipages)</span>
                    </div>
                    <div className="li-kpi">
                      <b>{fmtNombreLarge(stats.fichesSeules)}</b>
                      <span>fiche ERP seule</span>
                    </div>
                    <div className="li-kpi">
                      <b>{fmtNombreLarge(stats.introuvablesNb)}</b>
                      <span>introuvables</span>
                    </div>
                    {stats.parSource?.kiosque && (
                      <div className="li-kpi">
                        <b>{fmtNombreLarge(stats.parSource.kiosque.total)}</b>
                        <span>depuis le kiosque</span>
                      </div>
                    )}
                  </div>
                  <div className="li-stats-listes">
                    <div className="li-stats-col">
                      <h3>Articles les plus cherchés</h3>
                      {stats.topArticles.length ? (
                        <ol>
                          {stats.topArticles.map((a) => (
                            <li key={a.nart}>
                              <span className="li-stats-lbl">
                                {a.designation || a.nart}
                              </span>
                              <em>{a.nart}</em>
                              <b>{a.nb}</b>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="li-stats-vide">—</p>
                      )}
                    </div>
                    <div className="li-stats-col">
                      <h3>Zones les plus demandées</h3>
                      {stats.topZones.length ? (
                        <ol>
                          {stats.topZones.map((z) => (
                            <li key={z.zoneCode}>
                              <span className="li-stats-lbl">{z.zoneCode}</span>
                              <b>{z.nb}</b>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="li-stats-vide">—</p>
                      )}
                    </div>
                    <div className="li-stats-col">
                      <h3>Codes introuvables</h3>
                      {stats.topIntrouvables.length ? (
                        <ol>
                          {stats.topIntrouvables.map((c) => (
                            <li key={c.code}>
                              <span className="li-stats-lbl">{c.code}</span>
                              <b>{c.nb}</b>
                            </li>
                          ))}
                        </ol>
                      ) : (
                        <p className="li-stats-vide">—</p>
                      )}
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {/* ── Recherche : la porte d'entrée de l'écran ── */}
          <div className="li-hero">
            <div className="li-hero-champ">
              <div className="li-search">
                <HiSearch />
                <input
                  ref={inputRef}
                  type="text"
                  // Douchette-first : prêt à scanner dès l'arrivée, et le
                  // listener global ramène le focus ici à la moindre frappe.
                  autoFocus
                  placeholder="Scannez un code-barres, ou tapez désignation, NART ou fournisseur — ex. « marteau », 122041, « legrand »"
                  value={code}
                  onChange={(e) => {
                    setCode(e.target.value);
                    setSuggestionsOuvertes(true);
                    setIndexSurligne(-1);
                  }}
                  onFocus={() => setSuggestionsOuvertes(true)}
                  // Fermeture différée : un clic sur une suggestion doit être
                  // traité avant que la liste ne disparaisse.
                  onBlur={() =>
                    setTimeout(() => setSuggestionsOuvertes(false), 150)
                  }
                  onKeyDown={auClavier}
                  disabled={!sessionId}
                  role="combobox"
                  aria-expanded={suggestionsOuvertes && suggestions.length > 0}
                  aria-controls="li-suggestions"
                  aria-autocomplete="list"
                />
                {code && (
                  <button
                    className="li-vider"
                    title="Effacer"
                    onClick={() => {
                      setCode("");
                      inputRef.current?.focus();
                    }}
                  >
                    <HiX />
                  </button>
                )}
              </div>

              {/* Suggestions : désignation, codes et DÉJÀ les zones — la
                  réponse est souvent lisible sans valider. */}
              {suggestionsOuvertes && !!qSuggestions && (
                <ul className="li-suggestions" id="li-suggestions" role="listbox">
                  {suggestionsEnCours && !suggestions.length && (
                    <li className="li-sug-info">Recherche…</li>
                  )}
                  {!suggestionsEnCours && !suggestions.length && (
                    <li className="li-sug-info">
                      Aucun article bipé ne correspond dans cet inventaire.
                    </li>
                  )}
                  {/* Saisie corrigée (tolérance aux fautes, 15/12/2026) :
                      dire sur QUOI portent les résultats affichés. */}
                  {suggestionsData?.corrige && !!suggestions.length && (
                    <li className="li-sug-info li-sug-corrige">
                      Résultats pour « {suggestionsData.corrige} »
                    </li>
                  )}
                  {suggestions.map((s, i) => (
                    <li
                      key={`${s.nart}-${i}`}
                      role="option"
                      aria-selected={i === indexSurligne}
                      className={i === indexSurligne ? "on" : ""}
                      onMouseEnter={() => setIndexSurligne(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => choisirSuggestion(s)}
                    >
                      <span className="li-sug-des">
                        {s.designation || "(sans désignation)"}
                      </span>
                      <span className="li-sug-codes">
                        <em>NART</em> {s.nart || "—"}
                        {s.gencod && (
                          <>
                            <em>GENCODE</em> {s.gencod}
                          </>
                        )}
                        {/* Suggestion sortie via la recherche FOURNISSEUR :
                            dire pourquoi elle est là. */}
                        {s.viaFournisseur && (
                          <span className="li-sug-fourn">
                            {s.viaFournisseur}
                          </span>
                        )}
                      </span>
                      <span className="li-sug-zones">
                        {s.catalogue ? (
                          /* Article du CATALOGUE jamais bipé (15/12/2026) :
                             le choisir répond par le gisement de la fiche. */
                          <span
                            className="li-sug-catalogue"
                            title="Article du catalogue, jamais bipé dans cet inventaire — la localisation répondra par le gisement de la fiche article"
                          >
                            Catalogue
                            {s.stock > 0 ? ` · stock ${fmtQte(s.stock)}` : ""}
                          </span>
                        ) : (
                          <>
                            {s.zones.slice(0, 4).map((z) => (
                              <b key={`${z.zoneCode}-${z.zoneType}`}>
                                {z.zoneCode}
                              </b>
                            ))}
                            {s.nbZones > 4 && <i>+{s.nbZones - 4}</i>}
                            <u>
                              {s.nbZones} zone{s.nbZones > 1 ? "s" : ""}
                            </u>
                          </>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <button
              className="li-btn-localiser"
              onClick={() => chercher()}
              disabled={!code.trim() || !sessionId || recherche}
            >
              {recherche ? "Recherche…" : "Localiser"}
            </button>
          </div>

          {/* Historique local : la même référence est cherchée plusieurs fois
              dans la journée. */}
          {!!recents.length && (
            <div className="li-recents">
              <HiClock />
              <span className="li-recents-lbl">Récents</span>
              {recents.map((r) => (
                <button
                  key={r.terme}
                  className="li-chip li-chip-recent"
                  title={r.designation || r.terme}
                  onClick={() => {
                    setCode(r.terme);
                    chercher(r.terme, r);
                  }}
                >
                  {r.designation
                    ? r.designation.slice(0, 28) +
                      (r.designation.length > 28 ? "…" : "")
                    : r.terme}
                </button>
              ))}
              <button
                className="li-recents-vider"
                title="Vider l'historique"
                onClick={() => {
                  setRecents([]);
                  ecrireRecents(entrepriseId, []);
                }}
              >
                <HiX />
              </button>
            </div>
          )}

          {/* Aucun inventaire du tout : le dire, plutôt que laisser le plan
              annoncer « aucune zone » pour un inventaire qui n'existe pas. */}
          {!chargtInv && !inventaires?.length && (
            <div className="li-placeholder">
              <HiMap />
              <p>Aucun inventaire par zones pour cette société.</p>
              <p className="li-placeholder-aide">
                La localisation s'appuie sur les bipages d'un inventaire : il
                faut en avoir initialisé au moins un.
              </p>
            </div>
          )}

          {inventaire && !inventaire.nbLignes && (
            <p className="li-avert">
              Cet inventaire n'a aucune ligne de bipage en base (antérieur à la
              conservation, ou jamais bipé) : rien ne pourra être localisé.
            </p>
          )}

          {erreur && (
            <p className="li-erreur">
              <HiExclamationCircle /> {erreur}
            </p>
          )}

          {/* ── Article trouvé : LA RÉPONSE en grandes tuiles (09/12/2026) —
              MAGASIN puis DOCK puis le reste, le rayon en très gros. Le plan
              et les séquences restent le détail ; ici l'agent lit la réponse
              sans un clic de plus. ── */}
          {aCherche && articleTrouve && (
            <div className="li-synthese">
              <div className="li-article">
                {photoUrl && (
                  <img
                    className="li-photo"
                    src={photoUrl}
                    alt={articleTrouve.designation || "Photo de l'article"}
                    loading="lazy"
                    onError={() => setPhotoKo(true)}
                  />
                )}
                <div className="li-article-infos">
                <strong>{articleTrouve.designation || "Article"}</strong>
                <div className="li-article-codes">
                  <span className="li-code-chip">
                    <label>NART</label>
                    {articleTrouve.nart || "—"}
                  </span>
                  {articleTrouve.gencod && (
                    <span className="li-code-chip">
                      <label>GENCODE</label>
                      {articleTrouve.gencod}
                    </span>
                  )}
                  {/* Stock ACTUEL + unités EN COMMANDE (09/12/2026) : pas en
                      stock = RUPTURE dit clairement, réassort en route
                      affiché à côté. */}
                  {fiche &&
                    (fiche.stock > 0 ? (
                      <span className="li-code-chip">
                        <label>STOCK ACTUEL</label>
                        {fmtQte(fiche.stock)}
                      </span>
                    ) : (
                      <span className="li-code-chip li-chip-rupture">
                        <label>STOCK</label>
                        RUPTURE
                      </span>
                    ))}
                  {fiche?.encde > 0 && (
                    <span className="li-code-chip li-chip-encde">
                      <label>EN COMMANDE</label>
                      {fmtQte(fiche.encde)}
                    </span>
                  )}
                </div>
                </div>
              </div>

              <div className="li-reponse">
                {reponseParEmplacement.map((g) => (
                  <div
                    key={g.type}
                    className={`li-rep-empl ${
                      g.type === "MAGASIN" || g.type === "DOCK"
                        ? "li-rep-prioritaire"
                        : ""
                    }`}
                  >
                    <h3>
                      <HiCube /> {g.type}
                      <small>
                        {fmtQte(g.totalQte)} compté{g.totalQte > 1 ? "s" : ""}
                      </small>
                    </h3>
                    <div className="li-rep-zones">
                      {g.zones.map((z) => {
                        const ficheOk =
                          (g.type === "MAGASIN" &&
                            fiche?.gism1 &&
                            fiche.gism1.toUpperCase() ===
                              String(z.zoneCode).toUpperCase()) ||
                          (g.type === "DOCK" &&
                            fiche?.gism2 &&
                            fiche.gism2.toUpperCase() ===
                              String(z.zoneCode).toUpperCase());
                        return (
                          <button
                            key={cleZone(z.zoneCode, z.zoneType)}
                            className="li-rep-zone"
                            onClick={() =>
                              allerAuxSequences(z.zoneCode, z.zoneType)
                            }
                            title="Voir la séquence de bipage (les articles voisins sur le rayon)"
                          >
                            <b>{z.zoneCode}</b>
                            <span className="li-rep-zone-lib">
                              {z.zoneLibelle || "—"}
                            </span>
                            <span className="li-rep-zone-qte">
                              {fmtQte(z.totalQte)}
                            </span>
                            {ficheOk && (
                              <span
                                className="li-rep-fiche-ok"
                                title="Concordant avec le gisement de la fiche article"
                              >
                                ✓ fiche
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>

              {/* Gisement de FICHE non retrouvé dans les bipages : l'article
                  devrait être là d'après l'ERP — à vérifier aussi. */}
              {fiche &&
                ((fiche.gism1 && !codesBipes.has(fiche.gism1.toUpperCase())) ||
                  (fiche.gism2 &&
                    !codesBipes.has(fiche.gism2.toUpperCase()))) && (
                  <p className="li-fiche-note">
                    <HiLightBulb /> Gisement de la fiche article non retrouvé
                    dans les bipages :{" "}
                    {fiche.gism1 && !codesBipes.has(fiche.gism1.toUpperCase())
                      ? `magasin ${fiche.gism1}${
                          fiche.rayonMagasin ? ` (${fiche.rayonMagasin})` : ""
                        }`
                      : ""}
                    {fiche.gism1 &&
                    !codesBipes.has(fiche.gism1.toUpperCase()) &&
                    fiche.gism2 &&
                    !codesBipes.has(fiche.gism2.toUpperCase())
                      ? " · "
                      : ""}
                    {fiche.gism2 && !codesBipes.has(fiche.gism2.toUpperCase())
                      ? `dock ${fiche.gism2}${
                          fiche.rayonDock ? ` (${fiche.rayonDock})` : ""
                        }`
                      : ""}{" "}
                    — l'article devrait aussi s'y trouver d'après l'ERP.
                  </p>
                )}

              <div className="li-synthese-chiffres">
                <div className="li-kpi">
                  <b>{resultat.totalParZone.length}</b>
                  <span>
                    zone{resultat.totalParZone.length > 1 ? "s" : ""}
                  </span>
                </div>
                <div className="li-kpi">
                  <b>{fmtQte(totalCompte)}</b>
                  <span>compté{totalCompte > 1 ? "s" : ""} au total</span>
                </div>
                <div className="li-kpi">
                  <b>{occurrences.length}</b>
                  <span>
                    séquence{occurrences.length > 1 ? "s" : ""} de bipage
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* ── Jamais bipé : le gisement de la FICHE ERP devient la réponse
              de repli (09/12/2026 — avant, c'était une impasse). ── */}
          {aCherche && !articleTrouve && fiche && (
            <div className="li-synthese">
              <div className="li-article">
                {photoUrl && (
                  <img
                    className="li-photo"
                    src={photoUrl}
                    alt={fiche.designation || "Photo de l'article"}
                    loading="lazy"
                    onError={() => setPhotoKo(true)}
                  />
                )}
                <div className="li-article-infos">
                <strong>{fiche.designation || "Article"}</strong>
                <div className="li-article-codes">
                  <span className="li-code-chip">
                    <label>NART</label>
                    {fiche.nart || "—"}
                  </span>
                  {fiche.gencod && (
                    <span className="li-code-chip">
                      <label>GENCODE</label>
                      {fiche.gencod}
                    </span>
                  )}
                  {fiche.stock > 0 ? (
                    <span className="li-code-chip">
                      <label>STOCK ACTUEL</label>
                      {fmtQte(fiche.stock)}
                    </span>
                  ) : (
                    <span className="li-code-chip li-chip-rupture">
                      <label>STOCK</label>
                      RUPTURE
                    </span>
                  )}
                  {fiche.encde > 0 && (
                    <span className="li-code-chip li-chip-encde">
                      <label>EN COMMANDE</label>
                      {fmtQte(fiche.encde)}
                    </span>
                  )}
                </div>
                </div>
              </div>
              <p className="li-fiche-note li-fiche-note-seule">
                <HiExclamationCircle /> Jamais bipé dans cet inventaire — voici
                le <b>gisement de la fiche article</b> (ERP) :
              </p>
              <div className="li-reponse">
                {fiche.gism1 && (
                  <div className="li-rep-empl li-rep-prioritaire li-rep-fiche">
                    <h3>
                      <HiCube /> MAGASIN <small>fiche article</small>
                    </h3>
                    <div className="li-rep-zones">
                      <span className="li-rep-zone li-rep-zone-statique">
                        <b>{fiche.gism1}</b>
                        <span className="li-rep-zone-lib">
                          {fiche.rayonMagasin || "—"}
                        </span>
                      </span>
                    </div>
                  </div>
                )}
                {fiche.gism2 && (
                  <div className="li-rep-empl li-rep-prioritaire li-rep-fiche">
                    <h3>
                      <HiCube /> DOCK <small>fiche article</small>
                    </h3>
                    <div className="li-rep-zones">
                      <span className="li-rep-zone li-rep-zone-statique">
                        <b>{fiche.gism2}</b>
                        <span className="li-rep-zone-lib">
                          {fiche.rayonDock || "—"}
                        </span>
                      </span>
                    </div>
                  </div>
                )}
                {!fiche.gism1 && !fiche.gism2 && (
                  <p className="li-placeholder-aide">
                    La fiche article ne porte aucun gisement — rien à proposer.
                  </p>
                )}
              </div>
            </div>
          )}

          {/* ── RECHERCHE INVERSE (15/12/2026) : la saisie était l'étiquette
              d'un RAYON — voici son contenu compté, dans l'ordre de bipage.
              Cliquer une ligne lance la localisation de cet article. ── */}
          {aCherche && !!rayons.length && (
            <div className="li-rayons">
              {rayons.map((r) => (
                <div className="li-rayon" key={`${r.zoneCode}||${r.zoneType}`}>
                  <div className="li-rayon-head">
                    <span className="li-occ-code">{r.zoneCode}</span>
                    <span className="li-occ-lib">{r.zoneLibelle || "—"}</span>
                    <span className="li-occ-empl">{r.zoneType}</span>
                    <span className="li-rayon-total">
                      {fmtQte(r.totalQte)} compté
                      {Number(r.totalQte) > 1 ? "s" : ""} ·{" "}
                      {fmtNombreLarge(r.nbLignes)} ligne
                      {r.nbLignes > 1 ? "s" : ""}
                    </span>
                  </div>
                  {!r.lignes.length ? (
                    <p className="li-placeholder-aide">
                      Aucun bipage enregistré dans cette zone.
                    </p>
                  ) : (
                    <>
                      {r.tronque && (
                        <p className="li-avert">
                          Liste limitée aux {r.lignes.length} premières lignes
                          bipées.
                        </p>
                      )}
                      <ol className="li-rayon-lignes">
                        {r.lignes.map((l) => (
                          <li key={l.ligneId}>
                            <button
                              type="button"
                              title="Localiser cet article"
                              onClick={() => {
                                const c = l.nart || l.gencod;
                                setCode(c);
                                chercher(c, l);
                              }}
                            >
                              {vignette(l)}
                              <span className="li-v-infos">
                                <span className="li-v-des">
                                  {l.designation || "—"}
                                </span>
                                <span className="li-v-codes">
                                  <em>NART</em> {l.nart || "—"}
                                  {l.gencod && (
                                    <>
                                      <em>GENCODE</em> {l.gencod}
                                    </>
                                  )}
                                  {LIBELLE_SOURCE[l.source] && (
                                    <span className="li-occ-source">
                                      {LIBELLE_SOURCE[l.source]}
                                    </span>
                                  )}
                                </span>
                              </span>
                              <span className="li-v-qte">
                                {fmtQte(l.qteScan)}
                              </span>
                            </button>
                          </li>
                        ))}
                      </ol>
                    </>
                  )}
                </div>
              ))}
            </div>
          )}

          {aCherche && !articleTrouve && !fiche && !rayons.length && (
            <div className="li-placeholder li-placeholder-vide">
              <HiExclamationCircle />
              <p>
                « {resultat.code} » n'a pas été bipé dans cet inventaire
                {entrepriseObj?.trigramme
                  ? ` chez ${entrepriseObj.trigramme}`
                  : ""}
                , et aucune fiche article ne correspond.
              </p>
              <p className="li-placeholder-aide">
                Le plan ci-dessous montre les zones qui n'ont enregistré aucun
                bipage : l'article s'y trouve peut-être sans avoir été compté.
              </p>
            </div>
          )}

          {/* ── Bascule de vue + filtre d'emplacement ── */}
          {sessionId && (aCherche || plan) && (
            <div className="li-barre-vues">
              <div className="li-vues">
                <button
                  className={`li-vue ${vue === "plan" ? "on" : ""}`}
                  onClick={() => setVue("plan")}
                >
                  <HiMap /> Plan
                </button>
                <button
                  className={`li-vue ${vue === "sequences" ? "on" : ""}`}
                  onClick={() => setVue("sequences")}
                  disabled={!occurrences.length}
                  title={
                    occurrences.length
                      ? "Les articles comptés juste avant et juste après"
                      : "Lancez une recherche pour voir les séquences de bipage"
                  }
                >
                  <HiViewList /> Séquences de bipage
                </button>
              </div>

              {emplacementsResultat.length > 1 ||
              (plan?.emplacements || []).length > 1 ? (
                <div className="li-empl-filtre">
                  <span className="li-empl-filtre-lbl">Emplacement</span>
                  <button
                    className={`li-chip ${emplFiltre === "tous" ? "on" : ""}`}
                    onClick={() => setEmplFiltre("tous")}
                  >
                    Tous
                  </button>
                  {(emplacementsResultat.length
                    ? emplacementsResultat
                    : (plan?.emplacements || []).map((e) => [
                        e.emplacement,
                        e.nbZones,
                      ])
                  ).map(([empl, nb]) => (
                    <button
                      key={empl}
                      className={`li-chip ${emplFiltre === empl ? "on" : ""}`}
                      onClick={() =>
                        setEmplFiltre(emplFiltre === empl ? "tous" : empl)
                      }
                    >
                      {empl}
                      <span className="li-chip-n">
                        {nb} zone{nb > 1 ? "s" : ""}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          )}

          {resultat?.tronque && (
            <p className="li-avert">
              Résultats tronqués : ce code sort dans un très grand nombre de
              zones.
            </p>
          )}

          {/* ══ VUE PLAN ══ */}
          {sessionId && vue === "plan" && (
            <>
              {planEnCours && !plan ? (
                <div className="li-placeholder">
                  <p>Chargement du plan…</p>
                </div>
              ) : !plan?.nbZones ? (
                <div className="li-placeholder">
                  <HiMap />
                  <p>Cet inventaire n'a aucune zone à représenter.</p>
                </div>
              ) : (
                <div className="li-plan">
                  <div className="li-plan-note">
                    <HiLightBulb />
                    <span>
                      Plan <b>schématique</b> : quand la société a un plan
                      magasin connu (QC), les allées sont posées à leur
                      position réelle approchée (plan papier, pas à
                      l'échelle) ; sinon elles sont déduites des codes de
                      rayon (allée + repère). L'ordre de chaque allée reste
                      celui du parcours de préparation.
                    </span>
                  </div>

                  {/* Légende : trois états suffisent à lire le plan. */}
                  <div className="li-legende">
                    {aCherche && articleTrouve && (
                      <span className="li-lg">
                        <i className="li-pastille trouve" /> Article ici
                      </span>
                    )}
                    <span className="li-lg">
                      <i className="li-pastille comptee" /> Zone comptée
                    </span>
                    <span className="li-lg">
                      <i className="li-pastille vide" /> Aucun bipage
                      enregistré
                    </span>
                    <span className="li-lg">
                      <i className="li-pastille neutre" /> Zone neutralisée
                    </span>
                  </div>

                  {emplacementsPlan.map((empl) => {
                    // Disposition RÉELLE approchée quand elle est connue pour
                    // cette société + cet emplacement (plans papier du
                    // magasin, config/planMagasin.js) ; sinon rendu générique.
                    const layout = getPlanEmplacement(
                      entrepriseObj?.trigramme,
                      empl.emplacement,
                    );
                    // Plan SVG « vraie salle » : prioritaire sur la grille.
                    const svgCfg = layout?.svg;
                    const codesSvg = svgCfg
                      ? new Set(
                          svgCfg.salles.flatMap((s) => Object.keys(s.zones)),
                        )
                      : null;
                    const zonesData = new Map();
                    if (svgCfg) {
                      empl.allees.forEach((a) =>
                        a.zones.forEach((z) => zonesData.set(z.zoneCode, z)),
                      );
                    }
                    // Zones des DONNÉES absentes du plan SVG : rangées par
                    // allée sous le plan (jamais rien de caché). Les VITRINES
                    // (codes …_V<n>) sont posées dynamiquement sur le plan —
                    // collées à leur rayon parent, ou dans la bande de repli
                    // quand l'emplacement en a une : elles n'en font pas
                    // partie. Une vitrine SANS rayon repéré NI bande de repli
                    // (dock) reste listée ici.
                    const aBandeRepli = svgCfg
                      ? svgCfg.salles.some((s) => (s.bandes || []).length > 0)
                      : false;
                    const vitrinePosee = (code) => {
                      if (!estCodeVitrine(code)) return false;
                      if (aBandeRepli) return true;
                      const i = infoVitrine(code);
                      return svgCfg.salles.some(
                        (s) => s.zones[i.parent] || s.zones[i.parentBase],
                      );
                    };
                    // Une zone est SUR le plan si son code — ou son code de
                    // base, les faces d'un rayon (F_2d/F_2g → F_2) — y a un
                    // rect ; sinon elle sort en « Hors plan ».
                    const surSvg = (code) =>
                      codesSvg.has(String(code).toUpperCase()) ||
                      codesSvg.has(codeBaseRayon(code));
                    const horsSvg = svgCfg
                      ? empl.allees
                          .map((a) => ({
                            ...a,
                            zones: a.zones.filter(
                              (z) =>
                                !surSvg(z.zoneCode) &&
                                !vitrinePosee(z.zoneCode),
                            ),
                          }))
                          .filter((a) => a.zones.length)
                      : [];
                    const airesConnues =
                      !svgCfg && layout?.aires
                        ? new Set(layout.aires.join(" ").split(/\s+/))
                        : null;
                    const dansPlan = airesConnues
                      ? empl.allees.filter((a) =>
                          airesConnues.has(`a${a.allee}`),
                        )
                      : [];
                    const horsPlan = airesConnues
                      ? empl.allees.filter(
                          (a) => !airesConnues.has(`a${a.allee}`),
                        )
                      : [];
                    return (
                      <section className="li-plan-empl" key={empl.emplacement}>
                        <header className="li-plan-empl-head">
                          <h2>
                            <HiCube /> {empl.emplacement}
                          </h2>
                          <span>
                            {empl.nbZones} zone{empl.nbZones > 1 ? "s" : ""} ·{" "}
                            {empl.allees.length} allée
                            {empl.allees.length > 1 ? "s" : ""}
                            {layout ? " · disposition du plan magasin" : ""}
                          </span>
                        </header>

                        {svgCfg ? (
                          <>
                            {/* ── PLAN DE SALLE SVG : chaque rayon du plan
                                papier à sa position, couleurs de zones du
                                plan ; les rayons sans données sortent en
                                fantôme. ── */}
                            <PlanMagasinSvg
                              salles={svgCfg.salles}
                              couleurs={svgCfg.couleurs}
                              textesSombres={svgCfg.textesSombres}
                              zonesData={zonesData}
                              hitDe={(z) =>
                                zonesTrouvees.get(
                                  cleZone(z.zoneCode, z.zoneType),
                                )
                              }
                              estomperNonTrouves={aCherche && !!articleTrouve}
                              onZoneClick={(z) =>
                                allerAuxSequences(z.zoneCode, z.zoneType)
                              }
                              fmtQte={fmtQte}
                            />
                            {horsSvg.length > 0 && (
                              <div className="li-allees li-hors-plan">
                                <div className="li-hors-plan-titre">
                                  Hors plan — zones absentes du plan papier
                                </div>
                                {horsSvg.map(renderAlleeRangee)}
                              </div>
                            )}
                          </>
                        ) : airesConnues ? (
                          <>
                            {/* ── GRILLE « PLAN RÉEL » : chaque allée à sa
                                place physique (positions relatives du plan
                                papier, pas à l'échelle). ── */}
                            <div
                              className="li-plan-grille"
                              style={{
                                gridTemplateAreas: layout.aires
                                  .map((l) => `"${l}"`)
                                  .join(" "),
                                gridTemplateColumns: layout.colonnes,
                              }}
                            >
                              {layout.entree && (
                                <div
                                  className="li-plan-entree"
                                  style={{ gridArea: "entree" }}
                                >
                                  <HiLocationMarker />
                                  <span>{layout.entree}</span>
                                </div>
                              )}
                              {dansPlan.map((a) => (
                                <div
                                  className={`li-bloc sens-${
                                    layout.sens?.[a.allee] || "h"
                                  } ${
                                    alleePorteArticle(a) ? "porte-article" : ""
                                  }`}
                                  style={{ gridArea: `a${a.allee}` }}
                                  key={a.allee}
                                >
                                  <div className="li-bloc-titre">
                                    <b>{a.allee}</b>
                                    <span>
                                      {layout.secteurs?.[a.allee] ||
                                        `${a.nbZones} zone${
                                          a.nbZones > 1 ? "s" : ""
                                        }`}
                                    </span>
                                  </div>
                                  <div className="li-bloc-zones">
                                    {a.zones.map(renderZone)}
                                  </div>
                                </div>
                              ))}
                            </div>
                            {horsPlan.length > 0 && (
                              <div className="li-allees li-hors-plan">
                                <div className="li-hors-plan-titre">
                                  Hors plan — allées absentes du plan papier
                                </div>
                                {horsPlan.map(renderAlleeRangee)}
                              </div>
                            )}
                          </>
                        ) : layout?.mezzanines ? (
                          /* ── DOCK : une mezzanine par allée, enchaînées
                              dans l'ordre du parcours (MEZZ A → B → C …),
                              comme sur les pages du plan papier. ── */
                          <div className="li-mezzanines">
                            {empl.allees.map((a, i) => (
                              <React.Fragment key={a.allee}>
                                {i > 0 && (
                                  <span
                                    className="li-mezz-fleche"
                                    aria-hidden="true"
                                  >
                                    ➜
                                  </span>
                                )}
                                <div
                                  className={`li-mezz ${
                                    alleePorteArticle(a) ? "porte-article" : ""
                                  }`}
                                >
                                  <div className="li-mezz-titre">
                                    <b>MEZZ {a.allee}</b>
                                    <span>
                                      {a.nbZones} zone
                                      {a.nbZones > 1 ? "s" : ""}
                                    </span>
                                  </div>
                                  <div className="li-mezz-zones">
                                    {a.zones.map(renderZone)}
                                  </div>
                                </div>
                              </React.Fragment>
                            ))}
                          </div>
                        ) : (
                          <div className="li-allees">
                            {empl.allees.map(renderAlleeRangee)}
                          </div>
                        )}
                      </section>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* ══ VUE SÉQUENCES : l'article au milieu de ses voisins de rayon ══ */}
          {sessionId && vue === "sequences" && (
            <>
              {/* Rappel des zones trouvées, en tête : la réponse courte. */}
              {!!zonesAffichees.length && (
                <div className="li-zones-resume">
                  {zonesAffichees.map((z) => (
                    <button
                      key={cleZone(z.zoneCode, z.zoneType)}
                      className="li-zone-pill"
                      onClick={() => {
                        setZoneFocus(cleZone(z.zoneCode, z.zoneType));
                        refsZones.current[
                          cleZone(z.zoneCode, z.zoneType)
                        ]?.scrollIntoView({
                          behavior: "smooth",
                          block: "center",
                        });
                      }}
                    >
                      <b>{z.zoneCode}</b>
                      <span>{z.zoneLibelle || "—"}</span>
                      <em>
                        {z.zoneType} · {fmtQte(z.totalQte)} compté
                        {Number(z.totalQte) > 1 ? "s" : ""}
                      </em>
                    </button>
                  ))}
                </div>
              )}

              <div className="li-occurrences">
                {occurrencesAffichees.map((o) => (
                  <div
                    className={`li-occ ${
                      zoneFocus === cleZone(o.zoneCode, o.zoneType)
                        ? "focus"
                        : ""
                    }`}
                    key={o.ligneId}
                    ref={(el) => {
                      // La première séquence de la zone sert d'ancre de scroll.
                      const k = cleZone(o.zoneCode, o.zoneType);
                      if (el && !refsZones.current[k]) refsZones.current[k] = el;
                    }}
                  >
                    <div className="li-occ-head">
                      <div className="li-occ-zone">
                        <span className="li-occ-code">{o.zoneCode}</span>
                        <span className="li-occ-lib">
                          {o.zoneLibelle || "—"}
                        </span>
                        <span className="li-occ-empl">{o.zoneType}</span>
                        {LIBELLE_SOURCE[o.source] && (
                          <span className="li-occ-source">
                            {LIBELLE_SOURCE[o.source]}
                          </span>
                        )}
                      </div>
                      <div className="li-occ-meta">
                        {[o.agentNom, o.bipeAt ? fmtDateHeure(o.bipeAt) : ""]
                          .filter(Boolean)
                          .join(" · ")}
                      </div>
                    </div>
                    {/* Les voisins de scan, dans l'ordre du rayon. La
                        position relative (−3…+3) dit à l'agent de combien
                        d'articles se décaler sur l'étagère. */}
                    <ol className="li-voisins">
                      {o.voisins.map((v) => {
                        const delta = (v.ordre || 0) - (o.ordre || 0);
                        return (
                          <li
                            key={`${o.ligneId}-${v.ordre}`}
                            className={v.cible ? "cible" : ""}
                          >
                            <span className="li-v-pos">
                              {v.cible ? (
                                <HiLocationMarker />
                              ) : delta > 0 ? (
                                `+${delta}`
                              ) : (
                                `−${Math.abs(delta)}`
                              )}
                            </span>
                            {/* Vignette (15/12/2026) : reconnaître le voisin
                                des yeux plutôt que lire sa désignation. */}
                            {vignette(v)}
                            <span className="li-v-infos">
                              <span className="li-v-des">
                                {v.designation || "—"}
                              </span>
                              <span className="li-v-codes">
                                <em>NART</em> {v.nart || "—"}
                                {v.gencod && (
                                  <>
                                    <em>GENCODE</em> {v.gencod}
                                  </>
                                )}
                              </span>
                            </span>
                            <span className="li-v-qte">{fmtQte(v.qteScan)}</span>
                          </li>
                        );
                      })}
                    </ol>
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
};

export default AdminLocalisationInventaireScreen;
