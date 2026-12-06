// backend/services/instrumentationInventaireService.js
//
// INSTRUMENTATION LÉGÈRE DU MODULE INVENTAIRE (audit perf 07/12/2026).
//
// Trois sondes, toutes passives (aucun changement de comportement métier,
// aucune donnée sensible journalisée — jamais de contenu de ligne, seulement
// des durées, des codes de route et le bipId de corrélation déjà anonyme) :
//
// 1. Sonde d'EVENT LOOP (perf_hooks.monitorEventLoopDelay) : un résumé par
//    minute (p50/p99/max) + une alerte immédiate quand un tour de boucle
//    dépasse SEUIL_BLOCAGE_MS. C'est elle qui matérialise les gels globaux
//    (réindexage du cache articles, fs.*Sync sur partage, gros scans DBF)
//    que TOUS les collecteurs subissent en même temps.
//
// 2. CHRONO PAR REQUÊTE sur les routes du collecteur : durée totale,
//    taille de la réponse, requêtes simultanées en vol. Log immédiat au-delà
//    de SEUIL_REQUETE_LENTE_MS (avec le bipId envoyé par l'app : il permet de
//    suivre LE même bip du collecteur jusqu'au serveur), résumé agrégé par
//    minute sinon (p50/p95/max par route).
//
// 3. Compteur d'OPÉRATIONS EN VOL : combien de requêtes inventaire sont en
//    cours au même instant — la file d'attente se lit directement dedans.
//
// Tous les logs sont préfixés [InstrInv] pour un grep facile :
//   pm2 logs | grep InstrInv      (prod)
//
// Volontairement AUCUNE dépendance, AUCUNE écriture disque/Mongo.

import { monitorEventLoopDelay } from "perf_hooks";

const SEUIL_BLOCAGE_MS = 250; // tour d'event loop anormalement long
const SEUIL_REQUETE_LENTE_MS = 500; // requête collecteur anormalement lente
const PERIODE_RESUME_MS = 60 * 1000;

// ───────────────────────── 1. Event loop ─────────────────────────

let histogramme = null;
let sondeTick = null;

export const demarrerSondeEventLoop = () => {
  if (histogramme) return; // déjà démarrée (print-agent, tests…)
  histogramme = monitorEventLoopDelay({ resolution: 20 });
  histogramme.enable();

  // Détection immédiate des gros blocages : un setInterval court dont on
  // mesure le retard réel. Peu coûteux (1 réveil / 50 ms).
  let attendu = Date.now() + 50;
  sondeTick = setInterval(() => {
    const retard = Date.now() - attendu;
    attendu = Date.now() + 50;
    if (retard > SEUIL_BLOCAGE_MS) {
      console.warn(
        `[InstrInv] EVENT LOOP BLOQUÉ ~${retard} ms — pendant ce temps AUCUN bip d'AUCUN collecteur n'est servi`,
      );
    }
  }, 50);
  if (sondeTick.unref) sondeTick.unref();

  const resume = setInterval(() => {
    const ms = (n) => Math.round(n / 1e6);
    console.log(
      `[InstrInv] event-loop 60s: p50=${ms(histogramme.percentile(50))}ms ` +
        `p99=${ms(histogramme.percentile(99))}ms max=${ms(histogramme.max)}ms ` +
        `| requêtes inventaire en vol: ${enVol}`,
    );
    histogramme.reset();
  }, PERIODE_RESUME_MS);
  if (resume.unref) resume.unref();
};

// ───────────────────── 2+3. Chrono des routes collecteur ─────────────────────

let enVol = 0;
let maxEnVol = 0;
// stats par route "METHODE chemin-normalisé" → tableau de durées (fenêtre 1 min)
const fenetres = new Map();

// Normalise /api/inventaires-collecte/65ab.../lignes → :id/lignes
const normaliserChemin = (req) => {
  const base = req.baseUrl || "";
  const chemin = (req.route && req.route.path) || req.path || "";
  return `${req.method} ${base}${chemin}`.replace(
    /[0-9a-f]{24}/gi,
    ":id",
  );
};

const pct = (tableau, p) => {
  if (!tableau.length) return 0;
  const tri = [...tableau].sort((a, b) => a - b);
  return tri[Math.min(tri.length - 1, Math.floor((p / 100) * tri.length))];
};

/**
 * Middleware à monter sur les routeurs du collecteur
 * (inventaires-collecte, bipage-collecte). Jamais bloquant.
 */
export const chronoInventaire = (req, res, next) => {
  const debut = process.hrtime.bigint();
  enVol += 1;
  if (enVol > maxEnVol) maxEnVol = enVol;

  res.on("finish", () => {
    enVol -= 1;
    const dureeMs = Number(process.hrtime.bigint() - debut) / 1e6;
    const cle = normaliserChemin(req);

    let fen = fenetres.get(cle);
    if (!fen) {
      fen = [];
      fenetres.set(cle, fen);
    }
    fen.push(dureeMs);

    if (dureeMs > SEUIL_REQUETE_LENTE_MS) {
      // bipId = identifiant de corrélation posé par l'app (déjà anonyme).
      const bipId =
        (req.body && req.body.bipId) || req.get("x-bip-id") || "-";
      const taille = res.getHeader("content-length") || "?";
      console.warn(
        `[InstrInv] LENT ${Math.round(dureeMs)} ms ${cle} ` +
          `statut=${res.statusCode} taille=${taille}o bipId=${bipId} enVol=${enVol + 1}`,
      );
    }
  });

  next();
};

// Résumé agrégé des routes, une ligne par minute et par route active.
const resumeRoutes = setInterval(() => {
  for (const [cle, durees] of fenetres) {
    if (!durees.length) continue;
    console.log(
      `[InstrInv] ${cle}: n=${durees.length} p50=${Math.round(pct(durees, 50))}ms ` +
        `p95=${Math.round(pct(durees, 95))}ms max=${Math.round(Math.max(...durees))}ms ` +
        `maxEnVol=${maxEnVol}`,
    );
    durees.length = 0;
  }
  maxEnVol = enVol;
}, PERIODE_RESUME_MS);
if (resumeRoutes.unref) resumeRoutes.unref();
