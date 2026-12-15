// ─────────────────────────────────────────────────────────────────────────────
// ZONE DE DANGER (07/12/2026, demande client) — réunit TOUTES les actions de
// SUPPRESSION des modules d'inventaire, retirées de leurs écrans d'origine
// pour qu'aucune suppression accidentelle ne compromette un inventaire en
// cours. Réservé au SUPER-admin : la route est gardée par <SuperAdminRoute>,
// l'onglet par le flag `superAdminOnly` du menu, et chaque route serveur par
// le middleware `superAdmin` — la vraie protection est côté serveur.
//
// Actions réunies ici (et nulle part ailleurs) :
//   1. Annuler l'inventaire ACTIF (table rase de la session)        [Progression]
//   2. Recommencer une zone (table rase du comptage d'UNE zone)     [Détail des bipages]
//   3. Supprimer un bipage, ou UNE PARTIE de ses lignes (déroulé,
//      cases à cocher — 08/12/2026)                                 [Suivi bipage]
//   4. Supprimer un IMPORT proforma / Excel (un document précis sur une zone,
//      ou tous les imports d'une zone) — ajouté le 08/12/2026
//   5. Supprimer un bilan de clôture                                [Bilans]
//   6. Supprimer un inventaire ARCHIVÉ (cascade complète)           [Progression + Localisation]
//
// ⚠️ La suppression des FICHES DE CONTRÔLE (et leur PDF) a été RETIRÉE de cet
// écran le 08/12/2026 (demande client) : la route serveur superAdmin existe
// toujours, aucun écran ne l'appelle.
//
// DÉPLACER LE COMPTAGE d'une zone vers une autre (08/12/2026, demande client —
// rayon rangé au mauvais emplacement) vit aussi ici : réétiquetage complet
// (collectes + imports + ajouts, provenances et agents conservés), la source
// se vide, la cible ADDITIONNE (comptage déplacé à la suite, marqué ajout).
// La SOURCE peut être un comptage ORPHELIN absent du snapshot (fiche de zone
// corrigée après coup) ; la CIBLE doit être une zone de l'inventaire.
//
// Bipages et imports sont présentés dans UNE vue « Comptages par zone »
// (08/12/2026, demande client) : chaque zone liste tout ce qui compose son
// comptage avec sa provenance — bipage collecteur normal, ajout (complément
// d'un second passage), import proforma ou Excel (comptage / déduction).
//
// La MISE À 0 (réversible) vit sur l'écran Suivi bipage ET ici — par bipage
// entier (flag `miseAZero` de la collecte) et, dans le déroulé, PAR LIGNE
// (`quantiteOrigine` conservée sur la ligne, action « Rétablir ») — ce n'est
// pas une suppression, la modale le dit et le mot à retaper reste exigé.
//
// Depuis le 08/12/2026 (2e demande client du jour), le CYCLE DE VIE vit aussi
// EXCLUSIVEMENT ici : RÉINITIALISER l'inventaire (archive + recréation avec
// les réglages de la session active — le formulaire complet d'init reste sur
// la Progression pour le PREMIER inventaire) et NEUTRALISER / réactiver une
// zone (réversible, l'état reste affiché sur la Progression). La Progression
// n'a plus aucune zone de danger.
//
// Restent sur leurs écrans (ce ne sont PAS des suppressions) : la purge
// d'AFFICHAGE des corrections d'écarts (trace conservée), la correction/
// suppression d'une ligne d'ajout contrôle (correction immédiate de SA
// saisie, même logique que la suppression de ligne sur le collecteur).
//
// Chaque action exige de RETAPER un mot (trigramme, code de zone…) — pas de
// window.confirm cliquable à l'aveugle.
// ─────────────────────────────────────────────────────────────────────────────
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useSelector } from "react-redux";
import {
  HiShieldExclamation,
  HiTrash,
  HiExclamation,
  HiRefresh,
  HiMinusCircle,
  HiReply,
  HiDocumentText,
  HiChevronDown,
  HiChevronRight,
  HiEye,
  HiEyeOff,
  HiSwitchHorizontal,
  HiArchive,
} from "react-icons/hi";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetMyEntreprisesQuery } from "../../slices/entrepriseApiSlice";
import { isSuperAdminClient } from "../../config/adminModules";
import {
  useGetActiveSessionQuery,
  useGetZoneHistoriqueQuery,
  useGetBilansInventaireQuery,
  useAnnulerInventaireZoneMutation,
  useDeleteZoneSessionMutation,
  useDeleteBilanInventaireMutation,
  useInitInventaireZoneMutation,
  useSetZoneNeutraliseeMutation,
} from "../../slices/inventaireZoneApiSlice";
import {
  useGetSuiviBipageQuery,
  useSupprimerBipageMutation,
  useSetMiseAZeroBipageMutation,
  useGetLignesBipageQuery,
  useLignesActionBipageMutation,
  useDeplacerComptageZoneMutation,
} from "../../slices/inventaireCollecteApiSlice";
import {
  useRecommencerZoneMutation,
  useGetImportsBipageQuery,
  useSupprimerImportsBipageMutation,
} from "../../slices/bipageApiSlice";
// (la suppression des fiches de contrôle a été RETIRÉE de cet écran le
// 08/12/2026, demande client — la route serveur superAdmin existe toujours)
import AideBulle from "../../components/ui/AideBulle/AideBulle";
// Feuille d'écarts COMPLÈTE (réglages, exports, stock figé, mode « Calcul des
// écarts » avec corrections) : DÉPLACÉE du Détail des bipages vers cet écran,
// en PREMIÈRE section (16/12/2026, demande client).
import FeuilleEcartsInventaire from "../../components/Admin/FeuilleEcartsInventaire";
import "./AdminDangerScreen.css";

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

// Quantités au mètre : 3 décimales max, zéros de fin supprimés.
const fmtQte = (n) => {
  const v = Number(n) || 0;
  return v.toFixed(3).replace(/\.?0+$/, "") || "0";
};

// Libellé d'un import : « Proforma 1234567 » ou « Excel comptage.xlsx »,
// suffixé du mode déduction.
const libelleImport = (i) =>
  `${i.source === "proforma" ? "Proforma" : "Excel"} ${i.sourceRef || "?"}${
    i.mode === "deduction" ? " (déduction)" : ""
  }`;

// ── Détail DÉROULÉ d'un bipage : ses lignes, avec actions PARTIELLES ───────
// Cases à cocher + trois actions (supprimer / mettre à 0 / rétablir) sur la
// sélection seulement — le reste du bipage n'est pas touché, la zone est
// recomposée côté serveur. Les actions passent par la MÊME modale de
// confirmation que le reste de l'écran (mot = code de zone).
const DetailLignesBipage = ({
  bipage,
  data,
  enChargement,
  cochees,
  setCochees,
  occupe,
  demander,
  lancerAction,
}) => {
  const lignes = data?.lignes || [];
  // Actions possibles : bipage déposé et non supprimé (mêmes règles que le
  // serveur — un bipage en cours n'a pas encore déposé ses lignes).
  const actionsPossibles = !bipage.annulee && bipage.status === "exporte";
  const toutesCochees =
    lignes.length > 0 && lignes.every((l) => cochees.includes(l._id));
  const nbRetablissables = lignes.filter(
    (l) => cochees.includes(l._id) && l.quantiteOrigine !== null,
  ).length;

  const cocher = (id) =>
    setCochees((s) =>
      s.includes(id) ? s.filter((x) => x !== id) : [...s, id],
    );

  const confirmerAction = (action) => {
    const n = cochees.length;
    const libelles = {
      supprimer: {
        titre: `Supprimer ${n} ligne(s) du bipage de « ${bipage.zoneCode} »`,
        pertes: [
          `${n} ligne(s) retirée(s) du comptage, du détail et des écarts`,
          "le reste du bipage est conservé, la zone est recomposée",
        ],
      },
      zero: {
        titre: `Mettre à 0 ${n} ligne(s) du bipage de « ${bipage.zoneCode} »`,
        intro:
          "Action RÉVERSIBLE (les quantités d'origine sont conservées) — elle va :",
        pertes: [
          `garder ${n} ligne(s) visibles avec une quantité NULLE`,
          "recomposer la zone et régénérer sa fiche (à réimprimer)",
        ],
        verbe: "Mettre à 0",
        reversible: true,
      },
      retablir: {
        titre: `Rétablir ${nbRetablissables} ligne(s) du bipage de « ${bipage.zoneCode} »`,
        intro: "Action RÉVERSIBLE — elle va :",
        pertes: [
          "rétablir la quantité d'origine des lignes cochées mises à 0",
          "recomposer la zone et régénérer sa fiche (à réimprimer)",
        ],
        verbe: "Rétablir les quantités",
        reversible: true,
      },
    };
    demander({
      ...libelles[action],
      mot: bipage.zoneCode,
      action: () => lancerAction(action),
    });
  };

  if (enChargement || !data) {
    return <p className="dz-vide">Chargement des lignes…</p>;
  }
  if (!lignes.length) {
    return <p className="dz-vide">Ce bipage n'a aucune ligne.</p>;
  }

  return (
    <div className="dz-lignes">
      {actionsPossibles ? (
        <div className="dz-lignes-actions">
          <label className="dz-lignes-tout">
            <input
              type="checkbox"
              checked={toutesCochees}
              onChange={() =>
                setCochees(toutesCochees ? [] : lignes.map((l) => l._id))
              }
            />
            Tout cocher
          </label>
          <span className="dz-lignes-compteur">
            {cochees.length} ligne{cochees.length > 1 ? "s" : ""} cochée
            {cochees.length > 1 ? "s" : ""}
          </span>
          <button
            type="button"
            className="dz-btn-mini dz-btn-mini-warn"
            disabled={occupe || !cochees.length}
            title="Mettre les lignes cochées à 0 (réversible : la quantité d'origine est conservée)"
            onClick={() => confirmerAction("zero")}
          >
            <HiMinusCircle aria-hidden="true" /> Mettre à 0…
          </button>
          <button
            type="button"
            className="dz-btn-mini dz-btn-mini-retablir"
            disabled={occupe || !nbRetablissables}
            title="Rétablir la quantité d'origine des lignes cochées mises à 0"
            onClick={() => confirmerAction("retablir")}
          >
            <HiReply aria-hidden="true" /> Rétablir…
          </button>
          <button
            type="button"
            className="dz-btn-mini"
            disabled={occupe || !cochees.length}
            title="Supprimer les lignes cochées (le reste du bipage est conservé)"
            onClick={() => confirmerAction("supprimer")}
          >
            <HiTrash aria-hidden="true" /> Supprimer…
          </button>
        </div>
      ) : (
        <p className="dz-vide">
          {bipage.annulee
            ? "Bipage supprimé : lignes en lecture seule."
            : "Bipage encore en cours sur le collecteur : lignes en lecture seule jusqu'au dépôt."}
        </p>
      )}
      <table className="dz-table dz-table-lignes">
        <thead>
          <tr>
            <th aria-label="Sélection" />
            <th>NL</th>
            <th>Code bipé</th>
            <th>NART</th>
            <th>Désignation</th>
            <th>Qté</th>
            <th>Heure</th>
          </tr>
        </thead>
        <tbody>
          {lignes.map((l) => (
            <tr
              key={l._id}
              className={l.quantiteOrigine !== null ? "dz-ligne-zero" : ""}
            >
              <td>
                {actionsPossibles && (
                  <input
                    type="checkbox"
                    checked={cochees.includes(l._id)}
                    onChange={() => cocher(l._id)}
                  />
                )}
              </td>
              <td>{l.n}</td>
              <td className="dz-fichier">{l.codeScanne || l.gencod || "—"}</td>
              <td className="dz-fichier">{l.nart || "—"}</td>
              <td>
                {l.designation || (l.isUnknown ? "Article non trouvé" : "—")}
              </td>
              <td>
                {fmtQte(l.quantite)}
                {l.quantiteOrigine !== null && (
                  <span
                    className="dz-badge-zero"
                    title="Ligne mise à 0 — réversible via « Rétablir »"
                  >
                    origine {fmtQte(l.quantiteOrigine)}
                  </span>
                )}
              </td>
              <td>
                {l.scannedAt
                  ? new Date(l.scannedAt).toLocaleTimeString("fr-FR", {
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : "—"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
};

const AdminDangerScreen = () => {
  const { userInfo } = useSelector((state) => state.auth);
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data: entreprises } = useGetMyEntreprisesQuery();
  const entrepriseObj = entreprises?.find((e) => e._id === entrepriseId);

  // Données (toutes en lecture seule tant qu'aucune action n'est confirmée).
  // Formes des réponses : active → { active, progress } ; historique →
  // { sessions } ; bilans → { active, bilans } ; suivi → { bipages,
  // sessions } ; fiches → { fiches } (mêmes lectures que leurs écrans).
  const { data: activeData } = useGetActiveSessionQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const { data: historiqueData } = useGetZoneHistoriqueQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const { data: bilansData } = useGetBilansInventaireQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const { data: suiviData } = useGetSuiviBipageQuery(
    { entrepriseId },
    { skip: !entrepriseId },
  );
  // Imports proformas / Excel de l'inventaire actif (un par document × zone ×
  // mode) : { active, imports }.
  const { data: importsData } = useGetImportsBipageQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const bilans = bilansData?.bilans || [];

  const [annulerInventaire, { isLoading: annulation }] =
    useAnnulerInventaireZoneMutation();
  const [recommencerZone, { isLoading: recommencement }] =
    useRecommencerZoneMutation();
  const [supprimerBipage, { isLoading: suppressionBipage }] =
    useSupprimerBipageMutation();
  const [deleteBilan, { isLoading: suppressionBilan }] =
    useDeleteBilanInventaireMutation();
  const [deleteSession, { isLoading: suppressionSession }] =
    useDeleteZoneSessionMutation();
  const [setMiseAZero, { isLoading: miseAZeroEnCours }] =
    useSetMiseAZeroBipageMutation();
  const [supprimerImports, { isLoading: suppressionImports }] =
    useSupprimerImportsBipageMutation();
  const [lignesAction, { isLoading: actionLignesEnCours }] =
    useLignesActionBipageMutation();
  // Réinitialisation : archive l'inventaire en cours et en recrée un avec
  // les MÊMES réglages (zones, dossier, sélection de proformas, date cible) —
  // repris de la session active, le formulaire d'init reste sur Progression.
  const [initInventaire, { isLoading: reinitialisation }] =
    useInitInventaireZoneMutation();
  const [setZoneNeutralisee, { isLoading: neutralisation }] =
    useSetZoneNeutraliseeMutation();
  const [deplacerComptage, { isLoading: deplacement }] =
    useDeplacerComptageZoneMutation();
  const occupe =
    annulation ||
    recommencement ||
    suppressionBipage ||
    miseAZeroEnCours ||
    suppressionImports ||
    actionLignesEnCours ||
    reinitialisation ||
    neutralisation ||
    deplacement ||
    suppressionBilan ||
    suppressionSession;

  // ── Confirmation : une modale unique, le mot attendu doit être RETAPÉ ──
  // { titre, pertes: [..], mot, action: async () => {} }
  const [confirmation, setConfirmation] = useState(null);
  const [saisie, setSaisie] = useState("");
  const [message, setMessage] = useState(null); // { type: "ok"|"err", texte }
  const [rechercheComptage, setRechercheComptage] = useState("");
  // Groupes de zones REPLIABLES (section Comptages, 08/12/2026) : sur un gros
  // inventaire la table est interminable — chaque bandeau de zone se replie.
  const [zonesRepliees, setZonesRepliees] = useState(() => new Set());
  const basculerZonePli = (cle) =>
    setZonesRepliees((prev) => {
      const n = new Set(prev);
      if (n.has(cle)) n.delete(cle);
      else n.add(cle);
      return n;
    });
  const [zoneARecommencer, setZoneARecommencer] = useState("");
  // Zone à neutraliser / réactiver (clé « code||type »).
  const [zoneANeutraliser, setZoneANeutraliser] = useState("");
  // Déplacement de comptage : zone SOURCE (parmi celles qui portent du
  // comptage) et zone CIBLE (parmi celles de l'inventaire).
  const [deplacerSourceCle, setDeplacerSourceCle] = useState("");
  const [deplacerCibleCle, setDeplacerCibleCle] = useState("");
  // Bipage DÉROULÉ (détail de ses lignes) + lignes cochées pour une action
  // partielle (supprimer / mettre à 0 / rétablir). Un seul déroulé à la fois.
  const [bipageDeroule, setBipageDeroule] = useState(null);
  const [lignesCochees, setLignesCochees] = useState([]);

  // Lignes du bipage déroulé — chargées à la demande, invalidées par les
  // actions (le détail reflète la recomposition sans re-clic).
  const { data: lignesData, isFetching: lignesEnChargement } =
    useGetLignesBipageQuery(
      { entrepriseId, id: bipageDeroule },
      { skip: !entrepriseId || !bipageDeroule },
    );

  const derouler = (id) => {
    setBipageDeroule((cur) => (cur === id ? null : id));
    setLignesCochees([]);
  };

  const demander = (conf) => {
    setSaisie("");
    setMessage(null);
    setConfirmation(conf);
  };
  const fermer = () => {
    setConfirmation(null);
    setSaisie("");
  };
  const executer = async () => {
    if (!confirmation) return;
    if (saisie.trim().toUpperCase() !== confirmation.mot.toUpperCase()) return;
    try {
      await confirmation.action();
      setMessage({ type: "ok", texte: `${confirmation.titre} : fait.` });
    } catch (e) {
      setMessage({
        type: "err",
        texte: e?.data?.message || e?.error || "L'action a échoué.",
      });
    }
    fermer();
  };

  const trigramme = (entrepriseObj?.trigramme || "SUPPRIMER").toUpperCase();
  const sessionActive = activeData?.active || null;

  // Zones de la session active (pour « Recommencer une zone » et la
  // neutralisation)
  const zonesActives = useMemo(() => {
    const zones = sessionActive?.zones || [];
    return [...zones].sort((a, b) =>
      String(a.code).localeCompare(String(b.code)),
    );
  }, [sessionActive]);
  const zoneNeutra = useMemo(
    () =>
      zonesActives.find(
        (z) => `${z.code}||${z.type || ""}` === zoneANeutraliser,
      ) || null,
    [zonesActives, zoneANeutraliser],
  );

  // ── Comptages PAR ZONE : bipages collecteur + imports réunis ───────────
  // La question du terrain est « qu'est-ce qui compose le comptage de CETTE
  // zone, et d'où vient chaque partie ? » — bipage normal, ajout (complément)
  // ou import proforma/Excel. Une seule vue, groupée par zone, entrées
  // chronologiques.
  const imports = useMemo(() => importsData?.imports || [], [importsData]);
  const comptagesParZone = useMemo(() => {
    const q = rechercheComptage.trim().toLowerCase();
    const groupes = new Map();
    const assurer = (zoneCode, zoneType, libelle = "") => {
      const cle = `${zoneCode}||${zoneType || ""}`;
      let g = groupes.get(cle);
      if (!g) {
        g = {
          cle,
          zoneCode,
          zoneType: zoneType || "",
          libelle,
          entrees: [],
          nbBipages: 0,
          nbImports: 0,
        };
        groupes.set(cle, g);
      }
      if (libelle && !g.libelle) g.libelle = libelle;
      return g;
    };
    // TOUTES les zones de l'inventaire actif apparaissent, même SANS comptage
    // (16/12/2026, demande client) : le code de zone ouvre la page Danger du
    // détail de ses bipages. Sous filtre, une zone vide n'est retenue que si
    // son code / type / libellé correspond.
    for (const z of zonesActives) {
      if (
        q &&
        !`${z.code} ${z.type || ""} ${z.libelle || ""}`
          .toLowerCase()
          .includes(q)
      )
        continue;
      assurer(z.code, z.type, z.libelle || "");
    }
    const pousser = (entree) => {
      if (q && !entree.texteRecherche.toLowerCase().includes(q)) return;
      const g = assurer(entree.zoneCode, entree.zoneType);
      g.entrees.push(entree);
      if (entree.genre === "import") g.nbImports += 1;
      else g.nbBipages += 1;
    };
    for (const b of suiviData?.bipages || []) {
      pousser({
        genre: "bipage",
        id: b._id,
        zoneCode: b.zoneCode,
        zoneType: b.zoneType || "",
        bipage: b,
        // Le suivi mappe exportedAt → finAt et createdAt → debutAt.
        date: b.finAt || b.debutAt,
        texteRecherche: `${b.zoneCode} ${b.zoneType || ""} ${b.agent?.nom || ""}`,
      });
    }
    for (const i of imports) {
      pousser({
        genre: "import",
        id: `${i.reference}|${i.zoneCode}|${i.zoneType}|${i.mode}`,
        zoneCode: i.zoneCode,
        zoneType: i.zoneType || "",
        imp: i,
        date: i.at,
        texteRecherche: `${i.zoneCode} ${i.zoneType || ""} ${i.sourceRef} ${
          i.tiers ?? ""
        } ${i.nomClient || ""} ${i.agentNom || ""} proforma excel`,
      });
    }
    const liste = [...groupes.values()];
    for (const g of liste) {
      g.entrees.sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
    }
    liste.sort(
      (a, b) =>
        a.zoneCode.localeCompare(b.zoneCode, "fr", { numeric: true }) ||
        a.zoneType.localeCompare(b.zoneType),
    );
    return liste;
  }, [suiviData, imports, rechercheComptage, zonesActives]);
  const totalComptages = comptagesParZone.reduce(
    (s, g) => s + g.entrees.length,
    0,
  );

  // Zones qui PORTENT du comptage (bipages non supprimés + imports) : la liste
  // des SOURCES du déplacement. Indépendante du snapshot : un comptage devenu
  // ORPHELIN (la fiche de zone a changé d'emplacement APRÈS les bipages) doit
  // rester déplaçable — c'est précisément le cas à réparer.
  const zonesAvecComptage = useMemo(() => {
    const parCle = new Map();
    const pousser = (code, type) => {
      const cle = `${code}||${type || ""}`;
      const z = parCle.get(cle) || {
        cle,
        zoneCode: code,
        zoneType: type || "",
        nb: 0,
      };
      z.nb += 1;
      parCle.set(cle, z);
    };
    for (const b of suiviData?.bipages || []) {
      if (b.annulee) continue;
      pousser(b.zoneCode, b.zoneType);
    }
    for (const i of imports) pousser(i.zoneCode, i.zoneType);
    return [...parCle.values()].sort((a, b) =>
      a.zoneCode.localeCompare(b.zoneCode, "fr", { numeric: true }),
    );
  }, [suiviData, imports]);
  const deplacerSource =
    zonesAvecComptage.find((z) => z.cle === deplacerSourceCle) || null;
  const deplacerCible =
    zonesActives.find(
      (z) => `${z.code}||${z.type || ""}` === deplacerCibleCle,
    ) || null;

  const historiqueArchives = useMemo(
    () =>
      (historiqueData?.sessions || []).filter((s) => s.statut !== "actif"),
    [historiqueData],
  );

  // Ceinture-bretelles : la route <SuperAdminRoute> empêche déjà d'arriver ici.
  if (!isSuperAdminClient(userInfo)) {
    return (
      <div className="dz-screen">
        <p className="dz-interdit">
          Écran réservé aux super-administrateurs (accès à toutes les
          entreprises).
        </p>
      </div>
    );
  }

  return (
    <div className="dz-screen">
      <header className="dz-entete">
        <h1>
          <HiShieldExclamation aria-hidden="true" /> Zone de danger — Inventaire
        </h1>
        <p className="dz-sous-titre">
          Toutes les suppressions d'inventaire sont réunies ici, et uniquement
          ici. Chaque action est <strong>irréversible</strong> (sauf mention
          contraire) et exige de retaper un mot de confirmation.
        </p>
        {sessionActive && (
          <div className="dz-bandeau-actif" role="alert">
            <HiExclamation aria-hidden="true" />
            Un inventaire est <strong>EN COURS</strong> :{" "}
            « {sessionActive.nom} ». Toute suppression ci-dessous peut
            compromettre son résultat — n'agissez qu'en connaissance de cause.
          </div>
        )}
        {!entrepriseId && (
          <p className="dz-vide">
            Sélectionnez une société dans l'en-tête pour commencer.
          </p>
        )}
        {message && (
          <p className={`dz-message dz-message-${message.type}`}>
            {message.texte}
          </p>
        )}
        {/* Sommaire : un clic amène à la section — l'écran est long, et
            chercher la bonne table au scroll faisait perdre le fil. */}
        {entrepriseId && (
          <nav className="dz-sommaire" aria-label="Sections de l'écran">
            {[
              ["dz-sec-ecarts", "Contrôle des écarts", null],
              ["dz-sec-actif", "Inventaire actif", null],
              ["dz-sec-comptages", "Comptages par zone", totalComptages],
              ["dz-sec-bilans", "Bilans", bilans.length],
              ["dz-sec-archives", "Archivés", historiqueArchives.length],
            ].map(([id, libelle, nb]) => (
              <button
                key={id}
                type="button"
                className="dz-chip"
                onClick={() =>
                  document
                    .getElementById(id)
                    ?.scrollIntoView({ behavior: "smooth", block: "start" })
                }
              >
                {libelle}
                {nb !== null && <span className="dz-chip-nb">{nb}</span>}
              </button>
            ))}
          </nav>
        )}
      </header>

      {entrepriseId && (
        <>
          {/* ── 0 · Contrôle des écarts — EN PREMIER (16/12/2026, demande
              client) : le bloc Feuille d'écarts complet, DÉPLACÉ du Détail
              des bipages (réglages du document, exports PDF/Excel, stock
              figé, et le mode « Calcul des écarts » avec correction des
              quantités ligne par ligne). Les routes serveur ne changent pas :
              seul l'écran qui héberge le bloc change. */}
          <section className="dz-section" id="dz-sec-ecarts">
            <h2>Contrôle des écarts</h2>
            <p>
              La feuille d'écarts de l'inventaire actif : réglages du document,
              exports PDF / Excel, stock figé, et le mode{" "}
              <b>« Calcul des écarts »</b> pour relire et corriger les
              quantités à l'écran avant impression. Bloc déplacé de l'écran
              Détail des bipages.
            </p>
            <FeuilleEcartsInventaire entrepriseId={entrepriseId} />
          </section>

          {/* ── 1 · Inventaire actif — CARTES D'ACTION par gravité
              (08/12/2026, refonte design) : ambre = réversible / réorganise,
              rouge = irréversible. La logique de chaque action est INCHANGÉE,
              seuls les habillages bougent ; les longues explications vivent
              derrière les bulles « ? ». */}
          <section className="dz-section" id="dz-sec-actif">
            <h2>
              Inventaire actif
              {sessionActive && (
                <span className="dz-sec-badge">{sessionActive.nom}</span>
              )}
            </h2>
            {!sessionActive ? (
              <p className="dz-vide">Aucun inventaire en cours.</p>
            ) : (
              <div className="dz-actions-grille">
                {/* Neutraliser / réactiver — RÉVERSIBLE. */}
                <div className="dz-carte dz-carte-warn">
                  <div className="dz-carte-head">
                    <h3>
                      <HiEyeOff aria-hidden="true" /> Neutraliser / réactiver
                      une zone
                    </h3>
                    <span className="dz-pill dz-pill-warn">réversible</span>
                  </div>
                  <p className="dz-carte-desc">
                    Sortir du comptage un rayon qui n'existe plus — rien n'est
                    supprimé.
                    <AideBulle titre="Que fait la neutralisation ?">
                      <p>
                        La zone sort de l'avancement, du récap et des écarts,
                        et ses coupons sont refusés au scan.
                      </p>
                      <p>
                        Ses phases et bipages sont intégralement conservés :
                        la réactiver rend tout tel quel.
                      </p>
                    </AideBulle>
                  </p>
                  <select
                    className="dz-select"
                    value={zoneANeutraliser}
                    onChange={(e) => setZoneANeutraliser(e.target.value)}
                    aria-label="Zone à neutraliser ou réactiver"
                  >
                    <option value="">— Choisir la zone —</option>
                    {zonesActives.map((z) => (
                      <option
                        key={`${z.code}||${z.type || ""}`}
                        value={`${z.code}||${z.type || ""}`}
                      >
                        {z.code}
                        {z.type ? ` · ${z.type}` : ""}
                        {z.libelle ? ` — ${z.libelle}` : ""}
                        {z.neutralisee ? " (neutralisée)" : ""}
                      </option>
                    ))}
                  </select>
                  <div className="dz-carte-pied">
                    <button
                      type="button"
                      className={zoneNeutra?.neutralisee ? "dz-btn-ok" : "dz-btn-warn"}
                      disabled={!zoneNeutra || occupe}
                      onClick={() =>
                        zoneNeutra &&
                        demander({
                          titre: zoneNeutra.neutralisee
                            ? `Réactiver la zone « ${zoneNeutra.code} »`
                            : `Neutraliser la zone « ${zoneNeutra.code} »`,
                          intro: "Action RÉVERSIBLE — elle va :",
                          pertes: zoneNeutra.neutralisee
                            ? [
                                "réintégrer la zone dans l'avancement, le récap et les écarts",
                                "réaccepter ses coupons au scan",
                                "ses phases et bipages ressortent tels quels",
                              ]
                            : [
                                "sortir la zone de l'avancement, du récap et des écarts",
                                "refuser ses coupons au scan",
                                "conserver intégralement ses phases et bipages (réactivable à tout moment)",
                              ],
                          mot: zoneNeutra.code,
                          verbe: zoneNeutra.neutralisee
                            ? "Réactiver"
                            : "Neutraliser",
                          reversible: true,
                          action: async () => {
                            await setZoneNeutralisee({
                              entrepriseId,
                              code: zoneNeutra.code,
                              emplacement: zoneNeutra.type || "",
                              neutralisee: !zoneNeutra.neutralisee,
                              confirmer: true,
                            }).unwrap();
                            setZoneANeutraliser("");
                          },
                        })
                      }
                    >
                      {zoneNeutra?.neutralisee ? (
                        <>
                          <HiEye aria-hidden="true" /> Réactiver…
                        </>
                      ) : (
                        <>
                          <HiEyeOff aria-hidden="true" /> Neutraliser…
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Déplacer le comptage — réorganisation (données conservées). */}
                <div className="dz-carte dz-carte-warn">
                  <div className="dz-carte-head">
                    <h3>
                      <HiSwitchHorizontal aria-hidden="true" /> Déplacer le
                      comptage d'une zone
                    </h3>
                    <span className="dz-pill dz-pill-warn">réorganisation</span>
                  </div>
                  <p className="dz-carte-desc">
                    Réétiqueter tout le comptage d'une zone vers une autre
                    (mauvais emplacement, mauvais code).
                    <AideBulle titre="Que fait le déplacement ?">
                      <p>
                        Bipages collecteur, imports proforma/Excel et ajouts de
                        la source sont réétiquetés vers la cible — provenances
                        et agents conservés.
                      </p>
                      <p>
                        La source se vide (fiche retirée, phase bipage remise à
                        zéro). Si la cible a déjà un comptage, le comptage
                        déplacé <b>s'ajoute à la suite</b> (marqué « ajout »,
                        doublons signalés D comme un re-bipage).
                      </p>
                    </AideBulle>
                  </p>
                  <div className="dz-deplacer-selects">
                    <select
                      className="dz-select"
                      value={deplacerSourceCle}
                      onChange={(e) => setDeplacerSourceCle(e.target.value)}
                      aria-label="Zone source (comptage à déplacer)"
                    >
                      <option value="">— Source (comptage à déplacer) —</option>
                      {zonesAvecComptage.map((z) => (
                        <option key={z.cle} value={z.cle}>
                          {z.zoneCode}
                          {z.zoneType ? ` · ${z.zoneType}` : ""} — {z.nb}{" "}
                          comptage{z.nb > 1 ? "s" : ""}
                        </option>
                      ))}
                    </select>
                    <HiSwitchHorizontal
                      aria-hidden="true"
                      className="dz-deplacer-fleche"
                    />
                    <select
                      className="dz-select"
                      value={deplacerCibleCle}
                      onChange={(e) => setDeplacerCibleCle(e.target.value)}
                      aria-label="Zone cible"
                    >
                      <option value="">— Cible (zone de l'inventaire) —</option>
                      {zonesActives
                        .filter(
                          (z) =>
                            `${z.code}||${z.type || ""}` !== deplacerSourceCle,
                        )
                        .map((z) => (
                          <option
                            key={`${z.code}||${z.type || ""}`}
                            value={`${z.code}||${z.type || ""}`}
                          >
                            {z.code}
                            {z.type ? ` · ${z.type}` : ""}
                            {z.libelle ? ` — ${z.libelle}` : ""}
                            {z.neutralisee ? " (neutralisée)" : ""}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div className="dz-carte-pied">
                    <button
                      type="button"
                      className="dz-btn-warn"
                      disabled={!deplacerSource || !deplacerCible || occupe}
                      onClick={() =>
                        deplacerSource &&
                        deplacerCible &&
                        demander({
                          titre: `Déplacer le comptage de « ${deplacerSource.zoneCode}${
                            deplacerSource.zoneType
                              ? ` (${deplacerSource.zoneType})`
                              : ""
                          } » vers « ${deplacerCible.code}${
                            deplacerCible.type ? ` (${deplacerCible.type})` : ""
                          } »`,
                          intro: "Cette action va :",
                          pertes: [
                            "réétiqueter vers la cible TOUT le comptage de la source (bipages collecteur, imports, ajouts) — provenances et agents conservés",
                            "si la cible porte déjà un comptage, le comptage déplacé S'AJOUTE à la suite (marqué « ajout », doublons D)",
                            "vider la zone source : fiche et fichiers retirés, phase bipage remise à zéro (papillonnage conservé)",
                            "régénérer la fiche de contrôle de la cible (à réimprimer depuis l'écran Fiches de contrôle)",
                          ],
                          mot: deplacerSource.zoneCode,
                          verbe: "Déplacer le comptage",
                          action: async () => {
                            await deplacerComptage({
                              entrepriseId,
                              source: {
                                code: deplacerSource.zoneCode,
                                type: deplacerSource.zoneType,
                              },
                              cible: {
                                code: deplacerCible.code,
                                type: deplacerCible.type || "",
                              },
                            }).unwrap();
                            setDeplacerSourceCle("");
                            setDeplacerCibleCle("");
                          },
                        })
                      }
                    >
                      <HiSwitchHorizontal aria-hidden="true" /> Déplacer…
                    </button>
                  </div>
                </div>

                {/* Recommencer une zone — IRRÉVERSIBLE. */}
                <div className="dz-carte dz-carte-danger">
                  <div className="dz-carte-head">
                    <h3>
                      <HiRefresh aria-hidden="true" /> Recommencer une zone
                    </h3>
                    <span className="dz-pill dz-pill-danger">irréversible</span>
                  </div>
                  <p className="dz-carte-desc">
                    Table rase du comptage d'UNE zone — elle redevient bipable.
                    <AideBulle titre="Ce qui est effacé">
                      <p>
                        Toutes les lignes bipées de la zone (tous agents), les
                        comptages importés (proformas / Excel, ajouts et
                        déductions), le statut imprimé et les fichiers
                        .DAT / PDF archivés.
                      </p>
                    </AideBulle>
                  </p>
                  <select
                    className="dz-select"
                    value={zoneARecommencer}
                    onChange={(e) => setZoneARecommencer(e.target.value)}
                    aria-label="Zone à recommencer"
                  >
                    <option value="">— Choisir la zone —</option>
                    {zonesActives.map((z) => (
                      <option key={`${z.code}||${z.type || ""}`} value={z.code}>
                        {z.code}
                        {z.type ? ` · ${z.type}` : ""}
                        {z.libelle ? ` — ${z.libelle}` : ""}
                      </option>
                    ))}
                  </select>
                  <div className="dz-carte-pied">
                    <button
                      type="button"
                      className="dz-btn-danger"
                      disabled={!zoneARecommencer || occupe}
                      onClick={() =>
                        demander({
                          titre: `Recommencer la zone « ${zoneARecommencer} »`,
                          pertes: [
                            "toutes les lignes bipées de la zone (tous agents)",
                            "les comptages importés (proformas / Excel, ajouts et déductions)",
                            "le statut imprimé et les fichiers .DAT / PDF archivés",
                          ],
                          mot: zoneARecommencer,
                          action: async () => {
                            await recommencerZone({
                              entrepriseId,
                              zoneCode: zoneARecommencer,
                            }).unwrap();
                            setZoneARecommencer("");
                          },
                        })
                      }
                    >
                      <HiRefresh aria-hidden="true" /> Recommencer…
                    </button>
                  </div>
                </div>

                {/* Réinitialiser — IRRÉVERSIBLE (archive + recrée, réglages
                    repris de la session active). */}
                <div className="dz-carte dz-carte-danger">
                  <div className="dz-carte-head">
                    <h3>
                      <HiArchive aria-hidden="true" /> Réinitialiser
                      l'inventaire
                    </h3>
                    <span className="dz-pill dz-pill-danger">irréversible</span>
                  </div>
                  <p className="dz-carte-desc">
                    Archiver « {sessionActive.nom} » et repartir de zéro —
                    mêmes zones, mêmes réglages.
                    <AideBulle titre="Que fait la réinitialisation ?">
                      <p>
                        L'inventaire en cours est archivé (bilan de clôture
                        conservé, consultable dans l'historique) et un nouveau
                        est recréé à partir des zones actuelles.
                      </p>
                      <p>
                        Les réglages sont repris tels quels : dossier{" "}
                        {sessionActive.destination === "collect_sec"
                          ? "collect_sec"
                          : "partage STOCK"}
                        , sélection de proformas et date cible. L'avancement,
                        le scan des coupons et les dépôts repartent de zéro.
                      </p>
                    </AideBulle>
                  </p>
                  <div className="dz-carte-pied">
                    <button
                      type="button"
                      className="dz-btn-danger"
                      disabled={occupe}
                      onClick={() =>
                        demander({
                          titre: `Réinitialiser l'inventaire « ${sessionActive.nom} »`,
                          intro: "Cette action va :",
                          pertes: [
                            "archiver l'inventaire en cours (bilan de clôture conservé, consultable dans l'historique)",
                            "faire repartir de zéro l'avancement, le scan des coupons et les dépôts des collecteurs",
                            "recréer un inventaire avec les mêmes zones et les mêmes réglages (dossier, proformas, date cible)",
                          ],
                          mot: trigramme,
                          verbe: "Réinitialiser",
                          action: async () => {
                            await initInventaire({
                              entrepriseId,
                              filtreProformas: {
                                dateDebut:
                                  sessionActive.filtreProformas?.dateDebut ||
                                  "",
                                dateFin:
                                  sessionActive.filtreProformas?.dateFin || "",
                                clients:
                                  sessionActive.filtreProformas?.clients || "",
                              },
                              destination:
                                sessionActive.destination || "rcommun",
                              dateCible: sessionActive.dateCible || null,
                            }).unwrap();
                          },
                        })
                      }
                    >
                      <HiArchive aria-hidden="true" /> Réinitialiser…
                    </button>
                  </div>
                </div>

                {/* Annuler l'inventaire — LA table rase, carte pleine largeur. */}
                <div className="dz-carte dz-carte-danger dz-carte-large">
                  <div className="dz-carte-head">
                    <h3>
                      <HiTrash aria-hidden="true" /> Annuler l'inventaire
                      « {sessionActive.nom} »
                    </h3>
                    <span className="dz-pill dz-pill-danger">irréversible</span>
                  </div>
                  <p className="dz-carte-desc">
                    Table rase complète de la session : zones, bipages, fiches
                    de contrôle, dossier de dépôt et miroir FTP.
                  </p>
                  <div className="dz-carte-pied">
                    <button
                      type="button"
                      className="dz-btn-danger"
                      disabled={occupe}
                      onClick={() =>
                        demander({
                          titre: `Annuler l'inventaire « ${sessionActive.nom} »`,
                          pertes: [
                            "toutes les zones et leurs phases",
                            "tous les bipages de la session",
                            "les fiches de contrôle et les fichiers .DAT / PDF",
                            "le dossier de dépôt et le miroir FTP",
                          ],
                          mot: trigramme,
                          action: async () => {
                            await annulerInventaire(entrepriseId).unwrap();
                          },
                        })
                      }
                    >
                      <HiTrash aria-hidden="true" /> Annuler l'inventaire…
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* ── 2 · Comptages par zone (bipages collecteur + imports) ── */}
          <section className="dz-section" id="dz-sec-comptages">
            <h2>Comptages de l'inventaire actif — par zone</h2>
            <p>
              Tout ce qui compose le comptage de chaque zone, avec sa
              provenance : <b>bipage collecteur</b> (normal ou ajout d'un
              second passage) et <b>import</b> (proforma ou fichier Excel,
              comptage ou déduction). Déroulez un bipage pour n'agir que sur
              une partie de ses lignes. Supprimer un comptage recompose la
              zone et régénère sa fiche (à réimprimer depuis l'écran Fiches de
              contrôle) ; la mise à 0 — <strong>réversible</strong> — conserve
              les lignes avec une quantité nulle. Toutes les zones de
              l'inventaire sont listées, même sans comptage —{" "}
              <b>cliquez le code d'une zone</b> pour ouvrir sa page Danger
              (tous ses bipages, lignes dépliées, suppression ligne par ligne).
            </p>
            <div className="dz-comptages-outils">
              <input
                className="dz-recherche"
                placeholder="Filtrer par zone, agent, n° proforma, client…"
                value={rechercheComptage}
                onChange={(e) => setRechercheComptage(e.target.value)}
              />
              <button
                type="button"
                className="dz-btn-retour dz-plier-tout"
                onClick={() =>
                  setZonesRepliees((prev) =>
                    prev.size
                      ? new Set()
                      : new Set(comptagesParZone.map((g) => g.cle)),
                  )
                }
                title="Replier ou déplier tous les bandeaux de zone"
              >
                {zonesRepliees.size ? "Tout déplier" : "Tout replier"}
              </button>
            </div>
            {!comptagesParZone.length ? (
              <p className="dz-vide">
                {rechercheComptage.trim()
                  ? "Aucune zone ni comptage ne correspond au filtre."
                  : "Aucune zone sur l'inventaire actif."}
              </p>
            ) : (
              <div className="dz-table-wrap">
              <table className="dz-table">
                <thead>
                  <tr>
                    <th>Provenance</th>
                    <th>Agent / vendeur</th>
                    <th>Articles</th>
                    <th>Unités</th>
                    <th>Date</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {comptagesParZone.map((g) => (
                    <Fragment key={g.cle}>
                      {/* En-tête de zone REPLIABLE : composition + suppression
                          de TOUS ses imports en une action. */}
                      <tr className="dz-zone-row">
                        <td
                          colSpan={5}
                          className="dz-zone-pliable"
                          onClick={() => basculerZonePli(g.cle)}
                          title={
                            zonesRepliees.has(g.cle)
                              ? "Déplier la zone"
                              : "Replier la zone"
                          }
                        >
                          {zonesRepliees.has(g.cle) ? (
                            <HiChevronRight aria-hidden="true" />
                          ) : (
                            <HiChevronDown aria-hidden="true" />
                          )}{" "}
                          Zone{" "}
                          {/* Le code ouvre la page Danger de la zone (détail
                              des bipages, suppression ligne par ligne) —
                              stopPropagation pour ne pas replier le bandeau. */}
                          <Link
                            className="dz-zone-lien"
                            to={`/admin/danger/zone/${encodeURIComponent(g.zoneCode)}${
                              g.zoneType
                                ? `?type=${encodeURIComponent(g.zoneType)}`
                                : ""
                            }`}
                            title="Ouvrir la page Danger de cette zone : tous ses bipages, lignes dépliées"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {g.zoneCode}
                          </Link>
                          {g.zoneType ? ` (${g.zoneType})` : ""}
                          {g.libelle ? ` · ${g.libelle}` : ""} —{" "}
                          {g.entrees.length
                            ? `${g.nbBipages} bipage${g.nbBipages > 1 ? "s" : ""} collecteur · ${g.nbImports} import${g.nbImports > 1 ? "s" : ""}`
                            : "aucun comptage"}
                        </td>
                        <td className="dz-cell-actions">
                          {g.nbImports > 0 && (
                            <button
                              type="button"
                              className="dz-btn-mini"
                              title={`Supprimer les ${g.nbImports} import(s) de cette zone (les bipages collecteur sont conservés)`}
                              disabled={occupe}
                              onClick={() =>
                                demander({
                                  titre: `Supprimer les ${g.nbImports} import(s) de la zone « ${g.zoneCode} »${
                                    g.zoneType ? ` (${g.zoneType})` : ""
                                  }`,
                                  pertes: [
                                    "toutes les lignes importées (proformas et Excel, ajouts et déductions) de cette zone",
                                    "la fiche de contrôle des imports de la zone (régénérée ou retirée)",
                                    "les bipages collecteur de la zone sont conservés",
                                  ],
                                  mot: g.zoneCode,
                                  action: async () => {
                                    await supprimerImports({
                                      entrepriseId,
                                      zoneCode: g.zoneCode,
                                      zoneType: g.zoneType,
                                    }).unwrap();
                                  },
                                })
                              }
                            >
                              <HiTrash aria-hidden="true" /> imports
                            </button>
                          )}
                        </td>
                      </tr>

                      {!zonesRepliees.has(g.cle) &&
                      g.entrees.map((e) =>
                        e.genre === "bipage" ? (
                          <Fragment key={e.id}>
                            <tr
                              className={
                                bipageDeroule === e.bipage._id
                                  ? "dz-tr-ouvert"
                                  : ""
                              }
                            >
                              <td>
                                <button
                                  type="button"
                                  className="dz-btn-derouler"
                                  title="Dérouler les lignes de ce bipage"
                                  aria-expanded={bipageDeroule === e.bipage._id}
                                  onClick={() => derouler(e.bipage._id)}
                                >
                                  {bipageDeroule === e.bipage._id ? (
                                    <HiChevronDown aria-hidden="true" />
                                  ) : (
                                    <HiChevronRight aria-hidden="true" />
                                  )}
                                </button>
                                <span
                                  className={`dz-prov dz-prov-bipage${
                                    e.bipage.estComplement
                                      ? " dz-prov-ajout"
                                      : ""
                                  }`}
                                >
                                  {e.bipage.estComplement
                                    ? "Ajout collecteur"
                                    : "Bipage collecteur"}
                                </span>
                                {e.bipage.status !== "exporte" && (
                                  <span className="dz-badge-annule">
                                    en cours
                                  </span>
                                )}
                                {e.bipage.miseAZero && !e.bipage.annulee && (
                                  <span className="dz-badge-zero">mis à 0</span>
                                )}
                              </td>
                              <td>{e.bipage.agent?.nom || "—"}</td>
                              <td>{e.bipage.totalArticles ?? "—"}</td>
                              <td>{fmtQte(e.bipage.totalQuantite ?? 0)}</td>
                              <td>{fmtDate(e.date)}</td>
                              <td className="dz-cell-actions">
                                {e.bipage.annulee ? (
                                  <span className="dz-badge-annule">
                                    supprimé
                                  </span>
                                ) : (
                                  <>
                                    {/* Mise à 0 (réversible) : seulement un
                                        bipage DÉPOSÉ — un bipage en cours n'a
                                        pas encore de lignes. */}
                                    {e.bipage.status === "exporte" && (
                                      <button
                                        type="button"
                                        className={`dz-btn-mini dz-btn-mini-warn${
                                          e.bipage.miseAZero
                                            ? " dz-btn-mini-retablir"
                                            : ""
                                        }`}
                                        title={
                                          e.bipage.miseAZero
                                            ? "Annuler la mise à 0 : rétablir les quantités d'origine"
                                            : "Mettre ce bipage à 0 (réversible) : lignes conservées, quantités nulles"
                                        }
                                        disabled={occupe}
                                        onClick={() =>
                                          demander({
                                            titre: e.bipage.miseAZero
                                              ? `Rétablir le bipage de « ${e.bipage.zoneCode} »${
                                                  e.bipage.agent?.nom
                                                    ? ` (${e.bipage.agent.nom})`
                                                    : ""
                                                }`
                                              : `Mettre à 0 le bipage de « ${e.bipage.zoneCode} »${
                                                  e.bipage.agent?.nom
                                                    ? ` (${e.bipage.agent.nom})`
                                                    : ""
                                                }`,
                                            intro: e.bipage.miseAZero
                                              ? "Action RÉVERSIBLE — elle va :"
                                              : "Action RÉVERSIBLE (les quantités d'origine sont conservées) — elle va :",
                                            pertes: e.bipage.miseAZero
                                              ? [
                                                  "rétablir les quantités d'origine de ce bipage",
                                                  "recomposer la zone et régénérer sa fiche (à réimprimer)",
                                                ]
                                              : [
                                                  "garder ses lignes visibles avec une quantité NULLE",
                                                  "recomposer la zone et régénérer sa fiche (à réimprimer)",
                                                ],
                                            mot: e.bipage.zoneCode,
                                            verbe: e.bipage.miseAZero
                                              ? "Rétablir les quantités"
                                              : "Mettre à 0",
                                            reversible: true,
                                            action: async () => {
                                              await setMiseAZero({
                                                entrepriseId,
                                                id: e.bipage._id,
                                                actif: !e.bipage.miseAZero,
                                              }).unwrap();
                                            },
                                          })
                                        }
                                      >
                                        {e.bipage.miseAZero ? (
                                          <HiReply aria-hidden="true" />
                                        ) : (
                                          <HiMinusCircle aria-hidden="true" />
                                        )}
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="dz-btn-mini"
                                      title="Supprimer ce bipage entier"
                                      disabled={occupe}
                                      onClick={() =>
                                        demander({
                                          titre: `Supprimer le bipage de « ${e.bipage.zoneCode} »${
                                            e.bipage.agent?.nom
                                              ? ` (${e.bipage.agent.nom})`
                                              : ""
                                          }`,
                                          // Une ouverture EN COURS n'a encore rien
                                          // déposé : vide, elle est supprimée sans
                                          // trace ; avec des lignes, elles sont
                                          // perdues (le collecteur ne pourra plus
                                          // la déposer).
                                          pertes:
                                            e.bipage.status !== "exporte"
                                              ? !e.bipage.totalArticles
                                                ? [
                                                    "cette ouverture de zone (aucun article bipé) disparaît du suivi, sans trace",
                                                    "la zone est libérée pour les autres agents",
                                                  ]
                                                : [
                                                    `${e.bipage.totalArticles} ligne(s) bipée(s) mais non déposée(s) : le collecteur ne pourra plus les déposer`,
                                                    "la zone est libérée pour les autres agents",
                                                  ]
                                              : [
                                                  `${e.bipage.totalArticles ?? "?"} ligne(s) retirée(s) du détail et des écarts`,
                                                  "la zone est recomposée sans ce bipage",
                                                ],
                                          mot: e.bipage.zoneCode,
                                          action: async () => {
                                            await supprimerBipage({
                                              entrepriseId,
                                              id: e.bipage._id,
                                            }).unwrap();
                                          },
                                        })
                                      }
                                    >
                                      <HiTrash aria-hidden="true" />
                                    </button>
                                  </>
                                )}
                              </td>
                            </tr>

                            {/* Détail DÉROULÉ : les lignes du bipage, avec
                                actions sur une PARTIE seulement (cases à
                                cocher). */}
                            {bipageDeroule === e.bipage._id && (
                              <tr className="dz-tr-lignes">
                                <td colSpan={6}>
                                  <DetailLignesBipage
                                    bipage={e.bipage}
                                    data={lignesData}
                                    enChargement={lignesEnChargement}
                                    cochees={lignesCochees}
                                    setCochees={setLignesCochees}
                                    occupe={occupe}
                                    demander={demander}
                                    lancerAction={async (action) => {
                                      await lignesAction({
                                        entrepriseId,
                                        id: e.bipage._id,
                                        ligneIds: lignesCochees,
                                        action,
                                      }).unwrap();
                                      setLignesCochees([]);
                                    }}
                                  />
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        ) : (
                          <tr key={e.id}>
                            <td>
                              <span className="dz-prov dz-prov-import">
                                <HiDocumentText
                                  aria-hidden="true"
                                  className="dz-ico-doc"
                                />{" "}
                                {libelleImport(e.imp)}
                              </span>
                              {e.imp.source === "proforma" &&
                                (`${e.imp.tiers ?? ""} ${e.imp.nomClient || ""}`.trim() ? (
                                  <span className="dz-sous-ligne">
                                    Client{" "}
                                    {`${e.imp.tiers ?? ""} ${e.imp.nomClient || ""}`.trim()}
                                  </span>
                                ) : null)}
                            </td>
                            <td>{e.imp.agentNom || "—"}</td>
                            <td>{e.imp.lignes}</td>
                            <td
                              className={
                                e.imp.unites < 0 ? "dz-txt-neg" : ""
                              }
                            >
                              {fmtQte(e.imp.unites)}
                            </td>
                            <td>{fmtDate(e.date)}</td>
                            <td className="dz-cell-actions">
                              <button
                                type="button"
                                className="dz-btn-mini"
                                title="Supprimer cet import"
                                disabled={occupe}
                                onClick={() =>
                                  demander({
                                    titre: `Supprimer l'import « ${libelleImport(e.imp)} » de la zone « ${e.imp.zoneCode} »`,
                                    pertes: [
                                      `${e.imp.lignes} ligne(s) retirée(s) du détail et des écarts (${fmtQte(e.imp.unites)} unité(s))`,
                                      "la fiche de contrôle des imports de la zone est régénérée (ou retirée s'il ne reste rien)",
                                    ],
                                    mot: e.imp.zoneCode,
                                    action: async () => {
                                      await supprimerImports({
                                        entrepriseId,
                                        references: [e.imp.reference],
                                      }).unwrap();
                                    },
                                  })
                                }
                              >
                                <HiTrash aria-hidden="true" />
                              </button>
                            </td>
                          </tr>
                        ),
                      )}
                    </Fragment>
                  ))}
                </tbody>
              </table>
              </div>
            )}
          </section>

          {/* ── 3-4-5 · Fiches / Bilans / Archivés : sections COURTES, en
              colonnes sur grand écran plutôt qu'empilées pleine largeur. */}
          <div className="dz-grille">
          {/* ── 4 · Bilans de clôture ────────────────────────────────── */}
          <section className="dz-section" id="dz-sec-bilans">
            <h2>Bilans de clôture</h2>
            <p>
              Un bilan supprimé ne peut pas être recalculé si l'inventaire a été
              purgé.
            </p>
            {!bilans.length ? (
              <p className="dz-vide">Aucun bilan.</p>
            ) : (
              <table className="dz-table">
                <thead>
                  <tr>
                    <th>Inventaire</th>
                    <th>Généré le</th>
                    <th aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {bilans.map((b) => (
                    <tr key={b._id}>
                      <td>{b.sessionNom || "—"}</td>
                      <td>{fmtDate(b.genereAt || b.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="dz-btn-mini"
                          title="Supprimer ce bilan"
                          disabled={occupe}
                          onClick={() =>
                            demander({
                              titre: `Supprimer le bilan « ${b.sessionNom || "?"} »`,
                              pertes: [
                                "la synthèse figée (non recalculable si l'inventaire a été purgé)",
                              ],
                              mot: "SUPPRIMER",
                              action: async () => {
                                await deleteBilan({
                                  entrepriseId,
                                  id: b._id,
                                }).unwrap();
                              },
                            })
                          }
                        >
                          <HiTrash aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {/* ── 5 · Inventaires archivés ─────────────────────────────── */}
          <section className="dz-section" id="dz-sec-archives">
            <h2>Inventaires archivés</h2>
            <p>
              Cascade complète : collectes, lignes bipées, fiches et bilan
              partent avec — l'inventaire disparaît aussi de la Localisation et
              du suivi bipage. Irréversible.
            </p>
            {!historiqueArchives.length ? (
              <p className="dz-vide">Aucun inventaire archivé.</p>
            ) : (
              <table className="dz-table">
                <thead>
                  <tr>
                    <th>Inventaire</th>
                    <th>Créé le</th>
                    <th aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {historiqueArchives.map((s) => (
                    <tr key={s._id}>
                      <td>{s.nom}</td>
                      <td>{fmtDate(s.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="dz-btn-mini"
                          title="Supprimer cet inventaire et toutes ses données"
                          disabled={occupe}
                          onClick={() =>
                            demander({
                              titre: `Supprimer définitivement l'inventaire « ${s.nom} »`,
                              pertes: [
                                "toutes ses collectes et lignes bipées",
                                "ses fiches de contrôle et son bilan",
                                "sa présence dans la Localisation inventaire et le suivi bipage",
                              ],
                              mot: trigramme,
                              action: async () => {
                                await deleteSession({
                                  entrepriseId,
                                  id: s._id,
                                }).unwrap();
                              },
                            })
                          }
                        >
                          <HiTrash aria-hidden="true" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          </div>
        </>
      )}

      {/* ── Modale de confirmation (mot à retaper) ───────────────────── */}
      {confirmation && (
        <div className="dz-backdrop" role="presentation" onClick={fermer}>
          <div
            className="dz-modale"
            role="dialog"
            aria-modal="true"
            aria-label={confirmation.titre}
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="dz-modale-titre">
              <HiExclamation aria-hidden="true" /> {confirmation.titre}
            </h3>
            {/* Gravité annoncée AVANT de lire le détail : pastille réversible
                (ambre) ou irréversible (rouge). */}
            <span
              className={`dz-pill ${
                confirmation.reversible ? "dz-pill-warn" : "dz-pill-danger"
              } dz-modale-pill`}
            >
              {confirmation.reversible
                ? "action réversible"
                : "action irréversible"}
            </span>
            <p>
              {confirmation.intro || "Cette action va supprimer définitivement :"}
            </p>
            <ul>
              {confirmation.pertes.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
            <label className="dz-modale-label" htmlFor="dz-mot">
              Pour confirmer, tapez <strong>{confirmation.mot}</strong> :
            </label>
            <input
              id="dz-mot"
              className="dz-modale-input"
              value={saisie}
              onChange={(e) => setSaisie(e.target.value)}
              onKeyDown={(e) => {
                // Entrée confirme — seulement si le mot correspond (executer
                // revérifie de toute façon) ; Échap ferme.
                if (e.key === "Enter" && !occupe) executer();
                if (e.key === "Escape") fermer();
              }}
              autoFocus
              autoComplete="off"
            />
            <div className="dz-modale-actions">
              <button type="button" className="dz-btn-retour" onClick={fermer}>
                Retour
              </button>
              <button
                type="button"
                className={
                  confirmation.reversible ? "dz-btn-warn" : "dz-btn-danger"
                }
                disabled={
                  occupe ||
                  saisie.trim().toUpperCase() !==
                    confirmation.mot.toUpperCase()
                }
                onClick={executer}
              >
                {confirmation.reversible ? (
                  <HiMinusCircle aria-hidden="true" />
                ) : (
                  <HiTrash aria-hidden="true" />
                )}{" "}
                {confirmation.verbe || "Supprimer définitivement"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDangerScreen;
