// src/components/Admin/IntegrationStockXl.jsx
//
// INTÉGRATION STOCK XL — génération des fichiers .dat de fin d'inventaire.
// DÉPLACÉ de l'écran « Détail des bipages » vers l'écran Danger le
// 16/12/2026 (demande client) : c'est le tout dernier geste de l'inventaire,
// celui qui injecte les comptages dans l'ERP, et il a sa place parmi les
// actions sensibles réservées au super-admin.
//
// Un fichier par DÉPÔT (S1..S5) : tous les bipages de la session, sommés par
// article (une ligne par article et par dépôt). Chaque EMPLACEMENT de zone
// (MAGASIN, DOCK, RESERVE…) est associé au dépôt où intégrer son comptage.
//
// ⚠️ La ROUTE SERVEUR est inchangée (`GET /api/bipages/:id/integration-dat`,
// module bipage) : c'est l'écran hôte qui porte la restriction super-admin,
// pas l'API. Aucune logique de génération n'a été modifiée.

import React, { useMemo, useState } from "react";
import { HiDownload } from "react-icons/hi";
import { useGetBipagesQuery } from "../../slices/bipageApiSlice";

// Dépôts cibles de la fiche article Stock XL.
const DEPOTS = ["S1", "S2", "S3", "S4", "S5"];

const IntegrationStockXl = ({ entrepriseId }) => {
  // Même source que l'écran d'origine : `types` (emplacements du dictionnaire
  // des rayons) et `nomsEntrepots` viennent de la liste des bipages. Requête
  // sans filtre — elle est déjà en cache dès que l'écran Détail des bipages a
  // été ouvert, et le serveur plafonne la réponse.
  const { data, isLoading } = useGetBipagesQuery(
    { entrepriseId },
    { skip: !entrepriseId },
  );

  const [mapDepots, setMapDepots] = useState({});
  // Intégration COMPLÈTE (21/12/2026) : les fichiers portent AUSSI les
  // articles jamais comptés, à quantité 0 — Stock XL remet leur stock à zéro.
  const [complet, setComplet] = useState(false);

  // Noms des entrepôts (fiche société, onglet Entrepôts) : affichés à la place
  // des codes bruts S1..S5 — « MECALAC » plutôt que « S3 ».
  const nomsEntrepots = data?.nomsEntrepots || {};
  const nomDepot = (d) => {
    const nom = String(nomsEntrepots[d] || "").trim();
    return nom && nom.toUpperCase() !== d ? `${nom} (${d})` : d;
  };
  const nomEmplacement = (t) => {
    const up = String(t || "").toUpperCase();
    if (/^S[1-5]$/.test(up)) return nomDepot(up);
    return t || "Sans emplacement";
  };

  // Liste les EMPLACEMENTS DE LA SOCIÉTÉ — ceux du dictionnaire des rayons
  // (`types`), plus ceux réellement présents dans les lignes. Ce ne sont PAS
  // les dépôts S1..S5 : ceux-là sont la CIBLE du mapping. MAGASIN et DOCK
  // restent proposés même absents du dictionnaire (ils ont un dépôt par
  // défaut, et un emplacement sans ligne ne produit simplement aucun fichier).
  const typesIntegration = useMemo(() => {
    const vus = new Set();
    const liste = [];
    for (const t of [...(data?.types || []), "MAGASIN", "DOCK"]) {
      const up = String(t || "").trim().toUpperCase();
      if (!up || vus.has(up)) continue;
      vus.add(up);
      liste.push(t);
    }
    return liste;
  }, [data]);

  // Défauts métier : MAGASIN → S1, DOCK → S2, et un emplacement spécial
  // S3/S4/S5 (zones importées par proforma) part dans SON dépôt.
  const depotPour = (t) => {
    if (mapDepots[t]) return mapDepots[t];
    const up = String(t).toUpperCase();
    if (up === "DOCK") return "S2";
    if (DEPOTS.includes(up)) return up;
    return "S1";
  };

  const genererIntegration = () => {
    // Le mapping envoyé couvre TOUS les emplacements affichés (même sans
    // ligne : sans effet côté serveur, mais les choix de l'utilisateur
    // partent toujours).
    const mapping = typesIntegration
      .map((t) => `${(t || "SANS_EMPLACEMENT").toUpperCase()}:${depotPour(t)}`)
      .join(",");
    window.open(
      `/api/bipages/${entrepriseId}/integration-dat?mapping=${encodeURIComponent(mapping)}${complet ? "&complet=1" : ""}`,
      "_blank",
    );
  };

  if (!entrepriseId) return null;
  if (isLoading) {
    return <p className="dz-vide">Chargement des emplacements…</p>;
  }
  if (!data?.active) {
    return (
      <p className="dz-vide">
        Aucun inventaire actif : il n'y a pas de comptage à intégrer.
      </p>
    );
  }

  return (
    <>
      <p>
        Génère un fichier <b>.dat par dépôt</b> (<code>stock.dat
        S1_inventaire_&lt;date&gt;</code>), contenant tous les bipages de
        l'inventaire <b>sommés par article</b> — un article compté dans
        plusieurs rayons ne donne qu'une ligne. Choisissez, pour chaque
        emplacement de zone, le dépôt Stock XL où injecter son comptage. Une
        copie est aussi déposée sur le FTP, dans le dossier{" "}
        <code>integration</code> de l'inventaire.
      </p>

      <div className="dz-integration">
        {typesIntegration.map((t) => (
          <label key={t || "(sans)"} className="dz-integration-ligne">
            <span className="dz-integration-empl">{nomEmplacement(t)}</span>
            <span aria-hidden="true">→</span>
            <select
              className="dz-select"
              value={depotPour(t)}
              onChange={(e) =>
                setMapDepots((prev) => ({ ...prev, [t]: e.target.value }))
              }
              title={`Dépôt Stock XL où intégrer le comptage de l'emplacement ${nomEmplacement(t)}`}
            >
              {DEPOTS.map((d) => (
                <option key={d} value={d}>
                  {nomDepot(d)}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>

      {/* Intégration complète : tout le stock, pas seulement les comptés. */}
      <label className="dz-integration-complet">
        <input
          type="checkbox"
          checked={complet}
          onChange={(e) => setComplet(e.target.checked)}
        />
        <span>
          <b>Tous les articles du stock</b> — les articles jamais comptés dans
          un dépôt inventorié sont ajoutés à <b>quantité 0</b> (leur stock ERP
          sera remis à zéro à l'intégration). Articles techniques
          (NART&nbsp;&lt;&nbsp;100000) et dépôts sans aucun comptage non
          touchés.
        </span>
      </label>

      <div className="dz-carte-pied">
        <button
          type="button"
          className="dz-btn-warn"
          onClick={genererIntegration}
          disabled={!(data?.types || []).length}
          title={
            complet
              ? "Télécharge un ZIP : un fichier stock.dat <dépôt>_inventaire_<date> par dépôt, TOUT le stock du dépôt (comptés à leur quantité, jamais comptés à 0)"
              : "Télécharge un ZIP : un fichier stock.dat <dépôt>_inventaire_<date> par dépôt, une ligne par article (quantités sommées sur toutes les zones)"
          }
        >
          <HiDownload aria-hidden="true" />{" "}
          {complet ? "Générer les .dat COMPLETS (ZIP)" : "Générer les .dat (ZIP)"}
        </button>

        {/* EXPORTS CSV (21/12/2026, demande client — ici, dans Danger) : les
            DEUX périmètres de la feuille d'écarts, même calcul (NART résolus,
            photo de stock figé respectée, exclusions appliquées) —
              · « articles comptés » : une ligne par article BIPÉ ;
              · « tout le stock »    : la société entière, les jamais comptés
                sortent à quantité 0 avec tout leur stock en écart. */}
        <button
          type="button"
          className="dz-btn-warn"
          onClick={() =>
            window.open(
              `/api/bipages/${entrepriseId}/ecarts?format=csv&perimetre=comptes`,
              "_blank",
            )
          }
          title="CSV (séparateur ;) : UNIQUEMENT les articles comptés à l'inventaire — NART, GENCODE, DÉSIGNATION, RÉFÉRENCE, FOURNISSEUR, STOCK, QTÉ COMPTÉE, ÉCART."
        >
          <HiDownload aria-hidden="true" /> CSV — articles comptés
        </button>
        <button
          type="button"
          className="dz-btn-warn"
          onClick={() =>
            window.open(
              `/api/bipages/${entrepriseId}/ecarts?format=csv&perimetre=stock`,
              "_blank",
            )
          }
          title="CSV (séparateur ;) : TOUS les articles du stock de la société — les jamais comptés sortent à quantité 0 avec tout leur stock en écart."
        >
          <HiDownload aria-hidden="true" /> CSV — tout le stock
        </button>
      </div>
    </>
  );
};

export default IntegrationStockXl;
