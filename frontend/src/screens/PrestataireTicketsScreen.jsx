// src/screens/PrestataireTicketsScreen.jsx
//
// TICKETS INFODIS — VUE PRESTATAIRE. Écran réservé au compte Infodis (module
// ticket_infodis_presta, accordé à ce seul compte) : il liste les tickets EN
// COURS de toutes les sociétés du groupe, permet de CONFIRMER LA DATE
// D'INTERVENTION et d'échanger par commentaires. Ni création, ni clôture, ni
// accès aux archives — la saisie du temps reste côté interne.

import React, { useMemo, useState } from "react";
import { HiChevronDown, HiChevronUp, HiPaperClip } from "react-icons/hi";
import {
  useGetTicketsPrestaQuery,
  usePlanifierTicketPrestaMutation,
  useCommenterTicketPrestaMutation,
  useAddDocumentsTicketPrestaMutation,
} from "../slices/ticketsInfodisApiSlice";
import {
  FilCommentaires,
  PiecesJointes,
  PastillePriorite,
  PillStatut,
  estEnRetard,
  nomUser,
  fmtDateHeure,
  FeedbackContext,
  BandeauFeedback,
  useFeedback,
} from "./admin/AdminTicketsInfodisScreen";
import { TICKETS_INFODIS_URL } from "../constants";
import "./admin/AdminTicketsInfodisScreen.css";

const URL_PRESTA = `${TICKETS_INFODIS_URL}/presta`;

const CarteTicket = ({ ticket }) => {
  const signaler = useFeedback();
  const [planifier, { isLoading: planifEnCours }] =
    usePlanifierTicketPrestaMutation();
  const [commenter, { isLoading: envoiCommentaire }] =
    useCommenterTicketPrestaMutation();
  const [ajouterDocs, { isLoading: ajoutPjEnCours }] =
    useAddDocumentsTicketPrestaMutation();
  const [date, setDate] = useState("");
  const [ouvert, setOuvert] = useState(false);

  const confirmerDate = async () => {
    if (!date) return signaler({ tone: "err", texte: "Choisir une date d'intervention" });
    try {
      await planifier({ id: ticket._id, dateIntervention: date }).unwrap();
      signaler({ tone: "ok", texte: "Date confirmée — le demandeur est prévenu" });
    } catch (err) {
      signaler({ tone: "err", texte: err?.data?.message || "Enregistrement impossible" });
    }
  };

  return (
    <div
      className={`tki-detail tki-carte ${
        ticket.priorite === "urgente" ? "tki-carte-urgente" : ""
      }`}
    >
      <div className="tki-detail-tete">
        <h3>
          <span className="tki-numero">{ticket.numero}</span> {ticket.titre}
        </h3>
        <button
          className="tki-btn tki-btn-discret"
          onClick={() => setOuvert(!ouvert)}
        >
          {ouvert ? (
            <>
              Replier <HiChevronUp aria-hidden="true" />
            </>
          ) : (
            <>
              Détail <HiChevronDown aria-hidden="true" />
            </>
          )}
        </button>
      </div>

      <div className="tki-detail-numero" style={{ margin: "0.3rem 0 0.6rem" }}>
        <PillStatut ticket={ticket} />
        <PastillePriorite priorite={ticket.priorite} />
        {ticket.categorie && (
          <span className="tki-badge">{ticket.categorie}</span>
        )}
        <span className="tki-badge">
          {ticket.entreprise?.trigramme} — {ticket.entreprise?.nomComplet}
        </span>
        <span className="tki-badge">créé le {fmtDateHeure(ticket.createdAt)}</span>
      </div>

      <dl className="tki-infos">
        <div>
          <dt>Contact</dt>
          <dd>
            {nomUser(ticket.createur)}
            {ticket.demandeur ? ` — demandeur : ${ticket.demandeur}` : ""}
          </dd>
        </div>
        <div>
          <dt>Intervention prévue</dt>
          <dd>
            {ticket.dateIntervention
              ? fmtDateHeure(ticket.dateIntervention)
              : "à confirmer"}
          </dd>
        </div>
      </dl>

      <div className="tki-action">
        <label>
          {ticket.dateIntervention
            ? "Modifier la date d'intervention"
            : "Confirmer la date d'intervention"}
          <input
            type="datetime-local"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
        </label>
        <button
          className="tki-btn tki-btn-principal"
          onClick={confirmerDate}
          disabled={planifEnCours}
        >
          Confirmer
        </button>
      </div>

      {ouvert && (
        <>
          {ticket.description && (
            <p className="tki-description">{ticket.description}</p>
          )}
          <PiecesJointes ticket={ticket} urlBase={URL_PRESTA} />
          <label className="tki-ajout-pj">
            {ajoutPjEnCours ? (
              "Envoi…"
            ) : (
              <>
                <HiPaperClip aria-hidden="true" /> Joindre un document (rapport,
                photo…)
              </>
            )}
            <input
              type="file"
              multiple
              accept="image/*,application/pdf"
              onChange={async (e) => {
                const fichiers = [...e.target.files];
                e.target.value = "";
                if (!fichiers.length) return;
                const fd = new FormData();
                fichiers.forEach((f) => fd.append("fichiers", f));
                try {
                  await ajouterDocs({ id: ticket._id, formData: fd }).unwrap();
                  signaler({ tone: "ok", texte: "Document(s) ajouté(s)" });
                } catch (err) {
                  signaler({
                    tone: "err",
                    texte: err?.data?.message || "Ajout impossible",
                  });
                }
              }}
            />
          </label>
          <FilCommentaires
            ticket={ticket}
            envoiEnCours={envoiCommentaire}
            onEnvoyer={async (texte) => {
              try {
                await commenter({ id: ticket._id, texte }).unwrap();
              } catch (err) {
                signaler({ tone: "err", texte: err?.data?.message || "Envoi impossible" });
              }
            }}
          />
        </>
      )}
    </div>
  );
};

const PrestataireTicketsScreen = () => {
  const { data: tickets = [], isLoading } = useGetTicketsPrestaQuery(undefined, {
    pollingInterval: 120000, // nouveaux tickets visibles sans recharger
  });
  const [feedback, setFeedback] = useState(null); // { tone, texte }

  // Urgences d'abord, puis « à planifier » avant « planifié », puis récents.
  const ordonnes = useMemo(() => {
    const poids = { urgente: 0, normale: 1, basse: 2 };
    return [...tickets].sort(
      (a, b) =>
        poids[a.priorite] - poids[b.priorite] ||
        (a.statut === "nouveau" ? 0 : 1) - (b.statut === "nouveau" ? 0 : 1) ||
        new Date(b.createdAt) - new Date(a.createdAt),
    );
  }, [tickets]);
  const aPlanifier = tickets.filter((t) => t.statut === "nouveau").length;

  return (
    <FeedbackContext.Provider value={setFeedback}>
    <div className="tki-screen">
      <h1>Tickets d'intervention</h1>
      <BandeauFeedback feedback={feedback} onFerme={() => setFeedback(null)} />
      <p className="tki-sous-titre">
        Demandes en cours du groupe — confirmez la date d'intervention sur
        chaque ticket ; le demandeur est automatiquement prévenu. Un ticket
        disparaît de cette liste une fois l'intervention clôturée en interne.
      </p>

      {!isLoading && tickets.length > 0 && (
        <div className="tki-kpis">
          <div className={`tki-kpi ${aPlanifier ? "tki-kpi-alerte" : ""}`}>
            <span className="tki-kpi-valeur">{aPlanifier}</span>
            <span className="tki-kpi-libelle">date à confirmer</span>
          </div>
          <div className="tki-kpi">
            <span className="tki-kpi-valeur">{tickets.length - aPlanifier}</span>
            <span className="tki-kpi-libelle">planifiés</span>
          </div>
          <div className={`tki-kpi ${tickets.filter(estEnRetard).length ? "tki-kpi-alerte" : ""}`}>
            <span className="tki-kpi-valeur">{tickets.filter(estEnRetard).length}</span>
            <span className="tki-kpi-libelle">en retard</span>
          </div>
        </div>
      )}

      {isLoading && <p>Chargement…</p>}
      {!isLoading && tickets.length === 0 && (
        <p className="tki-vide">Aucun ticket en attente.</p>
      )}
      {ordonnes.map((t) => (
        <CarteTicket key={t._id} ticket={t} />
      ))}
    </div>
    </FeedbackContext.Provider>
  );
};

export default PrestataireTicketsScreen;
