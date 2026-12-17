// src/screens/PrestataireTicketsScreen.jsx
//
// TICKETS INFODIS — VUE PRESTATAIRE. Écran réservé au compte Infodis (module
// ticket_infodis_presta, accordé à ce seul compte) : il liste les tickets EN
// COURS de toutes les sociétés du groupe, permet de CONFIRMER LA DATE
// D'INTERVENTION et d'échanger par commentaires. Ni création, ni clôture, ni
// accès aux archives — la saisie du temps reste côté interne.

import React, { useState } from "react";
import {
  useGetTicketsPrestaQuery,
  usePlanifierTicketPrestaMutation,
  useCommenterTicketPrestaMutation,
} from "../slices/ticketsInfodisApiSlice";
import {
  FilCommentaires,
  PiecesJointes,
  LIBELLE_STATUT,
  LIBELLE_PRIORITE,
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
    <div className="tki-detail" style={{ marginBottom: "0.8rem" }}>
      <div className="tki-detail-tete">
        <h3>
          <span className="tki-numero">{ticket.numero}</span> {ticket.titre}
        </h3>
        <button
          className="tki-btn tki-btn-discret"
          onClick={() => setOuvert(!ouvert)}
        >
          {ouvert ? "Replier ▲" : "Détail ▼"}
        </button>
      </div>

      <div className="tki-badges">
        <span className={`tki-badge tki-statut-${ticket.statut}`}>
          {LIBELLE_STATUT[ticket.statut]}
        </span>
        <span className={`tki-badge tki-priorite-${ticket.priorite}`}>
          {LIBELLE_PRIORITE[ticket.priorite]}
        </span>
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
            {ticket.createur?.name || "?"}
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

      {isLoading && <p>Chargement…</p>}
      {!isLoading && tickets.length === 0 && (
        <p className="tki-vide">Aucun ticket en attente. 🎉</p>
      )}
      {tickets.map((t) => (
        <CarteTicket key={t._id} ticket={t} />
      ))}
    </div>
    </FeedbackContext.Provider>
  );
};

export default PrestataireTicketsScreen;
