// src/screens/user/DemandesInfodisScreen.jsx
//
// DEMANDES D'INTERVENTION INFODIS — écran ouvert à TOUT utilisateur connecté
// (décision client du 21/12/2026) :
//   - onglet « Mes demandes » : déposer une demande (titre, société, priorité,
//     catégorie, pièces jointes) et suivre son parcours. Le ticket ne part
//     chez Infodis QU'APRÈS validation ;
//   - onglet « À valider » (admins et responsables d'équipe) : les demandes du
//     périmètre du validateur — Valider envoie le ticket à Infodis, Refuser
//     l'annule avec un motif visible du demandeur.
// Le suivi complet (planification, clôture, contrat) reste sur l'écran du
// module ticket_infodis ; ici c'est l'espace du demandeur.
import React, { useEffect, useMemo, useState } from "react";
import { useSelector, useDispatch } from "react-redux";
import {
  HiSupport,
  HiPlus,
  HiX,
  HiPaperClip,
  HiCheck,
  HiBan,
  HiClock,
  HiOfficeBuilding,
} from "react-icons/hi";
import {
  useGetMesDemandesInfodisQuery,
  useGetDemandesInfodisAValiderQuery,
  useGetDemandesInfodisReferentielQuery,
  useCreateDemandeInfodisMutation,
  useValiderDemandeInfodisMutation,
  useRefuserDemandeInfodisMutation,
  useAnnulerDemandeInfodisMutation,
} from "../../slices/ticketsInfodisApiSlice";
import { apiSlice } from "../../slices/apiSlice";
import { getSocket } from "../../socketClient";
import Modal from "../../components/ui/Modal/Modal";
import "./DemandesInfodisScreen.css";

const STATUT_LABEL = {
  a_valider: "En attente de validation",
  nouveau: "Validée — envoyée à Infodis",
  planifie: "Planifiée",
  archive: "Clôturée",
  annule: "Annulée",
};

const PRIORITE_LABEL = { basse: "Basse", normale: "Normale", urgente: "Urgente" };

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleDateString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
      })
    : "—";

const fmtDateHeure = (d) =>
  d
    ? new Date(d).toLocaleString("fr-FR", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";

// Libellé + classe de la pastille de statut, vus du DEMANDEUR (un refus se
// distingue d'une annulation volontaire).
const statutDemande = (t) => {
  if (t.statut === "annule" && t.motifRefus) {
    return { label: "Refusée", cls: "refuse" };
  }
  return { label: STATUT_LABEL[t.statut] || t.statut, cls: t.statut };
};

const nomUser = (u) => [u?.prenom, u?.nom].filter(Boolean).join(" ").trim();

const DemandesInfodisScreen = () => {
  const dispatch = useDispatch();
  const { userInfo } = useSelector((s) => s.auth);
  const estValidateur =
    userInfo?.role === "admin" || userInfo?.role === "responsable";

  const [onglet, setOnglet] = useState("mes"); // mes | valider
  const [formOpen, setFormOpen] = useState(false);
  const [feedback, setFeedback] = useState(null); // { type, texte }

  const { data: mesDemandes = [], isLoading: loadingMes } =
    useGetMesDemandesInfodisQuery();
  const { data: aValider = [] } = useGetDemandesInfodisAValiderQuery(
    undefined,
    { skip: !estValidateur },
  );
  const { data: referentiel } = useGetDemandesInfodisReferentielQuery();

  const [creerDemande, { isLoading: creating }] =
    useCreateDemandeInfodisMutation();
  const [validerDemande] = useValiderDemandeInfodisMutation();
  const [refuserDemande] = useRefuserDemandeInfodisMutation();
  const [annulerDemande] = useAnnulerDemandeInfodisMutation();

  // Temps réel : toute mutation du module émet ticketInfodis:refresh — on
  // invalide le cache RTK (même mécanique que l'écran du module).
  useEffect(() => {
    const socket = getSocket();
    const refresh = () =>
      dispatch(apiSlice.util.invalidateTags(["TicketInfodis"]));
    socket.on("ticketInfodis:refresh", refresh);
    return () => socket.off("ticketInfodis:refresh", refresh);
  }, [dispatch]);

  // Bandeau de feedback local (pas de toaster dans l'app) — auto-fermé.
  useEffect(() => {
    if (!feedback) return undefined;
    const t = setTimeout(() => setFeedback(null), 6000);
    return () => clearTimeout(t);
  }, [feedback]);

  // ── Formulaire de nouvelle demande ─────────────────────────────────────────
  const [form, setForm] = useState({
    entrepriseId: "",
    titre: "",
    description: "",
    priorite: "normale",
    categorie: "",
    demandeur: "",
  });
  const [fichiers, setFichiers] = useState([]);
  const [formError, setFormError] = useState("");

  const handleForm = (e) => {
    const { name, value } = e.target;
    setForm((prev) => ({ ...prev, [name]: value }));
  };

  const soumettre = async (e) => {
    e.preventDefault();
    setFormError("");
    if (!form.titre.trim() || !form.entrepriseId) {
      setFormError("Le titre et la société concernée sont requis");
      return;
    }
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    fichiers.forEach((f) => fd.append("fichiers", f));
    try {
      const t = await creerDemande(fd).unwrap();
      setFormOpen(false);
      setForm({
        entrepriseId: "",
        titre: "",
        description: "",
        priorite: "normale",
        categorie: "",
        demandeur: "",
      });
      setFichiers([]);
      setFeedback({
        type: "ok",
        texte:
          t.statut === "a_valider"
            ? `Demande ${t.numero} déposée — en attente de validation par un admin ou votre responsable d'équipe.`
            : `Ticket ${t.numero} créé et envoyé à Infodis.`,
      });
    } catch (err) {
      setFormError(err?.data?.message || "Création impossible");
    }
  };

  const valider = async (t) => {
    if (
      !window.confirm(
        `Valider la demande ${t.numero} ?\nLe ticket sera envoyé à Infodis.`,
      )
    )
      return;
    try {
      await validerDemande(t._id).unwrap();
      setFeedback({ type: "ok", texte: `Demande ${t.numero} validée et envoyée à Infodis.` });
    } catch (err) {
      setFeedback({ type: "err", texte: err?.data?.message || "Validation impossible" });
    }
  };

  const refuser = async (t) => {
    const motif = window.prompt(
      `Refuser la demande ${t.numero} — motif (visible du demandeur) :`,
      "",
    );
    if (motif === null) return;
    try {
      await refuserDemande({ id: t._id, motif }).unwrap();
      setFeedback({ type: "ok", texte: `Demande ${t.numero} refusée.` });
    } catch (err) {
      setFeedback({ type: "err", texte: err?.data?.message || "Refus impossible" });
    }
  };

  const annuler = async (t) => {
    if (!window.confirm(`Annuler votre demande ${t.numero} ?`)) return;
    try {
      await annulerDemande(t._id).unwrap();
      setFeedback({ type: "ok", texte: `Demande ${t.numero} annulée.` });
    } catch (err) {
      setFeedback({ type: "err", texte: err?.data?.message || "Annulation impossible" });
    }
  };

  const nbAValider = aValider.length;
  const entreprises = referentiel?.entreprises || [];
  const categories = referentiel?.categories || [];

  const pjHref = (t, pj) =>
    `/api/tickets-infodis/demandes/${t._id}/documents/${pj._id}`;

  const listeActive = useMemo(
    () => (onglet === "valider" ? aValider : mesDemandes),
    [onglet, aValider, mesDemandes],
  );

  return (
    <div className="dmi-screen">
      <header className="dmi-header">
        <div className="dmi-header-icon">
          <HiSupport />
        </div>
        <div className="dmi-header-texts">
          <h1>Demandes Infodis</h1>
          <p>
            Demandez une intervention du prestataire réseau — le ticket part
            chez Infodis après validation par un admin ou votre responsable
            d'équipe.
          </p>
        </div>
        <button className="dmi-btn-primary" onClick={() => setFormOpen(true)}>
          <HiPlus /> Nouvelle demande
        </button>
      </header>

      {feedback && (
        <div className={`dmi-feedback ${feedback.type}`}>
          {feedback.texte}
          <button onClick={() => setFeedback(null)} aria-label="Fermer">
            <HiX />
          </button>
        </div>
      )}

      {estValidateur && (
        <div className="dmi-tabs" role="tablist">
          <button
            className={`dmi-tab ${onglet === "mes" ? "on" : ""}`}
            onClick={() => setOnglet("mes")}
          >
            Mes demandes <span className="dmi-count">{mesDemandes.length}</span>
          </button>
          <button
            className={`dmi-tab ${onglet === "valider" ? "on" : ""}`}
            onClick={() => setOnglet("valider")}
          >
            À valider{" "}
            <span className={`dmi-count ${nbAValider > 0 ? "alert" : ""}`}>
              {nbAValider}
            </span>
          </button>
        </div>
      )}

      {loadingMes && onglet === "mes" ? (
        <div className="dmi-empty">Chargement…</div>
      ) : listeActive.length === 0 ? (
        <div className="dmi-empty">
          {onglet === "valider"
            ? "Aucune demande en attente de validation dans votre périmètre."
            : "Aucune demande pour l'instant — déposez-en une avec « Nouvelle demande »."}
        </div>
      ) : (
        <div className="dmi-list">
          {listeActive.map((t) => {
            const st = statutDemande(t);
            return (
              <article key={t._id} className={`dmi-card st-${st.cls}`}>
                <div className="dmi-card-top">
                  <span className="dmi-numero">{t.numero}</span>
                  <span className={`dmi-pill st-${st.cls}`}>{st.label}</span>
                  <span className={`dmi-prio p-${t.priorite}`}>
                    {PRIORITE_LABEL[t.priorite] || t.priorite}
                  </span>
                  {t.categorie && (
                    <span className="dmi-categorie">{t.categorie}</span>
                  )}
                </div>
                <h2 className="dmi-titre">{t.titre}</h2>
                {t.description && (
                  <p className="dmi-desc">{t.description}</p>
                )}
                <div className="dmi-meta">
                  <span>
                    <HiOfficeBuilding />
                    {t.entreprise?.trigramme || "—"}
                  </span>
                  <span>
                    <HiClock />
                    Déposée le {fmtDateHeure(t.createdAt)}
                  </span>
                  {onglet === "valider" && (
                    <span>Par {nomUser(t.createur) || "—"}</span>
                  )}
                  {t.demandeur && <span>Signalé par {t.demandeur}</span>}
                  {t.statut === "planifie" && t.dateIntervention && (
                    <span>Intervention le {fmtDate(t.dateIntervention)}</span>
                  )}
                  {t.valideLe && (
                    <span>
                      Validée par {nomUser(t.validePar) || "—"} le{" "}
                      {fmtDate(t.valideLe)}
                    </span>
                  )}
                </div>
                {t.motifRefus && (
                  <p className="dmi-refus">
                    Motif du refus : {t.motifRefus}
                  </p>
                )}
                {(t.piecesJointes || []).length > 0 && (
                  <div className="dmi-pjs">
                    {t.piecesJointes.map((pj) => (
                      <a
                        key={pj._id}
                        href={pjHref(t, pj)}
                        target="_blank"
                        rel="noreferrer"
                      >
                        <HiPaperClip /> {pj.fileName}
                      </a>
                    ))}
                  </div>
                )}

                <div className="dmi-actions">
                  {onglet === "valider" ? (
                    <>
                      <button
                        className="dmi-btn-primary sm"
                        onClick={() => valider(t)}
                      >
                        <HiCheck /> Valider et envoyer
                      </button>
                      <button
                        className="dmi-btn-danger sm"
                        onClick={() => refuser(t)}
                      >
                        <HiBan /> Refuser
                      </button>
                    </>
                  ) : (
                    ["a_valider", "nouveau", "planifie"].includes(t.statut) && (
                      <button
                        className="dmi-btn-ghost sm"
                        onClick={() => annuler(t)}
                      >
                        <HiX /> Annuler ma demande
                      </button>
                    )
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {formOpen && (
        <Modal
          onClose={() => setFormOpen(false)}
          contentClassName="modal-content dmi-modal"
        >
          <h2 className="dmi-modal-title">
            <HiSupport /> Nouvelle demande d'intervention
          </h2>
          <form onSubmit={soumettre} className="dmi-form">
            {formError && <div className="dmi-feedback err">{formError}</div>}

            <label>
              Société concernée *
              <select
                name="entrepriseId"
                value={form.entrepriseId}
                onChange={handleForm}
                required
              >
                <option value="">Sélectionner…</option>
                {entreprises.map((e) => (
                  <option key={e._id} value={e._id}>
                    {e.trigramme} — {e.nomComplet}
                  </option>
                ))}
              </select>
            </label>

            <label>
              Titre *
              <input
                name="titre"
                value={form.titre}
                onChange={handleForm}
                placeholder="Ex : imprimante caisse 2 hors service"
                required
              />
            </label>

            <label>
              Description
              <textarea
                name="description"
                rows={4}
                value={form.description}
                onChange={handleForm}
                placeholder="Symptômes, poste concerné, depuis quand…"
              />
            </label>

            <div className="dmi-form-row">
              <label>
                Priorité
                <select
                  name="priorite"
                  value={form.priorite}
                  onChange={handleForm}
                >
                  <option value="basse">Basse</option>
                  <option value="normale">Normale</option>
                  <option value="urgente">Urgente</option>
                </select>
              </label>
              <label>
                Catégorie
                <select
                  name="categorie"
                  value={form.categorie}
                  onChange={handleForm}
                >
                  <option value="">—</option>
                  {categories.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label>
              Signalé par (si différent de vous)
              <input
                name="demandeur"
                value={form.demandeur}
                onChange={handleForm}
                placeholder="Nom de la personne qui a constaté le problème"
              />
            </label>

            <label>
              Pièces jointes (photos, PDF — 8 max)
              <input
                type="file"
                multiple
                accept="image/*,application/pdf"
                onChange={(e) =>
                  setFichiers([...(e.target.files || [])].slice(0, 8))
                }
              />
            </label>
            {fichiers.length > 0 && (
              <div className="dmi-pjs">
                {fichiers.map((f, i) => (
                  <span key={i}>
                    <HiPaperClip /> {f.name}
                  </span>
                ))}
              </div>
            )}

            <div className="dmi-modal-foot">
              <button
                type="button"
                className="dmi-btn-ghost"
                onClick={() => setFormOpen(false)}
              >
                Annuler
              </button>
              <button
                type="submit"
                className="dmi-btn-primary"
                disabled={creating}
              >
                {creating ? "Envoi…" : "Déposer la demande"}
              </button>
            </div>
            {!estValidateur && (
              <p className="dmi-hint">
                Votre demande sera soumise à validation (admin ou votre
                responsable d'équipe) avant d'être transmise à Infodis.
              </p>
            )}
          </form>
        </Modal>
      )}
    </div>
  );
};

export default DemandesInfodisScreen;
