// src/components/Admin/ImportComptageZone.jsx
//
// « Comptage sans collecteur » — bloc de l'écran Progression inventaire.
//
// On CHOISIT D'ABORD LA ZONE, puis on importe dessus un fichier Excel ou une
// proforma de l'ERP (décision client du 08/09/2026). Avant, ce bloc vivait dans
// l'écran Détail des bipages et la zone était devinée : dans le nom du fichier
// (« bipage_12_A_1_MAGASIN.xlsx ») et dans l'observation de la proforma. Un
// fichier mal nommé était refusé et la moitié des proformas déclarées « non
// conformes », alors que la liste des zones est là, sous les yeux.
//
// Le bloc est REPLIÉ par défaut : il ne sert qu'aux rayons comptés sans
// collecteur, il n'a pas à occuper l'écran de pilotage le reste du temps.
//
// La SÉLECTION DE PROFORMAS (plage de dates + clients) est portée par
// l'inventaire, saisie une seule fois à son initialisation (décision client du
// 09/09/2026) : la fenêtre d'import affiche donc directement la liste, au lieu
// de redemander les mêmes filtres à chaque zone.
//
// Le mode décide du signe : « comptage » AJOUTE au comptage déjà présent sur la
// zone, « déduction » RETRANCHE (quantités enregistrées en négatif, pour une
// partie du magasin restée ouverte pendant l'inventaire).
//
// Si la zone n'avait jamais été comptée, le serveur coche automatiquement ses
// phases « papillonnage » et « bipage » : sans passage au collecteur, personne
// ne rapportera les coupons correspondants.
//
// EMPLACEMENTS proposés (13/11/2026) : ceux de la société — dictionnaire des
// rayons + fiches de zone, zones manuelles comprises — et plus les DÉPÔTS de
// l'ERP (S1 → MAGASIN, S2 → DOCK, entrepôts S3/S4/S5 de la fiche société). La
// liste en dur ne décrivait plus aucune société depuis que le type de zone est
// libre : chez QC le dictionnaire déclare MECALAC, qui n'était proposé nulle
// part. Un entrepôt à compter par proforma se déclare donc au dictionnaire (ou
// s'ajoute en zone manuelle).

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  HiUpload,
  HiDownload,
  HiDocumentText,
  HiRefresh,
  HiX,
  HiViewGrid,
  HiChevronDown,
  HiChevronRight,
  HiPencilAlt,
  HiExclamationCircle,
  HiPrinter,
} from "react-icons/hi";
import {
  useLazyGetProformasBipageQuery,
  useApercuImportProformasMutation,
  useImportProformasBipageMutation,
  useImprimerFicheImportsZoneMutation,
  useApercuImportExcelBipageMutation,
  useImportExcelBipageMutation,
  useGetGisementsEmplacementQuery,
  getModeleExcelBipageUrl,
} from "../../slices/bipageApiSlice";
import { useSetFiltreProformasMutation } from "../../slices/inventaireZoneApiSlice";
import { BASE_URL } from "../../constants";
import "./ImportComptageZone.css";

// Clé d'une zone : le code seul ne suffit pas, il peut exister au magasin ET au
// dock (deux zones distinctes, deux comptages).
const cleZone = (z) => `${z.code}||${z.type || ""}`;

const libelleZone = (z) =>
  `${z.code}${z.libelle ? ` — ${z.libelle}` : ""}${z.type ? ` (${z.type})` : ""}`;

const fmtJour = (v) => (v ? new Date(v).toLocaleDateString("fr-FR") : "");

/** Résumé lisible de la sélection de proformas de l'inventaire. */
export const resumeFiltreProformas = (f) => {
  if (!f) return "";
  const bouts = [];
  if (f.dateDebut && f.dateFin)
    bouts.push(`du ${fmtJour(f.dateDebut)} au ${fmtJour(f.dateFin)}`);
  else if (f.dateDebut) bouts.push(`depuis le ${fmtJour(f.dateDebut)}`);
  else if (f.dateFin) bouts.push(`jusqu'au ${fmtJour(f.dateFin)}`);
  if (f.clients) bouts.push(`client(s) ${f.clients}`);
  return bouts.join(" · ");
};

/** Une sélection vide ferait balayer toute la table des proformas. */
const filtreRenseigne = (f) => !!(f?.dateDebut || f?.dateFin || f?.clients);

const ImportComptageZone = ({
  entrepriseId,
  zones = [],
  // Emplacements de la société : dictionnaire des rayons + fiches de zone
  // (GET /api/zones/:id/emplacements). Voir le memo `emplacements` ci-dessous.
  emplacementsDispo = [],
  filtreProformas,
  onMessage,
}) => {
  const [ouvert, setOuvert] = useState(false);
  // Choix en DEUX TEMPS : l'EMPLACEMENT d'abord, puis le GISEMENT, cherché
  // dans la FICHE ARTICLE (GISM1..GISM5 selon l'emplacement) — indépendant du
  // référentiel de zones et du bipage : un gisement jamais bipé, voire
  // inconnu des fiches de zone, reste sélectionnable pour y intégrer une
  // proforma.
  const [emplacement, setEmplacement] = useState("");
  const [zoneKey, setZoneKey] = useState("");
  const [mode, setMode] = useState("inventaire");
  const [showProformas, setShowProformas] = useState(false);
  const [editionFiltre, setEditionFiltre] = useState(false);
  const fileRef = useRef(null);

  const [importExcel, { isLoading: importingExcel }] =
    useImportExcelBipageMutation();
  // Aperçu AVANT écriture (13/12/2026, demande client) : comme pour les
  // proformas, on montre d'abord ce que le fichier va faire au comptage.
  const [apercuExcelMut, { isLoading: calculApercuExcel }] =
    useApercuImportExcelBipageMutation();
  const [imprimerFicheExcel, { isLoading: impressionExcelEnCours }] =
    useImprimerFicheImportsZoneMutation();
  // { apercu, file } — le fichier est gardé pour l'import réel après
  // confirmation (il repart une seconde fois au serveur).
  const [apercuExcel, setApercuExcel] = useState(null);
  // { message, ficheExistait, zone } — fenêtre « imprimer la fiche ? » de fin
  // d'import Excel ; la zone est figée au moment de l'import.
  const [finImportExcel, setFinImportExcel] = useState(null);

  // Emplacements proposés : ceux de la SOCIÉTÉ (dictionnaire des rayons +
  // fiches de zone, zones manuelles comprises), plus ceux portés par les zones
  // de l'inventaire en cours.
  //
  // ⚠️ Plus de liste en dur « MAGASIN / DOCK / S3 / S4 / S5 » : elle venait des
  // DÉPÔTS DE STOCK de l'ERP (S1..S5, les entrepôts nommés dans la fiche
  // société) et non du terrain. Depuis que le type de zone est libre
  // (12/11/2026), un emplacement se déclare dans le dictionnaire des rayons —
  // ou s'ajoute comme zone manuelle. Un entrepôt à compter par proforma doit
  // donc y figurer ; les colonnes GISM1/GISM2 (MAGASIN/DOCK) et GISM3..5 d'un
  // emplacement nommé S3/S4/S5 restent exploitées côté serveur pour proposer
  // ses gisements, mais elles ne décident plus de ce qui est proposé ici.
  const emplacements = useMemo(() => {
    const parCle = new Map();
    for (const e of emplacementsDispo) {
      const key = String(e?.key || "").trim();
      if (key) parCle.set(key.toUpperCase(), { key });
    }
    for (const z of zones) {
      const t = String(z.type || "").trim();
      if (t && !parCle.has(t.toUpperCase()))
        parCle.set(t.toUpperCase(), { key: t });
    }
    return [...parCle.values()].sort((a, b) => a.key.localeCompare(b.key, "fr"));
  }, [zones, emplacementsDispo]);

  // Gisements de l'emplacement choisi : le serveur fusionne la fiche article
  // (colonne GISMx, quand l'emplacement en a une) et le dictionnaire des
  // rayons ; on y rajoute ici les zones du référentiel de la session, qui font
  // foi sur le code et apportent leur libellé.
  const { data: gisementsData, isFetching: gisementsLoading } =
    useGetGisementsEmplacementQuery(
      { entrepriseId, emplacement },
      { skip: !entrepriseId || !emplacement || !ouvert },
    );
  const zonesEmplacement = useMemo(() => {
    if (!emplacement) return [];
    // `bipesParZone` (13/12/2026) : nb d'articles DISTINCTS déjà bipés dans
    // chaque zone de cet emplacement sur l'inventaire actif — renvoyé par le
    // serveur avec la liste. Absent (backend pas encore déployé) : on
    // n'affiche rien plutôt qu'un faux « aucun bipage ».
    const bipes = gisementsData?.bipesParZone || null;
    // Zones marquées EN DÉDUCTION (13/12/2026) : le mode sera forcé sur
    // « Déduction » dès qu'une de ces zones est choisie (le serveur l'impose
    // de toute façon à l'import).
    const enDeduction = new Set(gisementsData?.zonesEnDeduction || []);
    const parCode = new Map();
    // Le serveur ne renvoie plus que le DICTIONNAIRE DES RAYONS (demande
    // client du 13/12/2026 — plus jamais les gisements GISMx des fiches
    // articles, l'ancien filtre à cocher est devenu la règle) ; `nbArticles`
    // reste le compteur ERP du code.
    for (const g of gisementsData?.gisements || []) {
      parCode.set(g.code.toUpperCase(), {
        code: g.code,
        type: emplacement,
        libelle: g.libelle || "",
        nbArticles: g.nbArticles,
      });
    }
    for (const z of zones) {
      if (String(z.type || "").toUpperCase() !== emplacement.toUpperCase())
        continue;
      const cle = String(z.code || "").toUpperCase();
      const cur = parCode.get(cle);
      if (cur) {
        // La FICHE DE ZONE fait foi sur le code : une zone se résout sur son
        // écriture EXACTE (« au_M » chez QC) et les gisements de la fiche
        // article / du dictionnaire ne garantissent pas la casse. Sans ça,
        // l'import créerait une zone « virtuelle » à côté de la vraie.
        cur.code = z.code;
        cur.libelle = z.libelle || cur.libelle;
      } else {
        parCode.set(cle, { code: z.code, type: emplacement, libelle: z.libelle || "" });
      }
    }
    // Nombre d'articles déjà bipés (null = information indisponible) et
    // marquage « zone en déduction ».
    for (const [cle, e] of parCode) {
      if (bipes) e.nbBipes = bipes[cle] || 0;
      e.deduction = enDeduction.has(cle);
    }
    const liste = [...parCode.values()].sort((a, b) =>
      a.code.localeCompare(b.code, "fr", { numeric: true }),
    );
    // Emplacement SANS AUCUN gisement : une entrée « tout l'emplacement », pour
    // qu'il reste comptable EN BLOC par proforma. C'était le cas des entrepôts
    // S3/S4/S5 ; la règle vaut pour tout emplacement déclaré, le type de zone
    // étant libre.
    if (liste.length === 0 && !gisementsLoading) {
      liste.push({
        code: emplacement,
        type: emplacement,
        libelle: "tout l'emplacement",
        deduction: enDeduction.has(emplacement.toUpperCase()),
        ...(bipes
          ? { nbBipes: bipes[emplacement.toUpperCase()] || 0 }
          : {}),
      });
    }
    return liste;
  }, [emplacement, gisementsData, gisementsLoading, zones]);

  const zoneChoisie = useMemo(
    () => zonesEmplacement.find((z) => cleZone(z) === zoneKey) || null,
    [zonesEmplacement, zoneKey],
  );

  // Zone marquée EN DÉDUCTION : le mode est FORCÉ sur « Déduction » (et le
  // sélecteur verrouillé plus bas) — le serveur l'impose de toute façon à
  // l'import (13/12/2026, demande client).
  useEffect(() => {
    if (zoneChoisie?.deduction && mode !== "deduction") setMode("deduction");
  }, [zoneChoisie, mode]);

  const deduction = mode === "deduction";
  const pretAImporter = !!zoneChoisie && !!entrepriseId;
  const filtreOk = filtreRenseigne(filtreProformas);

  // ÉTAPE 1 — aperçu SANS écriture : le récap des lignes du fichier et leur
  // effet sur le comptage de la zone, pour vérification (13/12/2026 — même
  // parcours que l'import de proformas).
  const verifierExcel = async (file) => {
    if (!zoneChoisie) return;
    try {
      const r = await apercuExcelMut({
        entrepriseId,
        file,
        mode,
        zoneCode: zoneChoisie.code,
        emplacement: zoneChoisie.type || "",
      }).unwrap();
      setApercuExcel({ apercu: r, file });
    } catch (err) {
      onMessage?.(
        err?.data?.message || "Lecture du fichier impossible.",
        "error",
      );
    }
  };

  // ÉTAPE 2 — écriture réelle, après confirmation de l'aperçu. `imprimer:
  // false` : c'est la fenêtre de FIN qui demande si la fiche doit sortir de
  // l'imprimante (archivage et lignes identiques dans les deux cas).
  const lancerExcel = async () => {
    if (!zoneChoisie || !apercuExcel) return;
    try {
      const r = await importExcel({
        entrepriseId,
        file: apercuExcel.file,
        mode,
        zoneCode: zoneChoisie.code,
        emplacement: zoneChoisie.type || "",
        imprimer: false,
      }).unwrap();
      setApercuExcel(null);
      setFinImportExcel({
        message: r?.message || "Fichier importé.",
        ficheExistait: !!r?.fiche?.existait,
        zone: zoneChoisie,
      });
    } catch (err) {
      setApercuExcel(null);
      onMessage?.(err?.data?.message || "Import Excel impossible.", "error");
    }
  };

  // ÉTAPE 3 — le choix d'impression (mêmes chemins que les proformas).
  const terminerExcelAvecImpression = async () => {
    const fin = finImportExcel;
    setFinImportExcel(null);
    try {
      const r = await imprimerFicheExcel({
        entrepriseId,
        zoneCode: fin.zone.code,
        emplacement: fin.zone.type || "",
      }).unwrap();
      onMessage?.(
        `${fin.message} ${r?.message || "Fiche envoyée à l'imprimante."}`,
        "success",
      );
    } catch (e) {
      // L'import, lui, est FAIT : on le dit, avec l'échec d'impression.
      onMessage?.(
        `${fin.message} ⚠️ Impression impossible (${
          e?.data?.message || "erreur"
        }) — la fiche reste imprimable depuis l'écran Fiches de contrôle.`,
        "success",
      );
    }
  };
  const terminerExcelSansImpression = () => {
    const fin = finImportExcel;
    setFinImportExcel(null);
    onMessage?.(
      `${fin.message} Fiche non imprimée — elle reste dans « À imprimer » de l'écran Fiches de contrôle.`,
      "success",
    );
  };

  return (
    <div className={`icz-card ${ouvert ? "icz-ouvert" : "icz-replie"}`}>
      <button
        type="button"
        className="icz-toggle"
        onClick={() => setOuvert((o) => !o)}
        aria-expanded={ouvert}
      >
        {ouvert ? <HiChevronDown /> : <HiChevronRight />}
        <HiViewGrid />
        <span className="icz-toggle-titre">Comptage sans collecteur</span>
        <span className="icz-toggle-sous">
          Excel ou proforma, pour un rayon compté sans terminal
        </span>
      </button>

      {ouvert && (
        <div className="icz-corps">
          <p className="icz-hint">
            Pour un rayon compté sur papier ou saisi en proforma : choisissez la
            zone, puis importez le comptage. Il s'ajoute à ce qui a déjà été
            compté sur cette zone — ou s'en retranche, selon le mode.
          </p>

          <div className="icz-row">
            <label className="icz-field">
              <span>Emplacement</span>
              <select
                className="icz-select"
                value={emplacement}
                onChange={(e) => {
                  setEmplacement(e.target.value);
                  setZoneKey("");
                }}
              >
                <option value="">— Choisir —</option>
                {emplacements.map((e) => (
                  <option key={e.key} value={e.key}>
                    {e.key}
                  </option>
                ))}
              </select>
            </label>

            <label className="icz-field icz-grow">
              <span>Zone / gisement</span>
              <select
                className="icz-select"
                value={zoneKey}
                onChange={(e) => setZoneKey(e.target.value)}
                disabled={!emplacement || gisementsLoading}
              >
                <option value="">
                  {!emplacement
                    ? "— Choisir d'abord un emplacement —"
                    : gisementsLoading
                      ? "Recherche des gisements…"
                      : zonesEmplacement.length
                        ? "— Choisir un gisement —"
                        : "Aucun gisement pour cet emplacement"}
                </option>
                {zonesEmplacement.map((z) => (
                  /* Couleur = état du bipage (13/12/2026, demande client) :
                     VERT quand la zone porte déjà des articles bipés, ROUGE
                     quand « aucun bipage ». Un <option> ne se colore qu'en
                     entier (texte brut), d'où la classe sur toute la ligne ;
                     pas d'info bipage (backend pas déployé) → pas de couleur. */
                  <option
                    key={cleZone(z)}
                    value={cleZone(z)}
                    className={
                      z.nbBipes === undefined
                        ? ""
                        : z.nbBipes > 0
                          ? "icz-opt-bipee"
                          : "icz-opt-vide"
                    }
                  >
                    {libelleZone(z)}
                    {z.nbArticles ? ` · ${z.nbArticles} art. ERP` : ""}
                    {/* Déjà compté sur l'inventaire actif (13/12/2026) :
                        « aucun bipage » dit qu'il reste tout à compter. */}
                    {z.nbBipes === undefined
                      ? ""
                      : z.nbBipes > 0
                        ? ` · ${z.nbBipes} bipé${z.nbBipes > 1 ? "s" : ""}`
                        : " · aucun bipage"}
                    {z.deduction ? " · DÉDUCTION" : ""}
                  </option>
                ))}
              </select>
            </label>

            <label className="icz-field">
              <span>Mode</span>
              <select
                className="icz-select"
                value={mode}
                onChange={(e) => setMode(e.target.value)}
                // Zone marquée EN DÉDUCTION : mode verrouillé (le serveur
                // l'impose de toute façon à l'import).
                disabled={!!zoneChoisie?.deduction}
                title={
                  zoneChoisie?.deduction
                    ? "Zone marquée EN DÉDUCTION : tout import y est automatiquement retranché (quantités négatives). Le mode est verrouillé."
                    : "Comptage : les quantités s'ajoutent. Déduction : elles sont retranchées (ventes d'une partie du magasin restée ouverte)."
                }
              >
                <option value="inventaire">Comptage (+)</option>
                <option value="deduction">Déduction (−)</option>
              </select>
            </label>
          </div>

          <div className="icz-row icz-actions">
            <button
              className={`btn-primary ${deduction ? "icz-btn-deduction" : ""}`}
              onClick={() => fileRef.current?.click()}
              disabled={!pretAImporter || importingExcel || calculApercuExcel}
              title={
                pretAImporter
                  ? "Importer un fichier Excel (colonnes CODE et QUANTITE) — un récap de vérification s'affiche avant toute écriture"
                  : "Choisissez d'abord une zone"
              }
            >
              <HiUpload />{" "}
              {calculApercuExcel
                ? "Analyse…"
                : importingExcel
                  ? "Import…"
                  : "Importer un Excel"}
            </button>

            <button
              className={`btn-primary ${deduction ? "icz-btn-deduction" : ""}`}
              onClick={() => setShowProformas(true)}
              disabled={!pretAImporter}
              title={
                pretAImporter
                  ? "Choisir une proforma de l'ERP"
                  : "Choisissez d'abord une zone"
              }
            >
              <HiDocumentText /> Depuis une proforma
            </button>

            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xlsm,.xls"
              style={{ display: "none" }}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = ""; // permet de réimporter le même fichier
                // Aperçu d'abord : rien n'est écrit tant que le récap n'est
                // pas confirmé (13/12/2026).
                if (file) verifierExcel(file);
              }}
            />

            <a
              className="icz-modele"
              href={`${BASE_URL}${getModeleExcelBipageUrl(entrepriseId)}`}
              title="Télécharger le modèle Excel (mode d'emploi dans l'onglet Aide)"
            >
              <HiDownload /> Modèle Excel
            </a>
          </div>

          {/* Sélection de proformas de l'inventaire : rappelée ici, modifiable
              en un clic, mais plus jamais redemandée à chaque import. */}
          <div className="icz-filtre-resume">
            <HiDocumentText />
            {filtreOk ? (
              <span>
                Proformas de l'inventaire : <b>{resumeFiltreProformas(filtreProformas)}</b>
              </span>
            ) : (
              <span className="icz-filtre-vide">
                Aucune sélection de proformas définie pour cet inventaire.
              </span>
            )}
            <button
              type="button"
              className="icz-filtre-modifier"
              onClick={() => setEditionFiltre(true)}
            >
              <HiPencilAlt /> {filtreOk ? "Modifier" : "Définir"}
            </button>
          </div>

          {zoneChoisie ? (
            <div className={`icz-cible ${deduction ? "icz-cible-deduction" : ""}`}>
              {deduction ? "À retrancher de" : "À ajouter à"} la zone{" "}
              <b>{libelleZone(zoneChoisie)}</b>
              {deduction && (
                <>
                  {" "}
                  — les quantités seront enregistrées en <b>négatif</b>
                  {zoneChoisie.deduction && (
                    <> (zone marquée <b>EN DÉDUCTION</b> : mode imposé)</>
                  )}
                  .
                </>
              )}
            </div>
          ) : (
            <div className="icz-cible icz-cible-vide">
              Aucune zone choisie : l'import est désactivé.
            </div>
          )}
        </div>
      )}

      {/* Récap de vérification de l'import Excel : même fenêtre que les
          proformas — rien n'est écrit tant que ce n'est pas confirmé. */}
      {apercuExcel && (
        <ApercuImportModal
          apercu={apercuExcel.apercu}
          enCours={importingExcel}
          onRetour={() => setApercuExcel(null)}
          onConfirmer={lancerExcel}
        />
      )}

      {/* Fin d'import Excel : imprimer la fiche, ou pas — même fenêtre que
          les proformas. */}
      {finImportExcel && (
        <ModaleChoixImpression
          zone={finImportExcel.zone}
          message={finImportExcel.message}
          ficheExistait={finImportExcel.ficheExistait}
          enCours={impressionExcelEnCours}
          onImprimer={terminerExcelAvecImpression}
          onSansImpression={terminerExcelSansImpression}
        />
      )}

      {editionFiltre && (
        <FiltreProformasModal
          entrepriseId={entrepriseId}
          filtre={filtreProformas}
          onClose={() => setEditionFiltre(false)}
          onDone={(msg) => {
            setEditionFiltre(false);
            onMessage?.(msg, "success");
          }}
        />
      )}

      {showProformas && zoneChoisie && (
        <ProformasModal
          entrepriseId={entrepriseId}
          zone={zoneChoisie}
          mode={mode}
          filtre={filtreProformas}
          onClose={() => setShowProformas(false)}
          onModifierFiltre={() => {
            setShowProformas(false);
            setEditionFiltre(true);
          }}
          onDone={(msg) => {
            setShowProformas(false);
            onMessage?.(msg, "success");
          }}
        />
      )}
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
//  MODALE « Sélection des proformas de l'inventaire »
//
//  Saisie UNE FOIS (normalement à l'initialisation de l'inventaire) : la plage
//  de dates et les clients ne changent pas d'une zone à l'autre. Sans au moins
//  un critère, la recherche balaierait toute la table proforma de l'ERP.
// ───────────────────────────────────────────────────────────────────────────

export const FiltreProformasModal = ({
  entrepriseId,
  filtre,
  onClose,
  onDone,
}) => {
  const [dateDebut, setDateDebut] = useState(filtre?.dateDebut || "");
  const [dateFin, setDateFin] = useState(filtre?.dateFin || "");
  const [clients, setClients] = useState(filtre?.clients || "");
  const [erreur, setErreur] = useState("");

  const [enregistrer, { isLoading }] = useSetFiltreProformasMutation();

  const valider = async () => {
    setErreur("");
    if (!dateDebut && !dateFin && !clients.trim()) {
      setErreur(
        "Renseignez au moins une plage de dates ou un numéro de client : sans filtre, toute la table des proformas serait balayée.",
      );
      return;
    }
    try {
      await enregistrer({ entrepriseId, dateDebut, dateFin, clients }).unwrap();
      onDone("Sélection des proformas enregistrée pour cet inventaire.");
    } catch (e) {
      setErreur(e?.data?.message || "Enregistrement impossible.");
    }
  };

  return (
    <div className="icz-overlay" onClick={onClose}>
      <div className="icz-modal icz-modal-etroit" onClick={(e) => e.stopPropagation()}>
        <div className="icz-modal-head">
          <h2>
            <HiDocumentText /> Proformas de cet inventaire
          </h2>
          <button className="btn-icon" onClick={onClose} title="Fermer">
            <HiX />
          </button>
        </div>

        <p className="icz-hint">
          Ces critères valent pour <b>tout l'inventaire</b> : ils ne seront plus
          redemandés à chaque import. La fenêtre « Depuis une proforma »
          affichera directement les documents correspondants.
        </p>

        <div className="icz-filtres">
          <label>
            Du
            <input
              type="date"
              value={dateDebut}
              onChange={(e) => setDateDebut(e.target.value)}
            />
          </label>
          <label>
            au
            <input
              type="date"
              value={dateFin}
              onChange={(e) => setDateFin(e.target.value)}
            />
          </label>
          <label className="icz-grow">
            Client(s)
            <input
              type="text"
              placeholder="9900 ou 9900, 9901…"
              value={clients}
              onChange={(e) => setClients(e.target.value)}
            />
          </label>
        </div>

        {erreur && <div className="icz-msg err">{erreur}</div>}

        <div className="icz-modal-actions">
          <button className="btn-icon" onClick={onClose}>
            Annuler
          </button>
          <button className="btn-primary" onClick={valider} disabled={isLoading}>
            {isLoading ? "Enregistrement…" : "Enregistrer"}
          </button>
        </div>
      </div>
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
//  MODALE « Depuis une proforma »
//
//  La zone et le mode viennent du bloc parent, la plage de dates et les clients
//  de l'inventaire : la modale n'a plus qu'à AFFICHER les documents et à les
//  cocher. Toute proforma portant au moins une ligne article est intégrable —
//  son observation n'est plus un critère, juste une information affichée.
// ───────────────────────────────────────────────────────────────────────────

const ProformasModal = ({
  entrepriseId,
  zone,
  mode,
  filtre,
  onClose,
  onModifierFiltre,
  onDone,
}) => {
  const [selection, setSelection] = useState([]); // [numfact]
  const [erreur, setErreur] = useState("");
  // Les proformas DÉJÀ intégrées sur cet inventaire sont séparées dans leur
  // propre onglet (demande client du 30/10/2026) : la liste de travail ne
  // montre que ce qui reste à importer, sans risque de double intégration.
  const [onglet, setOnglet] = useState("a_importer"); // a_importer | importees
  // Filtres INSTANTANÉS sur la liste affichée (demandes client des 08 et
  // 08/12/2026) — sans relancer la recherche DBF, la sélection de
  // l'inventaire reste inchangée :
  //   · texte libre (n° de proforma, n° / nom de client, observation) ;
  //   · UN client, choisi parmi ceux présents dans la liste ;
  //   · masquer les proformas SANS LIGNE article (grisées, non intégrables —
  //     elles encombrent la liste quand on cherche quoi importer).
  const [filtreTexte, setFiltreTexte] = useState("");
  const [filtreClient, setFiltreClient] = useState(""); // String(tiers)
  const [masquerSansLigne, setMasquerSansLigne] = useState(false);
  // Aperçu d'impact : rien n'est écrit tant qu'il n'est pas confirmé.
  const [apercu, setApercu] = useState(null);
  // Fin d'import (08/12/2026) : l'import n'imprime plus tout seul — cette
  // fenêtre propose d'envoyer (ou non) la fiche de contrôle à l'imprimante.
  // Quel que soit le choix, la fiche est régénérée/archivée et les lignes
  // sont dans le Détail des bipages. { message, ficheExistait }
  const [finImport, setFinImport] = useState(null);

  const [chercher, { data, isFetching }] = useLazyGetProformasBipageQuery();
  const [demanderApercu, { isLoading: calculApercu }] =
    useApercuImportProformasMutation();
  const [importer, { isLoading: importing }] =
    useImportProformasBipageMutation();
  const [imprimerFiche, { isLoading: impressionEnCours }] =
    useImprimerFicheImportsZoneMutation();

  const proformas = useMemo(() => data?.proformas || [], [data]);
  const nonImportees = useMemo(
    () => proformas.filter((p) => !p.dejaImportee),
    [proformas],
  );
  // Liste serveur COMPLÈTE des proformas intégrées sur l'inventaire — y compris
  // celles sorties du filtre dates/clients courant. Mémoïsée : elle nourrit le
  // useMemo `importeesSurZone` (bandeau de la zone de destination).
  const dejaImportees = useMemo(
    () => data?.proformasImportees || [],
    [data],
  );
  const ongletListe = useMemo(
    () => (onglet === "importees" ? dejaImportees : nonImportees),
    [onglet, dejaImportees, nonImportees],
  );
  // Clients PRÉSENTS dans l'onglet courant (n° + nom + nb de proformas) :
  // les options du filtre client viennent de la liste, jamais d'une saisie.
  const clientsDisponibles = useMemo(() => {
    const parTiers = new Map();
    for (const p of ongletListe) {
      const cle = String(p.tiers ?? "").trim();
      if (!cle) continue;
      const c =
        parTiers.get(cle) || { tiers: cle, nom: p.nomClient || "", nb: 0 };
      c.nb += 1;
      if (!c.nom && p.nomClient) c.nom = p.nomClient;
      parTiers.set(cle, c);
    }
    return [...parTiers.values()].sort((a, b) =>
      a.tiers.localeCompare(b.tiers, "fr", { numeric: true }),
    );
  }, [ongletListe]);
  const qFiltre = filtreTexte.trim().toLowerCase();
  const filtresActifs = !!qFiltre || !!filtreClient || masquerSansLigne;
  const affichees = ongletListe.filter((p) => {
    if (masquerSansLigne && !(Number(p.nbLignes) > 0)) return false;
    if (filtreClient && String(p.tiers ?? "").trim() !== filtreClient)
      return false;
    if (
      qFiltre &&
      !`${p.numfact} ${p.tiers ?? ""} ${p.nomClient || ""} ${p.observation || ""}`
        .toLowerCase()
        .includes(qFiltre)
    )
      return false;
    return true;
  });
  const integrables = affichees.filter((p) => p.eligible);
  // Proformas déjà intégrées sur LA zone de destination (comptage et
  // déduction confondus) : la réponse directe à « qu'est-ce qui est déjà
  // dedans ? » avant d'en ajouter. Comparaison TOLÉRANTE (casse / espaces) :
  // le code de zone vient de sources différentes selon l'import.
  const importeesSurZone = useMemo(() => {
    const norme = (v) => String(v || "").trim().toUpperCase();
    return dejaImportees.filter((p) =>
      (p.dejaImportee?.zones || []).some(
        (z) =>
          norme(z.code) === norme(zone.code) &&
          norme(z.type) === norme(zone.type),
      ),
    );
  }, [dejaImportees, zone]);
  const deduction = mode === "deduction";
  const filtreOk = filtreRenseigne(filtre);
  const toutCoche =
    integrables.length > 0 &&
    integrables.every((p) => selection.includes(p.numfact));

  // ⚠️ Dépendances sur les VALEURS, pas sur l'objet `filtre` : l'écran
  // rafraîchit la session toutes les 4 s, et une dépendance sur l'objet
  // relancerait un balayage des proformas à chaque passage.
  const fDebut = filtre?.dateDebut || "";
  const fFin = filtre?.dateFin || "";
  const fClients = filtre?.clients || "";

  const lancerRecherche = React.useCallback(async () => {
    setErreur("");
    setSelection([]);
    try {
      await chercher({
        entrepriseId,
        dateDebut: fDebut,
        dateFin: fFin,
        clients: fClients,
      }).unwrap();
    } catch (e) {
      setErreur(e?.data?.message || "Recherche impossible.");
    }
  }, [chercher, entrepriseId, fDebut, fFin, fClients]);

  // La liste s'affiche dès l'ouverture : les critères sont ceux de
  // l'inventaire, il n'y a plus rien à saisir avant de chercher.
  useEffect(() => {
    if (filtreOk) lancerRecherche();
  }, [filtreOk, lancerRecherche]);

  const toggle = (numfact) =>
    setSelection((s) =>
      s.includes(numfact) ? s.filter((n) => n !== numfact) : [...s, numfact],
    );

  // ÉTAPE 1 — on ne valide plus dans le vide : on affiche d'abord ce que
  // l'opération va faire au comptage déjà en place (et l'état de la zone).
  const verifier = async () => {
    setErreur("");
    try {
      const r = await demanderApercu({
        entrepriseId,
        zoneCode: zone.code,
        emplacement: zone.type || "",
        mode,
        items: selection.map((numfact) => ({ numfact })),
      }).unwrap();
      setApercu(r);
    } catch (e) {
      setErreur(e?.data?.message || "Aperçu impossible.");
    }
  };

  // ÉTAPE 2 — écriture réelle, après confirmation de l'aperçu. L'import part
  // avec `imprimer: false` : c'est la fenêtre de FIN qui demande si la fiche
  // doit sortir de l'imprimante (archivage et lignes identiques dans les deux
  // cas — seul le déclenchement de l'imprimante dépend du choix).
  const valider = async () => {
    setErreur("");
    try {
      const r = await importer({
        entrepriseId,
        zoneCode: zone.code,
        emplacement: zone.type || "",
        mode,
        items: selection.map((numfact) => ({ numfact })),
        imprimer: false,
      }).unwrap();
      setApercu(null);
      setFinImport({
        message: r?.message || "Proformas intégrées.",
        ficheExistait: !!r?.fiche?.existait,
      });
    } catch (e) {
      setApercu(null);
      setErreur(e?.data?.message || "Import impossible.");
    }
  };

  // ÉTAPE 3 — le choix d'impression. Les deux chemins ferment la fenêtre.
  const terminerAvecImpression = async () => {
    try {
      const r = await imprimerFiche({
        entrepriseId,
        zoneCode: zone.code,
        emplacement: zone.type || "",
      }).unwrap();
      onDone(`${finImport.message} ${r?.message || "Fiche envoyée à l'imprimante."}`);
    } catch (e) {
      // L'import, lui, est FAIT : on le dit, avec l'échec d'impression — la
      // fiche reste imprimable depuis l'écran Fiches de contrôle.
      onDone(
        `${finImport.message} ⚠️ Impression impossible (${
          e?.data?.message || "erreur"
        }) — la fiche reste imprimable depuis l'écran Fiches de contrôle.`,
      );
    }
  };
  const terminerSansImpression = () => {
    onDone(
      `${finImport.message} Fiche non imprimée — elle reste dans « À imprimer » de l'écran Fiches de contrôle.`,
    );
  };

  return (
    <div className="icz-overlay" onClick={onClose}>
      <div className="icz-modal" onClick={(e) => e.stopPropagation()}>
        <div className="icz-modal-head">
          <h2>
            <HiDocumentText /> Compter la zone {zone.code} depuis une proforma
          </h2>
          <button className="btn-icon" onClick={onClose} title="Fermer">
            <HiX />
          </button>
        </div>

        <div className={`icz-cible ${deduction ? "icz-cible-deduction" : ""}`}>
          Destination : <b>{libelleZone(zone)}</b> —{" "}
          {deduction ? (
            <>
              mode <b>déduction</b>, les quantités seront retranchées du comptage
            </>
          ) : (
            <>
              mode <b>comptage</b>, les quantités s'ajoutent au comptage existant
            </>
          )}
          .
        </div>

        {/* Ce que la zone contient DÉJÀ : les proformas intégrées dessus
            (comptage et déduction), avant d'en ajouter d'autres.
            ⚠️ Masqué PENDANT le chargement : RTK Query ressert la dernière
            réponse pendant la recherche — sans ce garde, la liste de la zone
            PRÉCÉDENTE s'affichait une seconde sur une zone vierge (constaté
            client, 08/12/2026). */}
        {!isFetching && importeesSurZone.length > 0 && (
          <div className="icz-zone-importees">
            <span className="icz-zone-importees-titre">
              Déjà intégrée{importeesSurZone.length > 1 ? "s" : ""} sur cette
              zone ({importeesSurZone.length}) :
            </span>
            {importeesSurZone.map((p) => {
              const modes = (p.dejaImportee?.zones || []).filter(
                (z) =>
                  z.code === zone.code &&
                  (z.type || "") === (zone.type || ""),
              );
              const enDeduction = modes.some((z) => z.mode === "deduction");
              const enComptage = modes.some((z) => z.mode !== "deduction");
              return (
                <span
                  key={p.numfact}
                  className="icz-badge-zone"
                  title={`${p.tiers ?? ""} ${p.nomClient || ""}`.trim() || undefined}
                >
                  {p.numfact}
                  {enComptage && enDeduction
                    ? " ±"
                    : enDeduction
                      ? " −"
                      : ""}
                </span>
              );
            })}
          </div>
        )}

        <div className="icz-bandeau-filtre">
          <span>
            {filtreOk ? (
              <>
                Proformas de l'inventaire :{" "}
                <b>{resumeFiltreProformas(filtre)}</b>
              </>
            ) : (
              "Aucune sélection de proformas n'a été définie pour cet inventaire."
            )}
          </span>
          <div className="icz-bandeau-actions">
            <button
              className="btn-icon"
              onClick={lancerRecherche}
              disabled={!filtreOk || isFetching}
              title="Recharger la liste"
            >
              <HiRefresh />
            </button>
            <button className="btn-icon" onClick={onModifierFiltre}>
              <HiPencilAlt /> {filtreOk ? "Modifier" : "Définir"}
            </button>
          </div>
        </div>

        {erreur && <div className="icz-msg err">{erreur}</div>}

        {/* Onglets + filtres masqués PENDANT la recherche : même garde que le
            bandeau — pas de compteurs ni de liste périmés le temps du
            rechargement. */}
        {data && !isFetching && (
          <>
            <div className="icz-onglets">
              <button
                type="button"
                className={`icz-onglet ${onglet === "a_importer" ? "actif" : ""}`}
                onClick={() => {
                  setOnglet("a_importer");
                  setSelection([]);
                  // Le filtre client est propre à chaque onglet : les clients
                  // présents n'y sont pas les mêmes.
                  setFiltreClient("");
                }}
              >
                À importer ({nonImportees.length})
              </button>
              <button
                type="button"
                className={`icz-onglet ${onglet === "importees" ? "actif" : ""}`}
                onClick={() => {
                  setOnglet("importees");
                  setSelection([]);
                  setFiltreClient("");
                }}
              >
                Déjà importées ({dejaImportees.length})
              </button>
              <span className="icz-resultats-inline">
                {filtresActifs ? (
                  <>
                    <b>{affichees.length}</b> / {ongletListe.length}{" "}
                    proforma(s) après filtre, dont <b>{integrables.length}</b>{" "}
                    intégrable(s).
                  </>
                ) : (
                  <>
                    {data.total} proforma(s) trouvée(s), dont{" "}
                    <b>{data.nbEligibles}</b> intégrable(s).
                  </>
                )}
              </span>
            </div>

            {/* Filtres INSTANTANÉS de la liste : recherche libre (n° de
                proforma, client, observation), client présent dans la liste,
                et masquage des proformas sans ligne article. Rien ne relance
                la recherche DBF ni ne touche à la sélection de l'inventaire. */}
            <div className="icz-filtres-liste">
              <input
                type="search"
                className="icz-filtre-rapide"
                placeholder="Rechercher : n° proforma, client, observation…"
                value={filtreTexte}
                onChange={(e) => setFiltreTexte(e.target.value)}
              />
              <select
                className="icz-filtre-rapide icz-filtre-client"
                value={filtreClient}
                onChange={(e) => setFiltreClient(e.target.value)}
                aria-label="Filtrer par client"
                title="Ne montrer que les proformas d'un client présent dans la liste"
              >
                <option value="">Tous les clients ({clientsDisponibles.length})</option>
                {clientsDisponibles.map((c) => (
                  <option key={c.tiers} value={c.tiers}>
                    {c.tiers}
                    {c.nom ? ` — ${c.nom}` : ""} ({c.nb})
                  </option>
                ))}
              </select>
              <label
                className="icz-filtre-sansligne"
                title="Masquer les proformas sans aucune ligne article : elles ne sont pas intégrables (grisées) et encombrent la liste."
              >
                <input
                  type="checkbox"
                  checked={masquerSansLigne}
                  onChange={(e) => setMasquerSansLigne(e.target.checked)}
                />
                Masquer les proformas sans ligne
              </label>
            </div>
          </>
        )}

        {onglet === "importees" && dejaImportees.length > 0 && (
          <div className="icz-msg attention">
            Ces proformas ont déjà été intégrées sur cet inventaire. Ne les
            réimportez que volontairement (ex. déduction après comptage) :
            réimporter sur la même zone et le même mode <b>remplace</b> les
            lignes précédentes, sur une autre zone les <b>ajoute</b>.
          </div>
        )}

        <div className="icz-modal-table">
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
                        toutCoche ? [] : integrables.map((p) => p.numfact),
                      )
                    }
                  />
                </th>
                <th>N° proforma</th>
                <th>Date</th>
                <th>Client</th>
                <th>Observation</th>
                <th>Vendeur</th>
                <th>Lignes</th>
                {onglet === "importees" && <th>Importée</th>}
              </tr>
            </thead>
            <tbody>
              {!filtreOk ? (
                <tr>
                  <td colSpan={8} className="no-data">
                    Définissez d'abord la plage de dates et les clients de cet
                    inventaire : c'est la seule fois où on vous les demande.
                  </td>
                </tr>
              ) : isFetching ? (
                <tr>
                  <td colSpan={8} className="no-data">
                    Recherche des proformas…
                  </td>
                </tr>
              ) : !data ? (
                <tr>
                  <td colSpan={8} className="no-data">
                    Aucune donnée.
                  </td>
                </tr>
              ) : affichees.length === 0 ? (
                <tr>
                  <td colSpan={8} className="no-data">
                    {filtresActifs
                      ? "Aucune proforma ne correspond aux filtres (recherche, client, sans ligne)."
                      : onglet === "importees"
                        ? "Aucune proforma importée sur cet inventaire pour cette sélection."
                        : dejaImportees.length
                          ? "Tout est importé : les proformas de cette sélection sont dans l'onglet « Déjà importées »."
                          : "Aucune proforma sur cette sélection."}
                  </td>
                </tr>
              ) : (
                affichees.map((p) => (
                  <tr key={p.numfact} className={p.eligible ? "" : "icz-row-ko"}>
                    <td>
                      {p.eligible && (
                        <input
                          type="checkbox"
                          checked={selection.includes(p.numfact)}
                          onChange={() => toggle(p.numfact)}
                        />
                      )}
                    </td>
                    <td className="mono">{p.numfact}</td>
                    <td>
                      {p.datfact
                        ? new Date(p.datfact).toLocaleDateString("fr-FR")
                        : "—"}
                    </td>
                    <td className="desig-cell">
                      {p.tiers} {p.nomClient}
                    </td>
                    <td className="desig-cell">
                      {p.observation || "—"}
                      {!p.eligible && p.raison && (
                        <div className="icz-raison">{p.raison}</div>
                      )}
                    </td>
                    <td>
                      {p.agentNom || (p.agentCode ? `Code ${p.agentCode}` : "—")}
                    </td>
                    <td className="num-cell">{p.nbLignes}</td>
                    {onglet === "importees" && (
                      <td className="desig-cell">
                        {p.dejaImportee?.at
                          ? `le ${new Date(p.dejaImportee.at).toLocaleDateString("fr-FR")}`
                          : ""}
                        {(p.dejaImportee?.zones || []).map((z) => (
                          <span
                            key={`${z.code}|${z.type}|${z.mode}`}
                            className="icz-badge-zone"
                            title={z.mode === "deduction" ? "Importée en déduction" : "Importée en comptage"}
                          >
                            {z.code}
                            {z.type ? ` (${z.type})` : ""}
                            {z.mode === "deduction" ? " −" : ""}
                          </span>
                        ))}
                        {/* Fiche de contrôle PDF des lignes intégrées (même
                            rendu que les fiches du watcher), nouvel onglet. */}
                        <button
                          type="button"
                          className="btn-icon icz-fiche-btn"
                          title="Imprimer la fiche de contrôle de cette proforma"
                          onClick={() =>
                            window.open(
                              `${BASE_URL}/api/bipages/${entrepriseId}/proformas/${encodeURIComponent(p.numfact)}/fiche-pdf`,
                              "_blank",
                            )
                          }
                        >
                          <HiPrinter /> Fiche
                        </button>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="icz-modal-actions">
          <button className="btn-icon" onClick={onClose}>
            Annuler
          </button>
          <button
            className={`btn-primary ${deduction ? "icz-btn-deduction" : ""}`}
            onClick={verifier}
            disabled={selection.length === 0 || calculApercu}
          >
            <HiUpload />{" "}
            {calculApercu
              ? "Calcul…"
              : `Vérifier ${selection.length} proforma(s)`}
          </button>
        </div>
      </div>

      {apercu && (
        <ApercuImportModal
          apercu={apercu}
          enCours={importing}
          onRetour={() => setApercu(null)}
          onConfirmer={valider}
        />
      )}

      {/* FIN D'IMPORT — proposer l'impression de la fiche de contrôle
          (fenêtre partagée avec l'import Excel). */}
      {finImport && (
        <ModaleChoixImpression
          zone={zone}
          message={finImport.message}
          ficheExistait={finImport.ficheExistait}
          enCours={impressionEnCours}
          onImprimer={terminerAvecImpression}
          onSansImpression={terminerSansImpression}
        />
      )}
    </div>
  );
};

// ───────────────────────────────────────────────────────────────────────────
//  MODALE « Import terminé — imprimer la fiche ? »
//
//  Partagée par l'import de proformas et l'import Excel (13/12/2026). Pas de
//  clic sur l'overlay pour fermer : le choix doit être explicite (les deux
//  boutons ferment la fenêtre). ⚠️ stopPropagation sur l'overlay AUSSI :
//  rendue DANS l'overlay de la fenêtre proforma, dont le onClick fermerait
//  tout sans choix. « Ne pas imprimer » est un VRAI bouton (icz-btn-sec),
//  même gabarit que « Imprimer » — demande client du 13/12/2026.
// ───────────────────────────────────────────────────────────────────────────

const ModaleChoixImpression = ({
  zone,
  message,
  ficheExistait,
  enCours,
  onImprimer,
  onSansImpression,
}) => (
  <div className="icz-overlay" onClick={(e) => e.stopPropagation()}>
    <div
      className="icz-modal icz-modal-etroit"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="icz-modal-head">
        <h2>
          <HiPrinter /> Import terminé — imprimer la fiche ?
        </h2>
      </div>
      <div className="icz-msg ok">{message}</div>
      <p className="icz-hint">
        La fiche de contrôle de la zone <b>{libelleZone(zone)}</b> a été{" "}
        {ficheExistait ? (
          <>
            <b>régénérée</b> (réédition : cet import s'ajoute à ceux déjà
            intégrés sur la zone)
          </>
        ) : (
          <>
            <b>créée</b> (première édition pour cette zone)
          </>
        )}{" "}
        et archivée. Les lignes sont déjà dans le Détail des bipages et le
        calcul des écarts — <b>quel que soit votre choix</b>, seul le départ
        vers l'imprimante en dépend.
      </p>
      <div className="icz-modal-actions">
        <button
          className="icz-btn-sec"
          onClick={onSansImpression}
          disabled={enCours}
        >
          <HiX /> Ne pas imprimer
        </button>
        <button className="btn-primary" onClick={onImprimer} disabled={enCours}>
          <HiPrinter />{" "}
          {enCours
            ? "Envoi…"
            : ficheExistait
              ? "Imprimer (réédition)"
              : "Imprimer la fiche"}
        </button>
      </div>
    </div>
  </div>
);

// ───────────────────────────────────────────────────────────────────────────
//  MODALE « Vérifier avant d'intégrer »
//
//  Un import n'arrive jamais sur une zone vierge : elle a souvent déjà été
//  papillonnée, comptée, parfois contrôlée. Cet écran répond aux deux questions
//  qu'on ne pouvait pas se poser avant de valider :
//    · la zone a-t-elle déjà été CONTRÔLÉE ? (le contrôle a porté sur un
//      comptage donné : le modifier après coup l'invalide) ;
//    · article par article, que restera-t-il ? La déduction se lit sur ce qui
//      est DÉJÀ compté, et les références absentes du comptage sont signalées.
//  Rien n'est écrit tant que « Confirmer » n'a pas été cliqué.
// ───────────────────────────────────────────────────────────────────────────

const fmtQte = (n) => {
  const v = Number(n) || 0;
  // Quantités au mètre : 3 décimales, zéros de fin supprimés.
  return v.toFixed(3).replace(/\.?0+$/, "") || "0";
};

const fmtMouvement = (n) => (n > 0 ? `+${fmtQte(n)}` : fmtQte(n));

const ApercuImportModal = ({ apercu, enCours, onRetour, onConfirmer }) => {
  const [assume, setAssume] = useState(false);
  const deduction = apercu.mode === "deduction";
  const dejaControlee = !!apercu.etat?.controle?.fait;
  const t = apercu.totaux || {};
  const echecs = (apercu.proformas || []).filter((p) => p.statut === "erreur");

  return (
    <div className="icz-overlay" onClick={onRetour}>
      <div className="icz-modal" onClick={(e) => e.stopPropagation()}>
        <div className="icz-modal-head">
          <h2>
            <HiExclamationCircle /> Vérifier avant d'intégrer
          </h2>
          <button className="btn-icon" onClick={onRetour} title="Fermer">
            <HiX />
          </button>
        </div>

        {/* Le cas qui doit arrêter la main de l'opérateur. */}
        {dejaControlee && (
          <div className="icz-alerte">
            <HiExclamationCircle />
            <div>
              <b>Cette zone a déjà été contrôlée</b>
              {apercu.etat.controle.at
                ? ` le ${new Date(apercu.etat.controle.at).toLocaleString("fr-FR", {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}`
                : ""}
              . Le contrôle a porté sur le comptage actuel : l'intégration va le
              modifier, et le contrôle ne vaudra plus pour la nouvelle valeur.
              Refaites-le après, ou annulez.
              <label className="icz-assume">
                <input
                  type="checkbox"
                  checked={assume}
                  onChange={(e) => setAssume(e.target.checked)}
                />
                J'ai compris, intégrer quand même
              </label>
            </div>
          </div>
        )}

        {/* Le comptage du collecteur n'est visible qu'une fois le .DAT traité
            par le poste d'impression : sans ce rappel, on lirait « 0 déjà
            compté » sur une zone pourtant déposée. */}
        {apercu.comptageEnAttente && (
          <div className="icz-msg attention">
            Cette zone a été déposée sur le collecteur mais son fichier de
            comptage n'est pas encore traité : le « déjà compté » ci-dessous est
            donc à zéro. Attendez la fiche de contrôle avant d'intégrer, sinon
            les quantités seront rapprochées d'un comptage incomplet.
          </div>
        )}

        <div className="icz-etat-zone">
          <span>
            Zone <b>{apercu.zone?.code}</b>
            {apercu.zone?.type ? ` (${apercu.zone.type})` : ""} —{" "}
            {deduction ? "déduction" : "comptage"}
          </span>
          <span className="icz-phases">
            {["papillonnage", "bipage", "controle"].map((ph) => (
              <span
                key={ph}
                className={`icz-phase ${apercu.etat?.[ph]?.fait ? "faite" : ""}`}
              >
                {ph === "controle" ? "contrôle" : ph}
                {apercu.etat?.[ph]?.fait ? " ✓" : " —"}
              </span>
            ))}
          </span>
        </div>

        <div className="icz-resultats">
          <span>
            {/* Même fenêtre pour les DEUX sources (13/12/2026) : proformas
                (totaux.nbProformas) ou fichier Excel (apercu.fichier). */}
            {t.nbProformas !== undefined && <>{t.nbProformas} proforma(s) · </>}
            {apercu.fichier && (
              <>
                Fichier <b>{apercu.fichier.nom}</b> · {apercu.fichier.lignes}{" "}
                ligne(s) ·{" "}
              </>
            )}
            <b>{t.nbArticles}</b> article(s) ·{" "}
            {fmtQte(t.unitesAvant)} déjà compté(s) → <b>{fmtQte(t.unitesApres)}</b>{" "}
            après ({fmtMouvement(t.unitesMouvement)})
            {t.nbNouveaux > 0 && (
              <>
                {" "}
                · <b>{t.nbNouveaux}</b> nouvelle(s) référence(s)
              </>
            )}
            {t.nbNegatifs > 0 && (
              <>
                {" "}
                · <b className="icz-txt-neg">{t.nbNegatifs}</b> résultat(s)
                négatif(s)
              </>
            )}
          </span>
        </div>

        {echecs.length > 0 && (
          <div className="icz-msg err">
            {echecs.length} proforma(s) ignorée(s) :{" "}
            {echecs.map((p) => `${p.numfact} (${p.message})`).join(", ")}.
          </div>
        )}

        {/* Lignes du fichier Excel écartées à la lecture : dites AVANT
            l'écriture, pas après. */}
        {(apercu.fichier?.ignorees || []).length > 0 && (
          <div className="icz-msg attention">
            {apercu.fichier.ignorees.length} ligne(s) du fichier ignorée(s)
            (quantité absente ou nulle) :{" "}
            {apercu.fichier.ignorees
              .slice(0, 10)
              .map((l) => `ligne ${l.ligne} (${l.code})`)
              .join(", ")}
            {apercu.fichier.ignorees.length > 10 ? ", …" : ""}.
          </div>
        )}

        <div className="icz-modal-table">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Article</th>
                <th>Désignation</th>
                <th className="num-cell">Déjà compté</th>
                <th className="num-cell">Mouvement</th>
                <th className="num-cell">Résultat</th>
              </tr>
            </thead>
            <tbody>
              {(apercu.articles || []).length === 0 ? (
                <tr>
                  <td colSpan={5} className="no-data">
                    Aucun article à intégrer.
                  </td>
                </tr>
              ) : (
                apercu.articles.map((a) => (
                  <tr
                    key={a.nart || a.code}
                    className={a.negatif ? "icz-row-neg" : ""}
                  >
                    <td className="mono">
                      {a.nart || a.code}
                      {a.nouveau && (
                        <span className="icz-badge-new" title="Jamais compté sur cette zone">
                          nouvelle réf.
                        </span>
                      )}
                    </td>
                    <td className="desig-cell">
                      {a.designation || (a.inconnu ? "Article non trouvé" : "—")}
                    </td>
                    <td className="num-cell">{fmtQte(a.avant)}</td>
                    <td
                      className={`num-cell ${
                        a.mouvement < 0 ? "icz-txt-neg" : "icz-txt-pos"
                      }`}
                    >
                      {fmtMouvement(a.mouvement)}
                    </td>
                    <td className="num-cell">
                      <b>{fmtQte(a.apres)}</b>
                      {a.negatif && (
                        <span
                          className="icz-badge-neg"
                          title="La déduction dépasse ce qui avait été compté"
                        >
                          négatif
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="icz-modal-actions">
          <button className="icz-btn-sec" onClick={onRetour}>
            <HiX /> Retour
          </button>
          <button
            className={`btn-primary ${deduction ? "icz-btn-deduction" : ""}`}
            onClick={onConfirmer}
            disabled={enCours || (dejaControlee && !assume)}
          >
            <HiUpload />{" "}
            {enCours
              ? "Intégration…"
              : `Confirmer : ${deduction ? "déduire" : "intégrer"} ${
                  t.nbArticles
                } article(s)`}
          </button>
        </div>
      </div>
    </div>
  );
};

export default ImportComptageZone;
