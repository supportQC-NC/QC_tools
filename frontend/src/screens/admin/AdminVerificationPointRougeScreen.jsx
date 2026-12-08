// src/screens/admin/AdminVerificationPointRougeScreen.jsx
//
// VÉRIFICATION POINT ROUGE (module à part entière, dossier Terrain — même
// parcours que la version collecteur). Dernière passe de l'inventaire : au
// papillonnage l'agent écrit la quantité comptée sur un scotch, au bipage un
// point rouge est collé après chaque scan. Quand TOUTES les zones d'une allée
// sont contrôlées, un agent balaye l'allée et bipe chaque scotch SANS point
// rouge « À LA VOLÉE » (09/12/2026 — remplace le bip obligatoire du QR de
// rayon du 26/11, impraticable : une zone compte plusieurs rayons physiques).
// Le serveur détaille le croisement PAR RAYON de l'allée :
//   - article bipé dans UN rayon → verdict direct contre lui ;
//   - dans PLUSIEURS rayons → l'agent désigne à l'écran celui devant lequel
//     il se trouve (un scotch ne porte que la quantité de SON rayon —
//     comparer au total de l'allée referait les faux écarts d'avant) ;
//   - nulle part (oubli pur) → il choisit le rayon au moment de l'ajout.
//   - trouvé à la bonne quantité → « Conforme » (point rouge oublié, tracé) ;
//   - absent ou quantité différente → ajout au bipage, LE SCOTCH FAIT FOI
//     (ligne de delta, négatif accepté, rattachée au rayon désigné).
// ⚠️ Rien n'est réimprimé, aucun .dat de zone n'est touché : la ligne entre
// seulement au Détail des bipages (source « verification », filtrable) et
// compte dans les écarts et l'intégration Stock XL.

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
  useLazyVerifierCodeAlleeQuery,
  useConfirmerVerificationMutation,
  useAjouterAuBipageMutation,
} from "../../slices/verificationInventaireApiSlice";
import "./InventaireZonesCommun.css";
import "./AdminVerificationPointRougeScreen.css";

const fmtQte = (n) =>
  (Number(n) || 0).toLocaleString("fr-FR", { maximumFractionDigits: 3 });

const AdminVerificationPointRougeScreen = () => {
  const entrepriseId = useSelector(selectGlobalEntrepriseId) || "";
  const { data: entreprises } = useGetMyEntreprisesQuery();
  const entrepriseObj = entreprises?.find((e) => e._id === entrepriseId);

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

  // Changement de société : tout remettre à zéro.
  useEffect(() => {
    setAllee("");
    setCode("");
    setResultat(null);
    setZoneChoisie(null);
    setAjout(null);
    setMessage(null);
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
          {/* ── Choix de l'allée : seules les allées ENTIÈREMENT contrôlées
              s'ouvrent (la vérification est la dernière passe). ── */}
          <div className="vpr-allees">
            <span className="vpr-allees-lbl">Allée :</span>
            {allees.map((a) => (
              <button
                key={a.lettre}
                className={`vpr-allee ${allee === a.lettre ? "on" : ""} ${
                  a.prete ? "" : "off"
                }`}
                disabled={!a.prete}
                title={
                  a.prete
                    ? `${a.nbZones} zone${a.nbZones > 1 ? "s" : ""}, toutes contrôlées — vérifiable`
                    : `${a.nbControlees}/${a.nbZones} zones contrôlées — terminez le contrôle de l'allée d'abord`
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
                    {resultat.parZone.map((g) => (
                      <button
                        key={cleZone(g.zone)}
                        className="vpr-btn-rayon"
                        onClick={() => setZoneChoisie(g.zone)}
                      >
                        <b>{g.zone.code}</b> — {g.zone.libelle || "?"} (
                        {g.zone.type}) · qté {fmtQte(g.qte)}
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
                          {(resultat.zonesAllee || []).map((z) => (
                            <option key={cleZone(z)} value={cleZone(z)}>
                              {z.code} — {z.libelle || "?"} ({z.type})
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

          {/* Note repliée en bulle (Lot 3, 09/12/2026) : 5 lignes de texte
              permanent sur un écran de geste rapide — l'essentiel tient en
              une phrase, le reste au clic sur le « ? ». */}
          <p className="vpr-note">
            <HiInformationCircle /> Le verdict se joue toujours rayon par rayon.
            <AideBulle titre="Ce que fait (et ne fait pas) cet écran">
              <p>
                Un article peut être à plusieurs endroits de la même allée :
                chaque scotch se vérifie dans SON rayon. Quand l'article a été
                bipé dans plusieurs rayons, l'écran vous fait désigner celui
                devant lequel vous êtes.
              </p>
              <p>
                Les fiches de contrôle et les .dat de zones ne sont jamais
                modifiés par cet écran : un ajout entre au Détail des bipages
                (provenance « Vérif point rouge », filtrable) et compte dans
                les écarts et l'intégration Stock XL.
              </p>
            </AideBulle>
          </p>
        </>
      )}
    </div>
  );
};

export default AdminVerificationPointRougeScreen;
