// backend/services/articleCacheService.js
import { DBFFile } from "dbffile";
import path from "path";
import fs from "fs";
import {
  variantesCodeBarres,
  canoniserCodeBarres,
  memeCodeBarres,
  variantesNart,
  trimCode,
} from "../utils/codeBarres.js";

/**
 * Service de cache pour les articles DBF
 * Optimisé pour 90 000+ références avec recherche < 2 secondes
 * Supporte les filtres avancés côté serveur
 */
/**
 * Code réservé désignant « les articles SANS valeur » sur un champ de
 * regroupement (GROUPE, GISM1). L'ERP laisse ces champs vides sur une partie du
 * catalogue, et ces articles n'apparaissaient dans aucune sélection : on ne
 * pouvait donc jamais leur imprimer d'étiquettes. Ils sont désormais joignables
 * par ce code, présenté « VIDE » dans les écrans.
 *
 * ⚠️ La valeur ne doit ressembler à AUCUN code réel : les codes de groupe et de
 * gisement sont alphanumériques, jamais encadrés de soulignés doubles.
 */
export const CODE_VIDE = "__VIDE__";

class ArticleCacheService {
  constructor() {
    // Cache principal : Map<nomDossierDBF, CacheEntry>
    this.cache = new Map();
    // Durée de validité du cache (5 minutes par défaut)
    this.cacheTTL = 5 * 60 * 1000;
    // Locks pour éviter les chargements multiples simultanés
    this.loadingLocks = new Map();
    // Dernier échec de rechargement en fond par société (throttle des retries
    // quand le partage est injoignable — le cache périmé continue de servir).
    this.echecsRechargement = new Map();
    // Dernière revalidation déclenchée par un échec de résolution (phase 03
    // §0) : throttle par société, voir revaliderApresEchec().
    this.dernieresRevalidationsEchec = new Map();
  }

  /**
   * Structure d'une entrée de cache
   */
  /**
   * Crée les index VIDES d'une entrée de cache en construction.
   * (Phase 02, 07/12/2026 : l'ancien `createCacheEntry` indexait les 100 000
   * articles en un seul bloc synchrone de ~730-820 ms — un gel complet de
   * l'event loop pour tous les collecteurs. La construction se fait désormais
   * par lots, au fil de la lecture du DBF, via `indexerLot`.)
   */
  creerIndexVides() {
    return {
      // Index par NART (code article) - accès O(1)
      indexByNart: new Map(),
      // Index par GENCOD (code barre) - accès O(1)
      indexByGencod: new Map(),
      // Index par GENCOD CANONIQUE (code sans ses zéros de tête) - repli du
      // scan. L'ERP stocke le même code sous des longueurs différentes, y
      // compris non standard (« 0047294873 » sur 10 caractères) : le padding
      // aux longueurs usuelles ne suffit pas, il faut pouvoir retomber sur la
      // racine du code. Premier arrivé, premier servi : l'article d'origine
      // prime sur le doublon.
      indexByGencodCanon: new Map(),
      // Index par GROUPE pour filtrage rapide
      indexByGroupe: new Map(),
      // Index par GISM1 (gisement / emplacement principal) pour filtrage rapide
      indexByGism1: new Map(),
      // Index par FOURN pour filtrage rapide
      indexByFourn: new Map(),
      // Liste des articles avec stock > 0 (stock total S1+S2+S3+S4+S5)
      articlesEnStock: [],
      // Index de recherche textuelle inversé : mot -> Set<indices>
      searchIndex: new Map(),
    };
  }

  /**
   * Indexe UN lot d'enregistrements (mêmes règles, champ par champ, que
   * l'ancienne passe unique — la sortie est identique). `base` est l'indice
   * du premier enregistrement du lot dans le tableau `records` final.
   */
  indexerLot(ix, lot, base) {
    for (let i = 0; i < lot.length; i++) {
      const record = lot[i];
      const idx = base + i;

      // Index NART
      if (record.NART) {
        const nart = record.NART.trim().toUpperCase();
        ix.indexByNart.set(nart, idx);
      }

      // Index GENCOD
      if (record.GENCOD) {
        const gencod = record.GENCOD.trim();
        if (gencod) {
          ix.indexByGencod.set(gencod, idx);
          const canon = canoniserCodeBarres(gencod);
          if (canon && !ix.indexByGencodCanon.has(canon)) {
            ix.indexByGencodCanon.set(canon, idx);
          }
        }
      }

      // Index GROUPE
      if (record.GROUPE) {
        const groupe = record.GROUPE.trim();
        if (groupe) {
          if (!ix.indexByGroupe.has(groupe)) {
            ix.indexByGroupe.set(groupe, []);
          }
          ix.indexByGroupe.get(groupe).push(idx);
        }
      }

      // Index GISM1
      if (record.GISM1) {
        const gism1 = record.GISM1.trim();
        if (gism1) {
          if (!ix.indexByGism1.has(gism1)) {
            ix.indexByGism1.set(gism1, []);
          }
          ix.indexByGism1.get(gism1).push(idx);
        }
      }

      // Index FOURN
      if (record.FOURN !== undefined && record.FOURN !== null) {
        const fourn = record.FOURN;
        if (!ix.indexByFourn.has(fourn)) {
          ix.indexByFourn.set(fourn, []);
        }
        ix.indexByFourn.get(fourn).push(idx);
      }

      // Articles en stock (stock total S1+S2+S3+S4+S5 > 0)
      const stockTotal = this.calculateStockTotal(record);
      if (stockTotal > 0) {
        ix.articlesEnStock.push(idx);
      }

      // Recherche textuelle : mêmes champs et mêmes règles que l'ancien
      // buildSearchIndex (tokens >= 2 caractères).
      const fieldsToIndex = [
        record.NART,
        record.DESIGN,
        record.DESIGN2,
        record.GENCOD,
        record.REFER,
      ];
      for (const field of fieldsToIndex) {
        if (field) {
          const tokens = this.tokenize(field.toString());
          for (const token of tokens) {
            if (token.length >= 2) {
              if (!ix.searchIndex.has(token)) {
                ix.searchIndex.set(token, new Set());
              }
              ix.searchIndex.get(token).add(idx);
            }
          }
        }
      }
    }
  }

  /**
   * Calcul du stock total (S1+S2+S3+S4+S5)
   */
  calculateStockTotal(record) {
    const s1 = parseFloat(record.S1) || 0;
    const s2 = parseFloat(record.S2) || 0;
    const s3 = parseFloat(record.S3) || 0;
    const s4 = parseFloat(record.S4) || 0;
    const s5 = parseFloat(record.S5) || 0;
    return s1 + s2 + s3 + s4 + s5;
  }

  /**
   * Article "déprécié" : stock total nul ET DEPREC > 1.
   * (à ne pas confondre avec le filtre `hasDeprec`, qui teste DEPREC > 0)
   */
  isArticleDeprecie(record) {
    const deprec = parseFloat(record.DEPREC) || 0;
    return this.calculateStockTotal(record) === 0 && deprec > 1;
  }

  /**
   * Ventes d'un article à partir de V1..V12 (V1 = mois courant, V2 = mois
   * précédent, …) et de PVTE (prix de vente HT unitaire).
   * Les valeurs négatives (retours) sont conservées telles quelles.
   */
  calculerVentesArticle(record) {
    const v = (i) => parseFloat(record[`V${i}`]) || 0;
    const pvte = parseFloat(record.PVTE) || 0;

    const qteMois = v(1);
    const qte3Mois = v(1) + v(2) + v(3);
    let qte12Mois = 0;
    for (let i = 1; i <= 12; i++) qte12Mois += v(i);

    return {
      qteMois,
      qte3Mois,
      qte12Mois,
      caMois: qteMois * pvte,
      ca3Mois: qte3Mois * pvte,
      ca12Mois: qte12Mois * pvte,
    };
  }

  /**
   * Agrège les ventes d'un ensemble d'articles (total fournisseur).
   */
  agregerVentes(records) {
    const total = {
      qteMois: 0, qte3Mois: 0, qte12Mois: 0,
      caMois: 0, ca3Mois: 0, ca12Mois: 0,
    };
    for (const r of records) {
      const v = this.calculerVentesArticle(r);
      total.qteMois += v.qteMois;
      total.qte3Mois += v.qte3Mois;
      total.qte12Mois += v.qte12Mois;
      total.caMois += v.caMois;
      total.ca3Mois += v.ca3Mois;
      total.ca12Mois += v.ca12Mois;
    }
    // Arrondi final contre les dérives de flottants
    for (const k of Object.keys(total)) total[k] = Math.round(total[k]);
    return total;
  }

  /**
   * Vérifie si une promo est active pour un article
   */
  isPromoActive(record) {
    if (!record.DPROMOD || !record.DPROMOF || !record.PVPROMO) {
      return false;
    }

    const parseDate = (dateValue) => {
      if (!dateValue) return null;
      if (dateValue instanceof Date) return dateValue;
      if (typeof dateValue === "string" && dateValue.length === 8) {
        const year = parseInt(dateValue.substring(0, 4));
        const month = parseInt(dateValue.substring(4, 6)) - 1;
        const day = parseInt(dateValue.substring(6, 8));
        return new Date(year, month, day);
      }
      if (typeof dateValue === "string") {
        const parsed = new Date(dateValue);
        if (!isNaN(parsed.getTime())) return parsed;
      }
      if (typeof dateValue === "number") {
        if (dateValue > 19000000 && dateValue < 30000000) {
          const str = dateValue.toString();
          const year = parseInt(str.substring(0, 4));
          const month = parseInt(str.substring(4, 6)) - 1;
          const day = parseInt(str.substring(6, 8));
          return new Date(year, month, day);
        }
        return new Date(dateValue);
      }
      return null;
    };

    const dateDebut = parseDate(record.DPROMOD);
    const dateFin = parseDate(record.DPROMOF);

    if (!dateDebut || !dateFin) return false;

    const today = new Date();
    today.setHours(0, 0, 0, 0);
    dateDebut.setHours(0, 0, 0, 0);
    dateFin.setHours(23, 59, 59, 999);

    return today >= dateDebut && today <= dateFin;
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
   * Tokenize une chaîne pour l'indexation/recherche.
   * ⚠️ Utilisée À LA FOIS par l'indexation (indexerLot) et par les requêtes
   * (search) : toute modification doit garder les deux côtés alignés.
   * Raccourci perf (phase 02) : pour une chaîne 100 % ASCII — l'immense
   * majorité des champs — normalize("NFD") puis le retrait des diacritiques
   * sont des identités, on les saute. La sortie est strictement identique.
   */
  tokenize(str) {
    const lower = str.toLowerCase();
    const sansAccents = /[^\x00-\x7f]/.test(lower)
      ? lower.normalize("NFD").replace(/[\u0300-\u036f]/g, "") // Enlever les accents
      : lower;
    return sansAccents.split(/[^a-z0-9]+/).filter((t) => t.length > 0);
  }

  /**
   * Charge ou récupère du cache les articles d'une entreprise.
   *
   * STALE-WHILE-REVALIDATE (01/12/2026) : une requête ne paie JAMAIS un
   * rechargement tant qu'un cache existe — périmé, il est servi tel quel et le
   * rechargement part en arrière-plan. L'ancienne politique (TTL 5 min + mtime
   * vérifié par fs.statSync à CHAQUE accès) faisait payer la relecture
   * complète du DBF (90 000+ articles, partage réseau 5× plus lent depuis le
   * VPS) au bipage qui tombait dessus : article.dbf porte les stocks S1..S5,
   * son mtime bouge à chaque vente, le cache mourait donc quasi en continu en
   * journée — d'où les pauses de 15-60 s constatées entre deux bips
   * d'inventaire. Seul le TOUT premier chargement (aucun cache) reste
   * bloquant. Le mtime n'est plus consulté qu'en tâche de fond, au plus une
   * fois toutes les MTIME_CHECK_MS, en fs.promises.stat (le statSync sur un
   * partage réseau bloquait l'event loop pour tout le monde).
   *
   * PHASE 02 (07/12/2026) — trois changements, aucun sur les résultats :
   *  1. La FRAÎCHEUR est pilotée par la détection mtime+taille (30 s), comme
   *     avant ; l'expiration du TTL ne déclenche plus de reconstruction d'un
   *     fichier INCHANGÉ (elle reproduisait un cache identique octet pour
   *     octet). Un filet de sûreté (`RECONSTRUCTION_SURETE_MS`, 60 min) garde
   *     une reconstruction inconditionnelle au cas où un mtime ne serait pas
   *     fiable sur un partage.
   *  2. Deux reconstructions réussies sont espacées d'au moins
   *     `RECHARGE_MIN_MS` (60 s) : article.dbf bouge à chaque vente, sans ce
   *     plancher le serveur reconstruisait en continu. Décalage de fraîcheur
   *     au pire : ~+30 s par rapport à l'ancien cycle (voir phase 02 §9).
   *  3. La reconstruction est DÉCOUPÉE EN LOTS et cède l'event loop entre
   *     chaque lot (voir chargerCache) : plus aucun gel > ~40 ms.
   */
  async getArticles(entreprise) {
    const cacheKey = entreprise.nomDossierDBF;
    const dbfPath = path.join(
      entreprise.cheminBase,
      entreprise.nomDossierDBF,
      "article.dbf",
    );

    const cached = this.cache.get(cacheKey);
    if (cached) {
      const RECONSTRUCTION_SURETE_MS = 60 * 60 * 1000;
      if (Date.now() - cached.loadedAt > RECONSTRUCTION_SURETE_MS) {
        // Filet : au plus une reconstruction/heure même si le mtime ne bouge
        // jamais (partage au comportement douteux). En journée le mtime
        // déclenche bien avant.
        this.rechargerEnFond(cacheKey, dbfPath, { ignorerPlancher: true });
      } else {
        this.verifierMtimeEnFond(cacheKey, dbfPath, cached);
      }
      return cached;
    }

    // Aucun cache : chargement bloquant, mutualisé entre appels concurrents.
    if (this.loadingLocks.has(cacheKey)) {
      await this.loadingLocks.get(cacheKey);
      const charge = this.cache.get(cacheKey);
      if (charge) return charge;
      // Le chargement attendu a échoué : retenter (et échouer) soi-même.
    }
    return this.chargerCache(cacheKey, dbfPath);
  }

  /**
   * Contrôle du mtime en tâche de fond, au plus une fois par MTIME_CHECK_MS
   * par société : si le fichier a bougé, on recharge en arrière-plan — le
   * cache en place continue de servir pendant ce temps.
   */
  verifierMtimeEnFond(cacheKey, dbfPath, cacheEntry) {
    const MTIME_CHECK_MS = 30 * 1000;
    const now = Date.now();
    if (now - (cacheEntry.dernierStatAt || 0) < MTIME_CHECK_MS) return;
    cacheEntry.dernierStatAt = now;
    fs.promises
      .stat(dbfPath)
      .then((stats) => {
        // Phase 02 : la TAILLE s'ajoute au mtime comme déclencheur — un
        // changement de taille sans changement de mtime (horodatage SMB
        // paresseux) est désormais détecté lui aussi.
        if (
          stats.mtime.getTime() !== cacheEntry.lastModified.getTime() ||
          stats.size !== cacheEntry.dbfInfo.fileSize
        ) {
          this.rechargerEnFond(cacheKey, dbfPath);
        }
      })
      .catch(() => {
        // Partage injoignable : on garde le cache en place, le prochain
        // contrôle retentera. Ne surtout pas invalider — ce serait retomber
        // sur un chargement bloquant alors que le fichier est inaccessible.
      });
  }

  /**
   * Rechargement en arrière-plan : jamais attendu par une requête. Un échec
   * est throttlé (RETRY_ECHEC_MS) pour ne pas marteler un partage en panne à
   * chaque accès pendant que le cache périmé continue de servir.
   * Phase 02 : deux reconstructions RÉUSSIES sont espacées d'au moins
   * RECHARGE_MIN_MS — article.dbf change à chaque vente, sans ce plancher le
   * process reconstruisait quasiment en continu toute la journée. Le plancher
   * ne s'applique ni au chargement à froid (aucune entrée en cache) ni au
   * filet de sûreté horaire ni à invalidate() (qui supprime l'entrée).
   */
  rechargerEnFond(cacheKey, dbfPath, { ignorerPlancher = false } = {}) {
    const RETRY_ECHEC_MS = 30 * 1000;
    const RECHARGE_MIN_MS = 60 * 1000;
    if (this.loadingLocks.has(cacheKey)) return;
    const dernierEchec = this.echecsRechargement.get(cacheKey) || 0;
    if (Date.now() - dernierEchec < RETRY_ECHEC_MS) return;
    if (!ignorerPlancher) {
      const entry = this.cache.get(cacheKey);
      if (entry && Date.now() - entry.loadedAt < RECHARGE_MIN_MS) return;
    }
    this.chargerCache(cacheKey, dbfPath).catch((err) => {
      this.echecsRechargement.set(cacheKey, Date.now());
      console.error(
        `[ArticleCache] Rechargement en fond échoué pour ${cacheKey}:`,
        err.message,
      );
    });
  }

  /**
   * Chargement effectif du DBF (verrouillé par société). C'est le SEUL
   * endroit qui lit le fichier ; il n'est attendu que par le premier
   * chargement à froid, les suivants passent par rechargerEnFond.
   */
  async chargerCache(cacheKey, dbfPath) {
    // Créer un lock pour ce chargement
    let resolveLock;
    const lockPromise = new Promise((resolve) => {
      resolveLock = resolve;
    });
    this.loadingLocks.set(cacheKey, lockPromise);

    try {
      console.log(`[ArticleCache] Chargement du cache pour ${cacheKey}...`);
      const startTime = Date.now();

      // fs.promises.stat sert aussi de test d'existence — pas de
      // existsSync/statSync : synchrones sur un partage réseau, ils
      // bloquaient l'event loop entier.
      const stats = await fs.promises.stat(dbfPath).catch(() => {
        throw new Error(`Fichier DBF non trouvé: ${dbfPath}`);
      });

      const dbf = await DBFFile.open(dbfPath, { readMode: "loose" });

      // PHASE 02 (07/12/2026) — reconstruction PAR LOTS, non bloquante.
      // L'ancien code faisait UN readRecords() complet (décodage iconv par
      // tranches de 1000 = rafale de gels de 50-105 ms pendant ~6 s) puis UN
      // createCacheEntry() synchrone (~730-820 ms de gel d'un bloc pour
      // 100 000 articles). Ici : readRecords(LOT_LECTURE) séquentiel — usage
      // prévu par la lib, son itérateur async fait pareil — chaque lot est
      // décodé, indexé (indexerLot : mêmes règles, mêmes index, mêmes
      // résultats) puis on CÈDE l'event loop. Gel maximal observé ≈ un lot,
      // soit ~20-40 ms. Le remplacement du cache reste ATOMIQUE : rien n'est
      // publié avant la fin (`this.cache.set` tout en bas) et un échec en
      // cours de route laisse l'ancien cache intact — jamais de cache
      // partiel. Coût assumé : un open/close du fichier par lot (la lib
      // rouvre le fd à chaque appel), négligeable face au gain.
      const LOT_LECTURE = 500;
      const records = [];
      const ix = this.creerIndexVides();
      let tLecture = 0;
      let tIndex = 0;
      for (;;) {
        const tL = Date.now();
        const lot = await dbf.readRecords(LOT_LECTURE);
        tLecture += Date.now() - tL;
        if (!lot.length) break;
        const tI = Date.now();
        this.indexerLot(ix, lot, records.length);
        for (let i = 0; i < lot.length; i++) records.push(lot[i]);
        tIndex += Date.now() - tI;
        // Céder la main : les bips en attente passent entre deux lots.
        await new Promise((resolve) => setImmediate(resolve));
      }

      const dbfInfo = {
        path: dbfPath,
        recordCount: dbf.recordCount,
        fileSize: stats.size,
        lastModified: stats.mtime,
        fields: dbf.fields,
      };

      const cacheEntry = {
        records,
        dbfInfo,
        ...ix,
        loadedAt: Date.now(),
        lastModified: dbfInfo.lastModified,
      };
      this.cache.set(cacheKey, cacheEntry);
      this.echecsRechargement.delete(cacheKey);

      const loadTime = Date.now() - startTime;
      console.log(
        `[ArticleCache] Cache chargé pour ${cacheKey}: ${records.length} articles en ${loadTime}ms ` +
          `(lecture DBF ${tLecture}ms, indexation ${tIndex}ms — par lots de ${LOT_LECTURE}, event loop cédé entre les lots)`,
      );

      return cacheEntry;
    } finally {
      this.loadingLocks.delete(cacheKey);
      resolveLock();
    }
  }

  /**
   * Cherche un indice dans l'index NART en essayant les écritures équivalentes
   * du code article (« 12345 » / « 012345 ») : le champ est un C(6) et l'ERP
   * mélange les deux selon l'écran de saisie. La forme reçue est toujours
   * essayée en premier.
   */
  lookupNart(cache, nart) {
    for (const forme of variantesNart(nart)) {
      const idx = cache.indexByNart.get(forme);
      if (idx !== undefined) return idx;
    }
    return undefined;
  }

  /**
   * Recherche par NART - O(1)
   */
  async findByNart(entreprise, nart) {
    const cache = await this.getArticles(entreprise);
    const idx = this.lookupNart(cache, nart);
    if (idx === undefined) {
      this.revaliderApresEchec(entreprise, cache);
      return null;
    }
    return cache.records[idx];
  }

  /**
   * Cherche un indice dans l'index GENCOD en essayant les écritures
   * équivalentes du code (voir utils/codeBarres.js) : l'ERP mélange UPC-A à
   * 12 chiffres, EAN-13 et EAN-8 padés de zéros, alors que la douchette n'en
   * envoie qu'une seule forme. La forme exacte reste toujours essayée en
   * premier ; les variantes ne servent que de repli.
   */
  lookupGencod(cache, code) {
    for (const forme of variantesCodeBarres(code)) {
      const idx = cache.indexByGencod.get(forme);
      if (idx !== undefined) return idx;
    }
    // Dernier repli : la racine du code, qui rattrape les longueurs stockées
    // hors format standard. `indexByGencodCanon` peut manquer sur une entrée
    // de cache construite avant cette version.
    const canon = canoniserCodeBarres(code);
    if (canon && cache.indexByGencodCanon) {
      const idx = cache.indexByGencodCanon.get(canon);
      if (idx !== undefined) return idx;
    }
    return undefined;
  }

  /**
   * Recherche par GENCOD - O(1)
   */
  async findByGencod(entreprise, gencod) {
    const cache = await this.getArticles(entreprise);
    const idx = this.lookupGencod(cache, gencod);
    if (idx === undefined) {
      this.revaliderApresEchec(entreprise, cache);
      return null;
    }
    return cache.records[idx];
  }

  /**
   * Recherche par code (NART ou GENCOD) - pour le scan
   */
  async findByCode(entreprise, code) {
    const cache = await this.getArticles(entreprise);
    const codeNormalized = trimCode(code);

    // Essayer d'abord par GENCOD (code barre), zéros de tête tolérés
    let idx = this.lookupGencod(cache, codeNormalized);
    if (idx !== undefined) {
      return cache.records[idx];
    }

    // Sinon par NART, zéros de tête tolérés eux aussi
    idx = this.lookupNart(cache, codeNormalized);
    if (idx !== undefined) {
      return cache.records[idx];
    }

    this.revaliderApresEchec(entreprise, cache);
    return null;
  }

  /**
   * REVALIDATION SUR ÉCHEC DE RÉSOLUTION (phase 03 §0, 07/12/2026).
   * Un code introuvable dans le cache peut être un article CRÉÉ dans l'ERP il
   * y a quelques secondes (fiche saisie pendant l'inventaire, bipée dans la
   * foulée). Le plancher de 60 s entre reconstructions (phase 02) aurait
   * retardé son apparition jusqu'à ~97 s : ici, un échec de scan déclenche —
   * au plus une fois toutes les MISS_REVALIDATION_MS par société — un
   * contrôle du fichier, et une reconstruction EN FOND (non bloquante, hors
   * plancher) si le fichier a changé. Un article tout juste créé redevient
   * donc visible dans la même fenêtre qu'avant la phase 02 (~30-40 s au
   * pire), sans réintroduire les reconstructions en continu : un cache à
   * jour ne reconstruit rien, et les échecs répétés (codes réellement
   * inconnus, fiches de contrôle) sont throttlés.
   * Le résultat de l'appel COURANT reste null : même contrat qu'avant.
   */
  revaliderApresEchec(entreprise, cacheEntry) {
    const MISS_REVALIDATION_MS = 30 * 1000;
    const cacheKey = entreprise.nomDossierDBF;
    const now = Date.now();
    const dernier = this.dernieresRevalidationsEchec.get(cacheKey) || 0;
    if (now - dernier < MISS_REVALIDATION_MS) return;
    this.dernieresRevalidationsEchec.set(cacheKey, now);

    const dbfPath = path.join(
      entreprise.cheminBase,
      entreprise.nomDossierDBF,
      "article.dbf",
    );
    fs.promises
      .stat(dbfPath)
      .then((stats) => {
        if (
          stats.mtime.getTime() !== cacheEntry.lastModified.getTime() ||
          stats.size !== cacheEntry.dbfInfo.fileSize
        ) {
          this.rechargerEnFond(cacheKey, dbfPath, { ignorerPlancher: true });
        }
      })
      .catch(() => {
        // Partage injoignable : rien à faire, le cache en place continue.
      });
  }

  /**
   * Recherche textuelle optimisée
   */
  async search(entreprise, searchTerm, options = {}) {
    const { limit = 50, groupe, fourn, enStock } = options;
    const cache = await this.getArticles(entreprise);

    let candidateIndices = null;

    // Si on a un terme de recherche, utiliser l'index inversé
    if (searchTerm) {
      const tokens = this.tokenize(searchTerm);
      if (tokens.length > 0) {
        // Intersection des résultats de chaque token
        tokens.forEach((token) => {
          // Recherche par préfixe pour plus de flexibilité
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
            // Intersection
            candidateIndices = new Set(
              [...candidateIndices].filter((i) => matchingIndices.has(i)),
            );
          }
        });
      }
    }

    // Si pas de recherche textuelle, commencer avec tous les indices
    if (candidateIndices === null) {
      candidateIndices = new Set(cache.records.map((_, i) => i));
    }

    // Appliquer les filtres
    let results = [...candidateIndices];

    // Filtre par groupe
    if (groupe) {
      const groupeIndices = cache.indexByGroupe.get(groupe.trim());
      if (groupeIndices) {
        const groupeSet = new Set(groupeIndices);
        results = results.filter((i) => groupeSet.has(i));
      } else {
        results = [];
      }
    }

    // Filtre par fournisseur
    if (fourn !== undefined) {
      const fournCode = parseInt(fourn);
      const fournIndices = cache.indexByFourn.get(fournCode);
      if (fournIndices) {
        const fournSet = new Set(fournIndices);
        results = results.filter((i) => fournSet.has(i));
      } else {
        results = [];
      }
    }

    // Filtre en stock
    if (enStock) {
      const stockSet = new Set(cache.articlesEnStock);
      results = results.filter((i) => stockSet.has(i));
    }

    // Limiter et récupérer les records
    const limitedResults = results.slice(0, limit);
    return {
      totalFound: results.length,
      articles: limitedResults.map((i) => cache.records[i]),
    };
  }

  /**
   * Recherche paginée avec TOUS les filtres avancés
   * Les filtres s'appliquent sur TOUS les articles AVANT pagination
   */
  async getPaginated(entreprise, options = {}) {
    const {
      page = 1,
      limit = 100,
      // Filtres textuels
      search,
      nart,
      groupe,
      fourn,
      // true => FOURN doit être STRICTEMENT égal (fiche fournisseur).
      // false/absent => correspondance partielle (filtre libre écran Articles).
      fournExact = false,
      gisement,
      // "deprecies" | "non-deprecies" (stock nul + DEPREC > 1). Autre => pas de filtre.
      deprecation,
      // "positif" (stock > 0) | "zero" (stock <= 0). Autre => pas de filtre.
      stockFilter,
      // Filtres booléens
      enStock,
      hasGencod,
      hasPromo,
      hasDeprec,
      isWeb,
      hasPhoto,
      reapproMag,
      // Filtres numériques
      tgc,
    } = options;

    const cache = await this.getArticles(entreprise);

    // Commencer avec tous les records
    let filteredRecords = [...cache.records];

    // ============ FILTRES TEXTUELS ============

    // Filtre: Recherche textuelle (DESIGN, DESIGN2, NART, GENCOD, REFER)
    if (search) {
      const searchLower = search.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const design = this.safeTrim(record.DESIGN).toLowerCase();
        const design2 = this.safeTrim(record.DESIGN2).toLowerCase();
        const nartVal = this.safeTrim(record.NART).toLowerCase();
        const gencod = this.safeTrim(record.GENCOD).toLowerCase();
        const refer = this.safeTrim(record.REFER).toLowerCase();
        return (
          design.includes(searchLower) ||
          design2.includes(searchLower) ||
          nartVal.includes(searchLower) ||
          gencod.includes(searchLower) ||
          // Un code-barres saisi avec ses zéros de tête (« 0088381121620 »)
          // doit retrouver l'article stocké sans (« 88381121620 ») et
          // réciproquement — cf. utils/codeBarres.js.
          memeCodeBarres(gencod, searchLower) ||
          refer.includes(searchLower)
        );
      });
    }

    // Filtre: Code NART (recherche partielle)
    if (nart) {
      const nartLower = nart.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const nartVal = this.safeTrim(record.NART).toLowerCase();
        return nartVal.includes(nartLower);
      });
    }

    // Filtre: Groupe/Famille
    if (groupe) {
      const groupeLower = groupe.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const groupeVal = this.safeTrim(record.GROUPE).toLowerCase();
        return groupeVal === groupeLower;
      });
    }

    // Filtre: Fournisseur
    if (fourn) {
      const fournLower = fourn.toString().toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const fournVal = this.safeTrim(record.FOURN).toLowerCase();
        // Exact : sinon le fournisseur 3 remonterait aussi 30, 130, 300…
        return fournExact
          ? fournVal === fournLower
          : fournVal.includes(fournLower);
      });
    }

    // Filtre: Gisement (recherche dans GISM1-5 et PLACE)
    if (gisement) {
      const gisementLower = gisement.toLowerCase();
      filteredRecords = filteredRecords.filter((record) => {
        const gism1 = this.safeTrim(record.GISM1).toLowerCase();
        const gism2 = this.safeTrim(record.GISM2).toLowerCase();
        const gism3 = this.safeTrim(record.GISM3).toLowerCase();
        const gism4 = this.safeTrim(record.GISM4).toLowerCase();
        const gism5 = this.safeTrim(record.GISM5).toLowerCase();
        const place = this.safeTrim(record.PLACE).toLowerCase();
        return (
          gism1.includes(gisementLower) ||
          gism2.includes(gisementLower) ||
          gism3.includes(gisementLower) ||
          gism4.includes(gisementLower) ||
          gism5.includes(gisementLower) ||
          place.includes(gisementLower)
        );
      });
    }

    // ============ FILTRES BOOLÉENS ============

    // Filtre: En stock (stock total S1+S2+S3+S4+S5 > 0)
    if (enStock) {
      filteredRecords = filteredRecords.filter((record) => {
        return this.calculateStockTotal(record) > 0;
      });
    }

    // Filtre: A un code GENCOD
    if (hasGencod) {
      filteredRecords = filteredRecords.filter((record) => {
        const gencod = this.safeTrim(record.GENCOD);
        return gencod.length > 0;
      });
    }

    // Filtre: En promotion active
    if (hasPromo) {
      filteredRecords = filteredRecords.filter((record) => {
        return this.isPromoActive(record);
      });
    }

    // Filtre: Article déprécié (DEPREC > 0)
    if (hasDeprec) {
      filteredRecords = filteredRecords.filter((record) => {
        const deprec = parseFloat(record.DEPREC) || 0;
        return deprec > 0;
      });
    }

    // Filtre: Dépréciation (stock total nul + DEPREC > 1)
    if (deprecation === "deprecies" || deprecation === "non-deprecies") {
      const veutDeprecies = deprecation === "deprecies";
      filteredRecords = filteredRecords.filter(
        (record) => this.isArticleDeprecie(record) === veutDeprecies,
      );
    }

    // Filtre: Niveau de stock. Les deux valeurs sont complémentaires
    // (stock négatif — rare — est compté avec le stock nul).
    if (stockFilter === "positif" || stockFilter === "zero") {
      const veutPositif = stockFilter === "positif";
      filteredRecords = filteredRecords.filter(
        (record) => (this.calculateStockTotal(record) > 0) === veutPositif,
      );
    }

    // Filtre: Visible sur le web (WEB === "O")
    if (isWeb) {
      filteredRecords = filteredRecords.filter((record) => {
        const web = this.safeTrim(record.WEB).toUpperCase();
        return web === "O";
      });
    }

    // Filtre: A une photo (FOTO === "F")
    if (hasPhoto) {
      filteredRecords = filteredRecords.filter((record) => {
        const foto = this.safeTrim(record.FOTO).toUpperCase();
        return foto === "F";
      });
    }

    // Filtre: Réappro Magasin (stock total > 0 ET S1 = 0)
    if (reapproMag) {
      filteredRecords = filteredRecords.filter((record) => {
        const stockTotal = this.calculateStockTotal(record);
        const s1 = parseFloat(record.S1) || 0;
        return stockTotal > 0 && s1 === 0;
      });
    }

    // ============ FILTRES NUMÉRIQUES ============

    // Filtre: TGC (taux de taxe)
    if (tgc !== undefined && tgc !== "" && tgc !== null) {
      const tgcValue = parseFloat(tgc);
      if (!isNaN(tgcValue)) {
        filteredRecords = filteredRecords.filter((record) => {
          const taxes = parseFloat(record.TAXES) || 0;
          return Math.abs(taxes - tgcValue) < 0.01; // Tolérance pour les flottants
        });
      }
    }

    // ============ PAGINATION ============
    const totalRecords = filteredRecords.length;
    const totalPages = Math.ceil(totalRecords / limit);
    const startIndex = (page - 1) * limit;
    const paginatedRecords = filteredRecords.slice(
      startIndex,
      startIndex + limit,
    );

    return {
      totalRecords,
      totalPages,
      page,
      limit,
      hasNextPage: startIndex + limit < totalRecords,
      hasPrevPage: page > 1,
      articles: paginatedRecords,
    };
  }

  /**
   * Obtenir les groupes avec comptage
   */
  async getGroupes(entreprise, options = {}) {
    const cache = await this.getArticles(entreprise);
    const groupes = [];

    for (const [code, indices] of cache.indexByGroupe) {
      groupes.push({ code, count: indices.length });
    }

    groupes.sort((a, b) => a.code.localeCompare(b.code));

    // Entrée « VIDE » en TÊTE de liste, et seulement sur demande : les autres
    // écrans (export gisements, API partenaire, config rapports) attendent des
    // codes réels et généreraient une étiquette « __VIDE__ ».
    if (options.inclureVide) {
      const count = this.compterSansValeur(cache, "GROUPE");
      if (count > 0) groupes.unshift({ code: CODE_VIDE, count, vide: true });
    }

    return groupes;
  }

  /**
   * Nombre d'articles dont le champ de regroupement est vide.
   * Balayage direct : ces articles ne sont dans AUCUN index (les index ne
   * retiennent que les valeurs non vides). ~5 ms sur les 100 000 articles de QC.
   */
  compterSansValeur(cache, champ) {
    let n = 0;
    for (const record of cache.records) {
      if (!this.safeTrim(record[champ])) n += 1;
    }
    return n;
  }

  /** Articles dont le champ de regroupement est vide, dans l'ordre du fichier. */
  listerSansValeur(cache, champ) {
    const articles = [];
    cache.records.forEach((record, idx) => {
      if (!this.safeTrim(record[champ])) articles.push(idx);
    });
    return articles;
  }

  /**
   * Obtenir les GISM1 (gisement principal) avec comptage
   */
  async getGism1(entreprise, options = {}) {
    const cache = await this.getArticles(entreprise);
    const gisements = [];

    for (const [code, indices] of cache.indexByGism1) {
      gisements.push({ code, count: indices.length });
    }

    gisements.sort((a, b) => a.code.localeCompare(b.code));

    if (options.inclureVide) {
      const count = this.compterSansValeur(cache, "GISM1");
      if (count > 0) gisements.unshift({ code: CODE_VIDE, count, vide: true });
    }

    return gisements;
  }

  /**
   * Obtenir les codes distincts d'un niveau de gisement (GISM1..GISM5) avec
   * comptage. niveau = 1..5.
   */
  async getGismLevel(entreprise, niveau) {
    const n = parseInt(niveau, 10);
    if (!(n >= 1 && n <= 5)) {
      throw new Error(`Niveau de gisement invalide: ${niveau} (attendu 1..5)`);
    }
    const champ = `GISM${n}`;
    const cache = await this.getArticles(entreprise);
    const compte = new Map();
    cache.records.forEach((r) => {
      const code = this.safeTrim(r[champ]);
      if (code) compte.set(code, (compte.get(code) || 0) + 1);
    });
    return [...compte.entries()]
      .map(([code, count]) => ({ code, count }))
      .sort((a, b) => a.code.localeCompare(b.code, "fr", { numeric: true }));
  }

  /**
   * Récupérer les articles d'un ou plusieurs GISM1.
   * Ordre : selon l'ordre des GISM1 fournis, puis ordre du fichier (par NART).
   * Les doublons (article présent via plusieurs GISM1) sont dédupliqués.
   */
  async findArticlesByGism1(entreprise, gism1List) {
    const cache = await this.getArticles(entreprise);
    const codes = (Array.isArray(gism1List) ? gism1List : [gism1List])
      .map((c) => (c == null ? "" : String(c)).trim())
      .filter(Boolean);

    const articles = [];
    const seen = new Set();
    for (const code of codes) {
      // CODE_VIDE : les articles sans gisement, absents de tout index.
      const indices =
        code === CODE_VIDE
          ? this.listerSansValeur(cache, "GISM1")
          : cache.indexByGism1.get(code);
      if (!indices) continue;
      for (const idx of indices) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        articles.push(cache.records[idx]);
      }
    }
    return articles;
  }

  /**
   * Articles d'un ou plusieurs GISM1, GROUPÉS par code et dans l'ORDRE demandé.
   * Sert à l'impression d'étiquettes, qui commence une nouvelle feuille à chaque
   * changement de gisement : le regroupement doit être fait ici, une fois, et
   * pas reconstitué après coup à partir d'une liste à plat.
   * @returns [{ code, articles }] — les codes sans article sont omis.
   */
  async findArticlesGroupesParGism1(entreprise, gism1List) {
    const cache = await this.getArticles(entreprise);
    return this.regrouperParCodes(cache, gism1List, "GISM1", cache.indexByGism1);
  }

  /** Idem pour les GROUPE (familles). */
  async findArticlesGroupesParGroupe(entreprise, groupeList) {
    const cache = await this.getArticles(entreprise);
    return this.regrouperParCodes(cache, groupeList, "GROUPE", cache.indexByGroupe);
  }

  /**
   * Fabrique les sections { code, articles } d'une sélection de codes.
   * Un article rattaché à plusieurs codes de la sélection n'apparaît que dans
   * la PREMIÈRE section : on n'imprime pas deux fois la même étiquette.
   */
  regrouperParCodes(cache, liste, champ, index) {
    const codes = (Array.isArray(liste) ? liste : [liste])
      .map((c) => (c == null ? "" : String(c)).trim())
      .filter(Boolean);

    const sections = [];
    const seen = new Set();
    for (const code of codes) {
      const indices =
        code === CODE_VIDE ? this.listerSansValeur(cache, champ) : index.get(code);
      if (!indices || indices.length === 0) continue;
      const articles = [];
      for (const idx of indices) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        articles.push(cache.records[idx]);
      }
      if (articles.length) sections.push({ code, articles });
    }
    return sections;
  }

  /**
   * Récupérer les articles d'un ou plusieurs GROUPE (famille).
   * Ordre : selon l'ordre des groupes fournis, puis ordre du fichier (par NART).
   * Les doublons sont dédupliqués.
   */
  async findArticlesByGroupe(entreprise, groupeList) {
    const cache = await this.getArticles(entreprise);
    const codes = (Array.isArray(groupeList) ? groupeList : [groupeList])
      .map((c) => (c == null ? "" : String(c)).trim())
      .filter(Boolean);

    const articles = [];
    const seen = new Set();
    for (const code of codes) {
      // CODE_VIDE : les articles sans groupe, absents de tout index.
      const indices =
        code === CODE_VIDE
          ? this.listerSansValeur(cache, "GROUPE")
          : cache.indexByGroupe.get(code);
      if (!indices) continue;
      for (const idx of indices) {
        if (seen.has(idx)) continue;
        seen.add(idx);
        articles.push(cache.records[idx]);
      }
    }
    return articles;
  }

  /**
   * Obtenir les taux TGC distincts
   */
  async getTgcRates(entreprise) {
    const cache = await this.getArticles(entreprise);
    const tgcSet = new Set();

    cache.records.forEach((record) => {
      const taxes = parseFloat(record.TAXES);
      if (!isNaN(taxes)) {
        tgcSet.add(taxes);
      }
    });

    return Array.from(tgcSet).sort((a, b) => a - b);
  }

  /**
   * Obtenir la structure du fichier DBF
   */
  async getStructure(entreprise) {
    const cache = await this.getArticles(entreprise);
    return {
      ...cache.dbfInfo,
      fields: cache.dbfInfo.fields.map((f) => ({
        name: f.name,
        type: f.type,
        size: f.size,
        decimalPlaces: f.decimalPlaces,
      })),
    };
  }

  /**
   * Invalider le cache d'une entreprise
   */
  invalidate(nomDossierDBF) {
    this.cache.delete(nomDossierDBF);
    console.log(`[ArticleCache] Cache invalidé pour ${nomDossierDBF}`);
  }

  /**
   * Invalider tout le cache
   */
  invalidateAll() {
    this.cache.clear();
    console.log("[ArticleCache] Tout le cache a été invalidé");
  }

  /**
   * Pré-charger le cache pour une entreprise (à appeler au démarrage)
   */
  async preload(entreprise) {
    try {
      await this.getArticles(entreprise);
    } catch (error) {
      console.error(
        `[ArticleCache] Erreur préchargement ${entreprise.nomDossierDBF}:`,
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
        recordCount: entry.records.length,
        loadedAt: new Date(entry.loadedAt).toISOString(),
        indexedTokens: entry.searchIndex.size,
        groupes: entry.indexByGroupe.size,
        articlesEnStock: entry.articlesEnStock.length,
      };
    }
    return stats;
  }

    /**
   * Calculer les statistiques d'articles pour un fournisseur spécifique
   * (Total articles, Total dépréciés)
   */
  /**
   * Calculer les statistiques d'articles pour un fournisseur spécifique
   * Utilise un filtrage String pour être cohérent avec getPaginated
   */
  async getSupplierStats(entreprise, fournCode) {
    const cache = await this.getArticles(entreprise);
    
    // On transforme le code cherché en string nettoyée
    const targetCode = String(fournCode).trim().toLowerCase();

    let total = 0;
    let deprecatedCount = 0;

    // On scanne TOUS les records pour trouver ceux de ce fournisseur
    // C'est plus lent que l'index (O(n)) mais garanti 100% de cohérence avec l'affichage
    cache.records.forEach(record => {
      // 1. Filtre Fournisseur : égalité stricte, comme la liste d'articles
      //    de la fiche fournisseur (getPaginated + fournExact).
      const recordCode = this.safeTrim(record.FOURN).toLowerCase();

      if (recordCode === targetCode) {
        total++;

        // 2. Calcul Dépréciation ("**" + stock nul)
        if (this.isArticleDeprecie(record)) {
          deprecatedCount++;
        }
      }
    });

    const rate = total > 0 ? ((deprecatedCount / total) * 100) : 0;

    return {
      total,
      deprecated: deprecatedCount,
      rate: rate.toFixed(1)
    };
  }
}


// Export singleton
const articleCacheService = new ArticleCacheService();
export default articleCacheService;