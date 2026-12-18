// backend/controllers/ticketInfodisDossierController.js
//
// DOSSIER PDF D'UN TICKET — le document à sortir le jour d'un désaccord avec
// le prestataire : la fiche complète, le journal des reports, les relances,
// les pièces jointes et TOUT le fil d'échanges, horodatés et signés.
//
// GET /api/tickets-infodis/:id/dossier   (module ticket_infodis, read)
//
// PDF linéaire streamé vers la réponse (pas de bufferPages : le pied de page
// unique est écrit en fin de document — on évite le piège pdfkit des pages
// blanches ajoutées sous la marge basse, cf. genererDocTicketsInfodis.js).

import PDFDocument from "pdfkit";
import asyncHandler from "../middleware/asyncHandler.js";
import TicketInfodis from "../models/TicketInfodisModel.js";

const C = {
  texte: "#1a1a1a",
  gris: "#555555",
  grisClair: "#8a8a8a",
  trait: "#d5d5d5",
  bleu: "#1d4ed8",
  bleuPale: "#eef2ff",
  rouge: "#b91c1c",
};

const M = 52;
const A4W = 595.28;
const LARGEUR = A4W - 2 * M;

const LIBELLE_STATUT = {
  nouveau: "A planifier",
  planifie: "Planifie",
  archive: "Archive",
  annule: "Annule",
};
const LIBELLE_PRIORITE = { basse: "Basse", normale: "Normale", urgente: "URGENTE" };

const nomUser = (u) => [u?.prenom, u?.nom].filter(Boolean).join(" ").trim() || "?";
const fmtDh = (d) =>
  d
    ? new Date(d).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })
    : "-";
const fmtTemps = (m) => {
  if (!m && m !== 0) return "-";
  const h = Math.floor(m / 60);
  const r = m % 60;
  return h ? `${h} h${r ? ` ${String(r).padStart(2, "0")}` : ""}` : `${r} min`;
};

const telechargerDossierTicket = asyncHandler(async (req, res) => {
  const ticket = await TicketInfodis.findById(req.params.id)
    .populate([
      { path: "entreprise", select: "trigramme nomComplet" },
      { path: "createur", select: "prenom nom email" },
      { path: "planifiePar", select: "prenom nom" },
      { path: "cloturePar", select: "prenom nom" },
      { path: "annulePar", select: "prenom nom" },
      { path: "replanifications.par", select: "prenom nom" },
    ])
    .lean();
  if (!ticket) {
    res.status(404);
    throw new Error("Ticket introuvable");
  }

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="dossier_${ticket.numero}.pdf"`,
  );

  const doc = new PDFDocument({
    size: "A4",
    margin: M,
    info: {
      Title: `Dossier ${ticket.numero}`,
      Author: "Quincaillerie Caledonienne",
      Subject: `Dossier complet du ticket Infodis ${ticket.numero}`,
    },
  });
  doc.pipe(res);

  // ── Bandeau ────────────────────────────────────────────────────────────────
  doc.save().rect(0, 0, A4W, 92).fillColor(C.bleu).fill().restore();
  doc.font("Helvetica-Bold").fontSize(9).fillColor("#c7d2fe");
  doc.text("DOSSIER D'INTERVENTION INFODIS", M, 26, { width: LARGEUR });
  doc.font("Helvetica-Bold").fontSize(19).fillColor("#ffffff");
  doc.text(`${ticket.numero} - ${ticket.titre}`, M, 42, { width: LARGEUR });
  doc.y = 110;

  const titreSection = (t) => {
    if (doc.y > 741 - 40) doc.addPage();
    doc.moveDown(0.6);
    doc.font("Helvetica-Bold").fontSize(12.5).fillColor(C.bleu);
    doc.text(t, M, doc.y, { width: LARGEUR });
    doc.y += 2;
    doc
      .save()
      .lineWidth(1.4)
      .strokeColor(C.bleu)
      .moveTo(M, doc.y)
      .lineTo(M + 46, doc.y)
      .stroke()
      .restore();
    doc.y += 8;
  };

  const ligne = (etiquette, valeur) => {
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.gris);
    doc.text(etiquette, M, doc.y, { width: 150, continued: false });
    const yEtq = doc.y - doc.currentLineHeight();
    doc.font("Helvetica").fontSize(9.5).fillColor(C.texte);
    doc.text(String(valeur ?? "-"), M + 155, yEtq, { width: LARGEUR - 155, lineGap: 1.5 });
    doc.y += 3;
  };

  // ── Fiche ──────────────────────────────────────────────────────────────────
  titreSection("Fiche");
  ligne("Statut", LIBELLE_STATUT[ticket.statut] || ticket.statut);
  ligne("Priorite", LIBELLE_PRIORITE[ticket.priorite] || ticket.priorite);
  ligne(
    "Societe / site",
    `${ticket.entreprise?.nomComplet || ""} (${ticket.entreprise?.trigramme || ""})`,
  );
  ligne("Categorie", ticket.categorie || "-");
  ligne("Demandeur", ticket.demandeur || "-");
  ligne("Cree par", `${nomUser(ticket.createur)} le ${fmtDh(ticket.createdAt)}`);
  if (ticket.description) {
    doc.moveDown(0.3);
    doc.font("Helvetica-Bold").fontSize(9.5).fillColor(C.gris);
    doc.text("Description", M, doc.y);
    doc.font("Helvetica").fontSize(9.5).fillColor(C.texte);
    doc.text(ticket.description, M, doc.y + 2, {
      width: LARGEUR,
      align: "justify",
      lineGap: 2,
    });
  }

  // ── Deroulement ────────────────────────────────────────────────────────────
  titreSection("Deroulement");
  ligne(
    "Email a Infodis",
    ticket.emailCreation?.erreur
      ? `ECHEC : ${ticket.emailCreation.erreur}`
      : ticket.emailCreation?.envoyeLe
        ? `envoye le ${fmtDh(ticket.emailCreation.envoyeLe)}${
            ticket.emailCreation.testMode ? " (MODE TEST)" : ""
          } a ${ticket.emailCreation.destinataires.join(", ")}`
        : "non parti",
  );
  ligne(
    "Intervention prevue",
    ticket.dateIntervention
      ? `${fmtDh(ticket.dateIntervention)}${
          ticket.planifiePar ? ` - confirmee par ${nomUser(ticket.planifiePar)}` : ""
        }`
      : "jamais confirmee",
  );
  if (ticket.statut === "archive") {
    ligne(
      "Cloture",
      `${fmtDh(ticket.clotureLe)} par ${nomUser(ticket.cloturePar)} - temps : ${fmtTemps(
        ticket.tempsMinutes,
      )}${ticket.intervenant ? ` - intervenant : ${ticket.intervenant} (Infodis)` : ""}`,
    );
  }
  if (ticket.statut === "annule") {
    ligne("Annulation", `${fmtDh(ticket.annuleLe)} par ${nomUser(ticket.annulePar)}`);
  }

  // ── Reports ────────────────────────────────────────────────────────────────
  const reports = ticket.replanifications || [];
  if (reports.length) {
    titreSection(`Reports de la date d'intervention (${reports.length})`);
    reports.forEach((r, i) => {
      ligne(
        `Report ${i + 1}`,
        `du ${fmtDh(r.de)} au ${fmtDh(r.a)} - le ${fmtDh(r.le)} par ${
          r.parPrestataire ? `${nomUser(r.par)} (Infodis)` : nomUser(r.par)
        }`,
      );
    });
  }

  // ── Relances ───────────────────────────────────────────────────────────────
  const relances = ticket.relances || [];
  if (relances.length) {
    titreSection(`Relances automatiques envoyees a Infodis (${relances.length})`);
    relances.forEach((r, i) => {
      ligne(
        `Relance ${i + 1}`,
        r.erreur
          ? `ECHEC le ${fmtDh(r.envoyeLe)} : ${r.erreur}`
          : `${fmtDh(r.envoyeLe)}${r.testMode ? " (MODE TEST)" : ""} a ${r.destinataires.join(", ")}`,
      );
    });
  }

  // ── Pieces jointes ─────────────────────────────────────────────────────────
  const pjs = ticket.piecesJointes || [];
  if (pjs.length) {
    titreSection(`Pieces jointes (${pjs.length})`);
    pjs.forEach((pj) => {
      ligne(
        fmtDh(pj.createdAt),
        `${pj.fileName} (${pj.mimeType}, ${Math.round((pj.size || 0) / 1024)} Ko)`,
      );
    });
    doc.font("Helvetica-Oblique").fontSize(8.5).fillColor(C.grisClair);
    doc.text(
      "Les fichiers eux-memes restent consultables sur le ticket dans l'application.",
      M,
      doc.y + 2,
      { width: LARGEUR },
    );
    doc.y += 6;
  }

  // ── Echanges ───────────────────────────────────────────────────────────────
  const commentaires = ticket.commentaires || [];
  titreSection(`Echanges (${commentaires.length})`);
  if (!commentaires.length) {
    doc.font("Helvetica").fontSize(9.5).fillColor(C.grisClair);
    doc.text("Aucun echange sur ce ticket.", M, doc.y, { width: LARGEUR });
  }
  commentaires.forEach((c) => {
    // Mesurer le bloc pour ne pas couper une bulle en deux pages.
    doc.font("Helvetica").fontSize(9.5);
    const hTexte = doc.heightOfString(c.texte, { width: LARGEUR - 20, lineGap: 1.8 });
    if (doc.y + hTexte + 34 > 789) doc.addPage();

    const y0 = doc.y;
    doc
      .save()
      .rect(M, y0, LARGEUR, hTexte + 26)
      .fillColor(c.parPrestataire ? C.bleuPale : "#f4f4f5")
      .fill()
      .restore();
    doc
      .save()
      .rect(M, y0, 3, hTexte + 26)
      .fillColor(c.parPrestataire ? C.bleu : C.grisClair)
      .fill()
      .restore();
    doc.font("Helvetica-Bold").fontSize(8.5).fillColor(c.parPrestataire ? C.bleu : C.gris);
    doc.text(
      `${c.auteurNom || "?"}${c.parPrestataire ? " (Infodis)" : ""} - ${fmtDh(c.createdAt)}`,
      M + 10,
      y0 + 6,
      { width: LARGEUR - 20, lineBreak: false },
    );
    doc.font("Helvetica").fontSize(9.5).fillColor(C.texte);
    doc.text(c.texte, M + 10, y0 + 18, { width: LARGEUR - 20, lineGap: 1.8 });
    doc.y = y0 + hTexte + 32;
  });

  // ── Pied ───────────────────────────────────────────────────────────────────
  doc.moveDown(1);
  doc
    .save()
    .lineWidth(0.5)
    .strokeColor(C.trait)
    .moveTo(M, doc.y)
    .lineTo(M + LARGEUR, doc.y)
    .stroke()
    .restore();
  doc.font("Helvetica").fontSize(8).fillColor(C.grisClair);
  doc.text(
    `Dossier genere le ${fmtDh(new Date())} par ${nomUser(req.user)} - outil interne Quincaillerie Caledonienne`,
    M,
    doc.y + 6,
    { width: LARGEUR },
  );

  doc.end();
});

export { telechargerDossierTicket };
