// backend/services/factureCacheService.js
import { DBFFile } from "dbffile";
import path from "path";
import fs from "fs";
import articleCacheService from "./articleService.js";

/**
 * Service de cache pour les factures DBF (entêtes + détails)
 * 
 * ⚠️ IMPORTANT : Les fichiers facture.dbf (~1.5M records) et detail.dbf (~5.8M records)
 * sont trop volumineux pour être chargés entièrement en mémoire.
 * 
 * STRATÉGIE : On ne charge que les factures dont DATFACT est dans 
 * l'ANNÉE EN COURS ou l'ANNÉE PRÉCÉDENTE. Les lignes detail sont filtrées
 * pour ne garder que celles liées à ces factures.
 *
 * Deux fichiers : facture.dbf (entêtes) et detail.dbf (lignes détail)
 * Liaison detail <-> article via NART
 * Liaison detail <-> facture via NUMFACT
 *
 * TYPFACT : F=Facture, A=Avoir, R=RESA, T=Transfert
 * Si NART est vide ou contient "!" => ligne de commentaire
 */
class FactureCacheService {
  constructor() {
    this.cache = new Map();
    this.cacheTTL = 5 * 60 * 1000;
    this.loadingLocks = new Map();
  }

  safeTrim(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "string") return value.trim();
    return String(value).trim();
  }

  parseDate(dateValue) {
    if (!dateValue) return null;
    if (dateValue instanceof Date) {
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
   * Retourne l'année d'une date DBF (rapide, sans créer d'objet Date)
   */
  getYearFromDate(dateValue) {
    if (!dateValue) return null;
    if (dateValue instanceof Date) {
      if (isNaN(dateValue.getTime())) return null;
      return dateValue.getFullYear();
    }
    if (typeof dateValue === "string" && dateValue.length === 8) {
      return parseInt(dateValue.substring(0, 4));
    }
    if (typeof dateValue === "string" && dateValue.includes("-")) {
      return parseInt(dateValue.substring(0, 4));
    }
    return null;
  }

  isCommentLine(record) {
    const nart = this.safeTrim(record.NART);
    return nart === "" || nart.includes("!");
  }

  tokenize(str) {
    return str
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 0);
  }

  /**
   * Indexe UNE entête retenue (phase 05 TER, 07/12/2026) : règles champ par
   * champ STRICTEMENT identiques à l'ancienne passe unique `createCacheEntry`
   * — mêmes index, mêmes clés, même ordre d'insertion (ordre du fichier).
   * `idx` = position de l'entête dans `factureRecords`.
   */
  indexerEntete(ix, record, idx) {
    const numfact = this.safeTrim(record.NUMFACT);

    if (numfact) {
      ix.indexByNumfact.set(numfact, idx);
      ix.validNumfacts.add(numfact);
    }

    const tiers = record.TIERS;
    if (tiers !== undefined && tiers !== null) {
      const tiersKey = tiers.toString();
      if (!ix.indexByTiers.has(tiersKey)) ix.indexByTiers.set(tiersKey, []);
      ix.indexByTiers.get(tiersKey).push(idx);
    }

    const repres = record.REPRES;
    if (repres !== undefined && repres !== null) {
      const represKey = repres.toString();
      if (!ix.indexByRepres.has(represKey)) ix.indexByRepres.set(represKey, []);
      ix.indexByRepres.get(represKey).push(idx);
    }

    const etat = record.ETAT;
    if (etat !== undefined && etat !== null) {
      const etatKey = etat.toString();
      if (!ix.indexByEtat.has(etatKey)) ix.indexByEtat.set(etatKey, []);
      ix.indexByEtat.get(etatKey).push(idx);
    }

    const typfact = this.safeTrim(record.TYPFACT).toUpperCase();
    if (typfact) {
      if (!ix.indexByTypfact.has(typfact)) ix.indexByTypfact.set(typfact, []);
      ix.indexByTypfact.get(typfact).push(idx);
    }

    const fieldsToIndex = [record.NUMFACT, record.NOM, record.TEXTE, record.BONCDE];
    fieldsToIndex.forEach((field) => {
      if (field) {
        const tokens = this.tokenize(field.toString());
        tokens.forEach((token) => {
          if (token.length >= 2) {
            if (!ix.searchIndex.has(token)) ix.searchIndex.set(token, new Set());
            ix.searchIndex.get(token).add(idx);
          }
        });
      }
    });
  }

  isCacheValid(cacheEntry, factureDbfPath, detailDbfPath) {
    if (!cacheEntry) return false;
    if (Date.now() - cacheEntry.loadedAt > this.cacheTTL) return false;

    try {
      const statsFacture = fs.statSync(factureDbfPath);
      if (statsFacture.mtime.getTime() !== cacheEntry.lastModifiedFacture.getTime()) return false;
    } catch { return false; }

    try {
      const statsDetail = fs.statSync(detailDbfPath);
      if (statsDetail.mtime.getTime() !== cacheEntry.lastModifiedDetail.getTime()) return false;
    } catch { return false; }

    return true;
  }

  async getFactures(entreprise) {
    const cacheKey = `facture_${entreprise.nomDossierDBF}`;
    const basePath = path.join(entreprise.cheminBase, entreprise.nomDossierDBF);
    const factureDbfPath = path.join(basePath, "facture.dbf");
    const detailDbfPath = path.join(basePath, "detail.dbf");

    const cached = this.cache.get(cacheKey);
    if (this.isCacheValid(cached, factureDbfPath, detailDbfPath)) {
      return cached;
    }

    if (this.loadingLocks.has(cacheKey)) {
      await this.loadingLocks.get(cacheKey);
      return this.cache.get(cacheKey);
    }

    let resolveLock;
    const lockPromise = new Promise((resolve) => { resolveLock = resolve; });
    this.loadingLocks.set(cacheKey, lockPromise);

    try {
      console.log(`[FactureCache] Chargement du cache pour ${entreprise.nomDossierDBF}...`);
      const startTime = Date.now();

      if (!fs.existsSync(factureDbfPath)) {
        throw new Error(`Fichier facture.dbf non trouvé: ${factureDbfPath}`);
      }
      if (!fs.existsSync(detailDbfPath)) {
        throw new Error(`Fichier detail.dbf non trouvé: ${detailDbfPath}`);
      }

      // Années à conserver : année en cours + année précédente
      const currentYear = new Date().getFullYear();
      const minYear = currentYear - 1;

      console.log(`[FactureCache] Filtrage : années ${minYear} à ${currentYear}`);

      // ════════ PHASE 05 TER (07/12/2026) — LECTURE PAR LOTS ════════
      // L'ancien code faisait `readRecords()` SANS argument : les 1,76 M
      // entêtes puis les 6,45 M lignes de détail étaient matérialisées en
      // objets JS AVANT tout filtrage — pic RSS mesuré à 5,8 Go pour UNE
      // société, la plus grosse allocation du backend (audit phase 05 BIS).
      // Désormais : lecture séquentielle par lots (usage prévu par dbffile —
      // son itérateur async fait pareil), filtrage AU FIL DE L'EAU, indexation
      // au fil de l'eau (mêmes règles, voir indexerEntete), et l'event loop
      // est CÉDÉ entre les lots. Rien d'autre ne change : mêmes filtres
      // (année ≥ N−1, sans borne haute), même ordre (celui du fichier), mêmes
      // index, même entrée de cache, publication toujours ATOMIQUE en fin de
      // chargement (un échec en cours de route ne publie rien — l'ancienne
      // entrée, si elle existe, reste servie). `recordCount` est capturé à
      // l'OUVERTURE du fichier, comme avant : la fenêtre d'exposition à une
      // écriture Stock XL pendant la lecture est inchangée (la lecture
      // complète durait déjà plusieurs minutes en un seul appel).
      //
      // Tailles de lots — choisies au banc (QC, 1,76 M + 6,45 M records,
      // fichiers locaux) parmi 5000/5000, 10000/20000, 25000/30000,
      // 50000/100000 : 10000/20000 donne le meilleur compromis — pic RSS
      // 1,83 Go (contre 5,8 Go avant cette phase), gel d'event loop max
      // 63 ms, durée inchangée, et ~500 ouvertures de fichier par chargement
      // QC (chaque readRecords() rouvre le fichier : sur le SSHFS de
      // production, multiplier les petits lots multiplierait les
      // allers-retours). Surcharge possible par variable d'environnement pour
      // l'ajustement en production, sans redéploiement.
      const LOT_ENTETES = Number(process.env.FACTURE_CACHE_LOT_ENTETES) || 10000;
      const LOT_DETAILS = Number(process.env.FACTURE_CACHE_LOT_DETAILS) || 20000;

      const ix = {
        indexByNumfact: new Map(),
        indexByTiers: new Map(),
        indexByRepres: new Map(),
        indexByEtat: new Map(),
        indexByTypfact: new Map(),
        detailByNumfact: new Map(),
        searchIndex: new Map(),
        // Set des NUMFACT valides (ceux qu'on a gardés)
        validNumfacts: new Set(),
      };
      const filteredFactures = [];
      let tLectureEntetes = 0;
      let tLectureDetails = 0;
      let tIndexation = 0;

      // ========== PHASE 1 : entêtes facture.dbf, filtrées et indexées par lots ==========
      // readMode:"loose" : tolère les entêtes DBF non conformes (ex. noms de
      // champs dupliqués comme chez WEL/PB — sinon dbffile lève une exception).
      const factureDbf = await DBFFile.open(factureDbfPath, { readMode: "loose" });
      const totalFacturesInFile = factureDbf.recordCount;
      console.log(`[FactureCache] facture.dbf : ${totalFacturesInFile} records total, lecture...`);

      for (;;) {
        const t0 = Date.now();
        const lot = await factureDbf.readRecords(LOT_ENTETES);
        tLectureEntetes += Date.now() - t0;
        if (!lot.length) break;
        const t1 = Date.now();
        for (const record of lot) {
          // Filtre inchangé : année en cours et précédente (et postérieures).
          const year = this.getYearFromDate(record.DATFACT);
          if (year !== null && year >= minYear) {
            const idx = filteredFactures.length;
            filteredFactures.push(record);
            this.indexerEntete(ix, record, idx);
          }
        }
        tIndexation += Date.now() - t1;
        // Céder la main : les requêtes en attente passent entre deux lots.
        await new Promise((resolve) => setImmediate(resolve));
      }

      console.log(`[FactureCache] Factures filtrées : ${filteredFactures.length} / ${totalFacturesInFile} (années ${minYear}-${currentYear})`);

      // ========== PHASE 2 : détails detail.dbf, filtrés et groupés par lots ==========
      const detailDbf = await DBFFile.open(detailDbfPath, { readMode: "loose" });
      const totalDetailsInFile = detailDbf.recordCount;
      console.log(`[FactureCache] detail.dbf : ${totalDetailsInFile} records total, lecture...`);

      let filteredDetailCount = 0;
      for (;;) {
        const t0 = Date.now();
        const lot = await detailDbf.readRecords(LOT_DETAILS);
        tLectureDetails += Date.now() - t0;
        if (!lot.length) break;
        const t1 = Date.now();
        for (const record of lot) {
          // Ne garder que les détails dont le NUMFACT est dans nos factures
          // filtrées — même règle, même ordre (celui du fichier) qu'avant.
          const numfact = this.safeTrim(record.NUMFACT);
          if (numfact && ix.validNumfacts.has(numfact)) {
            if (!ix.detailByNumfact.has(numfact)) ix.detailByNumfact.set(numfact, []);
            ix.detailByNumfact.get(numfact).push(record);
            filteredDetailCount += 1;
          }
        }
        tIndexation += Date.now() - t1;
        await new Promise((resolve) => setImmediate(resolve));
      }

      console.log(`[FactureCache] Détails filtrés : ${filteredDetailCount} / ${totalDetailsInFile}`);

      // ========== PHASE 3 : stats fichiers et publication ATOMIQUE ==========
      const [statsFacture, statsDetail] = await Promise.all([
        fs.promises.stat(factureDbfPath),
        fs.promises.stat(detailDbfPath),
      ]);

      const factureDbfInfo = {
        path: factureDbfPath,
        recordCount: factureDbf.recordCount,
        fileSize: statsFacture.size,
        lastModified: statsFacture.mtime,
        fields: factureDbf.fields,
      };

      const detailDbfInfo = {
        path: detailDbfPath,
        recordCount: detailDbf.recordCount,
        fileSize: statsDetail.size,
        lastModified: statsDetail.mtime,
        fields: detailDbf.fields,
      };

      // Même forme d'entrée qu'avant, champ pour champ (le Set de travail
      // `validNumfacts` n'en a jamais fait partie — il reste local).
      const { validNumfacts, ...indexes } = ix;
      const cacheEntry = {
        factureRecords: filteredFactures,
        factureDbfInfo,
        detailDbfInfo,
        ...indexes,
        loadedAt: Date.now(),
        lastModifiedFacture: factureDbfInfo.lastModified,
        lastModifiedDetail: detailDbfInfo.lastModified,
        totalFacturesInFile,
        totalDetailsInFile,
        filteredFactureCount: filteredFactures.length,
      };
      this.cache.set(cacheKey, cacheEntry);

      const loadTime = Date.now() - startTime;
      console.log(
        `[FactureCache] Cache chargé pour ${entreprise.nomDossierDBF}: ${filteredFactures.length} factures (sur ${totalFacturesInFile}), ${filteredDetailCount} lignes détail (sur ${totalDetailsInFile}) en ${loadTime}ms ` +
          `(lecture entêtes ${tLectureEntetes}ms, lecture détails ${tLectureDetails}ms, filtrage+indexation ${tIndexation}ms — par lots de ${LOT_ENTETES}/${LOT_DETAILS}, event loop cédé entre les lots)`,
      );

      return cacheEntry;
    } finally {
      this.loadingLocks.delete(cacheKey);
      resolveLock();
    }
  }

  async findByNumfact(entreprise, numfact) {
    const cache = await this.getFactures(entreprise);
    const idx = cache.indexByNumfact.get(numfact.trim());
    return idx !== undefined ? cache.factureRecords[idx] : null;
  }

  async getDetailByNumfact(entreprise, numfact) {
    const cache = await this.getFactures(entreprise);
    const lignes = cache.detailByNumfact.get(numfact.trim()) || [];

    const lignesEnrichies = await Promise.all(
      lignes.map(async (ligne) => {
        const isComment = this.isCommentLine(ligne);
        const nart = this.safeTrim(ligne.NART);

        let articleInfo = null;
        if (!isComment && nart) {
          try {
            articleInfo = await articleCacheService.findByNart(entreprise, nart);
          } catch (error) {
            console.warn(`[FactureCache] Impossible de charger l'article ${nart}: ${error.message}`);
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

  async getPaginated(entreprise, options = {}) {
    const {
      page = 1,
      limit = 50,
      search,
      tiers,
      repres,
      etat,
      typfact,
      dateDebut,
      dateFin,
    } = options;

    const cache = await this.getFactures(entreprise);
    let filteredRecords = [...cache.factureRecords];

    if (search) {
      const searchLower = search.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const numfact = this.safeTrim(record.NUMFACT).toLowerCase();
        const nom = this.safeTrim(record.NOM).toLowerCase();
        const texte = this.safeTrim(record.TEXTE).toLowerCase();
        const boncde = this.safeTrim(record.BONCDE).toLowerCase();
        return (
          numfact.includes(searchLower) ||
          nom.includes(searchLower) ||
          texte.includes(searchLower) ||
          boncde.includes(searchLower)
        );
      });
    }

    if (tiers !== undefined && tiers !== null && tiers !== "") {
      const tiersStr = tiers.toString();
      filteredRecords = filteredRecords.filter((r) =>
        r.TIERS !== undefined && r.TIERS !== null ? r.TIERS.toString() === tiersStr : false,
      );
    }

    if (repres !== undefined && repres !== null && repres !== "") {
      const represStr = repres.toString();
      filteredRecords = filteredRecords.filter((r) =>
        r.REPRES !== undefined && r.REPRES !== null ? r.REPRES.toString() === represStr : false,
      );
    }

    if (etat !== undefined && etat !== null && etat !== "") {
      const etatNum = parseInt(etat);
      if (!isNaN(etatNum)) {
        filteredRecords = filteredRecords.filter((r) => r.ETAT === etatNum);
      }
    }

    if (typfact !== undefined && typfact !== null && typfact !== "" && typfact !== "TOUT") {
      const typUpper = typfact.toString().toUpperCase();
      filteredRecords = filteredRecords.filter((r) =>
        this.safeTrim(r.TYPFACT).toUpperCase() === typUpper,
      );
    }

    if (dateDebut) {
      const dateDebutParsed = new Date(dateDebut);
      dateDebutParsed.setHours(0, 0, 0, 0);
      if (!isNaN(dateDebutParsed.getTime())) {
        filteredRecords = filteredRecords.filter((r) => {
          const d = this.parseDate(r.DATFACT);
          if (!d) return false;
          d.setHours(0, 0, 0, 0);
          return d >= dateDebutParsed;
        });
      }
    }

    if (dateFin) {
      const dateFinParsed = new Date(dateFin);
      dateFinParsed.setHours(23, 59, 59, 999);
      if (!isNaN(dateFinParsed.getTime())) {
        filteredRecords = filteredRecords.filter((r) => {
          const d = this.parseDate(r.DATFACT);
          if (!d) return false;
          return d <= dateFinParsed;
        });
      }
    }

    filteredRecords.sort((a, b) => {
      const dateA = this.parseDate(a.DATFACT);
      const dateB = this.parseDate(b.DATFACT);
      if (!dateA && !dateB) return 0;
      if (!dateA) return 1;
      if (!dateB) return -1;
      return dateB.getTime() - dateA.getTime();
    });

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
      factures: paginatedRecords,
    };
  }

  async search(entreprise, searchTerm, options = {}) {
    const { limit = 50 } = options;
    const cache = await this.getFactures(entreprise);

    let candidateIndices = null;

    if (searchTerm) {
      const tokens = this.tokenize(searchTerm);
      if (tokens.length > 0) {
        tokens.forEach((token) => {
          const matchingIndices = new Set();
          for (const [indexedToken, indices] of cache.searchIndex) {
            if (indexedToken.startsWith(token) || token.startsWith(indexedToken)) {
              indices.forEach((i) => matchingIndices.add(i));
            }
          }
          if (candidateIndices === null) {
            candidateIndices = matchingIndices;
          } else {
            candidateIndices = new Set([...candidateIndices].filter((i) => matchingIndices.has(i)));
          }
        });
      }
    }

    if (candidateIndices === null) {
      candidateIndices = new Set(cache.factureRecords.map((_, i) => i));
    }

    const results = [...candidateIndices].slice(0, limit);

    return {
      totalFound: candidateIndices.size,
      factures: results.map((i) => cache.factureRecords[i]),
    };
  }

  async getRepresentants(entreprise) {
    const cache = await this.getFactures(entreprise);
    const representants = [];
    for (const [code, indices] of cache.indexByRepres) {
      representants.push({ code: parseInt(code) || 0, count: indices.length });
    }
    return representants.sort((a, b) => a.code - b.code);
  }

  async getTypfactStats(entreprise) {
    const cache = await this.getFactures(entreprise);
    const stats = {};
    for (const [typ, indices] of cache.indexByTypfact) {
      stats[typ] = indices.length;
    }
    return stats;
  }

  async getStructure(entreprise) {
    const cache = await this.getFactures(entreprise);
    const formatFields = (fields) =>
      fields.map((f) => ({ name: f.name, type: f.type, size: f.size, decimalPlaces: f.decimalPlaces }));

    return {
      facture: { ...cache.factureDbfInfo, fields: formatFields(cache.factureDbfInfo.fields) },
      detail: { ...cache.detailDbfInfo, fields: formatFields(cache.detailDbfInfo.fields) },
    };
  }

  invalidate(nomDossierDBF) {
    this.cache.delete(`facture_${nomDossierDBF}`);
    console.log(`[FactureCache] Cache invalidé pour ${nomDossierDBF}`);
  }

  invalidateAll() {
    this.cache.clear();
    console.log("[FactureCache] Tout le cache a été invalidé");
  }

  async preload(entreprise) {
    try {
      await this.getFactures(entreprise);
    } catch (error) {
      console.error(`[FactureCache] Erreur préchargement ${entreprise.nomDossierDBF}:`, error.message);
    }
  }

  getStats() {
    const stats = {};
    for (const [key, entry] of this.cache) {
      stats[key] = {
        factureCount: entry.factureRecords.length,
        totalFacturesInFile: entry.totalFacturesInFile,
        totalDetailsInFile: entry.totalDetailsInFile,
        detailCount: [...entry.detailByNumfact.values()].reduce((sum, arr) => sum + arr.length, 0),
        loadedAt: new Date(entry.loadedAt).toISOString(),
        indexedTokens: entry.searchIndex.size,
        representants: entry.indexByRepres.size,
        typfacts: Object.fromEntries([...entry.indexByTypfact].map(([k, v]) => [k, v.length])),
        etats: Object.fromEntries([...entry.indexByEtat].map(([k, v]) => [k, v.length])),
        periodFilter: `Année ${new Date().getFullYear() - 1} et ${new Date().getFullYear()}`,
      };
    }
    return stats;
  }
}

const factureCacheService = new FactureCacheService();
export default factureCacheService;