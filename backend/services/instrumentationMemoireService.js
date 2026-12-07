// backend/services/instrumentationMemoireService.js
//
// INSTRUMENTATION MÉMOIRE AGRÉGÉE (phase 05 SEXIES, 07/12/2026).
// Une ligne de log [InstrMem] toutes les PERIODE_MS : mémoire du process
// (process.memoryUsage — un appel système, pas de parcours d'objets, pas de
// GC forcé) + nombre d'ENTRÉES par cache et chargements en cours (lecture des
// .size des Maps déjà exposées par les singletons — O(1), jamais le contenu).
// Logs internes uniquement (pm2), rien n'est exposé par une route.
//   pm2 logs | grep InstrMem
import articleCacheService from "./articleService.js";
import factureCacheService from "./factureCacheService.js";
import proformaCacheService from "./proformaCacheService.js";
import clientCacheService from "./clientCacheService.js";
import fournissCacheService from "./fournissCacheService.js";

const PERIODE_MS = 5 * 60 * 1000;
const Mo = (o) => Math.round(o / 1048576);

const taille = (svc, prop = "cache") => {
  try {
    const m = svc && svc[prop];
    return m && typeof m.size === "number" ? m.size : -1;
  } catch {
    return -1;
  }
};

export const demarrerInstrumentationMemoire = () => {
  const tick = () => {
    try {
      const m = process.memoryUsage();
      const caches =
        `articles=${taille(articleCacheService)} ` +
        `factures=${taille(factureCacheService)} ` +
        `proformas=${taille(proformaCacheService)} ` +
        `clients=${taille(clientCacheService)} ` +
        `fourniss=${taille(fournissCacheService)}`;
      const enCours =
        taille(articleCacheService, "loadingLocks") +
        taille(factureCacheService, "loadingLocks") +
        taille(proformaCacheService, "loadingLocks");
      console.log(
        `[InstrMem] rss=${Mo(m.rss)}Mo heapUsed=${Mo(m.heapUsed)}Mo ` +
          `heapTotal=${Mo(m.heapTotal)}Mo external=${Mo(m.external)}Mo ` +
          `arrayBuffers=${Mo(m.arrayBuffers)}Mo | entrées: ${caches} | ` +
          `chargements en cours=${Math.max(0, enCours)}`,
      );
    } catch {
      /* l'instrumentation ne doit jamais casser le serveur */
    }
  };
  const h = setInterval(tick, PERIODE_MS);
  if (h.unref) h.unref();
  setTimeout(tick, 30 * 1000); // première photo peu après le boot
};
