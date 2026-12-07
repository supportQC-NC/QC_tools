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
//   3. Supprimer un bipage (lignes retirées du détail et des écarts)[Suivi bipage]
//   4. Supprimer une fiche de contrôle (et son PDF)                 [Fiches de contrôle]
//   5. Supprimer un bilan de clôture                                [Bilans]
//   6. Supprimer un inventaire ARCHIVÉ (cascade complète)           [Progression + Localisation]
//
// Restent sur leurs écrans (ce ne sont PAS des suppressions) : la mise à 0
// d'un bipage (réversible), la neutralisation de zone (réversible), la purge
// d'AFFICHAGE des corrections d'écarts (trace conservée), la correction/
// suppression d'une ligne d'ajout contrôle (correction immédiate de SA saisie,
// même logique que la suppression de ligne sur le collecteur).
//
// Chaque action exige de RETAPER un mot (trigramme, code de zone…) — pas de
// window.confirm cliquable à l'aveugle.
// ─────────────────────────────────────────────────────────────────────────────
import { useMemo, useState } from "react";
import { useSelector } from "react-redux";
import {
  HiShieldExclamation,
  HiTrash,
  HiExclamation,
  HiRefresh,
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
} from "../../slices/inventaireZoneApiSlice";
import {
  useGetSuiviBipageQuery,
  useSupprimerBipageMutation,
} from "../../slices/inventaireCollecteApiSlice";
import { useRecommencerZoneMutation } from "../../slices/bipageApiSlice";
import {
  useGetFichesQuery,
  useDeleteFicheMutation,
} from "../../slices/ficheControleApiSlice";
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
  const { data: fichesData } = useGetFichesQuery(entrepriseId, {
    skip: !entrepriseId,
  });
  const bilans = bilansData?.bilans || [];

  const [annulerInventaire, { isLoading: annulation }] =
    useAnnulerInventaireZoneMutation();
  const [recommencerZone, { isLoading: recommencement }] =
    useRecommencerZoneMutation();
  const [supprimerBipage, { isLoading: suppressionBipage }] =
    useSupprimerBipageMutation();
  const [deleteFiche, { isLoading: suppressionFiche }] =
    useDeleteFicheMutation();
  const [deleteBilan, { isLoading: suppressionBilan }] =
    useDeleteBilanInventaireMutation();
  const [deleteSession, { isLoading: suppressionSession }] =
    useDeleteZoneSessionMutation();
  const occupe =
    annulation ||
    recommencement ||
    suppressionBipage ||
    suppressionFiche ||
    suppressionBilan ||
    suppressionSession;

  // ── Confirmation : une modale unique, le mot attendu doit être RETAPÉ ──
  // { titre, pertes: [..], mot, action: async () => {} }
  const [confirmation, setConfirmation] = useState(null);
  const [saisie, setSaisie] = useState("");
  const [message, setMessage] = useState(null); // { type: "ok"|"err", texte }
  const [rechercheBipage, setRechercheBipage] = useState("");
  const [rechercheFiche, setRechercheFiche] = useState("");
  const [zoneARecommencer, setZoneARecommencer] = useState("");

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

  // Zones de la session active (pour « Recommencer une zone »)
  const zonesActives = useMemo(() => {
    const zones = sessionActive?.zones || [];
    return [...zones].sort((a, b) =>
      String(a.code).localeCompare(String(b.code)),
    );
  }, [sessionActive]);

  const bipagesFiltres = useMemo(() => {
    const liste = suiviData?.bipages || [];
    const q = rechercheBipage.trim().toLowerCase();
    if (!q) return liste;
    return liste.filter((b) =>
      `${b.zoneCode} ${b.zoneType} ${b.agent?.nom || ""} ${b.user?.name || ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [suiviData, rechercheBipage]);

  const fichesFiltrees = useMemo(() => {
    const liste = fichesData?.fiches || [];
    const q = rechercheFiche.trim().toLowerCase();
    if (!q) return liste;
    return liste.filter((f) =>
      `${f.zoneCode || ""} ${f.zoneLibelle || ""} ${f.datFileName || ""}`
        .toLowerCase()
        .includes(q),
    );
  }, [fichesData, rechercheFiche]);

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
      </header>

      {entrepriseId && (
        <>
          {/* ── 1 · Inventaire actif ─────────────────────────────────── */}
          <section className="dz-section">
            <h2>Inventaire actif</h2>
            {!sessionActive ? (
              <p className="dz-vide">Aucun inventaire en cours.</p>
            ) : (
              <>
                <div className="dz-ligne-action">
                  <div>
                    <h3>Recommencer une zone</h3>
                    <p>
                      Table rase du comptage d'UNE zone : lignes bipées,
                      comptages importés (proformas / Excel), statut imprimé et
                      fichiers .DAT/PDF archivés. La zone redevient bipable.
                    </p>
                    <select
                      className="dz-select"
                      value={zoneARecommencer}
                      onChange={(e) => setZoneARecommencer(e.target.value)}
                      aria-label="Zone à recommencer"
                    >
                      <option value="">— Choisir la zone —</option>
                      {zonesActives.map((z) => (
                        <option
                          key={`${z.code}||${z.type || ""}`}
                          value={z.code}
                        >
                          {z.code}
                          {z.type ? ` · ${z.type}` : ""}
                          {z.libelle ? ` — ${z.libelle}` : ""}
                        </option>
                      ))}
                    </select>
                  </div>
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

                <div className="dz-ligne-action">
                  <div>
                    <h3>Annuler l'inventaire « {sessionActive.nom} »</h3>
                    <p>
                      Table rase de la session : zones, bipages, fiches de
                      contrôle, dossier de dépôt et miroir FTP. Irréversible.
                    </p>
                  </div>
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
              </>
            )}
          </section>

          {/* ── 2 · Bipages ──────────────────────────────────────────── */}
          <section className="dz-section">
            <h2>Bipages de l'inventaire actif</h2>
            <p>
              Supprimer un bipage retire ses lignes du Détail des bipages et du
              calcul des écarts, puis recompose la zone. (La mise à 0
              — réversible — reste sur l'écran Suivi bipage.)
            </p>
            <input
              className="dz-recherche"
              placeholder="Filtrer par zone ou agent…"
              value={rechercheBipage}
              onChange={(e) => setRechercheBipage(e.target.value)}
            />
            {!bipagesFiltres.length ? (
              <p className="dz-vide">Aucun bipage.</p>
            ) : (
              <table className="dz-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th>Agent</th>
                    <th>Articles</th>
                    <th>Unités</th>
                    <th>Déposé le</th>
                    <th aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {bipagesFiltres.map((b) => (
                    <tr key={b._id}>
                      <td>
                        {b.zoneCode}
                        {b.zoneType ? ` · ${b.zoneType}` : ""}
                        {b.estComplement ? " (complément)" : ""}
                        {b.miseAZero ? " (mis à 0)" : ""}
                      </td>
                      <td>{b.agent?.nom || b.user?.name || "—"}</td>
                      <td>{b.totalArticles ?? "—"}</td>
                      <td>{b.totalQuantite ?? "—"}</td>
                      <td>{fmtDate(b.exportedAt || b.updatedAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="dz-btn-mini"
                          title="Supprimer ce bipage"
                          disabled={occupe}
                          onClick={() =>
                            demander({
                              titre: `Supprimer le bipage de « ${b.zoneCode} »${
                                b.agent?.nom ? ` (${b.agent.nom})` : ""
                              }`,
                              pertes: [
                                `${b.totalArticles ?? "?"} ligne(s) retirée(s) du détail et des écarts`,
                                "la zone est recomposée sans ce bipage",
                              ],
                              mot: b.zoneCode,
                              action: async () => {
                                await supprimerBipage({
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

          {/* ── 3 · Fiches de contrôle ───────────────────────────────── */}
          <section className="dz-section">
            <h2>Fiches de contrôle</h2>
            <p>Supprime la fiche ET son PDF sur le partage.</p>
            <input
              className="dz-recherche"
              placeholder="Filtrer par zone ou fichier…"
              value={rechercheFiche}
              onChange={(e) => setRechercheFiche(e.target.value)}
            />
            {!fichesFiltrees.length ? (
              <p className="dz-vide">Aucune fiche.</p>
            ) : (
              <table className="dz-table">
                <thead>
                  <tr>
                    <th>Zone</th>
                    <th>Fichier</th>
                    <th>Date</th>
                    <th aria-label="Action" />
                  </tr>
                </thead>
                <tbody>
                  {fichesFiltrees.map((f) => (
                    <tr key={f._id}>
                      <td>
                        {f.zoneCode || "—"}
                        {f.zoneLibelle ? ` — ${f.zoneLibelle}` : ""}
                      </td>
                      <td className="dz-fichier">{f.datFileName || "—"}</td>
                      <td>{fmtDate(f.date || f.createdAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="dz-btn-mini"
                          title="Supprimer cette fiche et son PDF"
                          disabled={occupe}
                          onClick={() =>
                            demander({
                              titre: `Supprimer la fiche « ${
                                f.zoneCode || f.datFileName || f._id
                              } »`,
                              pertes: ["la fiche et son PDF sur le partage"],
                              mot: f.zoneCode || "SUPPRIMER",
                              action: async () => {
                                await deleteFiche({
                                  entrepriseId,
                                  id: f._id,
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

          {/* ── 4 · Bilans de clôture ────────────────────────────────── */}
          <section className="dz-section">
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
          <section className="dz-section">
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
            <p>Cette action va supprimer définitivement :</p>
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
              autoFocus
              autoComplete="off"
            />
            <div className="dz-modale-actions">
              <button type="button" className="dz-btn-retour" onClick={fermer}>
                Retour
              </button>
              <button
                type="button"
                className="dz-btn-danger"
                disabled={
                  occupe ||
                  saisie.trim().toUpperCase() !==
                    confirmation.mot.toUpperCase()
                }
                onClick={executer}
              >
                <HiTrash aria-hidden="true" /> Supprimer définitivement
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default AdminDangerScreen;
