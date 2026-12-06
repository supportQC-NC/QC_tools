# Phase 05 BIS — Audit mémoire du backend (OOM 8 Go en production)

**Date** : 07/12/2026 · **Phase d'audit UNIQUEMENT** : aucun code applicatif modifié, aucune action en production, scripts de diagnostic exécutés exclusivement en développement (processus isolés, lecture seule des DBF). Phases 00-05 intactes.

---

## 1. Résumé exécutif

**Il n'y a pas de fuite mémoire au sens classique dans les gros caches** (mesuré : leur invalidation rend 100 % de la mémoire). Les 8 Go saturent par la **combinaison arithmétique** de quatre mécanismes, tous démontrés :

1. **Accumulation sans AUCUNE éviction** : pas une seule borne de taille, pas un seul balayage, nulle part dans le backend ; un TTL périmé ne libère rien (il n'est testé qu'au prochain accès de la même clé). Des tâches planifiées garantissent le remplissage multi-sociétés (proformas de TOUTES les sociétés actives chaque heure, articles de toutes les sociétés à 18:00, factures de TOUTES les sociétés — inactives comprises — à 03:15).
2. **Des caches individuellement énormes** (mesures réelles en dev, données QC) : `factureCache` **≈ 1,58 Go retenus** ; `articleCache` **747 Mo** (+ 495 Mo pour 3 sociétés de plus) ; `proformaCache` **462 Mo** (+163 SITEC) ; index detail commercial **~270 Mo** — et en prod le warmer (encore déployé) entretient en plus ~330 Mo d'index factures par société à commercial actif.
3. **Pics transitoires de reconstruction** : double tampon systématique (ancien + nouveau), mesuré **+738 Mo** pour une reconstruction articleCache QC ; `factureCache` matérialise **tout `detail.dbf` (6,45 M objets) AVANT filtrage** → pic ≥ 3 Go pour UNE société (mesuré ensuite en phase 05 TER : **5,8 Go**) ; `getIndexDetail` : pic mesuré **3,57 Go**.
4. **Deux rétentions réellement non bornées** (croissance monotone avec l'uptime) : `entreesRangeCache` (une clé nouvelle PAR SOCIÉTÉ ET PAR JOUR, jamais purgée — alimentée automatiquement par le warmer en prod) et la rétention des **buffers entiers via `subarray`** (index commerciaux dimensionnés sur 6,2 M lignes quel que soit le volume utile : ~250-300 Mo/société au lieu de ~40).

**Les 4 crashs tombent tous dans des fenêtres de tâches planifiées** (03:05+03:15, 18:00+18:05, 07:05 — fuseau des horodatages pm2 corroboré depuis par `ps lstart` : redémarrage 07:13:31 locale). Les phases 01-05 réduisent le problème mais **ne suffisent pas** : le snapshot IA de 03:15 et le tour proforma horaire ne sont pas touchés (§9).

## 2. Analyse des crashs

| Crash | Fenêtre de tâches (Nouméa) | Mécanisme probable |
|---|---|---|
| 04/12 03:26 · 06/12 03:24 | **03:05** tour proforma ×15 sociétés (chaque heure) puis **03:15** `aiSnapshotService.refreshAll()` → `factureCacheService.getFactures` pour **TOUTES les sociétés (`Entreprise.find({})`, inactives comprises), SANS garde anti-réentrance** | heap de régime (caches multi-sociétés + warmer) + pic facture → plafond 8 Go à +9/+11 min |
| 04/12 18:48 | **18:00** photo réappro (articleCache + fournissCache × toutes sociétés actives) encore en cours à **18:05** quand le tour proforma ×15 démarre | deux tours lourds superposés + warmer toutes les 8 min |
| 07/12 07:13 | **07:05** tour proforma ×15 | reconstruction proforma (double tampon ≈ 1,2 Go/société) sur heap déjà chargé |

Diagnostic cohérent avec : « heap 3-4 Go après ~90 min », `Mark-Compact` de 2,5-3,4 s (GC d'une old-space géante — ce sont aussi des gels d'event loop), event loop p95 1 728 ms, et les « missed executions » node-cron (symptôme des tours qui débordent, pas cause). `max_memory_restart` pm2 : non configuré (relevé prod).

## 3-4. Cartographie exhaustive des caches et empreintes

### Mesures RÉELLES (dev, processus isolé `--expose-gc`, DBF de production lus en réseau, mémoire RETENUE après double GC)

| Étape | Durée | Retenu (Δ heap) | Pic transitoire | Gel event loop max |
|---|---|---|---|---|
| articleCache QC (102 679 art.) | 9,6 s | **+747 Mo** | 780 Mo | 122 ms |
| articleCache DQ / SITEC / MQ | 3,2/2,1/1,8 s | **+241 / +159 / +95 Mo** | — | ~110 ms |
| Reconstruction articleCache QC (double tampon, code phase 02) | 7,8 s | +2 Mo (aucune rétention) | **1 986 Mo** (= +738 de pic) | 117 ms |
| proformaCache QC (84 079 + 1 180 797 lignes) | 13,5 s | **+462 Mo** | — | 44 ms |
| proformaCache SITEC | 4,8 s | +163 Mo | — | 120 ms |
| artplus QC (635 146 lignes) | 2,8 s | +31 Mo | — | 41 ms |
| **factureCache QC** (455 102 entêtes 2025-26 + 1 620 826 lignes retenues, sur 1,76 M + 6,45 M lues) | ~2-3 min | **≈ +1 577 Mo** (par différence) | mesuré en 05 TER : **5 816 Mo** | — |
| commercialAnalyse `getIndexDetail` QC (code PROD, 186 s — inclut un rechargement articleCache) | 186 s | +1 018 Mo (dont ~747 d'articleCache → **~270 Mo pour l'index**) | **3 568 Mo** | — |
| `invalidate()` articleCache puis proformaCache | — | **−748 / −462 Mo : libération TOTALE → pas de fuite interne** | — | — |

### Synthèse structurelle (détail fichier:ligne dans l'audit complet des agents, repris ici)

- **Aucune politique d'éviction dans tout le backend** (grep exhaustif : aucune borne, aucun balayage, aucun hook mémoire ; les `invalidateAll()` existent mais ne sont appelés nulle part). TTL testés à la lecture seulement.
- **Single-flight correct partout** sauf `rapportTgcService` (aucun verrou : N requêtes simultanées du même mois = N scans parallèles de facture+detail). Verrous tous relâchés en `finally` (pas de fuite de locks).
- **Double tampon** à chaque reconstruction sur tous les caches de classe (ancien publié jusqu'au `set` final) ; `articleService` et `commandeService` servent en plus l'ancien pendant (SWR) — correct fonctionnellement, coûteux en pic.
- **Multi-sociétés garanti par le code** : tour proforma horaire (toutes actives), photo réappro 18:00 (toutes actives), snapshot IA 03:15 (**toutes, `find({})`**), `clientCacheService.preloadAll` (toutes, sur consultation d'une fiche client), `filialesService.buildReseau` (12 sociétés d'articleCache+fournissCache d'un coup).
- Caches à **clé composite jamais purgée** : `entreesRangeCache` (`dossier::start::end`, end = date du jour → +N entrées/jour), `entreesByDate` (`dossier::ymd`), caches de classeurs FTP par chemin (`analyseStockService`, `analyseCaMensuelleService`, `analyseCaMatriceService`, `statsCommerciauxService` — un classeur ExcelJS parsé retenu à vie par fichier consulté), `rapportTgc` (`dossier::mois`).
- Défauts d'allocation chiffrés : `commercialAnalyseService` 7 TypedArrays alloués à `recordCount` (6,2 M) et renvoyés en `subarray` → **le buffer ENTIER est retenu** (~250 Mo/société) ; `commercialService.getIndexFactures` : 2 `Array(1,7 M)` non tronqués + **`parNumfact` construit sur TOUTES les années** (~250 Mo) avant le filtre N/N-1 ; `frequentationService` idem (32 Mo, assumé).
- Divers sains : socket/chat (nettoyés au disconnect), mailing/météo (pas de DBF), timers maîtrisés, pas d'accumulation de listeners, pas de scheduler retenant son résultat précédent. Upload exécutables : 200 Mo en RAM par fichier (multer memoryStorage) — pic déclenchable, sans lien avec les crashs nocturnes.

## 5. ProformaCache — analyse détaillée

- **Gardé en mémoire** : TOUTES les entêtes (84 079) + **TOUT `prodet.dbf` (1 180 797 lignes)** dans `prodetRecords` **ET** `prodetByNumfact` (mêmes références — le tableau global `prodetRecords` n'est d'ailleurs utilisé par aucune méthode : rétention pure) + 4 index d'indices + searchIndex. **462 Mo mesurés** (QC).
- **Pourquoi il se reconstruit sans arrêt** : (1) le **tour horaire** `reapproProformaScheduler` (HH:05) appelle `getProformas` pour **toutes les sociétés actives** — et son TTL de 5 min étant 12× plus court que la période, chaque tour est une reconstruction complète ×N ; (2) le TTL de 5 min invalide même un fichier **inchangé** (le défaut corrigé sur articleService en phase 02, jamais porté ici) ; (3) `proforma.dbf`/`prodet.dbf` bougent à chaque saisie commerciale, **sans plancher ni rechargement en fond : la requête qui tombe dessus paie 41-76 s, en bloquant** (readRecords complet + indexation 1,26 M itérations d'un bloc, aucun `setImmediate`).
- **Chevauchements** : single-flight correct par société ; mais l'ancienne entrée + la nouvelle en construction coexistent (pic ≈ 1 Go/société), et des consommateurs gardent l'ancienne vivante par closure pendant leurs boucles Mongo (import réappro, import bipage) → trois empreintes possibles.
- **Double copie des entêtes** : `commercialService.getIndexProformas` relit `proforma.dbf` de son côté (~40 Mo de plus).
- **Impact inventaire DIRECT** : l'import de proformas dans une zone (`bipageImportService`, `inventaireProformaController`) et deux `fs.statSync` sur le partage **à chaque accès** — pendant que les collecteurs bipent.

## 6. FactureCache — le pic dominant

`getFactures` fait `readRecords()` **sans argument** : **1,76 M entêtes puis 6,45 M lignes matérialisées en objets JS AVANT filtrage** (le commentaire d'en-tête du fichier prétend le contraire). Retenu après filtrage 2025-2026 : **≈ 1,58 Go mesurés**. Déclencheurs : **snapshot IA 03:15 pour TOUTES les sociétés**, puis à la demande (écran Factures, Analyse CA, Journal de caisse, Top articles, assistant IA, liste des représentants d'une fiche société). Aucune éviction. **→ Traité par la phase 05 TER.**

## 7-8. Reconstructions simultanées et références persistantes

Aucune garde CROISÉE entre schedulers : 03:05 (proforma ×15) chevauche 03:15 (facture ×15) ; 18:00 (article ×15) chevauche 18:05 (proforma ×15) ; en prod s'ajoute le **warmer commercial toutes les 8 min, `setInterval` async SANS garde de réentrance** (un tour > 8 min s'empile sur le suivant). Références persistantes anormales : `entreesRangeCache`/`entreesByDate` (monotones), buffers `subarray`, `parNumfact` toutes-années, classeurs FTP par chemin, promesses de `_analyseCache` (assistant IA), heartbeat SSE sans `res.on("close")`. Pas de fuite de timers/listeners/locks par ailleurs.

## 9. Impact des phases 01-05 (démontré vs supposé)

| Phase | Effet mémoire | Statut |
|---|---|---|
| 01 — warmer supprimé | Supprime l'entretien périodique des index commerciaux (~330 Mo/société + pics 2×/8 min) ET l'alimentation automatique quotidienne d'`entreesRangeCache` | **Démontré** (code) — mais les MÊMES index se reconstruisent au premier clic d'un commercial (rétention identique, fréquence moindre) |
| 02 — articleCache | Reconstructions ÷10-20 (plancher 60 s + plus de rebuild sur fichier inchangé) → pics de +738 Mo beaucoup plus rares ; mesuré : aucune rétention résiduelle | **Démontré** (mesures) — l'empreinte de régime (747 Mo QC) est INCHANGÉE |
| 03/05 — Mongo | Volume Atlas et CPU, pas le heap DBF | neutre mémoire |
| **Ce que les phases NE corrigent PAS** | le snapshot IA 03:15 (facture ×15, sans garde), le tour proforma horaire ×15 et son TTL 5 min, le pic `readRecords()` complet de factureCache (**traité depuis par la phase 05 TER**), l'absence totale d'éviction, `entreesRangeCache` | **Les crashs de 03:2x et 07:13 peuvent se reproduire avec les phases 01-05 déployées.** |

## 10-11. Causes confirmées / suspectées

**Confirmées** (code + mesures) : accumulation multi-sociétés sans éviction ; empreintes unitaires (mesures §3) ; pics de double tampon ; `readRecords()` complet de facture/proforma/commande/client ; tours planifiés multi-sociétés aux heures des crashs ; absence de garde anti-réentrance du snapshot IA et du warmer (prod) ; rétentions `subarray`/`parNumfact`/`entreesRangeCache` ; TTL proforma 5 min < période du tour horaire.
**Suspectées, non démontrées** : attribution de CHAQUE crash à SA fenêtre ; contribution d'une conversation assistant IA multi-sociétés aux crashs de 18:48/07:13 (le prompt système pousse un outil par société — à croiser avec `aiconversations`) ; part exacte de `commandeService`/`verif.dbf` (non mesurés).

## 12. Risques pour l'inventaire de vendredi

Avec 10 collecteurs : (1) un crash OOM nocturne la veille laisse pm2 redémarrer — pas de perte de données inventaire (Mongo), mais caches froids au matin ; (2) un **crash en journée** (écran Factures/Analyse ouvert + tour proforma de HH:05) interromprait les bips en vol — l'idempotence `bipId` protège les données, l'agent re-bipe ; (3) les GC de 2,5-3,4 s et les tours horaires sont des gels que les collecteurs subissent. Le déploiement des phases 01-05 (+ 05 TER) réduit fortement (2) et (3) ; le risque nocturne 03:15 est fortement réduit par 05 TER mais pas éliminé (15 sociétés enchaînées, autres caches).

## 13. Recommandations (implémentation sur validation)

**P0 — avant vendredi** :
1. **Neutraliser temporairement le snapshot IA de 03:15** ou le réduire (sociétés actives seulement + garde de réentrance + rotation). Impact : l'assistant IA recalcule à la demande (repli < 48 h déjà prévu) — aucune fonctionnalité perdue. Risque quasi nul ; retour arrière : réactiver le cron.
2. **Porter sur `proformaCacheService` les corrections phase 02** (pas de reconstruction sur fichier inchangé, plancher, lots cédants) + **décaler le tour réappro-proforma à HH:35**. Test : référentiel byte-à-byte comme phases 03/05 TER.
3. **Supprimer le pic `readRecords()` complet de `factureCacheService`** → **FAIT en phase 05 TER** (pic 5 816 → 1 828 Mo).
4. **Opérationnel, sans code** (décision exploitation) : redémarrage pm2 programmé ~02:30 tant que les correctifs ne sont pas déployés ; configurer `max_memory_restart` (ex. 7G) pour un redémarrage propre plutôt qu'un crash V8.

**P1** : balayeur d'éviction global (suppression des entrées au TTL périmé — fraîcheur inchangée par définition) ; vraies copies au lieu de `subarray` (÷6 sur les index commerciaux) ; `parNumfact` filtré N/N-1 (−250 Mo) ; purge par fenêtre d'`entreesRangeCache`/`entreesByDate` et des caches de classeurs FTP ; single-flight sur `rapportTgc` ; garde de réentrance + `isActive:true` sur le snapshot IA ; supprimer `prodetRecords` (référence morte) ; `res.on("close")` sur le SSE assistant.
**P2** : sortir les analyses lourdes du process API (worker/process dédié) ; budget mémoire global des caches (LRU par octets) ; structures compactes pour articleCache (~747 → ~150 Mo) ; migration des 8 consommateurs historiques de factureCache vers des index colonnaires correctement tronqués ; `statSync` → `fs.promises.stat` dans les 8 caches restants.

## 14-15. Plan de correction et tests de non-régression

Ordre : P0.1 (1 ligne, réversible) → P0.2 (motif phase 02 + référentiel proforma byte-à-byte sur copies figées) → P0.3 (**fait, 05 TER**) → déploiement AVEC les phases 01-05 → observation `[InstrInv]`/pm2 une journée → P1 par lots avec les mêmes harnais. Tests systématiques : réponses byte-identiques (harnais réutilisables), mesures mémoire avant/après (scripts conservés en scratchpad), aucune modification de règle métier ni d'écran.

## 16. Limites de l'audit

Mesures en dev (CPU/réseau différents, pas de trafic concurrent) ; `commandeService`, `verif.dbf`, `clientCache` non mesurés ; aucun heap dump de prod (interdit, à juste titre) — le retainer tree réel reste à confirmer sur staging si disponible.

---
Fin de phase : audit uniquement, aucun code modifié, rien en production.

*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé depuis la session de travail (avec mise à jour des renvois vers la phase 05 TER réalisée depuis).*
