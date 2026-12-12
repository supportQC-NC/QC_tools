// src/screens/admin/AdminZonesScreen.jsx
import React, { useState, useMemo, useEffect } from "react";
import {
  HiTemplate,
  HiSearch,
  HiRefresh,
  HiTrash,
  HiX,
  HiCheckCircle,
  HiExclamationCircle,
  HiBookOpen,
  HiQrcode,
  HiDownload,
  HiPlus,
  HiPencilAlt,
  HiSwitchHorizontal,
} from "react-icons/hi";
import {
  useGetZonesQuery,
  useGenererZonesDepuisDictionnaireMutation,
  useGetZonesDictionnaireQuery,
  useGetZonesEmplacementsQuery,
  useDeleteAllZonesMutation,
  useCreateZoneMutation,
  useUpdateZoneMutation,
  useDeleteZoneMutation,
} from "../../slices/zoneApiSlice";
// Déplacement du comptage quand on change l'emplacement d'une zone déjà
// bipée : même action que l'écran Danger, proposée ici dans la foulée.
import { useDeplacerComptageZoneMutation } from "../../slices/inventaireCollecteApiSlice";
import { useGetMyEntreprisesQuery } from "../../slices/entrepriseApiSlice";
import { useSelector } from "react-redux";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { BASE_URL } from "../../constants";
import "./AdminZonesScreen.css";

/**
 * Résumé « 320 MAGASIN, 40 DOCK, 12 RESERVE » du décompte par emplacement du
 * dictionnaire. Les emplacements VIDES sont écartés : le serveur garde MAGASIN
 * et DOCK à 0 pour la compatibilité, les afficher ferait croire à un rayon
 * manquant. Le type de zone est libre — aucun emplacement n'est nommé en dur.
 */
const resumeEmplacements = (parEmplacement) => {
  const entrees = Object.entries(parEmplacement || {}).filter(([, n]) => n > 0);
  if (entrees.length === 0) return "aucun emplacement renseigné";
  return entrees
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "fr"))
    .map(([key, n]) => `${n} ${key}`)
    .join(", ");
};

const AdminZonesScreen = () => {
  const selectedEntreprise = useSelector(selectGlobalEntrepriseId) || "";
  const [search, setSearch] = useState("");
  const [confirm, setConfirm] = useState(null); // "generateDico" | "deleteAll" | null
  const [importResult, setImportResult] = useState(null);
  const [errorMsg, setErrorMsg] = useState("");
  // Retour des saisies unitaires : dit notamment si la fiche a rejoint (ou
  // quitté) l'inventaire EN COURS — c'est l'effet le moins visible de l'écran.
  const [infoMsg, setInfoMsg] = useState("");
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  // Sélection du tableau : on retient des _id, pas des index de ligne — la
  // recherche filtre l'affichage et un index ne désignerait plus la même fiche.
  const [selection, setSelection] = useState(() => new Set());
  // Fiche manuelle en cours de saisie (null = formulaire fermé)
  const [formZone, setFormZone] = useState(null);
  const [formError, setFormError] = useState("");
  // Fiche manuelle dont on demande la suppression
  const [zoneASupprimer, setZoneASupprimer] = useState(null);
  // CHANGEMENT D'EMPLACEMENT d'une fiche (08/12/2026, demande client : « passer
  // la zone de MAGASIN à DOCK » sans régénérer le dictionnaire). null = fermé.
  const [zoneEmpl, setZoneEmpl] = useState(null);
  const [nouvelEmpl, setNouvelEmpl] = useState("");
  const [deplacerAussi, setDeplacerAussi] = useState(true);
  const [emplErreur, setEmplErreur] = useState("");

  const { data: entreprises } = useGetMyEntreprisesQuery();

  const {
    data: zonesData,
    isLoading: loadingZones,
    isFetching: fetchingZones,
    error: zonesError,
    refetch,
  } = useGetZonesQuery(
    { entrepriseId: selectedEntreprise },
    { skip: !selectedEntreprise },
  );

  // État du dictionnaire de la société : le dossier « collecteur » est commun à
  // toutes les sociétés, seul le préfixe trigramme distingue leurs fichiers
  // (QC_dictionnaire_rayons.xlsx, DQ_...). Sans fichier au trigramme, on l'annonce
  // ici plutôt que de laisser l'utilisateur buter sur un 404 à la génération.
  const { data: dico, isFetching: fetchingDico } = useGetZonesDictionnaireQuery(
    { entrepriseId: selectedEntreprise },
    { skip: !selectedEntreprise },
  );
  const dicoDisponible = !!dico?.disponible;

  // Emplacements de la société (dictionnaire + fiches) : ils alimentent la
  // liste de types proposée à la saisie manuelle.
  const { data: emplacementsSociete } = useGetZonesEmplacementsQuery(
    { entrepriseId: selectedEntreprise },
    { skip: !selectedEntreprise },
  );

  // ⚠️ Import CSV retiré de l'interface (01/12/2026) : les fiches ne se créent
  // que depuis le dictionnaire des rayons ou à la main. La mutation
  // `useImportZonesMutation` et la route serveur existent toujours.
  const [genererDepuisDico, { isLoading: generatingDico }] =
    useGenererZonesDepuisDictionnaireMutation();
  const [deleteAllZones, { isLoading: deleting }] = useDeleteAllZonesMutation();
  const [createZone, { isLoading: creating }] = useCreateZoneMutation();
  const [updateZone, { isLoading: changingEmpl }] = useUpdateZoneMutation();
  const [deplacerComptage, { isLoading: movingComptage }] =
    useDeplacerComptageZoneMutation();
  const [deleteZone, { isLoading: deletingOne }] = useDeleteZoneMutation();

  const zones = useMemo(() => zonesData?.zones || [], [zonesData]);

  const filteredZones = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return zones;
    return zones.filter((z) =>
      [
        z.code,
        z.libelle,
        z.type,
        z.eanPrincipal,
        z.eanPapillonnage,
        z.eanBipage,
        z.eanControle,
      ].some((v) => (v || "").toLowerCase().includes(q)),
    );
  }, [zones, search]);

  const entrepriseObj = entreprises?.find((e) => e._id === selectedEntreprise);

  // Types de zone proposés : les emplacements DÉCLARÉS AU DICTIONNAIRE de la
  // société et ceux des fiches déjà présentes. Le type est LIBRE — le
  // dictionnaire accepte RESERVE, QUAI, SAV… et une fiche ajoutée à la main
  // doit pouvoir viser n'importe lequel d'entre eux, y compris un emplacement
  // du dictionnaire qu'aucune fiche ne porte encore.
  const typesZone = useMemo(() => {
    const vus = new Set();
    for (const e of emplacementsSociete?.emplacements || []) {
      const t = String(e?.key || "").trim().toUpperCase();
      if (t) vus.add(t);
    }
    zones.forEach((z) => {
      const t = String(z.type || "").trim().toUpperCase();
      if (t) vus.add(t);
    });
    // Repli : une société sans dictionnaire ni fiche n'aurait aucune
    // proposition, et le champ est une saisie libre à compléter.
    if (vus.size === 0) {
      vus.add("MAGASIN");
      vus.add("DOCK");
    }
    return [...vus].sort();
  }, [zones, emplacementsSociete]);

  // Les _id réellement sélectionnés ET toujours présents : une fiche supprimée
  // ou balayée par une régénération sort d'elle-même de la sélection.
  const idsSelectionnes = useMemo(
    () => zones.filter((z) => selection.has(z._id)).map((z) => z._id),
    [zones, selection],
  );
  const filtreesSelectionnees = useMemo(
    () => filteredZones.filter((z) => selection.has(z._id)).length,
    [filteredZones, selection],
  );
  const toutesFiltreesCochees =
    filteredZones.length > 0 && filtreesSelectionnees === filteredZones.length;

  const basculerZone = (id) => {
    setSelection((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // La case d'en-tête ne porte que sur les lignes AFFICHÉES : cocher tout en
  // pleine recherche ne doit pas embarquer les 300 fiches masquées.
  const basculerToutesFiltrees = () => {
    setSelection((prev) => {
      const next = new Set(prev);
      if (toutesFiltreesCochees) filteredZones.forEach((z) => next.delete(z._id));
      else filteredZones.forEach((z) => next.add(z._id));
      return next;
    });
  };

  // Réinitialise l'état de la carte de génération quand la société change.
  useEffect(() => {
    setImportResult(null);
    setErrorMsg("");
    setInfoMsg("");
    setSearch("");
    setSelection(new Set());
    setFormZone(null);
    setZoneASupprimer(null);
    setZoneEmpl(null);
  }, [selectedEntreprise]);

  const handleConfirmGenerateDico = async () => {
    setConfirm(null);
    setErrorMsg("");
    try {
      const res = await genererDepuisDico({
        entrepriseId: selectedEntreprise,
      }).unwrap();
      setImportResult(res);
    } catch (err) {
      setErrorMsg(
        err?.data?.message ||
          "Erreur lors de la génération depuis le dictionnaire des rayons",
      );
    }
  };

  // ids = null  -> toutes les fiches (bouton historique, inchangé)
  // ids = [...] -> uniquement les fiches cochées dans le tableau
  const handleDownloadFiches = async (ids = null) => {
    if (!selectedEntreprise) return;
    setErrorMsg("");
    setDownloadingPdf(true);
    try {
      const res = await fetch(
        `${BASE_URL}/api/zones/${selectedEntreprise}/fiches-pdf`,
        {
          method: "POST",
          credentials: "include",
          ...(ids && ids.length
            ? {
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ids }),
              }
            : {}),
        },
      );
      if (!res.ok) {
        let msg = `Génération du PDF échouée (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch {
          /* non-JSON */
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      const trig = entrepriseObj?.trigramme || selectedEntreprise;
      a.download =
        ids && ids.length
          ? `fiches_rayons_${trig}_selection_${ids.length}.pdf`
          : `fiches_rayons_${trig}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch (err) {
      setErrorMsg(err.message || "Impossible de générer le PDF des fiches.");
    } finally {
      setDownloadingPdf(false);
    }
  };

  // Bascule « zone en déduction » depuis le tableau (13/12/2026) : la fiche
  // fait foi — le serveur force le mode déduction sur tout import visant une
  // zone marquée.
  const basculerDeduction = async (z) => {
    setErrorMsg("");
    setInfoMsg("");
    try {
      await updateZone({
        entrepriseId: selectedEntreprise,
        id: z._id,
        deduction: !z.deduction,
      }).unwrap();
      setInfoMsg(
        z.deduction
          ? `Fiche ${z.code} (${z.type}) : déduction retirée — les imports acceptent de nouveau les deux modes.`
          : `Fiche ${z.code} (${z.type}) marquée EN DÉDUCTION : tout import y sera automatiquement retranché (quantités négatives).`,
      );
    } catch (err) {
      setErrorMsg(err?.data?.message || "Changement impossible.");
    }
  };

  const handleConfirmDeleteAll = async () => {
    setConfirm(null);
    setErrorMsg("");
    try {
      await deleteAllZones({ entrepriseId: selectedEntreprise }).unwrap();
      setImportResult(null);
    } catch (err) {
      setErrorMsg(err?.data?.message || "Erreur lors de la suppression");
    }
  };

  const handleSubmitZone = async (e) => {
    e.preventDefault();
    setFormError("");
    setErrorMsg("");
    setInfoMsg("");
    try {
      const creee = await createZone({
        entrepriseId: selectedEntreprise,
        code: formZone.code,
        libelle: formZone.libelle,
        type: formZone.type,
        metreLineaire: formZone.metreLineaire,
        deduction: !!formZone.deduction,
      }).unwrap();
      setInfoMsg(
        creee?.ajouteeAInventaireActif
          ? `Fiche ${creee.code} (${creee.type}) créée et ajoutée à l'inventaire en cours : elle apparaît dans la progression et son coupon est bipable.`
          : `Fiche ${creee?.code || formZone.code} créée.`,
      );
      setFormZone(null);
    } catch (err) {
      setFormError(err?.data?.message || "Création impossible");
    }
  };

  // CHANGER L'EMPLACEMENT d'une fiche : le serveur met à jour la fiche ET le
  // snapshot de l'inventaire EN COURS (même zone, phases conservées, EAN
  // inchangés — les coupons imprimés restent valides). Si la case « déplacer le
  // comptage » est cochée, le comptage déjà déposé sous l'ancien emplacement
  // est réétiqueté dans la foulée (même action que Danger ▸ Déplacer).
  const handleChangerEmplacement = async (e) => {
    e.preventDefault();
    setEmplErreur("");
    const avant = String(zoneEmpl?.type || "").trim();
    const cible = String(nouvelEmpl || "").trim().toUpperCase();
    if (!cible || cible === avant.toUpperCase()) {
      setEmplErreur("Choisissez un emplacement différent de l'actuel.");
      return;
    }
    try {
      const maj = await updateZone({
        entrepriseId: selectedEntreprise,
        id: zoneEmpl._id,
        type: cible,
      }).unwrap();
      let message =
        `Fiche ${zoneEmpl.code} : emplacement ${avant || "—"} → ${cible}.` +
        (maj?.synchroniseeAvecInventaireActif
          ? " L'inventaire en cours a suivi (phases conservées, coupons imprimés toujours valides)."
          : "");
      if (deplacerAussi) {
        try {
          const r = await deplacerComptage({
            entrepriseId: selectedEntreprise,
            source: { code: zoneEmpl.code, type: avant },
            cible: { code: zoneEmpl.code, type: cible },
          }).unwrap();
          message += ` ${r?.message || "Comptage déplacé."}`;
        } catch (err) {
          const m = err?.data?.message || "";
          if (/aucun comptage à déplacer|aucun inventaire actif/i.test(m)) {
            // Rien à déplacer : le changement d'emplacement suffit.
            message += " Aucun comptage à déplacer.";
          } else if (err?.status === 403) {
            message +=
              " ⚠️ Comptage NON déplacé (action réservée au super-admin) : passez par l'écran Danger ▸ Déplacer le comptage.";
          } else {
            message += ` ⚠️ Comptage NON déplacé (${m || "erreur"}) : utilisez l'écran Danger ▸ Déplacer le comptage.`;
          }
        }
      }
      setInfoMsg(message);
      setErrorMsg("");
      setZoneEmpl(null);
    } catch (err) {
      setEmplErreur(err?.data?.message || "Changement d'emplacement impossible");
    }
  };

  const handleConfirmDeleteOne = async () => {
    const cible = zoneASupprimer;
    setZoneASupprimer(null);
    setErrorMsg("");
    setInfoMsg("");
    try {
      const r = await deleteZone({
        entrepriseId: selectedEntreprise,
        id: cible._id,
      }).unwrap();
      setInfoMsg(r?.message || "Zone supprimée");
      setSelection((prev) => {
        const next = new Set(prev);
        next.delete(cible._id);
        return next;
      });
    } catch (err) {
      setErrorMsg(err?.data?.message || "Suppression impossible");
    }
  };

  return (
    <div className="admin-zones">
      {/* En-tête */}
      <div className="admin-zones-header">
        <h1>
          <HiTemplate /> Fiches inventaires (Zones)
        </h1>
        <div className="admin-zones-actions">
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
        <div className="admin-zones-placeholder">
          <HiTemplate />
          <p>Sélectionnez une entreprise pour générer ou consulter ses zones.</p>
        </div>
      ) : (
        <>
          {/* Carte : source dictionnaire + fiches PDF.
              ⚠️ L'import CSV a été RETIRÉ de l'interface (demande client du
              01/12/2026) : les fiches ne se créent que depuis le dictionnaire
              des rayons ou à la main. La route d'import existe toujours côté
              serveur, seul l'écran ne la propose plus. Le détail de ce que
              fait la génération (remplace dictionnaire/CSV, conserve les
              fiches manuelles, EAN générés) est rappelé dans la modale de
              confirmation — plus de bandeau d'avertissement permanent. */}
          <div className="import-card">
            <div className="import-card-head">
              <h2>
                <HiBookOpen /> Générer depuis le dictionnaire des rayons
              </h2>
              <span className="import-target">
                {entrepriseObj?.trigramme} — {entrepriseObj?.nomComplet}
              </span>
            </div>

            {/* État du dictionnaire au trigramme de la société */}
            {fetchingDico ? (
              <div className="import-feedback info">
                <HiBookOpen /> Vérification du dictionnaire…
              </div>
            ) : dicoDisponible ? (
              <div className="import-feedback info">
                <HiBookOpen />
                <div>
                  Dictionnaire <strong>{dico.nomFichier}</strong> —{" "}
                  <strong>{dico.rayons}</strong> rayon(s) :{" "}
                  {resumeEmplacements(dico.parEmplacement)}.
                  {dico.sousZonesIgnorees > 0 &&
                    ` ${dico.sousZonesIgnorees} sous-zone(s) écartée(s).`}
                </div>
              </div>
            ) : (
              <div className="import-feedback warn">
                <HiExclamationCircle />
                <div>
                  {dico?.message ||
                    "Aucun dictionnaire disponible pour cette entreprise."}{" "}
                  {dico?.lisible !== false && (
                    <>
                      Renseignez-le dans <strong>Dictionnaire des rayons</strong>{" "}
                      avant de générer les fiches.
                    </>
                  )}
                </div>
              </div>
            )}

            <div className="import-row">
              <button
                className="btn-primary"
                disabled={!selectedEntreprise || generatingDico || !dicoDisponible}
                title={
                  dicoDisponible
                    ? "Générer une fiche par rayon du dictionnaire de cette société"
                    : "Aucun dictionnaire disponible pour cette entreprise"
                }
                onClick={() => setConfirm("generateDico")}
              >
                <HiBookOpen />{" "}
                {generatingDico
                  ? "Génération en cours…"
                  : "Générer depuis le dictionnaire"}
              </button>

              <button
                className="btn-secondary"
                disabled={downloadingPdf || zones.length === 0}
                onClick={() => handleDownloadFiches(null)}
                title="Télécharger le PDF imprimable de TOUTES les fiches (QR principal + 3 codes-barres)"
              >
                <HiDownload />{" "}
                {downloadingPdf
                  ? "Préparation…"
                  : "Télécharger les fiches (PDF)"}
              </button>
              <span className="import-target">
                <HiQrcode /> QR principal + EAN-13 papillonnage/bipage/contrôle
              </span>

              <button
                className="btn-danger"
                disabled={deleting || zones.length === 0}
                onClick={() => setConfirm("deleteAll")}
                title="Supprimer toutes les zones de cette entreprise"
              >
                <HiTrash /> Tout supprimer
              </button>
            </div>

            {errorMsg && (
              <div className="import-feedback error">
                <HiExclamationCircle /> {errorMsg}
              </div>
            )}

            {infoMsg && (
              <div className="import-feedback info">
                <HiCheckCircle /> {infoMsg}
              </div>
            )}

            {importResult && (
              <div className="import-feedback success">
                <HiCheckCircle />
                <div>
                  <strong>Génération terminée.</strong>{" "}
                  {importResult.resume?.importees} fiche(s) créée(s)
                  {importResult.resume?.doublonsFusionnes > 0 &&
                    `, ${importResult.resume.doublonsFusionnes} doublon(s) fusionné(s)`}
                  {importResult.resume?.lignesIgnorees > 0 &&
                    `, ${importResult.resume.lignesIgnorees} ligne(s) ignorée(s)`}
                  {importResult.resume?.sousZonesIgnorees > 0 &&
                    `, ${importResult.resume.sousZonesIgnorees} sous-zone(s) écartée(s)`}
                  {importResult.resume?.manuellesConservees > 0 &&
                    `, ${importResult.resume.manuellesConservees} fiche(s) manuelle(s) conservée(s)`}
                  {importResult.resume?.ecartesParManuel > 0 &&
                    `, ${importResult.resume.ecartesParManuel} écartée(s) car une fiche manuelle porte déjà ce code`}
                  .{" "}
                  {importResult._queryTime && (
                    <span className="import-time">
                      ({importResult._queryTime})
                    </span>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Stats + recherche */}
          <div className="admin-zones-toolbar">
            <div className="zones-stats">
              <div className="stat-card">
                <span className="stat-value">{zonesData?.total ?? 0}</span>
                <span className="stat-label">Zones</span>
              </div>
              <div className="stat-card">
                <span className="stat-value">{filteredZones.length}</span>
                <span className="stat-label">Affichées</span>
              </div>
              <div className="stat-card">
                <span className="stat-value">{idsSelectionnes.length}</span>
                <span className="stat-label">Sélectionnées</span>
              </div>
            </div>

            <div className="zones-toolbar-actions">
              <button
                className="btn-primary"
                disabled={!selectedEntreprise}
                onClick={() => {
                  setFormError("");
                  setFormZone({
                    code: "",
                    libelle: "",
                    type: "MAGASIN",
                    metreLineaire: "",
                    deduction: false,
                  });
                }}
                title="Ajouter une fiche rayon qui n'existe pas dans le dictionnaire"
              >
                <HiPlus /> Ajouter une zone
              </button>

              <button
                className="btn-secondary"
                disabled={downloadingPdf || idsSelectionnes.length === 0}
                onClick={() => handleDownloadFiches(idsSelectionnes)}
                title="Télécharger le PDF des seules fiches cochées"
              >
                <HiDownload />{" "}
                {downloadingPdf
                  ? "Préparation…"
                  : `Télécharger la sélection (${idsSelectionnes.length})`}
              </button>

              {idsSelectionnes.length > 0 && (
                <button
                  className="btn-link"
                  onClick={() => setSelection(new Set())}
                  title="Tout décocher"
                >
                  <HiX /> Effacer la sélection
                </button>
              )}
            </div>

            <div className="search-box">
              <HiSearch />
              <input
                type="text"
                placeholder="Rechercher (code, libellé, EAN)…"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          </div>

          {/* Tableau des zones */}
          <div className="admin-zones-table-container">
            {loadingZones ? (
              <div className="admin-loading">Chargement…</div>
            ) : zonesError ? (
              <div className="admin-error">
                Erreur : {zonesError?.data?.message || "chargement impossible"}
              </div>
            ) : (
              <table className="admin-table">
                <thead>
                  <tr>
                    <th className="select-cell">
                      <input
                        type="checkbox"
                        checked={toutesFiltreesCochees}
                        ref={(el) => {
                          if (el)
                            el.indeterminate =
                              filtreesSelectionnees > 0 && !toutesFiltreesCochees;
                        }}
                        onChange={basculerToutesFiltrees}
                        disabled={filteredZones.length === 0}
                        title="Cocher / décocher les lignes affichées"
                      />
                    </th>
                    <th>Code</th>
                    <th>Libellé</th>
                    <th>Type</th>
                    <th>Origine</th>
                    <th title="Zone en déduction : tout import de comptage (proforma / Excel) y est automatiquement retranché (quantités négatives). Cliquer sur la pastille pour basculer.">
                      Déduction
                    </th>
                    <th>Mètre lin.</th>
                    <th>EAN principal</th>
                    <th>EAN papillonnage</th>
                    <th>EAN bipage</th>
                    <th>EAN contrôle</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {filteredZones.length === 0 ? (
                    <tr>
                      <td colSpan={12} className="no-data">
                        {fetchingZones
                          ? "Chargement…"
                          : zones.length === 0
                            ? "Aucune zone. Générez-les depuis le dictionnaire des rayons, ou ajoutez une fiche à la main."
                            : "Aucune zone ne correspond à la recherche."}
                      </td>
                    </tr>
                  ) : (
                    filteredZones.map((z) => {
                      const manuelle = z.origine === "manuel";
                      return (
                        <tr
                          key={z._id}
                          className={selection.has(z._id) ? "row-selected" : ""}
                        >
                          <td className="select-cell">
                            <input
                              type="checkbox"
                              checked={selection.has(z._id)}
                              onChange={() => basculerZone(z._id)}
                              title="Inclure cette fiche dans le téléchargement"
                            />
                          </td>
                          <td className="code-cell">{z.code}</td>
                          <td>{z.libelle}</td>
                          <td>{z.type}</td>
                          <td>
                            {manuelle ? (
                              <span
                                className="badge-origine manuel"
                                title="Ajoutée à la main — conservée lors d'une régénération"
                              >
                                <HiPencilAlt /> manuelle
                              </span>
                            ) : (
                              <span className="badge-origine">
                                {z.origine === "csv" ? "CSV" : "dictionnaire"}
                              </span>
                            )}
                          </td>
                          {/* ZONE EN DÉDUCTION (13/12/2026) : pastille
                              cliquable — tout import sur la zone est forcé
                              en négatif quand elle est active. */}
                          <td>
                            <button
                              type="button"
                              className={`zones-deduction-toggle${
                                z.deduction ? " actif" : ""
                              }`}
                              onClick={() => basculerDeduction(z)}
                              title={
                                z.deduction
                                  ? "Zone EN DÉDUCTION : tout import y est automatiquement retranché (négatif). Cliquer pour revenir au comportement normal."
                                  : "Marquer cette zone en déduction : tout import (proforma / Excel) y sera automatiquement retranché (quantités négatives)."
                              }
                            >
                              {z.deduction ? "DÉDUCTION" : "—"}
                            </button>
                          </td>
                          <td className="num-cell">
                            {Number(z.metreLineaire || 0).toFixed(2)}
                          </td>
                          <td className="ean-cell">{z.eanPrincipal}</td>
                          <td className="ean-cell">{z.eanPapillonnage}</td>
                          <td className="ean-cell">{z.eanBipage}</td>
                          <td className="ean-cell">{z.eanControle}</td>
                          <td className="actions-cell">
                            {/* Changer l'EMPLACEMENT (MAGASIN ↔ DOCK…) : la
                                fiche et l'inventaire en cours suivent, avec
                                déplacement du comptage proposé dans la foulée. */}
                            <button
                              className="btn-icon"
                              onClick={() => {
                                setZoneEmpl(z);
                                setNouvelEmpl("");
                                setDeplacerAussi(true);
                                setEmplErreur("");
                              }}
                              disabled={changingEmpl || movingComptage}
                              title="Changer l'emplacement de cette zone (ex. MAGASIN → DOCK)"
                            >
                              <HiSwitchHorizontal />
                            </button>
                            {/* Seules les fiches manuelles se suppriment à l'unité :
                                celles du dictionnaire reviennent à la régénération
                                suivante, les retirer une par une n'avancerait à rien. */}
                            {manuelle && (
                              <button
                                className="btn-icon danger"
                                onClick={() => setZoneASupprimer(z)}
                                disabled={deletingOne}
                                title="Supprimer cette fiche manuelle"
                              >
                                <HiTrash />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* Formulaire d'ajout d'une fiche à la main */}
      {formZone && (
        <div className="modal-backdrop" onClick={() => setFormZone(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <form onSubmit={handleSubmitZone}>
              <div className="modal-header">
                <h2>
                  <HiPlus /> Ajouter une zone
                </h2>
                <button
                  type="button"
                  className="btn-close-modal"
                  onClick={() => setFormZone(null)}
                >
                  <HiX />
                </button>
              </div>

              <div className="modal-content">
                <p className="modal-intro">
                  La fiche <strong>s'ajoute</strong> à celles du dictionnaire et{" "}
                  <strong>survit aux régénérations</strong>. Le QR principal et
                  les 3 EAN de phase sont <strong>générés automatiquement</strong>,
                  exactement comme pour une fiche du dictionnaire.
                </p>

                <div className="form-grid">
                  <label>
                    <span>
                      Code du rayon <em>*</em>
                    </span>
                    <input
                      type="text"
                      autoFocus
                      required
                      value={formZone.code}
                      placeholder="ex. A_12"
                      onChange={(e) =>
                        setFormZone({ ...formZone, code: e.target.value })
                      }
                    />
                  </label>

                  <label>
                    <span>Emplacement (type de zone)</span>
                    <input
                      type="text"
                      list="zones-types"
                      value={formZone.type}
                      placeholder="MAGASIN"
                      title="Libre : MAGASIN, DOCK, ou tout autre type déclaré dans le dictionnaire des rayons (RESERVE, QUAI…)."
                      onChange={(e) =>
                        setFormZone({ ...formZone, type: e.target.value })
                      }
                      onBlur={(e) =>
                        setFormZone({
                          ...formZone,
                          type:
                            e.target.value.trim().toUpperCase().replace(/\s+/g, "_") ||
                            "MAGASIN",
                        })
                      }
                    />
                    <datalist id="zones-types">
                      {typesZone.map((t) => (
                        <option key={t} value={t} />
                      ))}
                    </datalist>
                  </label>

                  <label className="form-wide">
                    <span>Libellé</span>
                    <input
                      type="text"
                      value={formZone.libelle}
                      placeholder="ex. Ventilateurs muraux"
                      onChange={(e) =>
                        setFormZone({ ...formZone, libelle: e.target.value })
                      }
                    />
                  </label>

                  <label>
                    <span>Mètre linéaire</span>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={formZone.metreLineaire}
                      placeholder="0"
                      onChange={(e) =>
                        setFormZone({
                          ...formZone,
                          metreLineaire: e.target.value,
                        })
                      }
                    />
                  </label>

                  {/* ZONE EN DÉDUCTION (13/12/2026, demande client) : tout
                      import de comptage (proforma / Excel) sur cette zone
                      sera automatiquement enregistré en NÉGATIF. */}
                  <label className="form-wide zones-deduction-case">
                    <input
                      type="checkbox"
                      checked={!!formZone.deduction}
                      onChange={(e) =>
                        setFormZone({
                          ...formZone,
                          deduction: e.target.checked,
                        })
                      }
                    />
                    <span>
                      Zone <b>en déduction</b> — tout import (proforma / Excel)
                      y sera automatiquement retranché (quantités négatives)
                    </span>
                  </label>
                </div>

                <p className="form-hint">
                  Un même code peut exister à <strong>plusieurs
                  emplacements</strong> : ce sont autant de fiches distinctes.
                  Le type est libre — seuls <strong>MAGASIN</strong> et{" "}
                  <strong>DOCK</strong> correspondent aux colonnes GISM1 / GISM2
                  de la fiche article.
                </p>

                {formError && (
                  <div className="import-feedback error">
                    <HiExclamationCircle /> {formError}
                  </div>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={creating || !formZone.code.trim()}
                >
                  {creating ? "Création…" : "Créer la fiche"}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setFormZone(null)}
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Changement d'EMPLACEMENT d'une fiche (ex. MAGASIN → DOCK) */}
      {zoneEmpl && (
        <div className="modal-backdrop" onClick={() => setZoneEmpl(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <form onSubmit={handleChangerEmplacement}>
              <div className="modal-header">
                <h2>
                  <HiSwitchHorizontal /> Changer l'emplacement
                </h2>
                <button
                  type="button"
                  className="btn-close-modal"
                  onClick={() => setZoneEmpl(null)}
                >
                  <HiX />
                </button>
              </div>

              <div className="modal-content">
                <p className="modal-intro">
                  Fiche <strong>{zoneEmpl.code}</strong>
                  {zoneEmpl.libelle ? ` — ${zoneEmpl.libelle}` : ""}, actuellement
                  en <strong>{zoneEmpl.type || "—"}</strong>. L'inventaire en
                  cours suit automatiquement : la zone{" "}
                  <strong>garde ses phases</strong> et ses coupons imprimés
                  restent valides (les codes-barres ne changent pas).
                </p>

                <div className="form-grid">
                  <label>
                    <span>
                      Nouvel emplacement <em>*</em>
                    </span>
                    <select
                      autoFocus
                      value={nouvelEmpl}
                      onChange={(e) => setNouvelEmpl(e.target.value)}
                    >
                      <option value="">— Choisir —</option>
                      {typesZone
                        .filter(
                          (t) =>
                            t !==
                            String(zoneEmpl.type || "").trim().toUpperCase(),
                        )
                        .map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>

                <label className="zones-empl-deplacer">
                  <input
                    type="checkbox"
                    checked={deplacerAussi}
                    onChange={(e) => setDeplacerAussi(e.target.checked)}
                  />
                  <span>
                    Déplacer aussi le <strong>comptage déjà fait</strong> sous
                    l'ancien emplacement (bipages, imports, ajouts — écarts et
                    intégration Stock XL au bon dépôt)
                  </span>
                </label>

                <p className="form-hint">
                  {zoneEmpl.origine !== "manuel" && (
                    <>
                      ⚠️ Cette fiche vient du <strong>dictionnaire des
                      rayons</strong> : corrigez aussi l'emplacement dans le
                      dictionnaire, sinon une future régénération des fiches
                      reprendra l'ancien.{" "}
                    </>
                  )}
                  Le déplacement du comptage est l'action de l'écran Danger
                  (réservée au super-admin) — en cas de refus, la fiche est
                  quand même changée et le comptage se déplace depuis Danger.
                </p>

                {emplErreur && (
                  <div className="import-feedback error">
                    <HiExclamationCircle /> {emplErreur}
                  </div>
                )}
              </div>

              <div className="modal-footer">
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={changingEmpl || movingComptage || !nouvelEmpl}
                >
                  {changingEmpl || movingComptage
                    ? "Changement…"
                    : "Changer l'emplacement"}
                </button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setZoneEmpl(null)}
                >
                  Annuler
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Suppression d'une fiche manuelle */}
      {zoneASupprimer && (
        <div className="modal-backdrop" onClick={() => setZoneASupprimer(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>
                <HiTrash /> Supprimer la fiche
              </h2>
              <button
                className="btn-close-modal"
                onClick={() => setZoneASupprimer(null)}
              >
                <HiX />
              </button>
            </div>
            <div className="modal-content">
              <p>
                Supprimer la fiche manuelle{" "}
                <strong>{zoneASupprimer.code}</strong>
                {zoneASupprimer.libelle ? ` — ${zoneASupprimer.libelle}` : ""} (
                {zoneASupprimer.type || "MAGASIN"}) ? Cette action est
                irréversible.
              </p>
            </div>
            <div className="modal-footer">
              <button
                className="btn-danger"
                onClick={handleConfirmDeleteOne}
                disabled={deletingOne}
              >
                {deletingOne ? "Suppression…" : "Supprimer"}
              </button>
              <button
                className="btn-secondary"
                onClick={() => setZoneASupprimer(null)}
              >
                Annuler
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal de confirmation */}
      {confirm && (
        <div className="modal-backdrop" onClick={() => setConfirm(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2>
                {confirm === "generateDico" ? (
                  <>
                    <HiBookOpen /> Générer depuis le dictionnaire
                  </>
                ) : (
                  <>
                    <HiTrash /> Tout supprimer
                  </>
                )}
              </h2>
              <button
                className="btn-close-modal"
                onClick={() => setConfirm(null)}
              >
                <HiX />
              </button>
            </div>
            <div className="modal-content">
              {confirm === "generateDico" ? (
                <p>
                  La génération va{" "}
                  <strong>
                    supprimer les fiches issues du dictionnaire et du CSV
                  </strong>{" "}
                  de <strong>{entrepriseObj?.trigramme}</strong> puis créer une
                  fiche par rayon de son dictionnaire{" "}
                  <strong>{dico?.nomFichier}</strong> — {dico?.rayons} rayon(s),
                  sous-zones exclues (EAN générés, principal en QR). Les fiches{" "}
                  <strong>ajoutées à la main sont conservées</strong>. Continuer ?
                </p>
              ) : (
                <p>
                  Supprimer <strong>toutes les zones</strong> de{" "}
                  <strong>{entrepriseObj?.trigramme}</strong>,{" "}
                  <strong>y compris celles ajoutées à la main</strong> ? Cette
                  action est irréversible.
                </p>
              )}
            </div>
            <div className="modal-footer">
              <button
                className={confirm === "deleteAll" ? "btn-danger" : "btn-primary"}
                onClick={
                  confirm === "generateDico"
                    ? handleConfirmGenerateDico
                    : handleConfirmDeleteAll
                }
                disabled={deleting || generatingDico}
              >
                {confirm === "generateDico" ? "Générer" : "Supprimer"}
              </button>
              <button className="btn-secondary" onClick={() => setConfirm(null)}>
                Annuler
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminZonesScreen;