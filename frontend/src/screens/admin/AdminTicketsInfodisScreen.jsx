// src/screens/admin/AdminTicketsInfodisScreen.jsx
//
// TICKETS INFODIS — demandes d'intervention au prestataire réseau du groupe.
//
// Un seul écran : liste (en cours / archivés), création (panneau repliable),
// détail en place (commentaires, date d'intervention, clôture par saisie du
// temps — qui ARCHIVE le ticket), et paramètres (admin : adresses Infodis,
// mode test, catégories).
//
// Droits : module ticket_infodis — read = consulter, write = créer/commenter/
// planifier/clôturer (clôture et annulation réservées au CRÉATEUR du ticket
// ou à un admin, contrôle côté serveur), delete = supprimer un ticket clos.
// ⚠️ Pas de filtre société sur la lecture : le réseau est commun au groupe.

import React, { createContext, useContext, useMemo, useState } from "react";
import { useSelector } from "react-redux";
import {
  useGetTicketsInfodisQuery,
  useGetTicketInfodisQuery,
  useGetTicketsInfodisReferentielQuery,
  useCreateTicketInfodisMutation,
  useCommenterTicketInfodisMutation,
  usePlanifierTicketInfodisMutation,
  useCloturerTicketInfodisMutation,
  useAnnulerTicketInfodisMutation,
  useDeleteTicketInfodisMutation,
  useGetTicketsInfodisConfigQuery,
  useUpdateTicketsInfodisConfigMutation,
} from "../../slices/ticketsInfodisApiSlice";
import { hasModuleAccess } from "../../config/adminModules";
import { TICKETS_INFODIS_URL } from "../../constants";
import "./AdminTicketsInfodisScreen.css";

const MODULE = "ticket_infodis";

// Pas de toaster dans l'app : bandeau local (même idiome que l'écran Bilans
// d'inventaire). Le contexte évite de faire descendre setFeedback partout.
export const FeedbackContext = createContext(() => {});
export const useFeedback = () => useContext(FeedbackContext);
export const BandeauFeedback = ({ feedback, onFerme }) =>
  feedback ? (
    <div
      className={`tki-feedback ${
        feedback.tone === "err" ? "tki-feedback-err" : "tki-feedback-ok"
      }`}
      onClick={onFerme}
      title="Cliquer pour fermer"
    >
      {feedback.texte}
    </div>
  ) : null;

export const LIBELLE_STATUT = {
  nouveau: "Nouveau",
  planifie: "Planifié",
  archive: "Archivé",
  annule: "Annulé",
};
export const LIBELLE_PRIORITE = {
  basse: "Basse",
  normale: "Normale",
  urgente: "Urgente",
};

export const fmtDateHeure = (iso) =>
  iso
    ? new Date(iso).toLocaleString("fr-FR", {
        dateStyle: "short",
        timeStyle: "short",
      })
    : "—";

export const fmtTemps = (minutes) => {
  if (!minutes && minutes !== 0) return "—";
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h} h${m ? ` ${String(m).padStart(2, "0")}` : ""}` : `${m} min`;
};

// datetime-local attend "AAAA-MM-JJThh:mm" en HEURE LOCALE.
const versDatetimeLocal = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(
    d.getHours(),
  )}:${p(d.getMinutes())}`;
};

// ── Fil de commentaires (partagé avec l'écran prestataire) ──────────────────
export const FilCommentaires = ({ ticket, onEnvoyer, envoiEnCours }) => {
  const [texte, setTexte] = useState("");
  const envoyer = async () => {
    const t = texte.trim();
    if (!t) return;
    await onEnvoyer(t);
    setTexte("");
  };
  return (
    <div className="tki-commentaires">
      <h4>Échanges</h4>
      {(ticket.commentaires || []).length === 0 && (
        <p className="tki-vide">Aucun échange sur ce ticket.</p>
      )}
      {(ticket.commentaires || []).map((c) => (
        <div
          key={c._id}
          className={`tki-bulle ${c.parPrestataire ? "tki-bulle-presta" : ""}`}
        >
          <div className="tki-bulle-tete">
            <strong>{c.auteurNom || "?"}</strong>
            {c.parPrestataire && <span className="tki-tag-presta">Infodis</span>}
            <span className="tki-bulle-date">{fmtDateHeure(c.createdAt)}</span>
          </div>
          <div className="tki-bulle-texte">{c.texte}</div>
        </div>
      ))}
      {onEnvoyer && (
        <div className="tki-commentaire-saisie">
          <textarea
            rows={2}
            value={texte}
            onChange={(e) => setTexte(e.target.value)}
            placeholder="Écrire un message…"
          />
          <button
            className="tki-btn"
            onClick={envoyer}
            disabled={envoiEnCours || !texte.trim()}
          >
            Envoyer
          </button>
        </div>
      )}
    </div>
  );
};

// ── Pièces jointes ───────────────────────────────────────────────────────────
export const PiecesJointes = ({ ticket, urlBase }) =>
  (ticket.piecesJointes || []).length ? (
    <div className="tki-pjs">
      {ticket.piecesJointes.map((pj) => (
        <a
          key={pj._id}
          href={`${urlBase}/${ticket._id}/documents/${pj._id}`}
          target="_blank"
          rel="noreferrer"
          className="tki-pj"
          title={pj.fileName}
        >
          {pj.mimeType?.startsWith("image/") ? "🖼️" : "📕"} {pj.fileName}
        </a>
      ))}
    </div>
  ) : null;

// ── Formulaire de création ───────────────────────────────────────────────────
const FormulaireCreation = ({ referentiel, onCree }) => {
  const signaler = useFeedback();
  const [creer, { isLoading }] = useCreateTicketInfodisMutation();
  const [form, setForm] = useState({
    entrepriseId: "",
    titre: "",
    description: "",
    priorite: "normale",
    categorie: "",
    demandeur: "",
  });
  const [fichiers, setFichiers] = useState([]);

  const maj = (champ) => (e) => setForm({ ...form, [champ]: e.target.value });

  const soumettre = async (e) => {
    e.preventDefault();
    if (!form.entrepriseId) return signaler({ tone: "err", texte: "Choisir la société concernée" });
    if (!form.titre.trim()) return signaler({ tone: "err", texte: "Titre requis" });
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    fichiers.forEach((f) => fd.append("fichiers", f));
    try {
      const ticket = await creer(fd).unwrap();
      signaler({
        tone: ticket.emailCreation?.erreur ? "err" : "ok",
        texte: ticket.emailCreation?.erreur
          ? `Ticket ${ticket.numero} créé — ⚠️ email non envoyé : ${ticket.emailCreation.erreur}`
          : `Ticket ${ticket.numero} créé et envoyé${
              ticket.emailCreation?.testMode ? " (MODE TEST)" : ""
            }`,
      });
      setForm({
        entrepriseId: "",
        titre: "",
        description: "",
        priorite: "normale",
        categorie: "",
        demandeur: "",
      });
      setFichiers([]);
      onCree?.(ticket);
    } catch (err) {
      signaler({ tone: "err", texte: err?.data?.message || "Création impossible" });
    }
  };

  return (
    <form className="tki-form" onSubmit={soumettre}>
      {referentiel?.testMode && (
        <p className="tki-bandeau-test">
          MODE TEST actif : l'email ne partira pas chez Infodis (redirigé vers
          les adresses de test — à désactiver dans Paramètres).
        </p>
      )}
      <div className="tki-form-grille">
        <label>
          Société concernée *
          <select value={form.entrepriseId} onChange={maj("entrepriseId")}>
            <option value="">— choisir —</option>
            {(referentiel?.entreprises || []).map((e) => (
              <option key={e._id} value={e._id}>
                {e.trigramme} — {e.nomComplet}
              </option>
            ))}
          </select>
        </label>
        <label>
          Priorité
          <select value={form.priorite} onChange={maj("priorite")}>
            {Object.entries(LIBELLE_PRIORITE).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          Catégorie
          <select value={form.categorie} onChange={maj("categorie")}>
            <option value="">—</option>
            {(referentiel?.categories || []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label>
          Demandeur (qui a signalé le problème)
          <input
            type="text"
            value={form.demandeur}
            onChange={maj("demandeur")}
            placeholder="Nom de la personne — pas forcément un compte"
          />
        </label>
      </div>
      <label>
        Titre *
        <input
          type="text"
          value={form.titre}
          onChange={maj("titre")}
          placeholder="Ex. : l'imprimante du comptoir n'imprime plus"
        />
      </label>
      <label>
        Description
        <textarea
          rows={4}
          value={form.description}
          onChange={maj("description")}
          placeholder="Détail du problème, poste concerné, depuis quand…"
        />
      </label>
      <label>
        Pièces jointes (photos / captures / PDF — 8 max)
        <input
          type="file"
          multiple
          accept="image/*,application/pdf"
          onChange={(e) => setFichiers([...e.target.files].slice(0, 8))}
        />
      </label>
      <button className="tki-btn tki-btn-principal" disabled={isLoading}>
        {isLoading ? "Envoi…" : "Créer le ticket et prévenir Infodis"}
      </button>
    </form>
  );
};

// ── Détail d'un ticket ───────────────────────────────────────────────────────
const DetailTicket = ({ id, userInfo, peutEcrire, peutSupprimer, onFerme }) => {
  const signaler = useFeedback();
  const { data: ticket, isLoading } = useGetTicketInfodisQuery(id);
  const [commenter, { isLoading: envoiCommentaire }] =
    useCommenterTicketInfodisMutation();
  const [planifier] = usePlanifierTicketInfodisMutation();
  const [cloturer, { isLoading: clotureEnCours }] =
    useCloturerTicketInfodisMutation();
  const [annuler] = useAnnulerTicketInfodisMutation();
  const [supprimer] = useDeleteTicketInfodisMutation();

  const [date, setDate] = useState("");
  const [heures, setHeures] = useState("");
  const [minutes, setMinutes] = useState("");
  const [confirmeAnnulation, setConfirmeAnnulation] = useState(false);
  const [confirmeSuppression, setConfirmeSuppression] = useState(false);

  if (isLoading || !ticket) return <div className="tki-detail">Chargement…</div>;

  const vivant = ["nouveau", "planifie"].includes(ticket.statut);
  const estAdmin = userInfo?.role === "admin";
  const estCreateur =
    String(ticket.createur?._id || ticket.createur) === String(userInfo?._id);
  const peutCloturer = peutEcrire && vivant && (estCreateur || estAdmin);

  const validerDate = async () => {
    if (!date) return signaler({ tone: "err", texte: "Choisir une date" });
    try {
      await planifier({ id, dateIntervention: date }).unwrap();
      signaler({ tone: "ok", texte: "Date d'intervention enregistrée" });
    } catch (err) {
      signaler({ tone: "err", texte: err?.data?.message || "Enregistrement impossible" });
    }
  };

  const validerCloture = async () => {
    const total = (Number(heures) || 0) * 60 + (Number(minutes) || 0);
    if (total <= 0) return signaler({ tone: "err", texte: "Saisir le temps d'intervention" });
    try {
      await cloturer({ id, tempsMinutes: total }).unwrap();
      signaler({ tone: "ok", texte: "Ticket clôturé et archivé" });
    } catch (err) {
      signaler({ tone: "err", texte: err?.data?.message || "Clôture impossible" });
    }
  };

  return (
    <div className="tki-detail">
      <div className="tki-detail-tete">
        <h3>
          <span className="tki-numero">{ticket.numero}</span> {ticket.titre}
        </h3>
        <button className="tki-btn tki-btn-discret" onClick={onFerme}>
          Fermer ✕
        </button>
      </div>

      <div className="tki-badges">
        <span className={`tki-badge tki-statut-${ticket.statut}`}>
          {LIBELLE_STATUT[ticket.statut]}
        </span>
        <span className={`tki-badge tki-priorite-${ticket.priorite}`}>
          {LIBELLE_PRIORITE[ticket.priorite]}
        </span>
        {ticket.categorie && <span className="tki-badge">{ticket.categorie}</span>}
        <span className="tki-badge">
          {ticket.entreprise?.trigramme} — {ticket.entreprise?.nomComplet}
        </span>
      </div>

      <dl className="tki-infos">
        <div>
          <dt>Créé par</dt>
          <dd>
            {ticket.createur?.name || "?"} le {fmtDateHeure(ticket.createdAt)}
          </dd>
        </div>
        <div>
          <dt>Demandeur</dt>
          <dd>{ticket.demandeur || "—"}</dd>
        </div>
        <div>
          <dt>Intervention prévue</dt>
          <dd>
            {ticket.dateIntervention
              ? `${fmtDateHeure(ticket.dateIntervention)}${
                  ticket.planifiePar?.name
                    ? ` (confirmée par ${ticket.planifiePar.name})`
                    : ""
                }`
              : "en attente de confirmation Infodis"}
          </dd>
        </div>
        {ticket.statut === "archive" && (
          <div>
            <dt>Temps d'intervention</dt>
            <dd>
              {fmtTemps(ticket.tempsMinutes)} — clôturé par{" "}
              {ticket.cloturePar?.name || "?"} le {fmtDateHeure(ticket.clotureLe)}
            </dd>
          </div>
        )}
        {ticket.emailCreation?.erreur && (
          <div>
            <dt>⚠️ Email Infodis</dt>
            <dd className="tki-erreur">{ticket.emailCreation.erreur}</dd>
          </div>
        )}
        {ticket.emailCreation?.envoyeLe && ticket.emailCreation?.testMode && (
          <div>
            <dt>Email</dt>
            <dd>envoyé en MODE TEST ({ticket.emailCreation.destinataires.join(", ")})</dd>
          </div>
        )}
      </dl>

      {ticket.description && (
        <p className="tki-description">{ticket.description}</p>
      )}

      <PiecesJointes ticket={ticket} urlBase={TICKETS_INFODIS_URL} />

      {peutEcrire && vivant && (
        <div className="tki-actions">
          <div className="tki-action">
            <label>
              Date d'intervention (si confirmée par téléphone)
              <input
                type="datetime-local"
                value={date || versDatetimeLocal(ticket.dateIntervention)}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <button className="tki-btn" onClick={validerDate}>
              Enregistrer la date
            </button>
          </div>

          {peutCloturer && (
            <div className="tki-action">
              <label>
                Temps d'intervention
                <span className="tki-temps-saisie">
                  <input
                    type="number"
                    min="0"
                    placeholder="h"
                    value={heures}
                    onChange={(e) => setHeures(e.target.value)}
                  />
                  h
                  <input
                    type="number"
                    min="0"
                    max="59"
                    placeholder="min"
                    value={minutes}
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                  min
                </span>
              </label>
              <button
                className="tki-btn tki-btn-principal"
                onClick={validerCloture}
                disabled={clotureEnCours}
              >
                Clôturer et archiver
              </button>
            </div>
          )}

          {peutCloturer &&
            (confirmeAnnulation ? (
              <div className="tki-action tki-confirmation">
                Annuler définitivement ce ticket ?
                <button
                  className="tki-btn tki-btn-danger"
                  onClick={async () => {
                    try {
                      await annuler(id).unwrap();
                      signaler({ tone: "ok", texte: "Ticket annulé" });
                      onFerme();
                    } catch (err) {
                      signaler({ tone: "err", texte: err?.data?.message || "Annulation impossible" });
                    }
                  }}
                >
                  Oui, annuler
                </button>
                <button
                  className="tki-btn tki-btn-discret"
                  onClick={() => setConfirmeAnnulation(false)}
                >
                  Non
                </button>
              </div>
            ) : (
              <button
                className="tki-btn tki-btn-discret"
                onClick={() => setConfirmeAnnulation(true)}
              >
                Annuler le ticket…
              </button>
            ))}
        </div>
      )}

      {peutSupprimer &&
        !vivant &&
        (confirmeSuppression ? (
          <div className="tki-action tki-confirmation">
            Supprimer ce ticket et ses pièces jointes ?
            <button
              className="tki-btn tki-btn-danger"
              onClick={async () => {
                try {
                  await supprimer(id).unwrap();
                  signaler({ tone: "ok", texte: "Ticket supprimé" });
                  onFerme();
                } catch (err) {
                  signaler({ tone: "err", texte: err?.data?.message || "Suppression impossible" });
                }
              }}
            >
              Oui, supprimer
            </button>
            <button
              className="tki-btn tki-btn-discret"
              onClick={() => setConfirmeSuppression(false)}
            >
              Non
            </button>
          </div>
        ) : (
          <button
            className="tki-btn tki-btn-discret"
            onClick={() => setConfirmeSuppression(true)}
          >
            Supprimer le ticket…
          </button>
        ))}

      <FilCommentaires
        ticket={ticket}
        envoiEnCours={envoiCommentaire}
        onEnvoyer={
          peutEcrire
            ? async (texte) => {
                try {
                  await commenter({ id, texte }).unwrap();
                } catch (err) {
                  signaler({ tone: "err", texte: err?.data?.message || "Envoi impossible" });
                }
              }
            : null
        }
      />
    </div>
  );
};

// ── Paramètres (admin) ───────────────────────────────────────────────────────
const Parametres = () => {
  const signaler = useFeedback();
  const { data: config } = useGetTicketsInfodisConfigQuery();
  const [sauver, { isLoading }] = useUpdateTicketsInfodisConfigMutation();
  const [form, setForm] = useState(null);

  const etat = form || {
    emailsInfodis: (config?.emailsInfodis || []).join("\n"),
    testEmails: (config?.testEmails || []).join("\n"),
    testMode: config?.testMode !== false,
    categories: (config?.categories || []).join("\n"),
  };

  const maj = (champ, valeur) => setForm({ ...etat, [champ]: valeur });
  const enLignes = (t) => t.split("\n").map((l) => l.trim()).filter(Boolean);

  const enregistrer = async () => {
    try {
      await sauver({
        emailsInfodis: enLignes(etat.emailsInfodis),
        testEmails: enLignes(etat.testEmails),
        testMode: etat.testMode,
        categories: enLignes(etat.categories),
      }).unwrap();
      signaler({ tone: "ok", texte: "Paramètres enregistrés" });
      setForm(null);
    } catch (err) {
      signaler({ tone: "err", texte: err?.data?.message || "Enregistrement impossible" });
    }
  };

  if (!config) return <p>Chargement…</p>;

  return (
    <div className="tki-parametres">
      <label className="tki-switch">
        <input
          type="checkbox"
          checked={etat.testMode}
          onChange={(e) => maj("testMode", e.target.checked)}
        />
        <strong>Mode test</strong> — les emails sont redirigés vers les adresses
        de test au lieu d'Infodis
      </label>
      <div className="tki-form-grille">
        <label>
          Adresses Infodis (une par ligne)
          <textarea
            rows={3}
            value={etat.emailsInfodis}
            onChange={(e) => maj("emailsInfodis", e.target.value)}
            placeholder="support@infodis.nc"
          />
        </label>
        <label>
          Adresses de test (une par ligne — repli : support@quincaillerie.nc)
          <textarea
            rows={3}
            value={etat.testEmails}
            onChange={(e) => maj("testEmails", e.target.value)}
          />
        </label>
      </div>
      <label>
        Catégories de panne (une par ligne)
        <textarea
          rows={6}
          value={etat.categories}
          onChange={(e) => maj("categories", e.target.value)}
        />
      </label>
      <button
        className="tki-btn tki-btn-principal"
        onClick={enregistrer}
        disabled={isLoading || !form}
      >
        Enregistrer les paramètres
      </button>
    </div>
  );
};

// ── Écran ────────────────────────────────────────────────────────────────────
const AdminTicketsInfodisScreen = () => {
  const { userInfo } = useSelector((state) => state.auth);
  const peutEcrire = hasModuleAccess(userInfo, MODULE, "write");
  const peutSupprimer = hasModuleAccess(userInfo, MODULE, "delete");
  const estAdmin = userInfo?.role === "admin";

  const [onglet, setOnglet] = useState("encours"); // encours | archives | nouveau | parametres
  const [ticketOuvert, setTicketOuvert] = useState(null);
  const [feedback, setFeedback] = useState(null); // { tone: "ok"|"err", texte }

  const { data: referentiel } = useGetTicketsInfodisReferentielQuery();
  const { data: tickets = [], isLoading } = useGetTicketsInfodisQuery(
    onglet === "archives" ? { archives: "1" } : {},
  );

  const visibles = useMemo(
    () =>
      onglet === "archives"
        ? tickets.filter((t) => ["archive", "annule"].includes(t.statut))
        : tickets,
    [tickets, onglet],
  );

  return (
    <FeedbackContext.Provider value={setFeedback}>
    <div className="tki-screen">
      <h1>Tickets Infodis</h1>
      <BandeauFeedback feedback={feedback} onFerme={() => setFeedback(null)} />
      <p className="tki-sous-titre">
        Demandes d'intervention au prestataire réseau — un email part chez
        Infodis à la création, la date est confirmée dans l'outil, et la saisie
        du temps d'intervention archive le ticket.
      </p>

      <div className="tki-onglets">
        <button
          className={onglet === "encours" ? "actif" : ""}
          onClick={() => setOnglet("encours")}
        >
          En cours
        </button>
        <button
          className={onglet === "archives" ? "actif" : ""}
          onClick={() => setOnglet("archives")}
        >
          Archivés
        </button>
        {peutEcrire && (
          <button
            className={onglet === "nouveau" ? "actif" : ""}
            onClick={() => setOnglet("nouveau")}
          >
            + Nouveau ticket
          </button>
        )}
        {estAdmin && (
          <button
            className={onglet === "parametres" ? "actif" : ""}
            onClick={() => setOnglet("parametres")}
          >
            Paramètres
          </button>
        )}
      </div>

      {onglet === "nouveau" && (
        <FormulaireCreation
          referentiel={referentiel}
          onCree={(t) => {
            setOnglet("encours");
            setTicketOuvert(t._id);
          }}
        />
      )}

      {onglet === "parametres" && <Parametres />}

      {(onglet === "encours" || onglet === "archives") && (
        <div className="tki-liste-et-detail">
          <table className="tki-table">
            <thead>
              <tr>
                <th>N°</th>
                <th>Titre</th>
                <th>Société</th>
                <th>Priorité</th>
                <th>Statut</th>
                <th>Intervention</th>
                <th>Créé</th>
              </tr>
            </thead>
            <tbody>
              {isLoading && (
                <tr>
                  <td colSpan={7}>Chargement…</td>
                </tr>
              )}
              {!isLoading && visibles.length === 0 && (
                <tr>
                  <td colSpan={7} className="tki-vide">
                    Aucun ticket.
                  </td>
                </tr>
              )}
              {visibles.map((t) => (
                <tr
                  key={t._id}
                  className={ticketOuvert === t._id ? "tki-ligne-active" : ""}
                  onClick={() => setTicketOuvert(t._id)}
                >
                  <td className="tki-numero">{t.numero}</td>
                  <td>{t.titre}</td>
                  <td>{t.entreprise?.trigramme}</td>
                  <td>
                    <span className={`tki-badge tki-priorite-${t.priorite}`}>
                      {LIBELLE_PRIORITE[t.priorite]}
                    </span>
                  </td>
                  <td>
                    <span className={`tki-badge tki-statut-${t.statut}`}>
                      {LIBELLE_STATUT[t.statut]}
                    </span>
                  </td>
                  <td>{fmtDateHeure(t.dateIntervention)}</td>
                  <td>{fmtDateHeure(t.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>

          {ticketOuvert && (
            <DetailTicket
              id={ticketOuvert}
              userInfo={userInfo}
              peutEcrire={peutEcrire}
              peutSupprimer={peutSupprimer}
              onFerme={() => setTicketOuvert(null)}
            />
          )}
        </div>
      )}
    </div>
    </FeedbackContext.Provider>
  );
};

export default AdminTicketsInfodisScreen;
