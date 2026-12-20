// src/screens/admin/AdminTicketsInfodisScreen.jsx
//
// TICKETS INFODIS — demandes d'intervention au prestataire réseau du groupe.
//
// Un seul écran : indicateurs (à planifier / planifiés / retards / temps du
// mois), liste filtrable (recherche, société, priorité, archivés), création
// (panneau dédié), détail en place (frise du cycle de vie, commentaires, date
// d'intervention, clôture par saisie du temps — qui ARCHIVE le ticket), et
// paramètres (admin : adresses Infodis, mode test, catégories).
//
// Droits : module ticket_infodis — read = consulter, write = créer/commenter/
// planifier/clôturer (clôture et annulation réservées au CRÉATEUR du ticket
// ou à un admin, contrôle côté serveur), delete = supprimer un ticket clos.
// ⚠️ Pas de filtre société sur la lecture : le réseau est commun au groupe.

import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useDispatch, useSelector } from "react-redux";
import {
  HiX,
  HiPlus,
  HiPaperClip,
  HiChatAlt2,
  HiCalendar,
  HiRefresh,
  HiDownload,
  HiDocumentDownload,
  HiDocumentText,
  HiCog,
  HiChartBar,
  HiExclamation,
  HiBeaker,
  HiChevronUp,
  HiChevronDown,
} from "react-icons/hi";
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
  useValiderDemandeInfodisMutation,
  useRefuserDemandeInfodisMutation,
  useGetTicketsInfodisConfigQuery,
  useUpdateTicketsInfodisConfigMutation,
  useGetContratsInfodisQuery,
  useRenouvelerContratInfodisMutation,
  useUpdateContratInfodisMutation,
  useAddDocumentsTicketInfodisMutation,
} from "../../slices/ticketsInfodisApiSlice";
import { apiSlice } from "../../slices/apiSlice";
import { getSocket } from "../../socketClient";
import TicketsInfodisStats from "./TicketsInfodisStats";
import { hasModuleAccess } from "../../config/adminModules";
import { TICKETS_INFODIS_URL } from "../../constants";
import "./AdminTicketsInfodisScreen.css";

const MODULE = "ticket_infodis";

// Pas de toaster dans l'app : bandeau local (même idiome que l'écran Bilans
// d'inventaire). Le contexte évite de faire descendre setFeedback partout.
export const FeedbackContext = createContext(() => {});
export const useFeedback = () => useContext(FeedbackContext);
export const BandeauFeedback = ({ feedback, onFerme }) => {
  // Disparition automatique : 6 s suffisent à lire, un clic ferme avant.
  useEffect(() => {
    if (!feedback) return undefined;
    const t = setTimeout(onFerme, 6000);
    return () => clearTimeout(t);
  }, [feedback, onFerme]);
  if (!feedback) return null;
  return (
    <div
      className={`tki-feedback ${
        feedback.tone === "err" ? "tki-feedback-err" : "tki-feedback-ok"
      }`}
      onClick={onFerme}
      title="Cliquer pour fermer"
    >
      {feedback.texte}
    </div>
  );
};

export const LIBELLE_STATUT = {
  a_valider: "À valider",
  nouveau: "À planifier",
  planifie: "Planifié",
  archive: "Archivé",
  annule: "Annulé",
};
export const LIBELLE_PRIORITE = {
  basse: "Basse",
  normale: "Normale",
  urgente: "Urgente",
};

// ⚠️ UserModel porte `prenom` + `nom`, PAS `name` : tout affichage d'un
// utilisateur passe par ce helper (l'oubli laissait « Créé par » vide).
export const nomUser = (u) =>
  [u?.prenom, u?.nom].filter(Boolean).join(" ").trim() || "?";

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

// « il y a 2 h », « hier », sinon la date courte — pour la colonne Créé.
const fmtRelatif = (iso) => {
  if (!iso) return "—";
  const diff = Date.now() - new Date(iso).getTime();
  const min = Math.round(diff / 60000);
  if (min < 1) return "à l'instant";
  if (min < 60) return `il y a ${min} min`;
  const h = Math.round(min / 60);
  if (h < 24) return `il y a ${h} h`;
  const j = Math.round(h / 24);
  if (j === 1) return "hier";
  if (j < 7) return `il y a ${j} j`;
  return new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "short" });
};

// Un ticket planifié dont la date est passée sans clôture mérite l'attention.
export const estEnRetard = (t) =>
  t.statut === "planifie" &&
  t.dateIntervention &&
  new Date(t.dateIntervention).getTime() < Date.now();

// datetime-local attend "AAAA-MM-JJThh:mm" en HEURE LOCALE.
const versDatetimeLocal = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(
    d.getHours(),
  )}:${p(d.getMinutes())}`;
};

// ── Petites briques visuelles ────────────────────────────────────────────────

export const PastillePriorite = ({ priorite }) => (
  <span className={`tki-prio tki-prio-${priorite}`}>
    <span className="tki-prio-point" />
    {LIBELLE_PRIORITE[priorite] || priorite}
  </span>
);

export const PillStatut = ({ ticket }) =>
  estEnRetard(ticket) ? (
    <span className="tki-badge tki-statut-retard">
      <HiExclamation aria-hidden="true" /> En retard
    </span>
  ) : (
    <span className={`tki-badge tki-statut-${ticket.statut}`}>
      {LIBELLE_STATUT[ticket.statut]}
    </span>
  );

// Frise du cycle de vie : Créé → Envoyé → Planifié → Clôturé (ou Annulé).
const CycleVie = ({ ticket }) => {
  if (ticket.statut === "annule") {
    return (
      <div className="tki-frise tki-frise-annule">
        Ticket annulé par {nomUser(ticket.annulePar)} le{" "}
        {fmtDateHeure(ticket.annuleLe)}
      </div>
    );
  }
  const etapes = [
    {
      titre: "Créé",
      fait: true,
      detail: `${nomUser(ticket.createur)} · ${fmtDateHeure(ticket.createdAt)}`,
    },
    {
      titre: ticket.emailCreation?.testMode ? "Envoyé (test)" : "Envoyé",
      fait: !!ticket.emailCreation?.envoyeLe,
      erreur: !!ticket.emailCreation?.erreur,
      detail: ticket.emailCreation?.erreur
        ? ticket.emailCreation.erreur
        : ticket.emailCreation?.envoyeLe
          ? fmtDateHeure(ticket.emailCreation.envoyeLe)
          : "email non parti",
    },
    {
      titre: "Planifié",
      fait: !!ticket.dateIntervention,
      detail: ticket.dateIntervention
        ? `${fmtDateHeure(ticket.dateIntervention)}${
            ticket.planifiePar ? ` · par ${nomUser(ticket.planifiePar)}` : ""
          }`
        : "en attente d'Infodis",
    },
    {
      titre: "Clôturé",
      fait: ticket.statut === "archive",
      detail:
        ticket.statut === "archive"
          ? `${fmtTemps(ticket.tempsMinutes)}${
              ticket.intervenant ? ` · ${ticket.intervenant} (Infodis)` : ""
            } · par ${nomUser(ticket.cloturePar)}`
          : "temps à saisir après intervention",
    },
  ];
  return (
    <div className="tki-frise">
      {etapes.map((e, i) => (
        <div
          key={e.titre}
          className={`tki-etape ${e.fait ? "faite" : ""} ${e.erreur ? "erreur" : ""}`}
        >
          <span className="tki-etape-rond">{e.erreur ? "!" : e.fait ? "✓" : i + 1}</span>
          <span className="tki-etape-titre">{e.titre}</span>
          <span className="tki-etape-detail">{e.detail}</span>
        </div>
      ))}
    </div>
  );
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
      <h4>
        Échanges avec Infodis
        {(ticket.commentaires || []).length > 0 && (
          <span className="tki-compteur">{ticket.commentaires.length}</span>
        )}
      </h4>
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
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) envoyer();
            }}
            placeholder="Écrire un message… (Ctrl+Entrée pour envoyer)"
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

// ── Pièces jointes : vignettes pour les images, lien pour les PDF ───────────
export const PiecesJointes = ({ ticket, urlBase }) => {
  const pjs = ticket.piecesJointes || [];
  if (!pjs.length) return null;
  return (
    <div className="tki-pjs">
      {pjs.map((pj) => {
        const url = `${urlBase}/${ticket._id}/documents/${pj._id}`;
        const estImage = pj.mimeType?.startsWith("image/");
        return (
          <a
            key={pj._id}
            href={url}
            target="_blank"
            rel="noreferrer"
            className={estImage ? "tki-pj-vignette" : "tki-pj"}
            title={pj.fileName}
          >
            {estImage ? (
              <img src={url} alt={pj.fileName} loading="lazy" />
            ) : (
              <>
                <HiDocumentText aria-hidden="true" /> {pj.fileName}
              </>
            )}
          </a>
        );
      })}
    </div>
  );
};

// ── Contrat d'heures Infodis ─────────────────────────────────────────────────
// Les interventions sont vendues par tranches de 50 h renouvelables : la jauge
// montre la consommation de la tranche courante (tickets clôturés + ajustement
// manuel), l'historique dit en combien de temps chaque tranche a été mangée.
// Visible uniquement des utilisateurs qui peuvent DEMANDER un ticket (write).
const fmtDateCourt = (iso) =>
  iso ? new Date(iso).toLocaleDateString("fr-FR", { dateStyle: "short" }) : "—";

const fmtDureeEntre = (debut, fin) => {
  const jours = Math.max(
    1,
    Math.round((new Date(fin) - new Date(debut)) / 86400000),
  );
  if (jours < 60) return `${jours} j`;
  return `${(jours / 30.44).toFixed(1).replace(".", ",")} mois`;
};

// Anneau de consommation du contrat — SVG pur : le pourcentage au centre, la
// couleur dit le niveau (vert / ambre >= 80 % / rouge >= 100 %). Plus compact
// et plus lisible qu'une barre (demande client du 18/12).
const AnneauConso = ({ pct, niveau, taille = 104, trait = 11 }) => {
  const r = (taille - trait) / 2;
  const c = 2 * Math.PI * r;
  const part = Math.min(100, Math.max(0, pct)) / 100;
  return (
    <svg
      className={`tki-anneau tki-anneau-${niveau}`}
      width={taille}
      height={taille}
      viewBox={`0 0 ${taille} ${taille}`}
      role="img"
      aria-label={`${pct} % du contrat d'heures consommés`}
    >
      <circle
        className="tki-anneau-fond"
        cx={taille / 2}
        cy={taille / 2}
        r={r}
        fill="none"
        strokeWidth={trait}
      />
      <circle
        className="tki-anneau-valeur"
        cx={taille / 2}
        cy={taille / 2}
        r={r}
        fill="none"
        strokeWidth={trait}
        strokeLinecap="round"
        strokeDasharray={`${c * part} ${c}`}
        transform={`rotate(-90 ${taille / 2} ${taille / 2})`}
      />
      <text className="tki-anneau-pct" x="50%" y="47%">
        {pct} %
      </text>
      <text className="tki-anneau-sous" x="50%" y="64%">
        consommés
      </text>
    </svg>
  );
};

const JaugeContrat = ({ estAdmin }) => {
  const signaler = useFeedback();
  const { data, isLoading } = useGetContratsInfodisQuery();
  const [renouveler, { isLoading: renouvEnCours }] =
    useRenouvelerContratInfodisMutation();
  const [histOuvert, setHistOuvert] = useState(false);
  const [confirmeRenouv, setConfirmeRenouv] = useState(false);

  if (isLoading || !data) return null;

  const actif = (data.contrats || []).find((c) => c.actif) || null;
  const clos = (data.contrats || []).filter((c) => !c.actif);
  const horsContrat = data.horsContrat || { minutes: 0, nbTickets: 0 };

  const lancerRenouvellement = async () => {
    try {
      await renouveler({}).unwrap();
      setConfirmeRenouv(false);
      signaler({ tone: "ok", texte: "Nouvelle tranche d'heures ouverte" });
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Renouvellement impossible",
      });
    }
  };

  // Aucun contrat ouvert : inviter l'admin à ouvrir la première tranche.
  if (!actif) {
    return (
      <div className="tki-contrat">
        <div className="tki-contrat-tete">
          <h3>Contrat d'heures Infodis</h3>
        </div>
        <p className="tki-vide">
          Aucune tranche d'heures ouverte.
          {horsContrat.minutes > 0 &&
            ` ${fmtTemps(horsContrat.minutes)} d'interventions clôturées ne sont rattachées à aucun contrat — elles seront reprises dans la première tranche.`}
        </p>
        {estAdmin &&
          (confirmeRenouv ? (
            <span className="tki-confirmation">
              Ouvrir une tranche de 50 h ?
              <button
                className="tki-btn tki-btn-principal"
                onClick={lancerRenouvellement}
                disabled={renouvEnCours}
              >
                Oui, ouvrir
              </button>
              <button
                className="tki-btn tki-btn-discret"
                onClick={() => setConfirmeRenouv(false)}
              >
                Non
              </button>
            </span>
          ) : (
            <button
              className="tki-btn tki-btn-principal"
              onClick={() => setConfirmeRenouv(true)}
            >
              Ouvrir la première tranche (50 h)
            </button>
          ))}
      </div>
    );
  }

  const totalMinutes = (actif.heuresTotal || 50) * 60;
  const conso = actif.consommeMinutes || 0;
  const pct = totalMinutes ? Math.round((conso / totalMinutes) * 100) : 0;
  const reste = totalMinutes - conso;
  const niveau = pct >= 100 ? "deborde" : pct >= 80 ? "alerte" : "ok";

  // Projection : consommation moyenne / jour depuis l'ouverture -> date
  // estimée d'épuisement. Purement indicative, affichée dès qu'un rythme
  // existe (au moins une clôture).
  const joursOuverts = Math.max(
    1,
    (Date.now() - new Date(actif.debutLe)) / 86400000,
  );
  const rythme = conso / joursOuverts;
  const epuisementEstime =
    rythme > 0 && reste > 0
      ? new Date(Date.now() + (reste / rythme) * 86400000)
      : null;

  return (
    <div className="tki-contrat">
      <div className="tki-contrat-tete">
        <h3>
          Contrat d'heures Infodis
          <span className="tki-contrat-ouvert">
            tranche de {actif.heuresTotal} h ouverte le{" "}
            {fmtDateCourt(actif.debutLe)} ({fmtDureeEntre(actif.debutLe, new Date())})
          </span>
        </h3>
        {estAdmin &&
          (confirmeRenouv ? (
            <span className="tki-confirmation">
              Clore cette tranche et en ouvrir une neuve de 50 h ?
              <button
                className="tki-btn tki-btn-principal"
                onClick={lancerRenouvellement}
                disabled={renouvEnCours}
              >
                Oui, renouveler
              </button>
              <button
                className="tki-btn tki-btn-discret"
                onClick={() => setConfirmeRenouv(false)}
              >
                Non
              </button>
            </span>
          ) : (
            <button
              className="tki-btn"
              onClick={() => setConfirmeRenouv(true)}
              title="Clore la tranche courante et en ouvrir une neuve"
            >
              Renouveler…
            </button>
          ))}
      </div>

      <div className="tki-contrat-corps">
        <AnneauConso pct={pct} niveau={niveau} />
        <div className="tki-contrat-infos">
          <div className="tki-contrat-chiffre">
            <strong>{fmtTemps(conso)}</strong>
            <span className="tki-contrat-sur"> / {actif.heuresTotal} h</span>
          </div>
          <div className="tki-contrat-ligne">
            {actif.nbTickets} intervention(s)
            {actif.ajustementMinutes
              ? ` · ajustement ${actif.ajustementMinutes > 0 ? "+" : "−"}${fmtTemps(Math.abs(actif.ajustementMinutes))}`
              : ""}
          </div>
          <div
            className={`tki-contrat-ligne ${reste < 0 ? "tki-jauge-depassement" : ""}`}
          >
            {reste >= 0
              ? `Reste ${fmtTemps(reste)}`
              : `Dépassement de ${fmtTemps(-reste)} — tranche à renouveler`}
          </div>
          {reste >= 0 && epuisementEstime && (
            <div className="tki-contrat-ligne tki-contrat-projection">
              Épuisée vers le {fmtDateCourt(epuisementEstime)} au rythme actuel
            </div>
          )}
        </div>
      </div>
      {horsContrat.minutes > 0 && (
        <p className="tki-contrat-hors">
          <HiExclamation aria-hidden="true" /> {fmtTemps(horsContrat.minutes)} ({horsContrat.nbTickets} ticket(s))
          clôturés hors contrat — non comptés dans la jauge.
        </p>
      )}
      <button
        className="tki-lien-contrat"
        title="Relevé Excel des interventions de la tranche en cours — à comparer à la facture Infodis"
        onClick={() =>
          window.open(`/api/tickets-infodis/export?contratId=${actif._id}`)
        }
      >
        <HiDownload aria-hidden="true" /> Relevé Excel de la tranche
      </button>

      {clos.length > 0 && (
        <>
          <button
            className="tki-lien-contrat"
            onClick={() => setHistOuvert(!histOuvert)}
          >
            {histOuvert ? <HiChevronUp aria-hidden="true" /> : <HiChevronDown aria-hidden="true" />}{" "}
            {histOuvert ? "Masquer" : "Historique"} des tranches épuisées (
            {clos.length})
          </button>
          {histOuvert && (
            <table className="tki-contrat-historique">
              <thead>
                <tr>
                  <th>Tranche</th>
                  <th>Période</th>
                  <th>Consommé</th>
                  <th>Interventions</th>
                  <th>Épuisée en</th>
                </tr>
              </thead>
              <tbody>
                {[...clos].reverse().map((c) => (
                  <tr key={c._id}>
                    <td>
                      {c.heuresTotal} h{c.note ? ` — ${c.note}` : ""}
                    </td>
                    <td>
                      {fmtDateCourt(c.debutLe)} → {fmtDateCourt(c.clotureLe)}
                    </td>
                    <td>{fmtTemps(c.consommeMinutes)}</td>
                    <td>{c.nbTickets}</td>
                    <td>{fmtDureeEntre(c.debutLe, c.clotureLe)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </div>
  );
};

// ── Formulaire de création ───────────────────────────────────────────────────
const FormulaireCreation = ({ referentiel, tickets, onCree, onAnnule }) => {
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
  const [survole, setSurvole] = useState(false);

  const maj = (champ) => (e) => setForm({ ...form, [champ]: e.target.value });

  const ajouterFichiers = (liste) =>
    setFichiers((courants) =>
      [...courants, ...liste]
        .filter(
          (f) => /^image\//.test(f.type) || f.type === "application/pdf",
        )
        .slice(0, 8),
    );

  // Doublons probables : tickets VIVANTS de la même société (et de la même
  // catégorie quand elle est choisie). Deux signalements de la même panne
  // d'imprimante sont le scénario le plus courant — chaque doublon clôturé
  // consomme le contrat d'heures pour rien.
  const doublons = (tickets || []).filter(
    (t) =>
      ["nouveau", "planifie"].includes(t.statut) &&
      form.entrepriseId &&
      t.entreprise?._id === form.entrepriseId &&
      (!form.categorie || (t.categorie || "") === form.categorie),
  );

  const soumettre = async (e) => {
    e.preventDefault();
    if (!form.entrepriseId)
      return signaler({ tone: "err", texte: "Choisir la société concernée" });
    if (!form.titre.trim())
      return signaler({ tone: "err", texte: "Titre requis" });
    const fd = new FormData();
    Object.entries(form).forEach(([k, v]) => fd.append(k, v));
    fichiers.forEach((f) => fd.append("fichiers", f));
    try {
      const ticket = await creer(fd).unwrap();
      signaler({
        tone: ticket.emailCreation?.erreur ? "err" : "ok",
        texte: ticket.emailCreation?.erreur
          ? `Ticket ${ticket.numero} créé — email NON envoyé : ${ticket.emailCreation.erreur}`
          : `Ticket ${ticket.numero} créé et envoyé${
              ticket.emailCreation?.testMode ? " (MODE TEST)" : ""
            }`,
      });
      onCree?.(ticket);
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Création impossible",
      });
    }
  };

  return (
    <form className="tki-form" onSubmit={soumettre}>
      <div className="tki-form-tete">
        <h3>Nouveau ticket</h3>
        <button
          type="button"
          className="tki-btn tki-btn-discret"
          onClick={onAnnule}
          aria-label="Fermer la fenêtre de création"
        >
          <HiX aria-hidden="true" />
        </button>
      </div>

      {referentiel?.testMode && (
        <p className="tki-bandeau-test">
          <HiBeaker aria-hidden="true" /> MODE TEST actif — l'email ne partira pas chez Infodis (redirigé
          vers les adresses de test, à désactiver dans Paramètres).
        </p>
      )}

      <label>
        Titre *
        <input
          type="text"
          autoFocus
          value={form.titre}
          onChange={maj("titre")}
          placeholder="Ex. : l'imprimante du comptoir n'imprime plus"
        />
      </label>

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
          Demandeur
          <input
            type="text"
            value={form.demandeur}
            onChange={maj("demandeur")}
            placeholder="Qui a signalé le problème ?"
          />
        </label>
      </div>

      {doublons.length > 0 && (
        <div className="tki-doublons">
          <strong>
            <HiExclamation aria-hidden="true" /> {doublons.length} ticket(s) déjà en cours pour cette société
            {form.categorie ? " et cette catégorie" : ""} :
          </strong>
          <ul>
            {doublons.slice(0, 4).map((t) => (
              <li key={t._id}>
                <span className="tki-numero">{t.numero}</span> {t.titre} —{" "}
                {LIBELLE_STATUT[t.statut]}
                {t.dateIntervention
                  ? ` (intervention le ${fmtDateHeure(t.dateIntervention)})`
                  : ""}
              </li>
            ))}
            {doublons.length > 4 && <li>… et {doublons.length - 4} autre(s)</li>}
          </ul>
          Si c'est la même panne, mieux vaut commenter le ticket existant que
          d'en créer un second.
        </div>
      )}

      <div className="tki-champ">
        <span className="tki-champ-titre">Priorité</span>
        <div className="tki-segmente">
          {Object.entries(LIBELLE_PRIORITE).map(([k, v]) => (
            <button
              key={k}
              type="button"
              className={`tki-segment tki-segment-${k} ${
                form.priorite === k ? "actif" : ""
              }`}
              onClick={() => setForm({ ...form, priorite: k })}
            >
              {v}
            </button>
          ))}
        </div>
      </div>

      <label>
        Description
        <textarea
          rows={4}
          value={form.description}
          onChange={maj("description")}
          placeholder="Détail du problème, poste concerné, depuis quand…"
        />
      </label>

      <div
        className={`tki-zone-depot ${survole ? "survole" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setSurvole(true);
        }}
        onDragLeave={() => setSurvole(false)}
        onDrop={(e) => {
          e.preventDefault();
          setSurvole(false);
          ajouterFichiers([...e.dataTransfer.files]);
        }}
      >
        <label className="tki-zone-depot-label">
          <HiPaperClip aria-hidden="true" /> Glisser des photos / captures / PDF ici, ou{" "}
          <span className="tki-lien">parcourir</span> (8 max)
          <input
            type="file"
            multiple
            accept="image/*,application/pdf"
            onChange={(e) => {
              ajouterFichiers([...e.target.files]);
              e.target.value = "";
            }}
          />
        </label>
        {fichiers.length > 0 && (
          <div className="tki-depot-liste">
            {fichiers.map((f, i) => (
              <span key={`${f.name}-${i}`} className="tki-depot-fichier">
                {f.type.startsWith("image/") ? (
                  <img src={URL.createObjectURL(f)} alt={f.name} />
                ) : (
                  <span className="tki-depot-pdf"><HiDocumentText aria-hidden="true" /></span>
                )}
                <span className="tki-depot-nom">{f.name}</span>
                <button
                  type="button"
                  title="Retirer"
                  aria-label={`Retirer ${f.name}`}
                  onClick={() =>
                    setFichiers(fichiers.filter((_, j) => j !== i))
                  }
                >
                  <HiX aria-hidden="true" />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      <div className="tki-form-pied">
        <button
          type="button"
          className="tki-btn tki-btn-discret"
          onClick={onAnnule}
        >
          Annuler
        </button>
        <button className="tki-btn tki-btn-principal" disabled={isLoading}>
          {isLoading ? "Envoi…" : "Créer le ticket et prévenir Infodis"}
        </button>
      </div>
    </form>
  );
};

// ── Détail d'un ticket ───────────────────────────────────────────────────────
const DetailTicket = ({
  id,
  userInfo,
  peutEcrire,
  peutSupprimer,
  intervenants,
  onFerme,
}) => {
  const signaler = useFeedback();
  const { data: ticket, isLoading } = useGetTicketInfodisQuery(id);
  const [commenter, { isLoading: envoiCommentaire }] =
    useCommenterTicketInfodisMutation();
  const [ajouterDocs, { isLoading: ajoutPjEnCours }] =
    useAddDocumentsTicketInfodisMutation();
  const [planifier] = usePlanifierTicketInfodisMutation();
  const [cloturer, { isLoading: clotureEnCours }] =
    useCloturerTicketInfodisMutation();
  const [annuler] = useAnnulerTicketInfodisMutation();
  const [supprimer] = useDeleteTicketInfodisMutation();
  const [validerDemande, { isLoading: validationEnCours }] =
    useValiderDemandeInfodisMutation();
  const [refuserDemande] = useRefuserDemandeInfodisMutation();

  const [date, setDate] = useState("");
  const [heures, setHeures] = useState("");
  const [minutes, setMinutes] = useState("");
  const [intervenant, setIntervenant] = useState("");
  const [confirme, setConfirme] = useState(null); // "annulation" | "suppression"

  // Repartir propre quand on change de ticket.
  useEffect(() => {
    setDate("");
    setHeures("");
    setMinutes("");
    setIntervenant("");
    setConfirme(null);
  }, [id]);

  if (isLoading || !ticket)
    return <div className="tki-detail">Chargement…</div>;

  const vivant = ["nouveau", "planifie"].includes(ticket.statut);
  const estAdmin = userInfo?.role === "admin";
  const estCreateur =
    String(ticket.createur?._id || ticket.createur) === String(userInfo?._id);
  const peutCloturer = peutEcrire && vivant && (estCreateur || estAdmin);

  const validerDate = async () => {
    const valeur = date || versDatetimeLocal(ticket.dateIntervention);
    if (!valeur) return signaler({ tone: "err", texte: "Choisir une date" });
    try {
      await planifier({ id, dateIntervention: valeur }).unwrap();
      signaler({ tone: "ok", texte: "Date d'intervention enregistrée" });
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Enregistrement impossible",
      });
    }
  };

  const validerCloture = async () => {
    const total = (Number(heures) || 0) * 60 + (Number(minutes) || 0);
    if (total <= 0)
      return signaler({ tone: "err", texte: "Saisir le temps d'intervention" });
    try {
      await cloturer({ id, tempsMinutes: total, intervenant }).unwrap();
      signaler({ tone: "ok", texte: "Ticket clôturé et archivé" });
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Clôture impossible",
      });
    }
  };

  return (
    <div className="tki-detail">
      <div className="tki-detail-tete">
        <div>
          <div className="tki-detail-numero">
            <span className="tki-numero">{ticket.numero}</span>
            <PillStatut ticket={ticket} />
            <PastillePriorite priorite={ticket.priorite} />
          </div>
          <h3>{ticket.titre}</h3>
          <div className="tki-detail-sous">
            {ticket.entreprise?.trigramme} — {ticket.entreprise?.nomComplet}
            {ticket.categorie ? ` · ${ticket.categorie}` : ""}
            {ticket.demandeur ? ` · demandé par ${ticket.demandeur}` : ""}
          </div>
        </div>
        <div className="tki-detail-boutons">
          <button
            className="tki-btn"
            title="Dossier PDF complet : fiche, reports, relances, échanges"
            onClick={() =>
              window.open(`${TICKETS_INFODIS_URL}/${ticket._id}/dossier`)
            }
          >
            <HiDocumentDownload aria-hidden="true" /> Dossier PDF
          </button>
          <button
            className="tki-btn tki-btn-discret"
            onClick={onFerme}
            aria-label="Fermer le détail"
          >
            <HiX aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Demande en attente : un admin la valide (envoi à Infodis) ou la
          refuse ici — un responsable passe par l'écran Demandes Infodis. */}
      {ticket.statut === "a_valider" && (
        <div className="tki-bandeau-validation">
          <span>
            Demande déposée par {nomUser(ticket.createur)} — en attente de
            validation : elle n'a PAS encore été envoyée à Infodis.
          </span>
          {estAdmin && (
            <div className="tki-bandeau-validation-actions">
              <button
                className="tki-btn tki-btn-principal"
                disabled={validationEnCours}
                onClick={async () => {
                  try {
                    await validerDemande(ticket._id).unwrap();
                    signaler({
                      tone: "ok",
                      texte: `Demande ${ticket.numero} validée et envoyée à Infodis`,
                    });
                  } catch (err) {
                    signaler({
                      tone: "err",
                      texte: err?.data?.message || "Validation impossible",
                    });
                  }
                }}
              >
                Valider et envoyer
              </button>
              <button
                className="tki-btn tki-btn-danger"
                onClick={async () => {
                  const motif = window.prompt(
                    "Motif du refus (visible du demandeur) :",
                    "",
                  );
                  if (motif === null) return;
                  try {
                    await refuserDemande({ id: ticket._id, motif }).unwrap();
                    signaler({
                      tone: "ok",
                      texte: `Demande ${ticket.numero} refusée`,
                    });
                  } catch (err) {
                    signaler({
                      tone: "err",
                      texte: err?.data?.message || "Refus impossible",
                    });
                  }
                }}
              >
                Refuser
              </button>
            </div>
          )}
        </div>
      )}

      <CycleVie ticket={ticket} />

      {ticket.motifRefus && (
        <p className="tki-description tki-motif-refus">
          Motif du refus : {ticket.motifRefus}
        </p>
      )}

      {ticket.description && (
        <p className="tki-description">{ticket.description}</p>
      )}

      <PiecesJointes ticket={ticket} urlBase={TICKETS_INFODIS_URL} />

      {peutEcrire && vivant && (
        <label className="tki-ajout-pj">
          {ajoutPjEnCours ? (
            "Envoi…"
          ) : (
            <>
              <HiPaperClip aria-hidden="true" /> Ajouter une pièce jointe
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
                await ajouterDocs({ id, formData: fd }).unwrap();
                signaler({ tone: "ok", texte: "Pièce(s) jointe(s) ajoutée(s)" });
              } catch (err) {
                signaler({
                  tone: "err",
                  texte: err?.data?.message || "Ajout impossible",
                });
              }
            }}
          />
        </label>
      )}

      {(ticket.replanifications || []).length > 0 && (
        <p
          className="tki-relances"
          title={ticket.replanifications
            .map(
              (r) =>
                `du ${fmtDateHeure(r.de)} au ${fmtDateHeure(r.a)} (${fmtDateHeure(r.le)})`,
            )
            .join("\n")}
        >
          <HiCalendar aria-hidden="true" /> Date reportée {ticket.replanifications.length} fois — dernier
          report : du{" "}
          {fmtDateHeure(
            ticket.replanifications[ticket.replanifications.length - 1].de,
          )}{" "}
          au{" "}
          {fmtDateHeure(
            ticket.replanifications[ticket.replanifications.length - 1].a,
          )}
        </p>
      )}

      {(ticket.relances || []).length > 0 && (
        <p className="tki-relances">
          <HiRefresh aria-hidden="true" /> Relancé {ticket.relances.length} fois — dernière le{" "}
          {fmtDateHeure(ticket.relances[ticket.relances.length - 1].envoyeLe)}
          {ticket.relances[ticket.relances.length - 1].testMode
            ? " (mode test)"
            : ""}
        </p>
      )}

      {peutEcrire && vivant && (
        <div className="tki-actions">
          <div className="tki-action">
            <label>
              Date d'intervention{" "}
              <small>(si Infodis confirme par téléphone)</small>
              <input
                type="datetime-local"
                value={date || versDatetimeLocal(ticket.dateIntervention)}
                onChange={(e) => setDate(e.target.value)}
              />
            </label>
            <button className="tki-btn" onClick={validerDate}>
              Enregistrer
            </button>
          </div>

          {peutCloturer && (
            <div className="tki-action tki-action-cloture">
              <label>
                Intervenant Infodis
                <select
                  value={intervenant}
                  onChange={(e) => setIntervenant(e.target.value)}
                >
                  <option value="">— qui est intervenu ? —</option>
                  {(intervenants || []).map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Intervention terminée — temps passé
                <span className="tki-temps-saisie">
                  <input
                    type="number"
                    min="0"
                    placeholder="0"
                    value={heures}
                    onChange={(e) => setHeures(e.target.value)}
                  />
                  h
                  <input
                    type="number"
                    min="0"
                    max="59"
                    placeholder="00"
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
        </div>
      )}

      {/* Actions dangereuses, discrètes en bas de panneau */}
      <div className="tki-zone-danger">
        {peutCloturer &&
          (confirme === "annulation" ? (
            <span className="tki-confirmation">
              Annuler définitivement ce ticket ?
              <button
                className="tki-btn tki-btn-danger"
                onClick={async () => {
                  try {
                    await annuler(id).unwrap();
                    signaler({ tone: "ok", texte: "Ticket annulé" });
                    onFerme();
                  } catch (err) {
                    signaler({
                      tone: "err",
                      texte: err?.data?.message || "Annulation impossible",
                    });
                  }
                }}
              >
                Oui, annuler
              </button>
              <button
                className="tki-btn tki-btn-discret"
                onClick={() => setConfirme(null)}
              >
                Non
              </button>
            </span>
          ) : (
            <button
              className="tki-lien-danger"
              onClick={() => setConfirme("annulation")}
            >
              Annuler le ticket…
            </button>
          ))}

        {peutSupprimer &&
          !vivant &&
          (confirme === "suppression" ? (
            <span className="tki-confirmation">
              Supprimer ce ticket et ses pièces jointes ?
              <button
                className="tki-btn tki-btn-danger"
                onClick={async () => {
                  try {
                    await supprimer(id).unwrap();
                    signaler({ tone: "ok", texte: "Ticket supprimé" });
                    onFerme();
                  } catch (err) {
                    signaler({
                      tone: "err",
                      texte: err?.data?.message || "Suppression impossible",
                    });
                  }
                }}
              >
                Oui, supprimer
              </button>
              <button
                className="tki-btn tki-btn-discret"
                onClick={() => setConfirme(null)}
              >
                Non
              </button>
            </span>
          ) : (
            <button
              className="tki-lien-danger"
              onClick={() => setConfirme("suppression")}
            >
              Supprimer le ticket…
            </button>
          ))}
      </div>

      <FilCommentaires
        ticket={ticket}
        envoiEnCours={envoiCommentaire}
        onEnvoyer={
          peutEcrire
            ? async (texte) => {
                try {
                  await commenter({ id, texte }).unwrap();
                } catch (err) {
                  signaler({
                    tone: "err",
                    texte: err?.data?.message || "Envoi impossible",
                  });
                }
              }
            : null
        }
      />
    </div>
  );
};

// ── Contrat actif : corrections admin (heures de la tranche, ajustement
//    manuel pour coller au relevé Infodis, note) ──────────────────────────────
const EditionContrat = () => {
  const signaler = useFeedback();
  const { data } = useGetContratsInfodisQuery();
  const [sauver, { isLoading }] = useUpdateContratInfodisMutation();
  const [form, setForm] = useState(null);

  const actif = (data?.contrats || []).find((c) => c.actif) || null;
  if (!actif) return null;

  const etat = form || {
    heuresTotal: String(actif.heuresTotal ?? 50),
    ajustementMinutes: String(actif.ajustementMinutes ?? 0),
    note: actif.note || "",
  };
  const maj = (champ, valeur) => setForm({ ...etat, [champ]: valeur });

  const enregistrer = async () => {
    try {
      await sauver({
        id: actif._id,
        heuresTotal: Number(etat.heuresTotal),
        ajustementMinutes: Number(etat.ajustementMinutes) || 0,
        note: etat.note,
      }).unwrap();
      signaler({ tone: "ok", texte: "Contrat mis à jour" });
      setForm(null);
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Enregistrement impossible",
      });
    }
  };

  return (
    <div className="tki-parametres">
      <h3 style={{ margin: 0 }}>Tranche d'heures en cours</h3>
      <p className="tki-vide" style={{ margin: 0 }}>
        Ouverte le {fmtDateCourt(actif.debutLe)} —{" "}
        {fmtTemps(actif.consommeMinutes)} déjà consommées (
        {actif.nbTickets} intervention(s)). L'ajustement sert à coller au
        relevé d'Infodis quand des heures sont consommées hors tickets
        (assistance téléphonique…) : en minutes, négatif accepté.
      </p>
      <div className="tki-form-grille">
        <label>
          Heures de la tranche
          <input
            type="number"
            min="1"
            value={etat.heuresTotal}
            onChange={(e) => maj("heuresTotal", e.target.value)}
          />
        </label>
        <label>
          Ajustement manuel (minutes, + ou −)
          <input
            type="number"
            value={etat.ajustementMinutes}
            onChange={(e) => maj("ajustementMinutes", e.target.value)}
          />
        </label>
        <label>
          Note (n° de commande, référence contrat…)
          <input
            type="text"
            value={etat.note}
            onChange={(e) => maj("note", e.target.value)}
          />
        </label>
      </div>
      <button
        className="tki-btn tki-btn-principal"
        onClick={enregistrer}
        disabled={isLoading || !form}
      >
        Enregistrer le contrat
      </button>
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
    intervenants: (config?.intervenants || []).join("\n"),
    alerteContratEmails: (config?.alerteContratEmails || []).join("\n"),
    relanceUrgente: String(config?.relanceJoursParPriorite?.urgente ?? 1),
    relanceNormale: String(
      config?.relanceJoursParPriorite?.normale ?? config?.relanceJours ?? 3,
    ),
    relanceBasse: String(config?.relanceJoursParPriorite?.basse ?? 7),
    recapHebdoEmails: (config?.recapHebdoEmails || []).join("\n"),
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
        intervenants: enLignes(etat.intervenants),
        alerteContratEmails: enLignes(etat.alerteContratEmails),
        relanceJoursParPriorite: {
          urgente: Number(etat.relanceUrgente) || 0,
          normale: Number(etat.relanceNormale) || 0,
          basse: Number(etat.relanceBasse) || 0,
        },
        recapHebdoEmails: enLignes(etat.recapHebdoEmails),
      }).unwrap();
      signaler({ tone: "ok", texte: "Paramètres enregistrés" });
      setForm(null);
    } catch (err) {
      signaler({
        tone: "err",
        texte: err?.data?.message || "Enregistrement impossible",
      });
    }
  };

  if (!config) return <p>Chargement…</p>;

  return (
    <div className="tki-parametres">
      <label className={`tki-switch ${etat.testMode ? "tki-switch-test" : ""}`}>
        <input
          type="checkbox"
          checked={etat.testMode}
          onChange={(e) => maj("testMode", e.target.checked)}
        />
        <span>
          <strong>Mode test</strong> — les emails sont redirigés vers les
          adresses de test au lieu d'Infodis.{" "}
          {etat.testMode
            ? "Actif : rien ne part chez Infodis."
            : "Désactivé : les tickets partent RÉELLEMENT chez Infodis."}
        </span>
      </label>
      <div className="tki-form-grille">
        <label>
          Adresses Infodis (une par ligne)
          <textarea
            rows={3}
            value={etat.emailsInfodis}
            onChange={(e) => maj("emailsInfodis", e.target.value)}
            placeholder="infodis@canl.nc"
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
      <div className="tki-form-grille">
        <label>
          Catégories de panne (une par ligne)
          <textarea
            rows={6}
            value={etat.categories}
            onChange={(e) => maj("categories", e.target.value)}
          />
        </label>
        <label>
          Intervenants Infodis (une par ligne — proposés à la clôture)
          <textarea
            rows={6}
            value={etat.intervenants}
            onChange={(e) => maj("intervenants", e.target.value)}
          />
        </label>
      </div>
      <div className="tki-champ">
        <span className="tki-champ-titre">
          Relance automatique d'Infodis — jours sans date confirmée avant
          relance, PAR PRIORITÉ (0 = coupée)
        </span>
        <div className="tki-relance-grille">
          <label>
            Urgente
            <input
              type="number"
              min="0"
              value={etat.relanceUrgente}
              onChange={(e) => maj("relanceUrgente", e.target.value)}
            />
          </label>
          <label>
            Normale
            <input
              type="number"
              min="0"
              value={etat.relanceNormale}
              onChange={(e) => maj("relanceNormale", e.target.value)}
            />
          </label>
          <label>
            Basse
            <input
              type="number"
              min="0"
              value={etat.relanceBasse}
              onChange={(e) => maj("relanceBasse", e.target.value)}
            />
          </label>
        </div>
      </div>
      <div className="tki-form-grille">
        <label>
          Alertes contrat 80 % / 100 % — destinataires internes (une adresse
          par ligne, repli : adresses de test)
          <textarea
            rows={3}
            value={etat.alerteContratEmails}
            onChange={(e) => maj("alerteContratEmails", e.target.value)}
          />
        </label>
        <label>
          Récap hebdomadaire du lundi — destinataires (une adresse par ligne,
          vide = coupé)
          <textarea
            rows={3}
            value={etat.recapHebdoEmails}
            onChange={(e) => maj("recapHebdoEmails", e.target.value)}
          />
        </label>
      </div>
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
  const dispatch = useDispatch();
  const { userInfo } = useSelector((state) => state.auth);
  const peutEcrire = hasModuleAccess(userInfo, MODULE, "write");
  const peutSupprimer = hasModuleAccess(userInfo, MODULE, "delete");
  const estAdmin = userInfo?.role === "admin";

  const [vue, setVue] = useState("encours"); // encours | archives | parametres
  const [creationOuverte, setCreationOuverte] = useState(false);
  const [ticketOuvert, setTicketOuvert] = useState(null);
  const [feedback, setFeedback] = useState(null); // { tone: "ok"|"err", texte }

  // Filtres de liste.
  const [recherche, setRecherche] = useState("");
  const [filtreSociete, setFiltreSociete] = useState("");
  const [filtrePriorite, setFiltrePriorite] = useState("");

  // Lien profond depuis les emails (« Ouvrir le ticket et répondre ») :
  // ?ticket=<id> ouvre le détail à l'arrivée, puis l'URL est nettoyée pour
  // qu'un rechargement ne force pas la réouverture.
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("ticket");
    if (!id) return;
    setTicketOuvert(id);
    window.history.replaceState(null, "", window.location.pathname);
  }, []);

  // TEMPS RÉEL : toute mutation (création, date, commentaire, clôture…) émet
  // « ticketInfodis:refresh » — on invalide le cache RTK, les écrans ouverts
  // se rafraîchissent sans F5. « ticketInfodis:notif » (ciblé créateur) donne
  // en plus un bandeau quand Infodis planifie ou répond.
  useEffect(() => {
    const socket = getSocket();
    const surRefresh = () =>
      dispatch(
        apiSlice.util.invalidateTags(["TicketInfodis", "TicketInfodisContrat"]),
      );
    const surNotif = (p) =>
      setFeedback({
        tone: "ok",
        texte:
          p?.type === "commentaire-presta"
            ? `Infodis a répondu sur le ticket ${p.numero}`
            : `Intervention planifiée sur le ticket ${p?.numero || ""}`,
      });
    socket.on("ticketInfodis:refresh", surRefresh);
    socket.on("ticketInfodis:notif", surNotif);
    return () => {
      socket.off("ticketInfodis:refresh", surRefresh);
      socket.off("ticketInfodis:notif", surNotif);
    };
  }, [dispatch]);

  // Modale ouverte = la page derrière ne défile plus (sinon la molette fait
  // défiler la liste sous le fond flouté, très déroutant).
  useEffect(() => {
    if (!creationOuverte) return undefined;
    const avant = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = avant;
    };
  }, [creationOuverte]);

  // Échap ferme le détail ou le formulaire — navigation clavier naturelle.
  useEffect(() => {
    const surTouche = (e) => {
      if (e.key !== "Escape") return;
      setCreationOuverte((ouverte) => {
        if (!ouverte) setTicketOuvert(null);
        return false;
      });
    };
    window.addEventListener("keydown", surTouche);
    return () => window.removeEventListener("keydown", surTouche);
  }, []);

  const { data: referentiel } = useGetTicketsInfodisReferentielQuery();
  // On charge TOUT (vivants + clos) une fois : les indicateurs ont besoin des
  // deux, et 500 tickets max tiennent sans peine côté client.
  const { data: tickets = [], isLoading } = useGetTicketsInfodisQuery({
    archives: "1",
  });

  const indicateurs = useMemo(() => {
    const vivants = tickets.filter((t) =>
      ["nouveau", "planifie"].includes(t.statut),
    );
    // Demandes déposées par des utilisateurs sans pouvoir de validation :
    // elles n'existent pour Infodis qu'une fois validées.
    const aValider = tickets.filter((t) => t.statut === "a_valider").length;
    const debutMois = new Date();
    debutMois.setDate(1);
    debutMois.setHours(0, 0, 0, 0);
    const cloturesMois = tickets.filter(
      (t) => t.statut === "archive" && new Date(t.clotureLe) >= debutMois,
    );
    return {
      aValider,
      aPlanifier: vivants.filter((t) => t.statut === "nouveau").length,
      planifies: vivants.filter((t) => t.statut === "planifie").length,
      urgents: vivants.filter((t) => t.priorite === "urgente").length,
      retards: vivants.filter(estEnRetard).length,
      cloturesMois: cloturesMois.length,
      tempsMois: cloturesMois.reduce((s, t) => s + (t.tempsMinutes || 0), 0),
    };
  }, [tickets]);

  const visibles = useMemo(() => {
    // Les demandes « à valider » vivent dans l'onglet En cours (pastille
    // dédiée) : c'est là qu'un admin les valide ou les refuse.
    const vivant = (t) =>
      ["a_valider", "nouveau", "planifie"].includes(t.statut);
    let liste = tickets.filter((t) =>
      vue === "archives" ? !vivant(t) : vivant(t),
    );
    if (filtreSociete)
      liste = liste.filter((t) => t.entreprise?._id === filtreSociete);
    if (filtrePriorite)
      liste = liste.filter((t) => t.priorite === filtrePriorite);
    const q = recherche.trim().toLowerCase();
    if (q)
      liste = liste.filter((t) =>
        [t.numero, t.titre, t.demandeur, t.categorie, nomUser(t.createur), t.intervenant]
          .filter(Boolean)
          .some((v) => v.toLowerCase().includes(q)),
      );
    // Urgences d'abord sur la vue en cours, puis les plus récents.
    const poids = { urgente: 0, normale: 1, basse: 2 };
    return [...liste].sort((a, b) =>
      vue === "encours" && poids[a.priorite] !== poids[b.priorite]
        ? poids[a.priorite] - poids[b.priorite]
        : new Date(b.createdAt) - new Date(a.createdAt),
    );
  }, [tickets, vue, filtreSociete, filtrePriorite, recherche]);

  return (
    <FeedbackContext.Provider value={setFeedback}>
      <div className="tki-screen">
        <div className="tki-entete">
          <div>
            <h1>Tickets Infodis</h1>
            <p className="tki-sous-titre">
              Demandes d'intervention au prestataire réseau — un email part à
              la création, la date est confirmée dans l'outil, la saisie du
              temps archive le ticket.
            </p>
          </div>
          {peutEcrire && (
            <button
              className="tki-btn tki-btn-principal tki-btn-nouveau"
              onClick={() => setCreationOuverte(true)}
            >
              <HiPlus aria-hidden="true" /> Nouveau ticket
            </button>
          )}
        </div>

        <BandeauFeedback
          feedback={feedback}
          onFerme={() => setFeedback(null)}
        />

        {/* Indicateurs */}
        <div className="tki-kpis">
          <div
            className={`tki-kpi ${indicateurs.aValider ? "tki-kpi-alerte" : ""}`}
          >
            <span className="tki-kpi-valeur">{indicateurs.aValider}</span>
            <span className="tki-kpi-libelle">à valider</span>
          </div>
          <div className="tki-kpi">
            <span className="tki-kpi-valeur">{indicateurs.aPlanifier}</span>
            <span className="tki-kpi-libelle">à planifier</span>
          </div>
          <div className="tki-kpi">
            <span className="tki-kpi-valeur">{indicateurs.planifies}</span>
            <span className="tki-kpi-libelle">planifiés</span>
          </div>
          <div className={`tki-kpi ${indicateurs.urgents ? "tki-kpi-alerte" : ""}`}>
            <span className="tki-kpi-valeur">{indicateurs.urgents}</span>
            <span className="tki-kpi-libelle">urgents en cours</span>
          </div>
          <div className={`tki-kpi ${indicateurs.retards ? "tki-kpi-alerte" : ""}`}>
            <span className="tki-kpi-valeur">{indicateurs.retards}</span>
            <span className="tki-kpi-libelle">en retard</span>
          </div>
          <div className="tki-kpi">
            <span className="tki-kpi-valeur">{indicateurs.cloturesMois}</span>
            <span className="tki-kpi-libelle">clôturés ce mois</span>
          </div>
          <div className="tki-kpi">
            <span className="tki-kpi-valeur">
              {fmtTemps(indicateurs.tempsMois)}
            </span>
            <span className="tki-kpi-libelle">d'intervention ce mois</span>
          </div>
        </div>

        {peutEcrire && (vue === "encours" || vue === "archives") && (
          <JaugeContrat estAdmin={estAdmin} />
        )}

        {creationOuverte && (
          <div
            className="tki-modal-fond"
            onMouseDown={(e) => {
              // Fermer au clic sur le FOND seulement — pas quand un cliquer-
              // glisser parti d'un champ se termine hors de la modale.
              if (e.target === e.currentTarget) setCreationOuverte(false);
            }}
          >
            <div
              className="tki-modal"
              role="dialog"
              aria-modal="true"
              aria-label="Nouveau ticket Infodis"
            >
              <FormulaireCreation
                referentiel={referentiel}
                tickets={tickets}
                onAnnule={() => setCreationOuverte(false)}
                onCree={(t) => {
                  setCreationOuverte(false);
                  setVue("encours");
                  setTicketOuvert(t._id);
                }}
              />
            </div>
          </div>
        )}

        {/* Barre d'outils */}
        <div className="tki-outils">
          <div className="tki-onglets">
            <button
              className={vue === "encours" ? "actif" : ""}
              onClick={() => setVue("encours")}
            >
              En cours
              <span className="tki-onglet-compte">
                {indicateurs.aValider +
                  indicateurs.aPlanifier +
                  indicateurs.planifies}
              </span>
            </button>
            <button
              className={vue === "archives" ? "actif" : ""}
              onClick={() => setVue("archives")}
            >
              Archivés
              <span className="tki-onglet-compte">
                {
                  tickets.filter(
                    (t) =>
                      !["a_valider", "nouveau", "planifie"].includes(t.statut),
                  ).length
                }
              </span>
            </button>
            <button
              className={vue === "stats" ? "actif" : ""}
              onClick={() => setVue("stats")}
            >
              <HiChartBar aria-hidden="true" /> Statistiques
            </button>
            {estAdmin && (
              <button
                className={vue === "parametres" ? "actif" : ""}
                onClick={() => setVue("parametres")}
              >
                <HiCog aria-hidden="true" /> Paramètres
              </button>
            )}
          </div>
          {vue !== "parametres" && vue !== "stats" && (
            <div className="tki-filtres">
              <input
                type="search"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
                placeholder="Rechercher : n°, titre, demandeur…"
              />
              <select
                value={filtreSociete}
                onChange={(e) => setFiltreSociete(e.target.value)}
              >
                <option value="">Toutes sociétés</option>
                {(referentiel?.entreprises || []).map((e) => (
                  <option key={e._id} value={e._id}>
                    {e.trigramme}
                  </option>
                ))}
              </select>
              <select
                value={filtrePriorite}
                onChange={(e) => setFiltrePriorite(e.target.value)}
              >
                <option value="">Toutes priorités</option>
                {Object.entries(LIBELLE_PRIORITE).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                className="tki-btn"
                title="Relevé Excel de tous les tickets (le proxy relaie la navigation)"
                onClick={() => window.open(`${TICKETS_INFODIS_URL}/export`)}
              >
                <HiDownload aria-hidden="true" /> Excel
              </button>
            </div>
          )}
        </div>

        {vue === "stats" && <TicketsInfodisStats />}

        {vue === "parametres" ? (
          <>
            <EditionContrat />
            <Parametres />
          </>
        ) : vue === "stats" ? null : (
          <div
            className={`tki-liste-et-detail ${ticketOuvert ? "avec-detail" : ""}`}
          >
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
                    <td colSpan={7} className="tki-table-vide">
                      {vue === "archives"
                        ? "Aucun ticket archivé."
                        : tickets.length === 0
                          ? "Aucun ticket pour l'instant — « + Nouveau ticket » pour créer le premier."
                          : "Aucun ticket ne correspond aux filtres."}
                    </td>
                  </tr>
                )}
                {visibles.map((t) => (
                  <tr
                    key={t._id}
                    className={`${ticketOuvert === t._id ? "tki-ligne-active" : ""} ${
                      estEnRetard(t) ? "tki-ligne-retard" : ""
                    }`}
                    tabIndex={0}
                    aria-selected={ticketOuvert === t._id}
                    onClick={() =>
                      setTicketOuvert(ticketOuvert === t._id ? null : t._id)
                    }
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setTicketOuvert(ticketOuvert === t._id ? null : t._id);
                      }
                    }}
                  >
                    <td className="tki-numero">{t.numero}</td>
                    <td className="tki-cell-titre">
                      {t.titre}
                      <span className="tki-cell-indices">
                        {t.piecesJointes?.length > 0 && (
                          <span title={`${t.piecesJointes.length} pièce(s) jointe(s)`}>
                            <HiPaperClip aria-hidden="true" />
                            {t.piecesJointes.length}
                          </span>
                        )}
                        {t.commentaires?.length > 0 && (
                          <span title={`${t.commentaires.length} échange(s)`}>
                            <HiChatAlt2 aria-hidden="true" />
                            {t.commentaires.length}
                          </span>
                        )}
                      </span>
                    </td>
                    <td>{t.entreprise?.trigramme}</td>
                    <td>
                      <PastillePriorite priorite={t.priorite} />
                    </td>
                    <td>
                      <PillStatut ticket={t} />
                    </td>
                    <td>
                      {vue === "archives" && t.statut === "archive"
                        ? fmtTemps(t.tempsMinutes)
                        : fmtDateHeure(t.dateIntervention)}
                    </td>
                    <td title={fmtDateHeure(t.createdAt)}>
                      {fmtRelatif(t.createdAt)}
                    </td>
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
                intervenants={referentiel?.intervenants}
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
