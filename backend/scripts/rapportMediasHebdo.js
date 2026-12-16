#!/usr/bin/env node
// backend/scripts/rapportMediasHebdo.js
//
// RAPPORT HEBDOMADAIRE SUR LES MÉDIAS ARTICLES (16/12/2026, demande client) —
// envoyé le DIMANCHE SOIR à marketing@ et support@quincaillerie.nc.
//
// Il répond chaque semaine aux questions que se pose le service marketing :
//   · combien d'articles ont une photo, et quelle est la COUVERTURE du
//     catalogue (c'est l'indicateur à faire monter) ;
//   · combien de fiches techniques, notices, manuels, vues éclatées… ;
//   · combien de NOUVEAUX fichiers attendent d'être rangés dans les dossiers
//     source (signal : il faut relancer le rangement) ;
//   · combien de fichiers sont en QUARANTAINE, à trier à la main.
//
// ⚠️ Le script ne MODIFIE rien : il LIT les dossiers de médias, LIT les
// catalogues article.dbf (readMode "loose", règle du projet) et envoie un
// email. Aucune écriture, aucune suppression, aucune route touchée.
// AUTONOME : SMTP lu dans le .env, AUCUNE connexion Mongo — une tâche
// planifiée hebdomadaire aboutit donc même base injoignable (c'était le cas
// sur le poste de dev : résolution DNS SRV Atlas refusée).
//
// USAGE
//   node backend/scripts/rapportMediasHebdo.js                  # envoi réel
//   node backend/scripts/rapportMediasHebdo.js --apercu         # n'envoie PAS,
//                                                               # affiche le texte
//   node backend/scripts/rapportMediasHebdo.js --a=moi@x.nc     # destinataires
//   node backend/scripts/rapportMediasHebdo.js --de="Nom <a@b.nc>"  # expéditeur
//   node backend/scripts/rapportMediasHebdo.js --racine="D:\test_qctool"
//
// PLANIFICATION (dimanche 19 h), au choix — aucune de ces options ne touche
// l'application :
//   · Windows (poste 192.168.0.250, celui du print-agent) :
//       schtasks /create /tn "Rapport medias hebdo" /sc weekly /d SUN /st 19:00 ^
//         /tr "node \"<chemin>\backend\scripts\rapportMediasHebdo.js\""
//   · Linux (VPS) : 0 19 * * 0 cd /chemin && node backend/scripts/rapportMediasHebdo.js

import "../loadEnv.js";
import fs from "fs";
import path from "path";
import nodemailer from "nodemailer";
import { DBFFile } from "dbffile";

// Sociétés suivies : même mapping que rangerMediasSociete.js (source des
// médias + catalogue article.dbf). Ajouter une société ici la fait entrer
// dans le rapport.
const RACINE_RCOMMUN = "\\\\192.168.0.250\\Rcommun\\STOCK";
const RACINE_BASES = "\\\\192.168.0.250\\Bases";
const SOCIETES = {
  QC: {
    nom: "Quincaillerie Calédonienne",
    source: path.join(RACINE_RCOMMUN, "photos"),
    dbf: path.join(RACINE_BASES, "qc", "article.dbf"),
  },
  LD: {
    nom: "LD",
    source: path.join(RACINE_RCOMMUN, "photo_LD"),
    dbf: path.join(RACINE_BASES, "ld", "article.dbf"),
  },
  SIT: {
    nom: "SITEC",
    source: "\\\\192.168.1.252\\photos",
    dbf: path.join(RACINE_BASES, "sitec", "article.dbf"),
  },
};

const RACINE_MEDIAS_DEFAUT = "\\\\192.168.0.250\\qctool";
const DESTINATAIRES_DEFAUT = [
  "marketing@quincaillerie.nc",
  "support@quincaillerie.nc",
];

const EXT_IMAGES = new Set([".jpg", ".jpeg", ".jfif", ".png", ".webp", ".gif", ".bmp"]);
const EXT_DOCS = new Set([".pdf"]);

// ── Arguments ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const option = (nom) => {
  const t = args.find((a) => a.startsWith(`--${nom}=`));
  return t ? t.slice(nom.length + 3) : null;
};
const apercuSeul = args.includes("--apercu");
const racineCible = option("racine") || RACINE_MEDIAS_DEFAUT;
const destinataires = option("a")
  ? option("a").split(/[,;]+/).map((s) => s.trim()).filter(Boolean)
  : DESTINATAIRES_DEFAUT;

const racineMedias = path.join(racineCible, "medias");

// ── Utilitaires ─────────────────────────────────────────────────────────────
const n = (v) => new Intl.NumberFormat("fr-FR").format(v || 0);
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);

/** Fichiers d'un dossier (non récursif), sans erreur si absent. */
const fichiersDe = (dir) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => e.name);
  } catch {
    return [];
  }
};
/** Sous-dossiers d'un dossier. */
const sousDossiersDe = (dir) => {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
};

/** NART distincts couverts par une liste de noms « <NART>[_n].<ext> ». */
const nartsCouverts = (noms) => {
  const s = new Set();
  for (const nom of noms) {
    const base = path.basename(nom, path.extname(nom));
    s.add(base.replace(/_\d+$/, "").toUpperCase());
  }
  return s;
};

// ── Collecte par société ────────────────────────────────────────────────────
const analyserSociete = async (trig, cfg) => {
  const base = path.join(racineMedias, trig);
  const dossierPhotos = path.join(base, "photos");
  const dossierFiches = path.join(base, "fiches_techniques");

  const r = {
    trig,
    nom: cfg.nom,
    present: fs.existsSync(base),
    nbCatalogue: 0,
    photosRacine: 0,
    fichesRacine: 0,
    parType: [], // { dossier, type, n }
    quarantainePhotos: 0,
    quarantaineFiches: 0,
    articlesAvecPhoto: 0,
    articlesAvecFiche: 0,
    nouveauxSource: 0,
    sourceLisible: false,
    dernierRangement: null,
    erreur: "",
  };
  if (!r.present) return r;

  // Catalogue (lecture seule).
  const narts = new Set();
  try {
    const dbf = await DBFFile.open(cfg.dbf, { readMode: "loose" });
    const fiches = await dbf.readRecords(dbf.recordCount);
    for (const f of fiches) {
      const v = String(f.NART || "").trim().toUpperCase();
      if (v) narts.add(v);
    }
    r.nbCatalogue = narts.size;
  } catch (e) {
    r.erreur = `catalogue illisible (${e.message})`;
  }

  // Racines + sous-dossiers par type.
  const nomsPhotos = fichiersDe(dossierPhotos);
  const nomsFiches = fichiersDe(dossierFiches);
  r.photosRacine = nomsPhotos.length;
  r.fichesRacine = nomsFiches.length;

  const tousNomsPhotos = [...nomsPhotos];
  const tousNomsFiches = [...nomsFiches];

  for (const [dossier, type, cumul] of [
    [dossierPhotos, "photos", tousNomsPhotos],
    [dossierFiches, "fiches_techniques", tousNomsFiches],
  ]) {
    for (const sd of sousDossiersDe(dossier)) {
      const noms = fichiersDe(path.join(dossier, sd));
      if (sd === "_nart_inconnu") {
        if (type === "photos") r.quarantainePhotos = noms.length;
        else r.quarantaineFiches = noms.length;
        continue; // les noms d'origine ne couvrent aucun NART fiable
      }
      if (noms.length) {
        r.parType.push({ dossier: `${type}/${sd}`, n: noms.length });
        cumul.push(...noms);
      }
    }
  }

  // Couverture du catalogue.
  if (narts.size) {
    let avecPhoto = 0;
    for (const nart of nartsCouverts(tousNomsPhotos)) {
      if (narts.has(nart)) avecPhoto++;
    }
    let avecFiche = 0;
    for (const nart of nartsCouverts(tousNomsFiches)) {
      if (narts.has(nart)) avecFiche++;
    }
    r.articlesAvecPhoto = avecPhoto;
    r.articlesAvecFiche = avecFiche;
  }

  // Fichiers de la SOURCE non encore rangés : signal « il faut relancer le
  // rangement ». On compare les quantités de médias exploitables, pas les
  // noms (ils changent au rangement).
  const nomsSource = fichiersDe(cfg.source);
  if (nomsSource.length) {
    r.sourceLisible = true;
    const exploitables = nomsSource.filter((nom) => {
      const ext = path.extname(nom).toLowerCase();
      return EXT_IMAGES.has(ext) || EXT_DOCS.has(ext);
    }).length;
    const ranges =
      tousNomsPhotos.length +
      tousNomsFiches.length +
      r.quarantainePhotos +
      r.quarantaineFiches;
    r.nouveauxSource = Math.max(0, exploitables - ranges);
  }

  // Date du dernier rangement (dernier rapport déposé).
  const rapports = fichiersDe(path.join(base, "_rapports")).filter(
    (f) => !f.includes("SIMULATION"),
  );
  if (rapports.length) {
    let recent = 0;
    for (const f of rapports) {
      try {
        const t = fs.statSync(path.join(base, "_rapports", f)).mtimeMs;
        if (t > recent) recent = t;
      } catch {
        /* ignore */
      }
    }
    if (recent) r.dernierRangement = new Date(recent);
  }

  return r;
};

// ── Rendu HTML ──────────────────────────────────────────────────────────────
const construireHtml = (resultats, dateRapport) => {
  const totalPhotos = resultats.reduce(
    (s, r) => s + r.photosRacine + r.parType.filter((t) => t.dossier.startsWith("photos")).reduce((a, t) => a + t.n, 0),
    0,
  );
  const totalFiches = resultats.reduce(
    (s, r) => s + r.fichesRacine + r.parType.filter((t) => t.dossier.startsWith("fiches")).reduce((a, t) => a + t.n, 0),
    0,
  );
  const totalQuarantaine = resultats.reduce(
    (s, r) => s + r.quarantainePhotos + r.quarantaineFiches,
    0,
  );
  const totalNouveaux = resultats.reduce((s, r) => s + r.nouveauxSource, 0);

  const carte = (valeur, libelle, couleur) => `
    <td style="padding:14px 16px;background:#ffffff;border:1px solid #e3e8e3;border-radius:8px;text-align:center;">
      <div style="font-size:24px;font-weight:700;color:${couleur};line-height:1.1;">${valeur}</div>
      <div style="font-size:11px;color:#5d675c;text-transform:uppercase;letter-spacing:.06em;margin-top:5px;">${libelle}</div>
    </td>`;

  const lignes = resultats
    .map((r) => {
      if (!r.present) {
        return `<tr><td colspan="6" style="padding:10px 12px;border-bottom:1px solid #e3e8e3;color:#a05a0a;">
          <b>${r.trig}</b> — aucun dossier de médias (société pas encore rangée)</td></tr>`;
      }
      const photos =
        r.photosRacine +
        r.parType.filter((t) => t.dossier.startsWith("photos")).reduce((a, t) => a + t.n, 0);
      const fiches =
        r.fichesRacine +
        r.parType.filter((t) => t.dossier.startsWith("fiches")).reduce((a, t) => a + t.n, 0);
      const couv = pct(r.articlesAvecPhoto, r.nbCatalogue);
      const couleurCouv = couv >= 60 ? "#1f7a5c" : couv >= 30 ? "#a05a0a" : "#b3261e";
      const quarantaine = r.quarantainePhotos + r.quarantaineFiches;
      return `<tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;"><b>${r.trig}</b><br>
          <span style="font-size:11px;color:#5d675c;">${r.nom}</span></td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;text-align:right;">${n(r.nbCatalogue)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;text-align:right;">${n(photos)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;text-align:right;">${n(fiches)}</td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;text-align:right;font-weight:700;color:${couleurCouv};">
          ${couv} %<br><span style="font-weight:400;font-size:11px;color:#5d675c;">${n(r.articlesAvecPhoto)} art.</span></td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3e8e3;text-align:right;">
          ${quarantaine ? `<span style="color:#a05a0a;font-weight:700;">${n(quarantaine)}</span>` : "0"}</td>
      </tr>`;
    })
    .join("");

  const detailsTypes = resultats
    .filter((r) => r.parType.length)
    .map(
      (r) => `<li style="margin-bottom:4px;"><b>${r.trig}</b> — ${r.parType
        .map((t) => `${t.dossier.replace("fiches_techniques/", "")} : ${n(t.n)}`)
        .join(" · ")}</li>`,
    )
    .join("");

  const actions = [];
  if (totalNouveaux > 0) {
    actions.push(
      `<b>${n(totalNouveaux)} nouveau(x) fichier(s)</b> déposé(s) dans les dossiers source ne sont pas encore rangés — un passage du rangement est à prévoir.`,
    );
  }
  if (totalQuarantaine > 0) {
    actions.push(
      `<b>${n(totalQuarantaine)} fichier(s) en quarantaine</b> (<code>_nart_inconnu</code>) : leur code article n'existe pas au catalogue. À corriger ou supprimer à la main — le détail nominatif est dans le dossier <code>_rapports</code> de chaque société.`,
    );
  }
  if (!actions.length) actions.push("Rien à signaler : aucun fichier en attente.");

  return `<!doctype html>
<html lang="fr"><body style="margin:0;padding:0;background:#f4f6f4;font-family:Segoe UI,Helvetica,Arial,sans-serif;color:#20261f;">
<div style="max-width:760px;margin:0 auto;padding:24px 16px;">

  <div style="background:#1f7a5c;color:#ffffff;padding:18px 22px;border-radius:10px 10px 0 0;">
    <div style="font-size:19px;font-weight:700;">Photos & fiches techniques — rapport hebdomadaire</div>
    <div style="font-size:12px;opacity:.9;margin-top:3px;">${dateRapport}</div>
  </div>

  <div style="background:#ffffff;border:1px solid #e3e8e3;border-top:0;padding:20px 22px;border-radius:0 0 10px 10px;">

    <table role="presentation" width="100%" style="border-collapse:separate;border-spacing:8px 0;margin-bottom:18px;">
      <tr>
        ${carte(n(totalPhotos), "photos", "#1f7a5c")}
        ${carte(n(totalFiches), "fiches techniques", "#1f7a5c")}
        ${carte(n(totalNouveaux), "à ranger", totalNouveaux ? "#a05a0a" : "#5d675c")}
        ${carte(n(totalQuarantaine), "à trier", totalQuarantaine ? "#a05a0a" : "#5d675c")}
      </tr>
    </table>

    <h2 style="font-size:14px;margin:0 0 8px;color:#20261f;">Par société</h2>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:13px;">
      <tr style="background:#eef3ef;">
        <th align="left" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">Société</th>
        <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">Articles</th>
        <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">Photos</th>
        <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">Fiches</th>
        <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">Couverture</th>
        <th align="right" style="padding:8px 12px;font-size:11px;text-transform:uppercase;letter-spacing:.05em;color:#5d675c;">À trier</th>
      </tr>
      ${lignes}
    </table>
    <p style="font-size:11px;color:#5d675c;margin:8px 0 18px;">
      <b>Couverture</b> = part des articles du catalogue qui ont au moins une photo.
      C'est l'indicateur à faire progresser.
    </p>

    ${
      detailsTypes
        ? `<h2 style="font-size:14px;margin:0 0 8px;color:#20261f;">Documents rangés par nature</h2>
    <ul style="font-size:12px;color:#20261f;margin:0 0 18px;padding-left:18px;">${detailsTypes}</ul>`
        : ""
    }

    <h2 style="font-size:14px;margin:0 0 8px;color:#20261f;">À faire</h2>
    <ul style="font-size:13px;margin:0;padding-left:18px;">
      ${actions.map((a) => `<li style="margin-bottom:6px;">${a}</li>`).join("")}
    </ul>

    <p style="font-size:11px;color:#5d675c;margin-top:22px;border-top:1px solid #e3e8e3;padding-top:12px;">
      Rapport automatique — dossier des médias : <code>${racineMedias}</code>.
      Le mode d'emploi des dossiers se trouve dans <code>medias\\README.txt</code>.
      Les photos d'origine ne sont jamais modifiées.
    </p>
  </div>
</div></body></html>`;
};

// Version texte (clients mail qui n'affichent pas le HTML).
const construireTexte = (resultats, dateRapport) => {
  const l = [`PHOTOS & FICHES TECHNIQUES — RAPPORT HEBDOMADAIRE`, dateRapport, ""];
  for (const r of resultats) {
    if (!r.present) {
      l.push(`${r.trig} : aucun dossier de médias (pas encore rangée)`);
      continue;
    }
    const photos =
      r.photosRacine +
      r.parType.filter((t) => t.dossier.startsWith("photos")).reduce((a, t) => a + t.n, 0);
    const fiches =
      r.fichesRacine +
      r.parType.filter((t) => t.dossier.startsWith("fiches")).reduce((a, t) => a + t.n, 0);
    l.push(
      `${r.trig} (${r.nom})`,
      `   catalogue : ${n(r.nbCatalogue)} articles`,
      `   photos : ${n(photos)}  ·  fiches techniques : ${n(fiches)}`,
      `   couverture photo : ${pct(r.articlesAvecPhoto, r.nbCatalogue)} % (${n(r.articlesAvecPhoto)} articles)`,
      `   à ranger : ${n(r.nouveauxSource)}  ·  à trier (_nart_inconnu) : ${n(
        r.quarantainePhotos + r.quarantaineFiches,
      )}`,
      "",
    );
  }
  l.push(`Dossier des médias : ${racineMedias}`);
  return l.join("\n");
};

// ── Exécution ───────────────────────────────────────────────────────────────
const dateRapport = new Date().toLocaleString("fr-FR", {
  weekday: "long",
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

console.log(`\nRapport médias — ${dateRapport}`);
console.log(`Dossier : ${racineMedias}\n`);

if (!fs.existsSync(racineMedias)) {
  console.error(`❌ Dossier des médias introuvable : ${racineMedias}`);
  process.exit(1);
}

const resultats = [];
for (const [trig, cfg] of Object.entries(SOCIETES)) {
  process.stdout.write(`  ${trig}… `);
  // eslint-disable-next-line no-await-in-loop
  const r = await analyserSociete(trig, cfg);
  resultats.push(r);
  console.log(
    r.present
      ? `${n(r.photosRacine)} photos · couverture ${pct(r.articlesAvecPhoto, r.nbCatalogue)} %` +
          (r.erreur ? ` (⚠️ ${r.erreur})` : "")
      : "pas de dossier",
  );
}

const html = construireHtml(resultats, dateRapport);
const texte = construireTexte(resultats, dateRapport);

if (apercuSeul) {
  console.log("\n──────── APERÇU (aucun email envoyé) ────────\n");
  console.log(texte);
  process.exit(0);
}

// ── Envoi ───────────────────────────────────────────────────────────────────
// SMTP lu directement dans le .env (mêmes variables que l'application) : le
// script reste ainsi AUTONOME — pas de connexion Mongo, donc une tâche
// planifiée hebdomadaire aboutit même si la base est injoignable. Les
// surcharges SMTP de l'écran /admin/smtp ne s'appliquent donc pas ici : si un
// jour ce rapport doit partir d'une autre adresse, renseigner SMTP_* ou passer
// --de="Nom <adresse>".
const smtp = {
  host: process.env.SMTP_HOST || "",
  port: Number(process.env.SMTP_PORT) || 465,
  secure: String(process.env.SMTP_SECURE || "true").toLowerCase() !== "false",
  user: process.env.SMTP_USER || "",
  pass: process.env.SMTP_PASSWORD || "",
};
if (!smtp.host || !smtp.user) {
  console.error(
    "❌ Configuration SMTP absente du .env (SMTP_HOST / SMTP_USER). Aucun envoi.",
  );
  process.exit(1);
}

const expediteur =
  option("de") ||
  `${process.env.SMTP_FROM_NAME || "Rapports"} <${smtp.user}>`;

try {
  const transporteur = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.secure,
    auth: { user: smtp.user, pass: smtp.pass },
  });

  // Vérification de la connexion AVANT l'envoi : distingue un problème de
  // serveur/identifiants d'un problème de remise.
  await transporteur.verify();
  console.log(`\n  SMTP joignable : ${smtp.host}:${smtp.port}`);

  const info = await transporteur.sendMail({
    from: expediteur,
    to: destinataires.join(", "),
    subject: `Photos & fiches techniques — rapport du ${new Date().toLocaleDateString("fr-FR")}`,
    html,
    text: texte,
  });

  // ⚠️ Détail de la remise : un envoi « réussi » signifie seulement que le
  // serveur a ACCEPTÉ le message. Les adresses listées dans `rejected` ne
  // recevront rien, et une adresse acceptée peut encore finir en indésirable
  // ou rebondir après coup (le rebond part alors vers l'expéditeur).
  console.log(`\n✔ Message accepté par le serveur`);
  console.log(`   de        : ${expediteur}`);
  console.log(`   acceptés  : ${(info.accepted || []).join(", ") || "(aucun)"}`);
  if ((info.rejected || []).length) {
    console.log(`   ⚠️ REJETÉS : ${info.rejected.join(", ")}`);
  }
  console.log(`   messageId : ${info.messageId || "(non fourni)"}`);
  console.log(`   réponse   : ${String(info.response || "").trim()}`);
  console.log(
    `\n   ⓘ Si le message n'arrive pas : vérifier les indésirables, puis\n` +
      `     l'alignement SPF/DKIM — l'expéditeur est « ${smtp.user} » (domaine\n` +
      `     ${smtp.user.split("@")[1]}) alors que les destinataires sont en\n` +
      `     @quincaillerie.nc. Un rebond éventuel arrive sur ${smtp.user}.`,
  );
} catch (e) {
  console.error(`\n❌ Envoi impossible : ${e.message}`);
  process.exit(1);
}
process.exit(0);
