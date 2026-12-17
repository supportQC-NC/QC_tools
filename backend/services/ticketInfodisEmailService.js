// backend/services/ticketInfodisEmailService.js
//
// Emails du module Tickets Infodis :
//   - à la CRÉATION d'un ticket -> Infodis (avec les pièces jointes) ;
//   - à la PLANIFICATION (date confirmée) -> le créateur du ticket ;
//   - au COMMENTAIRE d'Infodis -> le créateur du ticket ;
//   - en RELANCE automatique (ticket resté « à planifier ») -> Infodis ;
//   - en ALERTE de consommation du contrat (80 % / 100 %) -> les admins
//     internes (JAMAIS Infodis, et hors mode test : destinataires internes).
//
// ⚠️ MODE TEST (TicketInfodisConfig.testMode, ACTIF par défaut) : l'email de
// création est redirigé vers les adresses de test au lieu d'Infodis, avec un
// préfixe [TEST] dans l'objet. La notification interne au créateur part
// toujours en direct (destinataire interne, aucun risque).
//
// SMTP résolu par la hiérarchie habituelle : surcharge module
// "ticket_infodis" > global > .env (écran /admin/smtp).

import sendEmail from "../utils/sendEmail.js";
import { openDownloadStream } from "../utils/gridfsBucket.js";
import { TICKETS_INFODIS_BUCKET } from "../config/ticketsInfodis.js";

// Repli quand testMode est actif sans adresse de test configurée — même
// garde-fou que les autres modules d'envoi.
const TEST_EMAILS_DEFAUT = ["support@quincaillerie.nc"];

const LIBELLE_PRIORITE = {
  basse: "Basse",
  normale: "Normale",
  urgente: "URGENTE",
};

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleString("fr-FR", {
        dateStyle: "full",
        timeStyle: "short",
      })
    : "";

const echappe = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

/** Buffer d'une pièce jointe GridFS (pour l'attacher à l'email). */
const lireBuffer = (fileId) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    const stream = openDownloadStream(fileId, TICKETS_INFODIS_BUCKET);
    stream.on("data", (c) => chunks.push(c));
    stream.on("error", reject);
    stream.on("end", () => resolve(Buffer.concat(chunks)));
  });

const corpsHtmlTicket = (ticket, entreprise) => `
  <div style="font-family:Arial,sans-serif;max-width:640px">
    <h2 style="margin:0 0 4px">Ticket ${echappe(ticket.numero)} — ${echappe(ticket.titre)}</h2>
    <p style="margin:0 0 16px;color:#666">Demande d'intervention — ${echappe(
      entreprise?.nomComplet || entreprise?.trigramme || "",
    )}</p>
    <table cellpadding="6" style="border-collapse:collapse;font-size:14px">
      <tr><td style="color:#666">Site / société</td><td><strong>${echappe(
        entreprise?.nomComplet || "",
      )} (${echappe(entreprise?.trigramme || "")})</strong></td></tr>
      <tr><td style="color:#666">Priorité</td><td><strong>${
        LIBELLE_PRIORITE[ticket.priorite] || ticket.priorite
      }</strong></td></tr>
      <tr><td style="color:#666">Catégorie</td><td>${echappe(ticket.categorie || "—")}</td></tr>
      <tr><td style="color:#666">Demandeur</td><td>${echappe(ticket.demandeur || "—")}</td></tr>
      <tr><td style="color:#666">Créé le</td><td>${fmtDate(ticket.createdAt || new Date())}</td></tr>
    </table>
    <h3 style="margin:18px 0 6px">Description</h3>
    <p style="white-space:pre-wrap;margin:0">${echappe(ticket.description || "—")}</p>
    ${
      ticket.piecesJointes?.length
        ? `<p style="margin:16px 0 0;color:#666">${ticket.piecesJointes.length} pièce(s) jointe(s) à ce message.</p>`
        : ""
    }
    <p style="margin:20px 0 0;color:#999;font-size:12px">
      Email automatique de l'outil interne — merci de confirmer la date
      d'intervention via votre accès, ou par retour habituel.
    </p>
  </div>`;

/** Destinataires effectifs d'un envoi « vers Infodis » (mode test compris). */
export const destinatairesInfodis = (config) => {
  const testMode = config?.testMode !== false; // défaut sûr : test
  const reels = (config?.emailsInfodis || []).filter(Boolean);
  const tests = (config?.testEmails || []).filter(Boolean);
  return {
    testMode,
    destinataires: testMode ? (tests.length ? tests : TEST_EMAILS_DEFAUT) : reels,
  };
};

/**
 * Envoie le ticket à Infodis (ou aux adresses de test). Renvoie la trace à
 * stocker dans `ticket.emailCreation` — l'échec d'envoi NE bloque PAS la
 * création du ticket, il est tracé et signalé à l'écran.
 */
export const envoyerTicketAInfodis = async (ticket, entreprise, config) => {
  const { testMode, destinataires } = destinatairesInfodis(config);

  const trace = {
    envoyeLe: null,
    destinataires,
    testMode,
    erreur: "",
  };

  if (!destinataires.length) {
    trace.erreur = "Aucune adresse Infodis configurée (écran Paramètres).";
    return trace;
  }

  // Pièces jointes : lues depuis GridFS. Une PJ illisible n'empêche pas
  // l'envoi du ticket (elle reste consultable dans l'app).
  const attachments = [];
  for (const pj of ticket.piecesJointes || []) {
    try {
      attachments.push({
        filename: pj.fileName,
        content: await lireBuffer(pj.fileId),
        contentType: pj.mimeType,
      });
    } catch {
      /* PJ non jointe à l'email, consultable dans l'app */
    }
  }

  try {
    await sendEmail({
      email: destinataires,
      subject: `${testMode ? "[TEST] " : ""}[${ticket.numero}] ${
        ticket.priorite === "urgente" ? "URGENT — " : ""
      }${ticket.titre}`,
      html: corpsHtmlTicket(ticket, entreprise),
      attachments,
      module: "ticket_infodis",
    });
    trace.envoyeLe = new Date();
  } catch (e) {
    trace.erreur = e.message || "Échec d'envoi";
  }
  return trace;
};

/**
 * Prévient le créateur que la date d'intervention est confirmée.
 * Best-effort : un échec est journalisé, jamais remonté à Infodis.
 */
export const notifierPlanification = async (ticket, entreprise, createur) => {
  if (!createur?.email) return;
  try {
    await sendEmail({
      email: createur.email,
      subject: `[${ticket.numero}] Intervention planifiée le ${fmtDate(
        ticket.dateIntervention,
      )}`,
      html: `
        <div style="font-family:Arial,sans-serif">
          <p>La date d'intervention du ticket <strong>${echappe(
            ticket.numero,
          )} — ${echappe(ticket.titre)}</strong>
          (${echappe(entreprise?.trigramme || "")}) est confirmée :</p>
          <p style="font-size:16px"><strong>${fmtDate(ticket.dateIntervention)}</strong></p>
          <p style="color:#999;font-size:12px">Email automatique de l'outil interne.</p>
        </div>`,
      module: "ticket_infodis",
    });
  } catch (e) {
    console.warn(
      `[ticketInfodis] notification planification ${ticket.numero} non envoyée : ${e.message}`,
    );
  }
};

/**
 * RELANCE d'un ticket resté « à planifier » : même corps que la création,
 * objet préfixé « Relance n°X ». Renvoie la trace à pousser dans
 * `ticket.relances` (le scheduler décide du rythme, pas ce service).
 */
export const envoyerRelanceAInfodis = async (
  ticket,
  entreprise,
  config,
  numeroRelance,
) => {
  const { testMode, destinataires } = destinatairesInfodis(config);
  const trace = { envoyeLe: null, destinataires, testMode, erreur: "" };
  if (!destinataires.length) {
    trace.erreur = "Aucune adresse Infodis configurée";
    return trace;
  }
  try {
    await sendEmail({
      email: destinataires,
      subject: `${testMode ? "[TEST] " : ""}[${ticket.numero}] Relance n°${numeroRelance} — ${ticket.titre}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:640px">
          <p style="background:#fff3cd;border-radius:6px;padding:8px 12px">
            <strong>Relance n°${numeroRelance}</strong> — ce ticket attend une
            date d'intervention depuis le ${fmtDate(ticket.createdAt)}.
          </p>
          ${corpsHtmlTicket(ticket, entreprise)}
        </div>`,
      module: "ticket_infodis",
    });
    trace.envoyeLe = new Date();
  } catch (e) {
    trace.erreur = e.message || "Échec d'envoi";
  }
  return trace;
};

/**
 * ALERTE INTERNE de consommation du contrat (seuil 80 ou 100 %). Destinataires
 * = config.alerteContratEmails, repli adresses de test puis support@. Ne passe
 * pas par le mode test : c'est un courriel interne, jamais envoyé à Infodis.
 * Best-effort : un échec est journalisé, l'appelant n'est pas bloqué.
 */
export const envoyerAlerteContrat = async (contrat, consommeMinutes, seuil, config) => {
  const destinataires = (config?.alerteContratEmails || []).filter(Boolean);
  const repli = (config?.testEmails || []).filter(Boolean);
  const cibles = destinataires.length
    ? destinataires
    : repli.length
      ? repli
      : TEST_EMAILS_DEFAUT;

  const totalMinutes = (contrat.heuresTotal || 50) * 60;
  const fmtH = (m) => {
    const h = Math.floor(m / 60);
    const r = m % 60;
    return h ? `${h} h${r ? ` ${String(r).padStart(2, "0")}` : ""}` : `${r} min`;
  };

  try {
    await sendEmail({
      email: cibles,
      subject:
        seuil >= 100
          ? `⚠️ Contrat Infodis ÉPUISÉ — ${fmtH(consommeMinutes)} consommées sur ${contrat.heuresTotal} h`
          : `Contrat Infodis à ${seuil} % — ${fmtH(consommeMinutes)} consommées sur ${contrat.heuresTotal} h`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:640px">
          <h2 style="margin:0 0 8px">${
            seuil >= 100
              ? "La tranche d'heures Infodis est épuisée"
              : `La tranche d'heures Infodis atteint ${seuil} %`
          }</h2>
          <p>
            Tranche de <strong>${contrat.heuresTotal} h</strong> ouverte le
            ${fmtDate(contrat.debutLe)} :
            <strong>${fmtH(consommeMinutes)}</strong> consommées
            (${Math.round((consommeMinutes / totalMinutes) * 100)} %).
          </p>
          <p>${
            seuil >= 100
              ? "Prévoir le renouvellement auprès d'Infodis, puis « Renouveler » sur l'écran Tickets Infodis."
              : "Anticiper la commande de la prochaine tranche auprès d'Infodis."
          }</p>
          <p style="color:#999;font-size:12px">Email automatique de l'outil interne — alerte envoyée une seule fois par seuil et par tranche.</p>
        </div>`,
      module: "ticket_infodis",
    });
    return true;
  } catch (e) {
    console.warn(`[ticketInfodis] alerte contrat ${seuil}% non envoyée : ${e.message}`);
    return false;
  }
};

/**
 * COMMENTAIRE d'Infodis -> email au créateur du ticket (il n'a aucune raison
 * de garder l'écran ouvert ; la réponse ne doit pas se perdre). Best-effort.
 */
export const notifierCommentairePresta = async (ticket, entreprise, createur, texte) => {
  if (!createur?.email) return;
  try {
    await sendEmail({
      email: createur.email,
      subject: `[${ticket.numero}] Réponse d'Infodis — ${ticket.titre}`,
      html: `
        <div style="font-family:Arial,sans-serif;max-width:640px">
          <p>Infodis a répondu sur le ticket <strong>${echappe(ticket.numero)} —
          ${echappe(ticket.titre)}</strong> (${echappe(entreprise?.trigramme || "")}) :</p>
          <blockquote style="border-left:3px solid #4f8cff;margin:8px 0;padding:6px 12px;white-space:pre-wrap">${echappe(texte)}</blockquote>
          <p style="color:#999;font-size:12px">Répondre depuis l'écran Tickets Infodis de l'outil — pas à cet email.</p>
        </div>`,
      module: "ticket_infodis",
    });
  } catch (e) {
    console.warn(
      `[ticketInfodis] notification commentaire ${ticket.numero} non envoyée : ${e.message}`,
    );
  }
};
