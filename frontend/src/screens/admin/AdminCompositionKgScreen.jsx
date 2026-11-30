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

const STATUTS = {
  ref_kg: { label: "Réf KG (composée)", classe: "ckg-ok" },
  composant: { label: "Composant d'une réf KG", classe: "ckg-info" },
  manquant: { label: "MANQUANT", classe: "ckg-ko" },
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
  const [filtre, setFiltre] = useState("tous"); // tous | manquant | ref_kg | composant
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
    const t = { lignes: 0, ref_kg: 0, composant: 0, manquant: 0 };
    (data?.lignes || []).forEach((l) => {
      t.lignes += 1;
      t[l.statut] += 1;
    });
    return t;
  }, [data]);

  // Téléchargement de l'Excel (cookie JWT → fetch + blob, comme les autres
  // écrans ; window.open passerait mais perdrait le message d'erreur).
  const exporterExcel = async () => {
    setErreur("");
    if (!numfacts) {
      setErreur("Saisissez au moins un numéro de proforma.");
      return;
    }
    setExcelLoading(true);
    try {
      const res = await fetch(
        `${BASE_URL}/api/composition-kg/${nomDossierDBF}/excel?numfacts=${encodeURIComponent(numfacts)}`,
        { credentials: "include" },
      );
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
      a.download = `composition_kg_${nomDossierDBF}.xlsx`;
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
              >
                <HiSearch />
                {isFetching ? "Vérification…" : "Vérifier"}
              </button>
              {data && (
                <button
                  className="ckg-btn-secondary"
                  onClick={exporterExcel}
                  disabled={excelLoading}
                >
                  <HiDownload />
                  {excelLoading ? "Export…" : "Exporter Excel (oubliés + détail)"}
                </button>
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

              <section className="ckg-cartes">
                <button
                  className={`ckg-carte ${filtre === "tous" ? "active" : ""}`}
                  onClick={() => setFiltre("tous")}
                >
                  <span className="ckg-carte-nb">{totaux.lignes}</span>
                  <span>Lignes article</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-ko ${filtre === "manquant" ? "active" : ""}`}
                  onClick={() => setFiltre("manquant")}
                >
                  <span className="ckg-carte-nb">{totaux.manquant}</span>
                  <span>Manquants (oublis)</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-ok ${filtre === "ref_kg" ? "active" : ""}`}
                  onClick={() => setFiltre("ref_kg")}
                >
                  <span className="ckg-carte-nb">{totaux.ref_kg}</span>
                  <span>Réfs KG composées</span>
                </button>
                <button
                  className={`ckg-carte ckg-carte-info ${filtre === "composant" ? "active" : ""}`}
                  onClick={() => setFiltre("composant")}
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
                      <th>Proforma</th>
                      <th>NART</th>
                      <th>Désignation</th>
                      <th>Gencod</th>
                      <th>Qté</th>
                      <th>Statut</th>
                      <th>Lien basecomp (NART · articles/kg)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lignesAffichees.map((l, i) => (
                      <tr
                        key={`${l.numfact}-${l.nart}-${i}`}
                        className={l.statut === "manquant" ? "ckg-ligne-ko" : ""}
                      >
                        <td>{l.numfact}</td>
                        <td className="ckg-mono">{l.nart}</td>
                        <td>{l.designation}</td>
                        <td className="ckg-mono">{l.gencod}</td>
                        <td className="ckg-num">{fmtQte(l.qteProforma)}</td>
                        <td>
                          <span className={`ckg-statut ${STATUTS[l.statut]?.classe || ""}`}>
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
                        <td colSpan={7} className="ckg-vide">
                          Aucune ligne pour ce filtre.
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
    </div>
  );
};

export default AdminCompositionKgScreen;
