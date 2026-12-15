// src/screens/admin/AdminVerificationPointRougeScreen.jsx
//
// VÉRIFICATION POINT ROUGE (module à part entière, dossier Terrain — même
// parcours que la version collecteur). DEUX MODES depuis le 15/12/2026 :
//
// « POINT ROUGE » (le nouveau geste, mode par défaut) : l'agent bipe le QR
// du RAYON, puis l'article SANS point rouge et la quantité écrite sur le
// scotch. Règle client :
//   - article DÉJÀ bipé dans ce rayon (quelle que soit la quantité, même
//     différente — possible doublon) → ON NE FAIT RIEN (conforme tracé) ;
//   - article JAMAIS bipé dans ce rayon → ligne créée avec LA quantité du
//     scotch (source « pointrouge »).
//
// « MODIF BIPAGE » (l'historique, renommé — ex-« point rouge ») : bip des
// scotchs « à la volée » dans une allée, croisement PAR RAYON, LE SCOTCH
// FAIT FOI — ligne de DELTA (négatif accepté) quand le total diverge
// (source « verification »).
//
// GRAIN RAYON (15/12/2026 — remplace l'exigence « toute l'allée contrôlée ») :
// une zone se vérifie dès que SA phase contrôle est faite, dans les deux
// modes ; une allée s'ouvre dès qu'une de ses zones est contrôlée.
// ⚠️ Rien n'est réimprimé, aucun .dat de zone n'est touché : les lignes
// entrent seulement au Détail des bipages (provenances « Modif bipage » /
// « Point rouge », filtrables) et comptent dans les écarts et Stock XL.

import React, { useEffect, useRef, useState } from "react";
import {
  HiBadgeCheck,
  HiSearch,
  HiCheckCircle,
  HiPlusCircle,
  HiX,
  HiExclamationCircle,
  HiInformationCircle,
  HiRefresh,
} from "react-icons/hi";
import { useSelector } from "react-redux";
import { Link } from "react-router-dom";
import AideBulle from "../../components/ui/AideBulle/AideBulle";
import { selectGlobalEntrepriseId } from "../../slices/entrepriseGlobalSlice";
import { useGetMyEntreprisesQuery } from "../../slices/entrepriseApiSlice";
import {
  useGetContexteVerificationQuery,
  useLazyResoudreRayonVerificationQuery,
  useLazyVerifierCodeAlleeQuery,
  useConfirmerVerificationMutation,
  useAjouterAuBipageMutation,
  usePointRougeVerificationMutation,
} from "../../slices/verificationInventaireApiSlice";
import "./InventaireZonesCommun.css";
import "./AdminVerificationPointRougeScreen.css";

const fmtQte = (n) =>
  (Number(n) || 0).toLocaleString("fr-FR", { maximumFractionDigits: 3 });

const AdminVerificationPointRougeScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data: entreprises } = useGetMyEntreprisesQuery();
  const entrepriseObj = entreprises?.find((e) => e._id === entrepriseId);

  // MODE (15/12/2026) : « pointrouge » (nouveau geste, défaut) ou « modif »
  // (l'historique Modif bipage, ex-point rouge).
  const [mode, setMode] = useState("pointrouge");
  const [allee, setAllee] = useState("");
  const [code, setCode] = useState("");
  // Réponse de /verifier en mode « à la volée » (09/12/2026) : plus de bip du
  // QR de rayon — `parZone` détaille les bipages PAR RAYON de l'allée.
  const [resultat, setResultat] = useState(null);
  // Rayon contre lequel le verdict se joue : auto quand l'article n'est bipé
  // que dans UN rayon de l'allée, désigné par l'agent quand il y en a
  // plusieurs (un scotch ne porte que la quantité de SON rayon), null tant
  // qu'il n'a pas choisi — et null aussi sur un oubli pur (article bipé nulle
  // part : la zone se choisit au moment de l'ajout).
  const [zoneChoisie, setZoneChoisie] = useState(null); // null | { code, libelle, type }
  const [ajout, setAjout] = useState(null); // null | { qte, obs, zoneKey }
  const [message, setMessage] = useState(null); // { tone, texte }
  const inputRef = useRef(null);

  const { data: contexte, refetch: refetchContexte, isFetching: contexteEnCours } =
    useGetContexteVerificationQuery(entrepriseId, {
      skip: !entrepriseId,
    });
  const [verifier, { isFetching: verifEnCours }] =
    useLazyVerifierCodeAlleeQuery();
  const [confirmer, { isLoading: confirmEnCours }] =
    useConfirmerVerificationMutation();
  const [ajouter, { isLoading: ajoutEnCours }] = useAjouterAuBipageMutation();

  // ── NOUVEAU « POINT ROUGE » : QR du rayon → article + quantité scotch ──
  const [resoudreRayon, { isFetching: rayonEnCours }] =
    useLazyResoudreRayonVerificationQuery();
  const [envoyerPointRouge, { isLoading: prEnCours }] =
    usePointRougeVerificationMutation();
  const [prCodeRayon, setPrCodeRayon] = useState("");
  const [prZones, setPrZones] = useState(null); // null | zones[] (choix)
  const [prZone, setPrZone] = useState(null); // zone désignée
  const [prArticle, setPrArticle] = useState("");
  const [prQte, setPrQte] = useState("");
  const prRayonRef = useRef(null);
  const prArticleRef = useRef(null);

  const razPointRouge = () => {
    setPrCodeRayon("");
    setPrZones(null);
    setPrZone(null);
    setPrArticle("");
    setPrQte("");
  };

  const biperRayonPr = async () => {
    const c = prCodeRayon.trim();
    if (!c) return;
    setMessage(null);
    setPrZones(null);
    setPrZone(null);
    try {
      // Résolution sur TOUTE la session (pas de choix d'allée dans ce mode).
      const r = await resoudreRayon({
        entrepriseId,
        allee: "",
        code: c,
      }).unwrap();
      if (!r.found || !(r.zones || []).length) {
        setMessage({
          tone: "err",
          texte: r.message || "Aucun rayon ne correspond à ce code.",
        });
        prRayonRef.current?.select();
        return;
      }
      const controlees = r.zones.filter((z) => z.controleFait);
      if (r.zones.length === 1 || controlees.length === 1) {
        const z = r.zones.length === 1 ? r.zones[0] : controlees[0];
        if (!z.controleFait) {
          setMessage({
            tone: "err",
            texte: `Zone ${z.code} (${z.type}) : phase contrôle non faite — une zone se vérifie dès que SON contrôle est terminé.`,
          });
          prRayonRef.current?.select();
          return;
        }
        setPrZone(z);
        setTimeout(() => prArticleRef.current?.focus(), 0);
      } else {
        // Ambigu (MAGASIN/DOCK…) : l'agent choisit — zones non contrôlées
        // affichées mais inactives.
        setPrZones(r.zones);
      }
    } catch (err) {
      setMessage({
        tone: "err",
        texte: err?.data?.message || "Résolution du rayon impossible.",
      });
    }
  };

  const validerPointRouge = async () => {
    if (!prZone || !prArticle.trim() || !String(prQte).trim()) return;
    setMessage(null);
    try {
      const r = await envoyerPointRouge({
        entrepriseId,
        zoneCode: prZone.code,
        zoneType: prZone.type,
        code: prArticle.trim(),
        qteScotch: Number(String(prQte).replace(",", ".")),
      }).unwrap();
      if (r.dejaBipe) {
        setMessage({
          tone: "ok",
          texte: `Déjà bipé dans ${prZone.code} (total ${fmtQte(
            r.qteTrouvee,
          )}, ${r.nbLignes} ligne${r.nbLignes > 1 ? "s" : ""}) — rien à faire, passez au scotch suivant.`,
        });
      } else {
        setMessage({
          tone: "ok",
          texte: `Jamais bipé dans ${prZone.code} : ligne ajoutée avec la quantité du scotch (${fmtQte(
            Number(String(prQte).replace(",", ".")),
          )}).`,
        });
      }
      // On reste sur le MÊME rayon : l'agent enchaîne ses scotchs.
      setPrArticle("");
      setPrQte("");
      prArticleRef.current?.focus();
    } catch (err) {
      setMessage({
        tone: "err",
        texte: err?.data?.message || "Enregistrement refusé.",
      });
    }
  };

  // Changement de société : tout remettre à zéro.
  useEffect(() => {
    setAllee("");
    setCode("");
    setResultat(null);
    setZoneChoisie(null);
    setAjout(null);
    setMessage(null);
    setPrCodeRayon("");
    setPrZones(null);
    setPrZone(null);
    setPrArticle("");
    setPrQte("");
  }, [entrepriseId]);

  const allees = contexte?.allees || [];

  const raz = () => {
    setResultat(null);
    setZoneChoisie(null);
    setAjout(null);
    setCode("");
    inputRef.current?.focus();
  };

  // Groupe (rayon) du verdict : les lignes et la quantité du rayon désigné.
  const cleZone = (z) => `${z.code}||${z.type}`;
  const groupeChoisi =
    resultat && zoneChoisie
      ? (resultat.parZone || []).find(
          (g) => cleZone(g.zone) === cleZone(zoneChoisie),
        ) || null
      : null;

  // Bip d'un scotch : croisement « à la volée » (09/12/2026) — pas de zone,
  // le serveur détaille par rayon et on tranche ici.
  const biper = async () => {
    const c = code.trim();
    if (!c || !allee) return;
    setMessage(null);
    setAjout(null);
    setZoneChoisie(null);
    try {
      const r = await verifier({ entrepriseId, allee, code: c }).unwrap();
      setResultat(r);
      // Un seul rayon porte l'article : le verdict se joue directement
      // contre lui, sans étape de choix.
      if ((r.parZone || []).length === 1) setZoneChoisie(r.parZone[0].zone);
    } catch (err) {
      setResultat(null);
      setMessage({
        tone: "err",
        texte: err?.data?.message || "Vérification impossible.",
      });
    }
    inputRef.current?.select();
  };

  const validerConforme = async () => {
    if (!resultat || !zoneChoisie) return;
    setMessage(null);
    try {
      await confirmer({
        entrepriseId,
        allee,
        zoneCode: zoneChoisie.code,
        zoneType: zoneChoisie.type,
        code: resultat.code,
      }).unwrap();
      setMessage({
        tone: "ok",
        texte: `Conforme tracé — posez le point rouge sur « ${
          resultat.article?.designation || resultat.code
        } ».`,
      });
      raz();
    } catch (err) {
      setMessage({
        tone: "err",
        texte: err?.data?.message || "Enregistrement refusé.",
      });
    }
  };

  const validerAjout = async () => {
    if (!resultat || !ajout) return;
    // Zone du delta : le rayon du verdict, ou — oubli pur (article bipé nulle
    // part dans l'allée) — la zone choisie dans la liste de l'allée.
    const zone =
      zoneChoisie ||
      (resultat.zonesAllee || []).find((z) => cleZone(z) === ajout.zoneKey) ||
      null;
    if (!zone) {
      setMessage({
        tone: "err",
        texte: "Choisissez le rayon où se trouve le scotch.",
      });
      return;
    }
    setMessage(null);
    try {
      const r = await ajouter({
        entrepriseId,
        allee,
        code: resultat.code,
        qteScotch: Number(String(ajout.qte).replace(",", ".")),
        zoneCode: zone.code,
        zoneType: zone.type,
        observation: ajout.obs || "",
      }).unwrap();
      if (r.verdict === "conforme") {
        setMessage({
          tone: "ok",
          texte:
            "Le total bipé correspond finalement au scotch : conforme tracé, " +
            "posez le point rouge.",
        });
      } else {
        setMessage({
          tone: "ok",
          texte:
            r.verdict === "ajout"
              ? `Oubli rattrapé : ${fmtQte(r.delta)} ajouté au bipage dans ${zone.code}.`
              : `Écart corrigé (le scotch fait foi) : ligne de ${fmtQte(
                  r.delta,
                )} dans ${zone.code} — total ramené à la quantité du scotch.`,
        });
      }
      raz();
    } catch (err) {
      setMessage({
        tone: "err",
        texte: err?.data?.message || "Ajout refusé.",
      });
    }
  };

  const stats = contexte?.stats;
  const busyScan = verifEnCours;

  return (
    <div className="verif-pr inv-screen">
      <div className="vpr-header inv-head">
        <h1>
          <HiBadgeCheck /> Vérification point rouge
        </h1>
        <div className="inv-head-actions">
          <Link className="inv-lien" to="/admin/inventaire-dashboard" title="Revenir au tableau de bord de l'inventaire">Tableau de bord</Link>
          {stats && stats.total > 0 && (
            <div className="vpr-stats">
              <span>
                <b>{stats.total}</b> vérifiés
              </span>
              <span className="vpr-stat-ok">
                <b>{stats.conforme}</b> conformes
              </span>
              <span className="vpr-stat-ajout">
                <b>{stats.ajout}</b> oublis
              </span>
              <span className="vpr-stat-ecart">
                <b>{stats.ecart}</b> écarts
              </span>
            </div>
          )}
          {/* Rafraîchir (Lot 1 du chantier ergonomie) : cet écran était l'un
              des deux du module sans ce bouton. */}
          <button
            className="btn-icon"
            onClick={refetchContexte}
            disabled={!entrepriseId || contexteEnCours}
            title="Rafraîchir"
            aria-label="Rafraîchir"
          >
            <HiRefresh className={contexteEnCours ? "inv-spin" : ""} />
          </button>
        </div>
      </div>

      {!entrepriseId ? (
        <div className="vpr-placeholder">
          <HiBadgeCheck />
          <p>Sélectionnez une société dans l'en-tête.</p>
        </div>
      ) : contexte && !contexte.active ? (
        <div className="vpr-placeholder">
          <HiBadgeCheck />
          <p>Aucun inventaire actif pour {entrepriseObj?.trigramme}.</p>
        </div>
      ) : (
        <>
          {/* ── Les deux modes (15/12/2026) : Point rouge (nouveau geste,
              défaut) et Modif bipage (l'historique renommé). ── */}
          <div className="vpr-modes">
            <button
              className={`vpr-mode ${mode === "pointrouge" ? "on" : ""}`}
              onClick={() => {
                setMode("pointrouge");
                setMessage(null);
              }}
              title="Bipez le QR du rayon puis chaque article SANS point rouge avec la quantité du scotch : déjà bipé → rien à faire ; jamais bipé → ligne ajoutée à la quantité du scotch."
            >
              Point rouge
            </button>
            <button
              className={`vpr-mode ${mode === "modif" ? "on" : ""}`}
              onClick={() => {
                setMode("modif");
                setMessage(null);
              }}
              title="L'ancien parcours : bip des scotchs à la volée dans une allée, le scotch fait foi — ligne de delta quand le total bipé diverge."
            >
              Modif bipage
            </button>
          </div>

          {message && (
            <p className={`vpr-message ${message.tone}`}>
              {message.tone === "ok" ? (
                <HiCheckCircle />
              ) : (
                <HiExclamationCircle />
              )}{" "}
              {message.texte}
            </p>
          )}

          {/* ══ MODE POINT ROUGE (nouveau) ══ */}
          {mode === "pointrouge" && (
            <div className="vpr-pr">
              {!prZone ? (
                <div className="vpr-scan">
                  <div className="vpr-search">
                    <HiSearch />
                    <input
                      ref={prRayonRef}
                      type="text"
                      autoFocus
                      placeholder="Bipez le QR du rayon à vérifier…"
                      value={prCodeRayon}
                      onChange={(e) => setPrCodeRayon(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && biperRayonPr()}
                    />
                  </div>
                  <button
                    className="vpr-btn-verifier"
                    onClick={biperRayonPr}
                    disabled={!prCodeRayon.trim() || rayonEnCours}
                  >
                    {rayonEnCours ? "Résolution…" : "Valider le rayon"}
                  </button>
                </div>
              ) : (
                <>
                  <div className="vpr-pr-zone">
                    <HiBadgeCheck /> Rayon <b>{prZone.code}</b>
                    {prZone.libelle ? ` — ${prZone.libelle}` : ""} ·{" "}
                    {prZone.type}
                    <button
                      className="vpr-btn-rayon vpr-btn-autre-rayon"
                      onClick={() => {
                        razPointRouge();
                        setMessage(null);
                        setTimeout(() => prRayonRef.current?.focus(), 0);
                      }}
                      title="Changer de rayon"
                    >
                      <HiRefresh /> Changer de rayon
                    </button>
                  </div>
                  <div className="vpr-scan">
                    <div className="vpr-search">
                      <HiSearch />
                      <input
                        ref={prArticleRef}
                        type="text"
                        placeholder="Bipez l'article sans point rouge…"
                        value={prArticle}
                        onChange={(e) => setPrArticle(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            // Enchaînement douchette : article bipé → la
                            // saisie passe à la quantité du scotch.
                            e.target
                              .closest(".vpr-scan")
                              ?.querySelector(".vpr-pr-qte")
                              ?.focus();
                          }
                        }}
                      />
                    </div>
                    <input
                      className="vpr-pr-qte"
                      type="text"
                      inputMode="decimal"
                      placeholder="Qté scotch"
                      value={prQte}
                      onChange={(e) => setPrQte(e.target.value)}
                      onKeyDown={(e) =>
                        e.key === "Enter" && validerPointRouge()
                      }
                    />
                    <button
                      className="vpr-btn-verifier"
                      onClick={validerPointRouge}
                      disabled={
                        !prArticle.trim() ||
                        !String(prQte).trim() ||
                        prEnCours
                      }
                    >
                      {prEnCours ? "Enregistrement…" : "Vérifier"}
                    </button>
                  </div>
                </>
              )}
              {prZones && (
                <div className="vpr-choix-rayons">
                  {prZones.map((z) => (
                    <button
                      key={`${z.code}||${z.type}`}
                      className="vpr-btn-rayon"
                      disabled={!z.controleFait}
                      title={
                        z.controleFait
                          ? ""
                          : "Phase contrôle non faite — une zone se vérifie dès que SON contrôle est terminé"
                      }
                      onClick={() => {
                        setPrZone(z);
                        setPrZones(null);
                        setTimeout(() => prArticleRef.current?.focus(), 0);
                      }}
                    >
                      <b>{z.code}</b> — {z.libelle || "?"} ({z.type})
                      {z.controleFait ? "" : " · non contrôlée"}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* ══ MODE MODIF BIPAGE (l'historique, renommé) ══ */}
          {mode === "modif" && (
          <>
          {/* ── Choix de l'allée : s'ouvre dès qu'UNE zone est contrôlée
              (grain rayon, 15/12/2026) — c'est la zone visée qui doit être
              contrôlée. ── */}
          <div className="vpr-allees">
            <span className="vpr-allees-lbl">Allée :</span>
            {allees.map((a) => (
              <button
                key={a.lettre}
                className={`vpr-allee ${allee === a.lettre ? "on" : ""} ${
                  a.nbControlees ? "" : "off"
                }`}
                disabled={!a.nbControlees}
                title={
                  a.nbControlees
                    ? `${a.nbControlees}/${a.nbZones} zone${a.nbZones > 1 ? "s" : ""} contrôlée(s) — chaque zone contrôlée est vérifiable (grain rayon)`
                    : "Aucune zone contrôlée dans cette allée — une zone se vérifie dès que SON contrôle est terminé"
                }
                onClick={() => {
                  setAllee(a.lettre);
                  setResultat(null);
                  setZoneChoisie(null);
                  setAjout(null);
                  setMessage(null);
                  setCode("");
                  setTimeout(() => inputRef.current?.focus(), 0);
                }}
              >
                <b>{a.lettre}</b>
                <small>
                  {a.nbControlees}/{a.nbZones}
                  {a.prete ? " ✓" : ""}
                </small>
              </button>
            ))}
          </div>

          {/* ── Bip « à la volée » (09/12/2026) : plus de QR de rayon — on
              bipe directement les scotchs sans point rouge, le serveur
              détaille le croisement rayon par rayon. ── */}
          <div className="vpr-scan">
            <div className="vpr-search">
              <HiSearch />
              <input
                ref={inputRef}
                type="text"
                placeholder={
                  !allee
                    ? "Choisissez d'abord une allée contrôlée"
                    : `Bipez un scotch sans point rouge (allée ${allee})…`
                }
                value={code}
                onChange={(e) => setCode(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && biper()}
                disabled={!allee}
              />
            </div>
            <button
              className="vpr-btn-verifier"
              onClick={biper}
              disabled={!code.trim() || !allee || busyScan}
            >
              {busyScan ? "Croisement…" : "Vérifier"}
            </button>
          </div>

          {/* ── Verdict ── */}
          {resultat && !verifEnCours && (
            <div className="vpr-resultat">
              <div className="vpr-article">
                <strong>
                  {resultat.article?.designation ||
                    "Article inconnu du catalogue"}
                </strong>
                <div className="vpr-codes">
                  <span className="vpr-code-chip">
                    <label>NART</label>
                    {resultat.article?.nart || "—"}
                  </span>
                  {resultat.article?.gencod && (
                    <span className="vpr-code-chip">
                      <label>GENCODE</label>
                      {resultat.article.gencod}
                    </span>
                  )}
                  <span className="vpr-code-chip">
                    <label>BIPÉ</label>
                    {resultat.code}
                  </span>
                </div>
              </div>

              {/* Bipé dans PLUSIEURS rayons de l'allée et aucun désigné : un
                  scotch ne porte que la quantité de SON rayon — l'agent tape
                  sur celui devant lequel il se trouve. */}
              {(resultat.parZone || []).length > 1 && !zoneChoisie ? (
                <div className="vpr-verdict vpr-trouve">
                  <div className="vpr-verdict-titre">
                    Bipé dans {resultat.parZone.length} rayons de l'allée{" "}
                    {resultat.allee} — devant quel rayon êtes-vous ?
                  </div>
                  <div className="vpr-choix-rayons">
                    {/* Grain rayon : une zone non contrôlée n'est pas
                        choisissable (le serveur la refuserait en 409). */}
                    {resultat.parZone.map((g) => (
                      <button
                        key={cleZone(g.zone)}
                        className="vpr-btn-rayon"
                        disabled={g.zone.controleFait === false}
                        title={
                          g.zone.controleFait === false
                            ? "Phase contrôle pas encore faite sur ce rayon"
                            : undefined
                        }
                        onClick={() => setZoneChoisie(g.zone)}
                      >
                        <b>{g.zone.code}</b> — {g.zone.libelle || "?"} (
                        {g.zone.type}) · qté {fmtQte(g.qte)}
                        {g.zone.controleFait === false
                          ? " — contrôle à faire"
                          : ""}
                      </button>
                    ))}
                  </div>
                </div>
              ) : groupeChoisi ? (
                <div className="vpr-verdict vpr-trouve">
                  <div className="vpr-verdict-titre">
                    Bipé dans le rayon {groupeChoisi.zone.code} —{" "}
                    <b>total {fmtQte(groupeChoisi.qte)}</b>
                    {(resultat.parZone || []).length > 1 && (
                      <button
                        className="vpr-btn-rayon vpr-btn-autre-rayon"
                        onClick={() => {
                          setZoneChoisie(null);
                          setAjout(null);
                        }}
                        title="Revenir au choix du rayon"
                      >
                        <HiRefresh /> Autre rayon
                      </button>
                    )}
                  </div>
                  {/* Vrai tableau (Lot 4) : quantités et agents alignés. */}
                  <table className="vpr-lignes-table">
                    <thead>
                      <tr>
                        <th>Rayon</th>
                        <th>Empl.</th>
                        <th className="inv-num">Qté</th>
                        <th>Agent</th>
                      </tr>
                    </thead>
                    <tbody>
                      {groupeChoisi.lignes.map((l, i) => (
                        <tr key={i}>
                          <td>
                            <b>{l.zoneCode}</b>
                          </td>
                          <td className="vpr-l-type">{l.zoneType}</td>
                          <td className="inv-num vpr-l-qte">
                            {fmtQte(l.qteScan)}
                          </td>
                          <td className="vpr-l-agent">{l.agentNom || "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  <p className="vpr-consigne">
                    Comparez ce total à la quantité écrite sur le scotch.
                  </p>
                </div>
              ) : (
                <div className="vpr-verdict vpr-absent">
                  <HiExclamationCircle /> Jamais bipé dans l'allée{" "}
                  {resultat.allee} : c'est un oubli — ajoutez-le au bipage avec
                  la quantité du scotch, en précisant le rayon.
                </div>
              )}

              {/* Actions — pas encore de rayon désigné (cas multi-rayons) :
                  on attend le choix ci-dessus. */}
              {ajout === null ? (
                <div className="vpr-actions">
                  {groupeChoisi && groupeChoisi.qte !== 0 && (
                    <button
                      className="vpr-btn-conforme"
                      onClick={validerConforme}
                      disabled={confirmEnCours}
                    >
                      <HiCheckCircle /> Conforme — je pose le point rouge
                    </button>
                  )}
                  {((resultat.parZone || []).length === 0 || zoneChoisie) && (
                    <button
                      className="vpr-btn-ajout"
                      onClick={() => setAjout({ qte: "", obs: "", zoneKey: "" })}
                    >
                      <HiPlusCircle />{" "}
                      {groupeChoisi && groupeChoisi.qte !== 0
                        ? "Le scotch indique une autre quantité…"
                        : "Ajouter au bipage"}
                    </button>
                  )}
                </div>
              ) : (
                <div className="vpr-ajout">
                  <div className="vpr-ajout-champs">
                    <label>
                      Quantité du scotch
                      <input
                        type="text"
                        inputMode="decimal"
                        autoFocus
                        value={ajout.qte}
                        onChange={(e) =>
                          setAjout({ ...ajout, qte: e.target.value })
                        }
                        onKeyDown={(e) => e.key === "Enter" && validerAjout()}
                        placeholder="ex. 12 ou 3,5"
                      />
                    </label>
                    <label>
                      Rayon
                      {zoneChoisie ? (
                        <input
                          type="text"
                          value={`${zoneChoisie.code} — ${zoneChoisie.libelle || "?"} (${zoneChoisie.type})`}
                          readOnly
                          disabled
                        />
                      ) : (
                        /* Oubli pur : l'agent désigne le rayon du scotch
                           parmi les zones de l'allée (c'est lui qui portera
                           la ligne de delta). */
                        <select
                          value={ajout.zoneKey}
                          onChange={(e) =>
                            setAjout({ ...ajout, zoneKey: e.target.value })
                          }
                        >
                          <option value="">— Choisir le rayon —</option>
                          {/* Grain rayon : zones non contrôlées grisées. */}
                          {(resultat.zonesAllee || []).map((z) => (
                            <option
                              key={cleZone(z)}
                              value={cleZone(z)}
                              disabled={z.controleFait === false}
                            >
                              {z.code} — {z.libelle || "?"} ({z.type})
                              {z.controleFait === false
                                ? " — contrôle à faire"
                                : ""}
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                    <label>
                      Observation (facultatif)
                      <input
                        type="text"
                        value={ajout.obs}
                        onChange={(e) =>
                          setAjout({ ...ajout, obs: e.target.value })
                        }
                      />
                    </label>
                  </div>
                  <div className="vpr-ajout-actions">
                    <button
                      className="vpr-btn-conforme"
                      onClick={validerAjout}
                      disabled={
                        ajoutEnCours ||
                        !String(ajout.qte).trim() ||
                        (!zoneChoisie && !ajout.zoneKey)
                      }
                    >
                      <HiCheckCircle /> Valider (le scotch fait foi)
                    </button>
                    <button
                      className="vpr-btn-annuler"
                      onClick={() => setAjout(null)}
                    >
                      <HiX /> Annuler
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          </>
          )}

          {/* Note repliée en bulle (Lot 3, 09/12/2026) : 5 lignes de texte
              permanent sur un écran de geste rapide — l'essentiel tient en
              une phrase, le reste au clic sur le « ? ». */}
          <p className="vpr-note">
            <HiInformationCircle />{" "}
            {mode === "pointrouge"
              ? "Déjà bipé dans le rayon → rien à faire ; jamais bipé → ligne ajoutée à la quantité du scotch."
              : "Le verdict se joue toujours rayon par rayon — le scotch fait foi."}
            <AideBulle titre="Ce que fait (et ne fait pas) cet écran">
              <p>
                <b>Point rouge</b> : bipez le QR du rayon puis chaque article
                SANS point rouge avec la quantité du scotch. Un article déjà
                bipé dans ce rayon — même à une autre quantité (possible
                doublon) — ne change rien ; un article jamais bipé entre au
                comptage avec la quantité du scotch.
              </p>
              <p>
                <b>Modif bipage</b> (l'ancien « point rouge ») : bip à la
                volée dans une allée, le scotch fait foi — ligne de delta
                quand le total bipé diverge. Une zone se vérifie dès que SA
                phase contrôle est faite.
              </p>
              <p>
                Les fiches de contrôle et les .dat de zones ne sont jamais
                modifiés par cet écran : les lignes entrent au Détail des
                bipages (provenances « Modif bipage » / « Point rouge »,
                filtrables) et comptent dans les écarts et l'intégration
                Stock XL.
              </p>
            </AideBulle>
          </p>
        </>
      )}
    </div>
  );
};

export default AdminVerificationPointRougeScreen;
