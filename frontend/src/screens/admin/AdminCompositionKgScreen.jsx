// frontend/src/screens/admin/AdminCompositionKgScreen.jsx
//
// Module « Composition KG » : donner un ou plusieurs numéros de proforma pour
// vérifier que chaque article vendu au poids a sa composition dans
// basecomp.dbf (réf KG → composant, QTE = nb d'articles par kg). Les lignes
// absentes des deux côtés de basecomp sont les OUBLIS, exportables en Excel.
import React, { useMemo, useState } from "react";
import { useSelector } from "react-redux";
import {
  HiScale,
  HiOfficeBuilding,
  HiExclamationCircle,
  HiDownload,
  HiSearch,
  HiAnnotation,
  HiX,
} from "react-icons/hi";
import {
  selectGlobalDossier,
  selectGlobalEntreprise,
} from "../../slices/entrepriseGlobalSlice";
import { useLazyVerifierCompositionKgQuery } from "../../slices/compositionKgApiSlice";
import { BASE_URL } from "../../constants";
import "./AdminCompositionKgScreen.css";

// `aide` : le texte des infobulles (badges du tableau + cartes compteurs).
const STATUTS = {
  ref_kg: {
    label: "Réf KG (composée)",
    classe: "ckg-ok",
    aide:
      "La ligne bipée est elle-même une référence KG de basecomp (NART en K…) : sa composition existe déjà.",
  },
  composant: {
    label: "Composant d'une réf KG",
    classe: "ckg-info",
    aide:
      "L'article bipé est le composant d'une référence KG de basecomp : il est couvert — la réf KG et le nombre d'articles par kg sont dans la colonne Lien.",
  },
  jumelle: {
    label: "Réf KG via jumelle",
    classe: "ckg-warn",
    aide:
      "La fiche bipée n'est pas dans basecomp, mais une fiche JUMELLE du même produit (doublon de fiche, même désignation sans le conditionnement) est couverte par une réf KG : à vérifier avant de créer une composition.",
  },
  manquant: {
    label: "MANQUANT",
    classe: "ckg-ko",
    aide:
      "Aucune correspondance dans basecomp : ni référence KG, ni composant, ni fiche jumelle. C'est l'oubli à créer dans Stock XL.",
  },
};

// "0306992, 306993\n307001" -> "0306992,306993,307001" (le serveur re-split).
const normaliserSaisie = (raw) =>
  [...new Set(String(raw).split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean))].join(",");

const fmtQte = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return "";
  return String(Math.round(n * 1000) / 1000).replace(".", ",");
};

const fmtDate = (d) => {
  if (!d) return "";
  const date = new Date(d);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("fr-FR");
};

// Recherche sans accent ni casse (même règle que la recherche de la sidebar).
const normaliser = (v) =>
  String(v || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");

const AdminCompositionKgScreen = () => {
  const nomDossierDBF = useSelector(selectGlobalDossier);
  const entreprise = useSelector(selectGlobalEntreprise);

  const [saisie, setSaisie] = useState("");
  // Deux modes sur les MÊMES proformas : « verif » = chaque ligne bipée a-t-elle
  // sa composition ; « inverse » = quels articles couverts par une réf KG
  // n'ont PAS été bipés.
  const [mode, setMode] = useState("verif");
  const [filtre, setFiltre] = useState("tous"); // tous | manquant | jumelle | ref_kg | composant
  // Filtres de lisibilité : une proforma (clic sur sa carte, "" = toutes) et
  // une recherche libre NART / désignation / gencod / réf liée.
  const [filtreProforma, setFiltreProforma] = useState("");
  const [recherche, setRecherche] = useState("");
  const [erreur, setErreur] = useState("");
  const [excelLoading, setExcelLoading] = useState(false);

  const [verifier, { data, isFetching }] = useLazyVerifierCompositionKgQuery();
  const numfacts = normaliserSaisie(saisie);

  const lancer = async () => {
    setErreur("");
    if (!nomDossierDBF) {
      setErreur("Sélectionnez une société dans l'en-tête.");
      return;
    }
    if (!numfacts) {
      setErreur("Saisissez au moins un numéro de proforma.");
      return;
    }
    try {
      await verifier({ nomDossierDBF, numfacts }).unwrap();
      // Nouveau résultat : le filtre proforma de l'ancien n'a plus de sens.
      setFiltreProforma("");
    } catch (e) {
      setErreur(e?.data?.message || "Vérification impossible.");
    }
  };

  const lignesAffichees = useMemo(() => {
    let lignes = data?.lignes || [];
    if (filtre !== "tous") lignes = lignes.filter((l) => l.statut === filtre);
    if (filtreProforma)
      lignes = lignes.filter((l) => l.numfact === filtreProforma);
    const q = normaliser(recherche).trim();
    if (q) {
      const mots = q.split(/\s+/);
      lignes = lignes.filter((l) => {
        const texte = normaliser(
          [
            l.nart,
            l.designation,
            l.gencod,
            ...(l.lien || []).flatMap((c) => [c.nart, c.designation]),
            ...(l.refKgPossible || []).flatMap((c) => [c.nartKg, c.viaComposant]),
          ].join(" "),
        );
        return mots.every((m) => texte.includes(m));
      });
    }
    return lignes;
  }, [data, filtre, filtreProforma, recherche]);

  const totaux = useMemo(() => {
    const t = { lignes: 0, ref_kg: 0, composant: 0, jumelle: 0, manquant: 0 };
    (data?.lignes || []).forEach((l) => {
      t.lignes += 1;
      t[l.statut] += 1;
    });
    return t;
  }, [data]);

  // Mode inverse : articles couverts par une réf KG mais absents des
  // proformas, filtrés par la même recherche libre.
  const nonBipesAffiches = useMemo(() => {
    const liste = data?.nonBipes || [];
    const q = normaliser(recherche).trim();
    if (!q) return liste;
    const mots = q.split(/\s+/);
    return liste.filter((n) => {
      const texte = normaliser(
        [
          n.nart,
          n.designation,
          n.gencod,
          n.gism1,
          n.gism2,
          ...(n.refsKg || []).map((r) => r.nartKg),
        ].join(" "),
      );
      return mots.every((m) => texte.includes(m));
    });
  }, [data, recherche]);

  // Téléchargement d'un export (cookie JWT → fetch + blob, comme les autres
  // écrans ; window.open passerait mais perdrait le message d'erreur).
  const telecharger = async (url, filename) => {
    setErreur("");
    if (!numfacts) {
      setErreur("Saisissez au moins un numéro de proforma.");
      return;
    }
    setExcelLoading(true);
    try {
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        let msg = `Échec (${res.status})`;
        try {
          const j = await res.json();
          if (j?.message) msg = j.message;
        } catch {
          /* réponse non-JSON */
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 60000);
    } catch (e) {
      setErreur(e.message || "Erreur lors du téléchargement.");
    } finally {
      setExcelLoading(false);
    }
  };

  // `seulNonBipes` : classeur dédié au mode inverse (?seulement=non_bipes).
  const exporterExcel = (seulNonBipes = false) =>
    telecharger(
      `${BASE_URL}/api/composition-kg/${nomDossierDBF}/excel?numfacts=${encodeURIComponent(numfacts)}${
        seulNonBipes ? "&seulement=non_bipes" : ""
      }`,
      `composition_kg_${seulNonBipes ? "non_bipes_" : ""}${nomDossierDBF}.xlsx`,
    );

  // Fiche de comptage (peser / compter), au choix Excel ou PDF.
  const exporterFicheComptage = (format) =>
    telecharger(
      `${BASE_URL}/api/composition-kg/${nomDossierDBF}/fiche-comptage?numfacts=${encodeURIComponent(numfacts)}&format=${format}`,
      `fiche_comptage_kg_${nomDossierDBF}.${format === "pdf" ? "pdf" : "xlsx"}`,
    );

  return (
    <div className="ckg-page">
      <header className="ckg-header">
        <div className="ckg-header-left">
          <div className="ckg-header-icon">
            <HiScale />
          </div>
          <div>
            <h1>Composition KG</h1>
            <p className="ckg-header-subtitle">
              Vérifie que les articles vendus au poids des proformas ont leur
              composition dans basecomp.dbf (réf KG → article, nb d'articles
              par kg) — et liste les oublis.
            </p>
          </div>
        </div>
        {entreprise && (
          <div className="ckg-entreprise-badge">
            <HiOfficeBuilding />
            <span>{entreprise.nomComplet || entreprise.nom || nomDossierDBF}</span>
          </div>
        )}
      </header>

      {!nomDossierDBF ? (
        <div className="ckg-empty">
          <HiExclamationCircle className="ckg-empty-icon" />
          <h2>Aucune société sélectionnée</h2>
          <p>Choisissez une société dans l'en-tête pour lancer une vérification.</p>
        </div>
      ) : (
        <>
          <section className="ckg-saisie">
            <label htmlFor="ckg-numfacts">
              Numéros de proforma (séparés par espace, virgule ou retour à la
              ligne)
            </label>
            <textarea
              id="ckg-numfacts"
              rows={3}
              value={saisie}
              onChange={(e) => setSaisie(e.target.value)}
              placeholder={"0306992 0306993\n0307001"}
            />
            <div className="ckg-actions">
              <button
                className="ckg-btn-primary"
                onClick={lancer}
                disabled={isFetching}
                title="Croise chaque ligne des proformas avec basecomp.dbf. Le premier appel peut prendre 1 à 2 minutes (chargement des caches), les suivants sont immédiats."
              >
                <HiSearch />
                {isFetching ? "Vérification…" : "Vérifier"}
              </button>
              {data && (
                <>
                  <button
                    className="ckg-btn-secondary"
                    onClick={() => exporterExcel(false)}
                    disabled={excelLoading}
                    title="Classeur Excel complet : Oubliés (avec proforma + n° de ligne), Réf KG via jumelle, KG non bipés, Détail des lignes, Synthèse."
                  >
                    <HiDownload />
                    {excelLoading ? "Export…" : "Exporter Excel (complet)"}
                  </button>
                  <button
                    className="ckg-btn-secondary"
                    onClick={() => exporterExcel(true)}
                    disabled={excelLoading}
                    title="Classeur Excel ne contenant QUE les KG non bipés : les articles couverts par une réf KG dans basecomp mais absents des proformas saisies."
                  >
                    <HiDownload />
                    {excelLoading
                      ? "Export…"
                      : `Exporter KG non bipés seuls (${(data.nonBipes || []).length})`}
                  </button>
                  <button
                    className="ckg-btn-secondary"
                    onClick={() => exporterFicheComptage("excel")}
                    disabled={excelLoading}
                    title="Fiche de comptage (Excel) : une ligne par article — réf KG trouvée → réf + articles/kg remplis et case « Compte » grisée (on pèse) ; sinon « X » dans Poids et case « Compte » à remplir (on compte à l'unité)."
                  >
                    <HiDownload />
                    {excelLoading ? "Export…" : "Fiche comptage Excel"}
                  </button>
                  <button
                    className="ckg-btn-secondary"
                    onClick={() => exporterFicheComptage("pdf")}
                    disabled={excelLoading}
                    title="La même fiche de comptage, en PDF A4 paysage à imprimer : cases Poids / Compte à remplir au stylo."
                  >
                    <HiDownload />
                    {excelLoading ? "Export…" : "Fiche comptage PDF"}
                  </button>
                </>
              )}
            </div>
            {erreur && <p className="ckg-erreur">{erreur}</p>}
          </section>

          {data && (
            <>
              {data.introuvables.length > 0 && (
                <p className="ckg-erreur">
                  Proforma(s) introuvable(s) : {data.introuvables.join(", ")}
                </p>
              )}

              {/* Deux modes sur les MÊMES proformas. */}
              <div className="ckg-modes">
                <button
                  className={`ckg-mode ${mode === "verif" ? "active" : ""}`}
                  onClick={() => setMode("verif")}
                  title="Contrôle chaque ligne bipée des proformas contre basecomp.dbf : a-t-elle une référence KG ?"
                >
                  Vérification des proformas
                </button>
                <button
                  className={`ckg-mode ${mode === "inverse" ? "active" : ""}`}
                  onClick={() => setMode("inverse")}
                  title="L'inverse : les articles qui ONT une référence KG dans basecomp mais n'apparaissent sur AUCUNE des proformas saisies — les oublis de bipage. Pertinent avec TOUTES les proformas de la campagne."
                >
                  KG non bipés ({(data.nonBipes || []).length})
                </button>
              </div>

              {mode === "verif" && (
              <>
              <section className="ckg-cartes">
                <button
                  className={`ckg-carte ${filtre === "tous" ? "active" : ""}`}
                  onClick={() => setFiltre("tous")}
                  title="Toutes les lignes article des proformas vérifiées (les commentaires « ! » sont sur les cartes proforma). Cliquez pour tout revoir."
                >
                  <span className="ckg-carte-nb">{totaux.lignes}</span>
                  <span>Lignes article</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-ko ${filtre === "manquant" ? "active" : ""}`}
                  onClick={() => setFiltre("manquant")}
                  title={STATUTS.manquant.aide + " Cliquez pour ne voir qu'eux."}
                >
                  <span className="ckg-carte-nb">{totaux.manquant}</span>
                  <span>Manquants (oublis)</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-warn ${filtre === "jumelle" ? "active" : ""}`}
                  onClick={() => setFiltre("jumelle")}
                  title={STATUTS.jumelle.aide + " Cliquez pour ne voir qu'eux."}
                >
                  <span className="ckg-carte-nb">{totaux.jumelle}</span>
                  <span>Réf KG via jumelle</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-ok ${filtre === "ref_kg" ? "active" : ""}`}
                  onClick={() => setFiltre("ref_kg")}
                  title={STATUTS.ref_kg.aide + " Cliquez pour ne voir qu'elles."}
                >
                  <span className="ckg-carte-nb">{totaux.ref_kg}</span>
                  <span>Réfs KG bipées telles quelles</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-info ${filtre === "composant" ? "active" : ""}`}
                  onClick={() => setFiltre("composant")}
                  title={STATUTS.composant.aide + " Cliquez pour ne voir qu'eux."}
                >
                  <span className="ckg-carte-nb">{totaux.composant}</span>
                  <span>Composants de réf KG</span>
                </button>
              </section>

              {/* Une carte par proforma : entête ERP (client, date,
                  OBSERVATION = champ TEXTE) + commentaires de la proforma
                  (lignes dont le NART contient « ! », texte dans DESIGN).
                  Cliquer la carte filtre le tableau sur cette proforma. */}
              <section className="ckg-proformas">
                {data.proformas.map((p) => (
                  <div
                    key={p.numfact}
                    role="button"
                    tabIndex={0}
                    className={`ckg-proforma ${
                      filtreProforma === p.numfact ? "active" : ""
                    }`}
                    title="Cliquez pour filtrer le tableau sur cette seule proforma (re-cliquez pour annuler)."
                    onClick={() =>
                      setFiltreProforma((f) =>
                        f === p.numfact ? "" : p.numfact,
                      )
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter")
                        setFiltreProforma((f) =>
                          f === p.numfact ? "" : p.numfact,
                        );
                    }}
                  >
                    <div className="ckg-proforma-titre">
                      <strong>{p.numfact}</strong>
                      {p.nom && <span className="ckg-proforma-nom">{p.nom}</span>}
                      {p.date && (
                        <span className="ckg-proforma-date">
                          {fmtDate(p.date)}
                        </span>
                      )}
                    </div>
                    {p.texte && (
                      <div className="ckg-proforma-observ">
                        Observation&nbsp;: <strong>{p.texte}</strong>
                      </div>
                    )}
                    <div className="ckg-proforma-stats">
                      {p.nbLignes} lignes — {p.refKg} réfs KG, {p.composant}{" "}
                      composants,{" "}
                      <strong className={p.manquant ? "ckg-rouge" : ""}>
                        {p.manquant} manquants
                      </strong>
                    </div>
                    {(p.commentaires || []).length > 0 && (
                      <ul className="ckg-proforma-commentaires">
                        {p.commentaires.map((c, i) => (
                          <li key={i}>
                            <HiAnnotation /> {c}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </section>

              {/* Barre de filtres du tableau : recherche libre + rappel du
                  filtre proforma actif. Les cartes de statut au-dessus font
                  office de 3e filtre. */}
              <div className="ckg-filtres">
                <div className="ckg-recherche">
                  <HiSearch />
                  <input
                    type="text"
                    value={recherche}
                    onChange={(e) => setRecherche(e.target.value)}
                    placeholder="Filtrer : NART, désignation, gencod, réf liée…"
                  />
                  {recherche && (
                    <button
                      type="button"
                      className="ckg-recherche-clear"
                      title="Effacer la recherche"
                      onClick={() => setRecherche("")}
                    >
                      <HiX />
                    </button>
                  )}
                </div>
                {filtreProforma && (
                  <button
                    type="button"
                    className="ckg-filtre-actif"
                    title="Revoir toutes les proformas"
                    onClick={() => setFiltreProforma("")}
                  >
                    Proforma {filtreProforma} <HiX />
                  </button>
                )}
                <span className="ckg-compteur">
                  {lignesAffichees.length} / {totaux.lignes} ligne
                  {totaux.lignes > 1 ? "s" : ""}
                </span>
              </div>

              <div className="ckg-table-wrap">
                <table className="ckg-table">
                  <thead>
                    <tr>
                      <th title="Numéro de la proforma (NUMFACT)">Proforma</th>
                      <th title="Numéro de la ligne SUR la proforma (champ NL) : celui à pointer sur le papier">NL</th>
                      <th title="Référence article bipée sur la proforma">NART</th>
                      <th title="Désignation de la fiche article (base articles)">Désignation</th>
                      <th title="Code-barres de la fiche article">Gencod</th>
                      <th title="Quantité sur la proforma">Qté</th>
                      <th title="Résultat du croisement avec basecomp.dbf — survolez un badge pour le détail">Statut</th>
                      <th title="Référence liée dans basecomp : la réf KG (ou le composant) avec le nombre d'articles par kg (champ QTE)">Lien basecomp (NART · articles/kg)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lignesAffichees.map((l, i) => (
                      <tr
                        key={`${l.numfact}-${l.nart}-${i}`}
                        className={l.statut === "manquant" ? "ckg-ligne-ko" : ""}
                      >
                        <td>{l.numfact}</td>
                        {/* NL = le numéro de la ligne SUR la proforma papier. */}
                        <td className="ckg-num">{l.nl ?? ""}</td>
                        <td className="ckg-mono">{l.nart}</td>
                        <td>{l.designation}</td>
                        <td className="ckg-mono">{l.gencod}</td>
                        <td className="ckg-num">{fmtQte(l.qteProforma)}</td>
                        <td>
                          <span
                            className={`ckg-statut ${STATUTS[l.statut]?.classe || ""}`}
                            title={STATUTS[l.statut]?.aide || ""}
                          >
                            {STATUTS[l.statut]?.label || l.statut}
                          </span>
                        </td>
                        <td>
                          {(l.lien || []).map((c) => (
                            <div key={c.nart} className="ckg-lien">
                              <span className="ckg-mono">{c.nart}</span>
                              {" · "}
                              {fmtQte(c.qte)}/kg
                              {c.designation && (
                                <span className="ckg-lien-design">
                                  {" "}
                                  {c.designation}
                                </span>
                              )}
                            </div>
                          ))}
                          {/* Rapprochement INDICATIF : une fiche JUMELLE du
                              même produit (doublon sans GENDOUBL) est couverte
                              — la ligne reste manquante, on signale la piste. */}
                          {(l.refKgPossible || []).map((c) => (
                            <div key={c.nartKg} className="ckg-lien ckg-lien-possible">
                              Possible&nbsp;: <span className="ckg-mono">{c.nartKg}</span>
                              {" · "}
                              {fmtQte(c.qte)}/kg
                              <span className="ckg-lien-design">
                                {" "}via {c.viaComposant} {c.viaDesignation}
                              </span>
                            </div>
                          ))}
                        </td>
                      </tr>
                    ))}
                    {lignesAffichees.length === 0 && (
                      <tr>
                        <td colSpan={8} className="ckg-vide">
                          Aucune ligne pour ce filtre.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              </>
              )}

              {/* ── Mode INVERSE : couverts par une réf KG, absents des
                  proformas — avec les gisements pour aller les biper. ── */}
              {mode === "inverse" && (
                <>
                  <div className="ckg-filtres">
                    <div className="ckg-recherche">
                      <HiSearch />
                      <input
                        type="text"
                        value={recherche}
                        onChange={(e) => setRecherche(e.target.value)}
                        placeholder="Filtrer : NART, désignation, gencod, réf KG, gisement…"
                      />
                      {recherche && (
                        <button
                          type="button"
                          className="ckg-recherche-clear"
                          title="Effacer la recherche"
                          onClick={() => setRecherche("")}
                        >
                          <HiX />
                        </button>
                      )}
                    </div>
                    <span className="ckg-compteur">
                      {nonBipesAffiches.length} / {(data.nonBipes || []).length}{" "}
                      article{(data.nonBipes || []).length > 1 ? "s" : ""} avec
                      réf KG non bipé
                      {(data.nonBipes || []).length > 1 ? "s" : ""}
                    </span>
                  </div>

                  <div className="ckg-table-wrap">
                    <table className="ckg-table">
                      <thead>
                        <tr>
                          <th title="Référence de l'article couvert par une réf KG mais absent des proformas saisies">NART</th>
                          <th title="Désignation de la fiche article">Désignation</th>
                          <th title="Code-barres de la fiche article">Gencod</th>
                          <th title="La référence KG de basecomp (NART en K…) qui couvre cet article">Réf KG</th>
                          <th title="Nombre d'articles par kg (champ QTE de basecomp)">Articles/kg</th>
                          <th title="Gisement MAGASIN (GISM1) : où aller biper l'article en rayon">Rayon (GISM1)</th>
                          <th title="Gisement DOCK (GISM2) : son emplacement en réserve">Dock (GISM2)</th>
                          <th title="Stock magasin (S1) de la fiche article">Stock S1</th>
                        </tr>
                      </thead>
                      <tbody>
                        {nonBipesAffiches.map((n) => (
                          <tr key={n.nart}>
                            <td className="ckg-mono">{n.nart}</td>
                            <td>
                              {n.introuvable
                                ? "(fiche article introuvable)"
                                : n.designation}
                            </td>
                            <td className="ckg-mono">{n.gencod}</td>
                            <td>
                              {(n.refsKg || []).map((r) => (
                                <div key={r.nartKg} className="ckg-mono">
                                  {r.nartKg}
                                </div>
                              ))}
                            </td>
                            <td className="ckg-num">
                              {(n.refsKg || []).map((r) => (
                                <div key={r.nartKg}>{fmtQte(r.qte)}</div>
                              ))}
                            </td>
                            <td className="ckg-mono">{n.gism1}</td>
                            <td className="ckg-mono">{n.gism2}</td>
                            <td className="ckg-num">
                              {n.s1 == null ? "" : fmtQte(n.s1)}
                            </td>
                          </tr>
                        ))}
                        {nonBipesAffiches.length === 0 && (
                          <tr>
                            <td colSpan={8} className="ckg-vide">
                              {(data.nonBipes || []).length === 0
                                ? "Tous les articles couverts par une réf KG ont été bipés sur ces proformas."
                                : "Aucun article pour cette recherche."}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
};

export default AdminCompositionKgScreen;
