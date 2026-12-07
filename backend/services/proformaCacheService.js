// backend/services/proformaCacheService.js
import { DBFFile } from "dbffile";
import path from "path";
import fs from "fs";
import articleCacheService from "./articleService.js";

// Seuil du code client (TIERS) à partir duquel un compte est considéré INTERNE.
const SEUIL_TIERS_INTERNE = 9900;

/**
 * Service de cache pour les proformas DBF (entêtes + détails)
 * Deux fichiers : proforma.dbf (entêtes) et prodet.dbf (lignes détail)
 * Liaison prodet <-> article via NART
 * Liaison prodet <-> proforma via NUMFACT
 *
 * Structure proforma.dbf :
 * NUMFACT(C:7), DATFACT(D:8), TIERS(N:4.0), NOM(C:30), TEXTE(C:60),
 * REPRES(N:2.0), MONTANT(N:8.0), DATCHANT(D:8),
 * MAILING1-5(C:70), ETAT(N:1.0)
 *
 * Structure prodet.dbf :
 * NUMFACT(C:7), NART(C:6), DESIGN(C:50), QTE(N:9.3), PVTE(N:11.2),
 * PREV(N:11.2), POURC(N:3.0), DTVA(N:5.2), CLIENT(C:4), NL(N:8.3),
 * COMPOSE(C:2), NONIMP(C:1), PVTTC(N:8.0), NUMSERIE(C:40), GARANTIE(C:10)
 *
 * Si NART est vide ou contient "!" => ligne de commentaire (pas un article)
 */
class ProformaCacheService {
  constructor() {
    // Cache principal : Map<nomDossierDBF, CacheEntry>
    this.cache = new Map();
    // Durée de validité du cache (5 minutes)
    this.cacheTTL = 5 * 60 * 1000;
    // Locks pour éviter les chargements multiples simultanés
    this.loadingLocks = new Map();
  }

  /**
   * Safe trim pour les valeurs
   */
  safeTrim(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value.trim();
    return String(value).trim();
  }

  /**
   * Parse une date DBF en objet Date
   */
  parseDate(dateValue) {
    if (!dateValue) return null;
    if (dateValue instanceof Date) {
      // Vérifier que la date est valide
      if (isNaN(dateValue.getTime())) return null;
      return dateValue;
    }
    if (typeof dateValue === "string" && dateValue.length === 8) {
      const year = parseInt(dateValue.substring(0, 4));
      const month = parseInt(dateValue.substring(4, 6)) - 1;
      const day = parseInt(dateValue.substring(6, 8));
      const d = new Date(year, month, day);
      return isNaN(d.getTime()) ? null : d;
    }
    if (typeof dateValue === "string") {
      const parsed = new Date(dateValue);
      return isNaN(parsed.getTime()) ? null : parsed;
    }
    if (typeof dateValue === "number") {
      if (dateValue > 19000000 && dateValue < 30000000) {
        const str = dateValue.toString();
        const year = parseInt(str.substring(0, 4));
        const month = parseInt(str.substring(4, 6)) - 1;
        const day = parseInt(str.substring(6, 8));
        const d = new Date(year, month, day);
        return isNaN(d.getTime()) ? null : d;
      }
      const d = new Date(dateValue);
      return isNaN(d.getTime()) ? null : d;
    }
    return null;
  }

  /**
   * Détermine si une ligne prodet est un commentaire
   * Règle : NART vide ou contenant "!" => commentaire
   */
  isCommentLine(record) {
    const nart = this.safeTrim(record.NART);
    return nart === "" || nart.includes("!");
  }

  /**
   * Tokenize une chaîne pour l'indexation/recherche
   */
  tokenize(str) {
    return str
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 0);
  }

  /**
   * Indexe UNE entête de proforma (phase 05 QUINQUIES, 07/12/2026) : règles
   * champ par champ STRICTEMENT identiques à l'ancienne passe unique
   * `createCacheEntry` — mêmes index, mêmes clés, même ordre d'insertion
   * (celui du fichier). `idx` = position dans `proformaRecords`.
   */
  indexerEntete(ix, record, idx) {
    const numfact = this.safeTrim(record.NUMFACT);

    // Index NUMFACT
    if (numfact) {
      ix.indexByNumfact.set(numfact, idx);
    }

    // Index TIERS
    const tiers = record.TIERS;
    if (tiers !== undefined && tiers !== null) {
      const tiersKey = tiers.toString();
      if (!ix.indexByTiers.has(tiersKey)) {
        ix.indexByTiers.set(tiersKey, []);
      }
      ix.indexByTiers.get(tiersKey).push(idx);
    }

    // Index REPRES
    const repres = record.REPRES;
    if (repres !== undefined && repres !== null) {
      const represKey = repres.toString();
      if (!ix.indexByRepres.has(represKey)) {
        ix.indexByRepres.set(represKey, []);
      }
      ix.indexByRepres.get(represKey).push(idx);
    }

    // Index ETAT
    const etat = record.ETAT;
    if (etat !== undefined && etat !== null) {
      const etatKey = etat.toString();
      if (!ix.indexByEtat.has(etatKey)) {
        ix.indexByEtat.set(etatKey, []);
      }
      ix.indexByEtat.get(etatKey).push(idx);
    }

    // Index de recherche textuelle
    const fieldsToIndex = [record.NUMFACT, record.NOM, record.TEXTE];
    fieldsToIndex.forEach((field) => {
      if (field) {
        const tokens = this.tokenize(field.toString());
        tokens.forEach((token) => {
          if (token.length >= 2) {
            if (!ix.searchIndex.has(token)) {
              ix.searchIndex.set(token, new Set());
            }
            ix.searchIndex.get(token).add(idx);
          }
        });
      }
    });
  }

  /**
   * Vérifie si le cache est valide (vérifie les deux fichiers DBF).
   * Phase 05 QUINQUIES : asynchrone (fs.promises) — les deux `statSync`
   * traversaient le partage réseau en bloquant l'event loop À CHAQUE accès au
   * cache, sur le chemin chaud de tous les consommateurs. Mêmes règles de
   * fraîcheur (TTL inchangé puis mtime des deux fichiers, fichier illisible =
   * invalide) ; appelée uniquement par getProformas — et le verrou
   * single-flight y est posé SANS await entre sa vérification et sa pose,
   * donc aucune nouvelle course (deux appels concurrents voyant le cache
   * invalide : le premier pose le verrou, le second attend, comme avant).
   */
  async isCacheValid(cacheEntry, proformaDbfPath, prodetDbfPath) {
    if (!cacheEntry) return false;

    // Vérifier le TTL
    if (Date.now() - cacheEntry.loadedAt > this.cacheTTL) {
      return false;
    }

    // Vérifier si proforma.dbf ou prodet.dbf a été modifié (deux stats en
    // parallèle : deux fichiers distincts, comme les deux statSync d'avant).
    try {
      const [statsProforma, statsProdet] = await Promise.all([
        fs.promises.stat(proformaDbfPath),
        fs.promises.stat(prodetDbfPath),
      ]);
      if (
        statsProforma.mtime.getTime() !==
        cacheEntry.lastModifiedProforma.getTime()
      ) {
        return false;
      }
      if (
        statsProdet.mtime.getTime() !== cacheEntry.lastModifiedProdet.getTime()
      ) {
        return false;
      }
    } catch {
      return false;
    }

    return true;
  }

  /**
   * Charge ou récupère du cache les proformas d'une entreprise
   */
  async getProformas(entreprise) {
    const cacheKey = entreprise.nomDossierDBF;
    const basePath = path.join(entreprise.cheminBase, entreprise.nomDossierDBF);
    const proformaDbfPath = path.join(basePath, "proforma.dbf");
    const prodetDbfPath = path.join(basePath, "prodet.dbf");

    // Vérifier le cache
    const cached = this.cache.get(cacheKey);
    if (await this.isCacheValid(cached, proformaDbfPath, prodetDbfPath)) {
      return cached;
    }

    // Éviter les chargements multiples simultanés.
    // ⚠️ Aucun `await` entre le `has()` ci-dessous et le `set()` du verrou :
    // la pose reste atomique vis-à-vis de l'event loop (single-flight intact).
    if (this.loadingLocks.has(cacheKey)) {
      await this.loadingLocks.get(cacheKey);
      return this.cache.get(cacheKey);
    }

    // Créer un lock pour ce chargement
    let resolveLock;
    const lockPromise = new Promise((resolve) => {
      resolveLock = resolve;
    });
    this.loadingLocks.set(cacheKey, lockPromise);

    try {
      console.log(`[ProformaCache] Chargement du cache pour ${cacheKey}...`);
      const startTime = Date.now();

      // Contrôles d'existence asynchrones (phase 05 QUINQUIES — les
      // existsSync traversaient le partage en bloquant) : mêmes messages
      // d'erreur qu'avant.
      await fs.promises.stat(proformaDbfPath).catch(() => {
        throw new Error(`Fichier proforma.dbf non trouvé: ${proformaDbfPath}`);
      });
      await fs.promises.stat(prodetDbfPath).catch(() => {
        throw new Error(`Fichier prodet.dbf non trouvé: ${prodetDbfPath}`);
      });

      // ════════ PHASE 05 QUINQUIES (07/12/2026) — LECTURE PAR LOTS ════════
      // L'ancien code faisait DEUX readRecords() SANS argument en parallèle :
      // 84 000 entêtes + 1 180 000 lignes de détail matérialisées d'un coup
      // (double tableau brut + indexation en un bloc synchrone de 1,26 M
      // itérations — audit 05 BIS). Désormais : lecture séquentielle par lots
      // (usage prévu par dbffile), indexation des entêtes AU FIL DE L'EAU
      // (indexerEntete : mêmes règles, mêmes index, même ordre), lignes de
      // détail groupées DIRECTEMENT dans prodetByNumfact (même règle : les
      // lignes sans NUMFACT sont comptées mais non groupées, comme avant), et
      // l'event loop est CÉDÉ entre les lots. Le tableau global
      // `prodetRecords` n'est PLUS conservé : aucun consommateur ne le lisait
      // (vérifié sur tout le backend — seule getStats affichait sa longueur,
      // remplacée par le compteur `prodetCount`, valeur identique). La
      // publication reste ATOMIQUE (un seul cache.set final ; un échec en
      // cours de route laisse l'ancienne entrée servie) et le single-flight
      // est inchangé. readMode:"loose" : tolère les entêtes DBF non conformes
      // (ex. noms de champs dupliqués comme « NOM » chez certaines sociétés —
      // bricowell — sinon dbffile lève « Duplicate field name: 'NOM' »).
      // Tailles héritées du banc 05 TER (même compromis pic/gels/nb
      // d'ouvertures), surchargeables sans redéploiement.
      const LOT_ENTETES =
        Number(process.env.PROFORMA_CACHE_LOT_ENTETES) || 10000;
      const LOT_DETAILS =
        Number(process.env.PROFORMA_CACHE_LOT_DETAILS) || 20000;

      const ix = {
        indexByNumfact: new Map(),
        indexByTiers: new Map(),
        indexByRepres: new Map(),
        indexByEtat: new Map(),
        searchIndex: new Map(),
      };
      const proformaRecords = [];
      const prodetByNumfact = new Map();
      let prodetCount = 0;

      const proformaDbf = await DBFFile.open(proformaDbfPath, {
        readMode: "loose",
      });
      for (;;) {
        const lot = await proformaDbf.readRecords(LOT_ENTETES);
        if (!lot.length) break;
        for (const record of lot) {
          const idx = proformaRecords.length;
          proformaRecords.push(record);
          this.indexerEntete(ix, record, idx);
        }
        // Céder la main : les requêtes en attente passent entre deux lots.
        await new Promise((resolve) => setImmediate(resolve));
      }

      const prodetDbf = await DBFFile.open(prodetDbfPath, {
        readMode: "loose",
      });
      for (;;) {
        const lot = await prodetDbf.readRecords(LOT_DETAILS);
        if (!lot.length) break;
        for (const record of lot) {
          prodetCount += 1;
          const numfact = this.safeTrim(record.NUMFACT);
          if (numfact) {
            if (!prodetByNumfact.has(numfact)) {
              prodetByNumfact.set(numfact, []);
            }
            prodetByNumfact.get(numfact).push(record);
          }
        }
        await new Promise((resolve) => setImmediate(resolve));
      }

      const [statsProforma, statsProdet] = await Promise.all([
        fs.promises.stat(proformaDbfPath),
        fs.promises.stat(prodetDbfPath),
      ]);

      const proformaDbfInfo = {
        path: proformaDbfPath,
        recordCount: proformaDbf.recordCount,
        fileSize: statsProforma.size,
        lastModified: statsProforma.mtime,
        fields: proformaDbf.fields,
      };

      const prodetDbfInfo = {
        path: prodetDbfPath,
        recordCount: prodetDbf.recordCount,
        fileSize: statsProdet.size,
        lastModified: statsProdet.mtime,
        fields: prodetDbf.fields,
      };

      const cacheEntry = {
        proformaRecords,
        prodetCount,
        proformaDbfInfo,
        prodetDbfInfo,
        ...ix,
        prodetByNumfact,
        loadedAt: Date.now(),
        lastModifiedProforma: proformaDbfInfo.lastModified,
        lastModifiedProdet: prodetDbfInfo.lastModified,
      };
      this.cache.set(cacheKey, cacheEntry);

      const loadTime = Date.now() - startTime;
      console.log(
        `[ProformaCache] Cache chargé pour ${cacheKey}: ${proformaRecords.length} proformas, ${prodetCount} lignes détail en ${loadTime}ms (par lots de ${LOT_ENTETES}/${LOT_DETAILS}, event loop cédé entre les lots)`,
      );

      return cacheEntry;
    } finally {
      this.loadingLocks.delete(cacheKey);
      resolveLock();
    }
  }

  /**
   * Recherche d'une proforma par NUMFACT - O(1)
   */
  async findByNumfact(entreprise, numfact) {
    const cache = await this.getProformas(entreprise);
    const numfactNormalized = numfact.trim();
    const idx = cache.indexByNumfact.get(numfactNormalized);
    return idx !== undefined ? cache.proformaRecords[idx] : null;
  }

  /**
   * Récupérer les lignes détail d'une proforma par NUMFACT - O(1)
   * Enrichit chaque ligne avec les infos article complètes
   */
  async getProdetByNumfact(entreprise, numfact) {
    const cache = await this.getProformas(entreprise);
    const numfactNormalized = numfact.trim();
    const lignes = cache.prodetByNumfact.get(numfactNormalized) || [];

    // Enrichir chaque ligne avec les infos article
    const lignesEnrichies = await Promise.all(
      lignes.map(async (ligne) => {
        const isComment = this.isCommentLine(ligne);
        const nart = this.safeTrim(ligne.NART);

        let articleInfo = null;
        if (!isComment && nart) {
          try {
            articleInfo = await articleCacheService.findByNart(entreprise, nart);
          } catch (error) {
            console.warn(
              `[ProformaCache] Impossible de charger l'article ${nart}: ${error.message}`,
            );
          }
        }

        return {
          ...ligne,
          _isComment: isComment,
          _articleInfo: articleInfo,
        };
      }),
    );

    return lignesEnrichies;
  }

  /**
   * Recherche paginée de proformas avec filtres
   * Filtres : search, tiers, repres, etat, dateDebut, dateFin
   */
  async getPaginated(entreprise, options = {}) {
    const {
      page = 1,
      limit = 50,
      search,
      tiers,
      repres,
      etat,
      maxEtat,
      interne,
      dateDebut,
      dateFin,
    } = options;

    const cache = await this.getProformas(entreprise);

    let filteredRecords = [...cache.proformaRecords];

    // ============ FILTRE TEXTUEL ============

    // Recherche textuelle (NUMFACT, NOM, TEXTE)
    if (search) {
      const searchLower = search.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const numfact = this.safeTrim(record.NUMFACT).toLowerCase();
        const nom = this.safeTrim(record.NOM).toLowerCase();
        const texte = this.safeTrim(record.TEXTE).toLowerCase();
        return (
          numfact.includes(searchLower) ||
          nom.includes(searchLower) ||
          texte.includes(searchLower)
        );
      });
    }

    // ============ FILTRES SPÉCIFIQUES ============

    // Filtre par TIERS (code client)
    if (tiers !== undefined && tiers !== null && tiers !== "") {
      const tiersStr = tiers.toString();
      filteredRecords = filteredRecords.filter((record) => {
        const tiersVal = record.TIERS !== undefined && record.TIERS !== null
          ? record.TIERS.toString()
          : "";
        return tiersVal === tiersStr;
      });
    }

    // Filtre par REPRES (représentant)
    if (repres !== undefined && repres !== null && repres !== "") {
      const represStr = repres.toString();
      filteredRecords = filteredRecords.filter((record) => {
        const represVal = record.REPRES !== undefined && record.REPRES !== null
          ? record.REPRES.toString()
          : "";
        return represVal === represStr;
      });
    }

    // Filtre par ETAT exact (0=brouillon, 1=validée, 2=facturée)
    if (etat !== undefined && etat !== null && etat !== "") {
      const etatNum = parseInt(etat);
      if (!isNaN(etatNum)) {
        filteredRecords = filteredRecords.filter((record) => {
          return record.ETAT === etatNum;
        });
      }
    }

    // Filtre par ETAT maximum (ETAT <= maxEtat) — utilisé par l'écran
    // « Réservations » qui ne montre que les proformas d'état <= 2.
    if (maxEtat !== undefined && maxEtat !== null && maxEtat !== "") {
      const maxNum = parseInt(maxEtat);
      if (!isNaN(maxNum)) {
        filteredRecords = filteredRecords.filter((record) => {
          const e = record.ETAT;
          return e !== undefined && e !== null && Number(e) <= maxNum;
        });
      }
    }

    // Filtre INTERNES : les clients dont le code (TIERS) est >= 9900 sont des
    // comptes internes. « exclure » (défaut écran Réservations) les masque,
    // « seulement » n'affiche qu'eux. Paramètre optionnel : sans valeur, aucun
    // filtrage (l'écran Proformas général reste inchangé).
    if (interne === "exclure") {
      // Garde les non-internes ET les proformas sans code tiers (NaN).
      filteredRecords = filteredRecords.filter(
        (record) => !(Number(record.TIERS) >= SEUIL_TIERS_INTERNE),
      );
    } else if (interne === "seulement") {
      filteredRecords = filteredRecords.filter(
        (record) => Number(record.TIERS) >= SEUIL_TIERS_INTERNE,
      );
    }

    // Filtre par plage de dates (DATFACT)
    if (dateDebut) {
      const dateDebutParsed = new Date(dateDebut);
      dateDebutParsed.setHours(0, 0, 0, 0);
      if (!isNaN(dateDebutParsed.getTime())) {
        filteredRecords = filteredRecords.filter((record) => {
          const datfact = this.parseDate(record.DATFACT);
          if (!datfact) return false;
          datfact.setHours(0, 0, 0, 0);
          return datfact >= dateDebutParsed;
        });
      }
    }

    if (dateFin) {
      const dateFinParsed = new Date(dateFin);
      dateFinParsed.setHours(23, 59, 59, 999);
      if (!isNaN(dateFinParsed.getTime())) {
        filteredRecords = filteredRecords.filter((record) => {
          const datfact = this.parseDate(record.DATFACT);
          if (!datfact) return false;
          return datfact <= dateFinParsed;
        });
      }
    }

    // ============ TRI PAR DATE DÉCROISSANTE ============
    filteredRecords.sort((a, b) => {
      const dateA = this.parseDate(a.DATFACT);
      const dateB = this.parseDate(b.DATFACT);
      if (!dateA && !dateB) return 0;
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.getTime() - dateA.getTime();
    });

    // ============ PAGINATION ============
    const totalRecords = filteredRecords.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const paginatedRecords = filteredRecords.slice(startIndex, startIndex + limit);

    return {
      totalRecords,
      totalPages,
      page,
      limit,
      hasNextPage: startIndex + limit < totalRecords,
      hasPrevPage: page > 1,
      proformas: paginatedRecords,
    };
  }

  /**
   * Recherche textuelle optimisée via index inversé
   */
  async search(entreprise, searchTerm, options = {}) {
    const { limit = 50 } = options;
    const cache = await this.getProformas(entreprise);

    let candidateIndices = null;

    if (searchTerm) {
      const tokens = this.tokenize(searchTerm);
      if (tokens.length > 0) {
        tokens.forEach((token) => {
          const matchingIndices = new Set();
          for (const [indexedToken, indices] of cache.searchIndex) {
            if (
              indexedToken.startsWith(token) ||
              token.startsWith(indexedToken)
            ) {
              indices.forEach((i) => matchingIndices.add(i));
            }
          }

          if (candidateIndices === null) {
            candidateIndices = matchingIndices;
          } else {
            candidateIndices = new Set(
              [...candidateIndices].filter((i) => matchingIndices.has(i)),
            );
          }
        });
      }
    }

    if (candidateIndices === null) {
      candidateIndices = new Set(cache.proformaRecords.map((_, i) => i));
    }

    const results = [...candidateIndices].slice(0, limit);

    return {
      totalFound: candidateIndices.size,
      proformas: results.map((i) => cache.proformaRecords[i]),
    };
  }

  /**
   * Obtenir les représentants distincts avec comptage
   */
  async getRepresentants(entreprise) {
    const cache = await this.getProformas(entreprise);
    const representants = [];

    for (const [code, indices] of cache.indexByRepres) {
      representants.push({ code: parseInt(code) || 0, count: indices.length });
    }

    return representants.sort((a, b) => a.code - b.code);
  }

  /**
   * Obtenir la structure des fichiers DBF (proforma + prodet)
   */
  async getStructure(entreprise) {
    const cache = await this.getProformas(entreprise);

    const formatFields = (fields) =>
      fields.map((f) => ({
        name: f.name,
        type: f.type,
        size: f.size,
        decimalPlaces: f.decimalPlaces,
      }));

    return {
      proforma: {
        ...cache.proformaDbfInfo,
        fields: formatFields(cache.proformaDbfInfo.fields),
      },
      prodet: {
        ...cache.prodetDbfInfo,
        fields: formatFields(cache.prodetDbfInfo.fields),
      },
    };
  }

  /**
   * Invalider le cache d'une entreprise
   */
  invalidate(nomDossierDBF) {
    this.cache.delete(nomDossierDBF);
    console.log(`[ProformaCache] Cache invalidé pour ${nomDossierDBF}`);
  }

  /**
   * Invalider tout le cache
   */
  invalidateAll() {
    this.cache.clear();
    console.log("[ProformaCache] Tout le cache a été invalidé");
  }

  /**
   * Pré-charger le cache
   */
  async preload(entreprise) {
    try {
      await this.getProformas(entreprise);
    } catch (error) {
      console.error(
        `[ProformaCache] Erreur préchargement ${entreprise.nomDossierDBF}:`,
        error.message,
      );
    }
  }

  /**
   * Statistiques du cache
   */
  getStats() {
    const stats = {};
    for (const [key, entry] of this.cache) {
      stats[key] = {
        proformaCount: entry.proformaRecords.length,
        // Compteur conservé à l'identique : total des lignes LUES de
        // prodet.dbf (NUMFACT vide compris), ex-`prodetRecords.length`.
        prodetCount: entry.prodetCount,
        loadedAt: new Date(entry.loadedAt).toISOString(),
        indexedTokens: entry.searchIndex.size,
        representants: entry.indexByRepres.size,
        etats: Object.fromEntries(
          [...entry.indexByEtat].map(([k, v]) => [k, v.length]),
        ),
      };
    }
    return stats;
  }
}

// Export singleton
const proformaCacheService = new ProformaCacheService();
export default proformaCacheService;