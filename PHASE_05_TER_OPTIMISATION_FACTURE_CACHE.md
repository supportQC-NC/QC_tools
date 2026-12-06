# Phase 05 TER — Optimisation mémoire de FactureCache

**Date** : 07/12/2026 · **Fichier modifié** : `backend/services/factureCacheService.js` (+142/−115) — **unique fichier de code touché**. Phases 00-05 intactes, aucun autre cache modifié, aucun TTL/invalidation/horaire changé, rien en production, rien de commité.

---

## 1. Résumé exécutif

Le chargement de FactureCache matérialisait **1,76 M entêtes puis 6,45 M lignes de détail en objets JS avant tout filtrage** : pic mémoire **réellement mesuré (observation externe du RSS) à 5 816 Mo pour UNE société**, la plus grosse allocation du backend et le déclencheur arithmétique des OOM nocturnes. La lecture passe en **lots filtrés et indexés au fil de l'eau** (event loop cédé entre les lots). Résultats, mêmes fichiers figés, même machine :

| | AVANT | APRÈS |
|---|---|---|
| **Pic RSS externe, chargement à froid QC** | **5 816 Mo** | **1 828 Mo** (−69 %) |
| Pic RSS externe, reconstruction avec ancien cache présent (×3) | 5 578 Mo | 4 607 Mo |
| Mémoire retenue après GC (le cache final — inchangé par conception) | 1 577 Mo | 1 577 Mo |
| Durée du chargement QC | 120,2 s | 104-108 s |
| Gel d'event loop max pendant le chargement | 783 ms | **63 ms** |
| Gel max pendant une reconstruction (ancien présent) | 517-551 ms | 184-349 ms |
| Bip d'inventaire pendant une reconstruction, 10 collecteurs : p99 / max | 930 / **3 091 ms** | 662 / **765 ms** |
| **Empreinte SHA-256 exhaustive de l'entrée de cache (455 128 factures + 1 620 929 détails + tous les index)** | `8a9cea96…` | **identique** |

Aucune nouvelle rétention (3 reconstructions successives : heap stable à ±0), intégrité des bips parfaite, single-flight et publication atomique préservés.

## 2. Implémentation initiale

`getFactures` : `readRecords()` **sans argument** sur `facture.dbf` (tableau complet) → filtre année (`getYearFromDate(DATFACT) >= N−1`, **sans borne haute**) → `readRecords()` complet sur `detail.dbf` → filtre `NUMFACT ∈ validNumfacts` → `createCacheEntry` (passe synchrone unique : 5 index entêtes + searchIndex 4 champs + regroupement `detailByNumfact`). TTL 5 min + mtime des deux fichiers, verrou single-flight relâché en `finally`, publication par un unique `cache.set` final. Comportement notable **préexistant** : un `detail.dbf` tronqué ne lève AUCUNE erreur (publication partielle silencieuse) — constaté au banc sur l'ancienne version.

## 3. Consommateurs (exhaustif, vérifié)

`factureController` (écran Factures : liste paginée, détail, recherche, représentants, stats TYPFACT, structure, invalidate), `EntrepriseControlleur:568` (représentants), `analyseCaDataService` (Analyse CA), `commerciauxService` (écran Commerciaux), `journalCaisseService`, `topArticlesService` (+ via lui le **snapshot IA de 03:15**), `factureAnalyseService`, `aiAssistantService`. Aucune tâche de fond autre que le snapshot IA. L'espace commercial n'y touche pas (index colonnaires séparés).

## 4-5. Modifications

Dans `getFactures` uniquement (+ extraction `indexerEntete`) :
- lecture `facture.dbf` par lots de **10 000** : filtre année appliqué par enregistrement, entête retenue **poussée puis indexée immédiatement** (`indexerEntete` — copie champ par champ de l'ancienne logique, mêmes clés, même ordre d'insertion = ordre du fichier) ; `setImmediate` entre les lots ;
- lecture `detail.dbf` par lots de **20 000** : lignes retenues poussées **directement dans `detailByNumfact`** (plus aucun tableau intermédiaire de 1,6 M de pointeurs) ; `setImmediate` entre les lots ;
- entrée de cache assemblée **champ pour champ identique** (y compris l'ordre des clés) et publiée par le même `cache.set` unique ; `createCacheEntry` (devenu sans appelant) replié dans `indexerEntete` ;
- journaux conservés + une ligne de timing ajoutée (lecture entêtes / lecture détails / filtrage+indexation, tailles de lots) ;
- tailles de lots surchargeables par `FACTURE_CACHE_LOT_ENTETES/_DETAILS` (ajustement prod sans redéploiement).
Inchangés : TTL, mtimes, `isCacheValid` (et ses `statSync` préexistants), `existsSync` d'entrée, verrou, toutes les méthodes publiques, gestion d'erreur (tout le corps reste dans le même try/finally : un échec en cours de lot ne publie rien, l'ancienne entrée reste servie, le verrou est relâché).

## 6. Justification des tailles de lots (banc QC, fichiers locaux figés)

| Lots entêtes/détails | Pic RSS externe | Durée | Gel event loop max | Ouvertures de fichier/chargement QC |
|---|---|---|---|---|
| 5 000 / 5 000 | 1 820 Mo | 101,8 s | 74 ms | ~1 642 |
| **10 000 / 20 000 (retenu)** | **1 828 Mo** | 108,0 s | **63 ms** | **~499** |
| 25 000 / 30 000 | 2 481 Mo | 104,0 s | 258 ms | ~286 |
| 50 000 / 100 000 | 2 195 Mo | 106,9 s | 265 ms | ~100 |

`dbffile` rouvre le fichier à chaque `readRecords()` : sur le **SSHFS de production**, chaque ouverture coûte un aller-retour — 10 000/20 000 garde le pic et les gels au plancher tout en divisant par 3,3 les ouvertures par rapport aux petits lots. La taille d'ArticleCache (500) n'a **pas** été reprise : ses enregistrements sont ~3× plus larges et son fichier 15× plus petit.

## 7-9. Mesures détaillées

Méthodologie : processus isolés `--expose-gc --max-old-space-size=8192`, fichiers **figés copiés en local en une passe** (facture.dbf 390 Mo + detail.dbf 1 169 Mo + bouraïl 7 Mo — aucune lecture massive répétée sur les partages pendant les inventaires en cours), **pic RSS observé DE L'EXTÉRIEUR** (sondage du process toutes les 150 ms par le wrapper, comme demandé — l'échantillonneur interne est aveugle pendant les gels), mémoire retenue après double GC forcé, `monitorEventLoopDelay` p50/p95/p99/max. AVANT = version matérialisée depuis `git show HEAD:` (identique à la prod sur ce fichier).

Chargement à froid QC — AVANT : pic 5 816 Mo, 120,2 s, retenu 1 577 Mo, event loop p50/p95/p99/max = 15/22/25/783 ms. APRÈS (10000/20000) : pic **1 828 Mo**, 108,0 s (timings : lecture entêtes ~41 s, lecture détails ~52 s, filtrage+indexation ~14 s), retenu 1 577 Mo, event loop 13/18/28/**63** ms. Société de contrôle (bouraïl, 12 666 factures) : 626 → 534 ms, SHA identique.

## 10. Lectures réseau

+~498 ouvertures/fermetures par chargement QC (1 → 499). En local : incluses dans les durées ci-dessus (durée totale en BAISSE). Sur SSHFS : surcoût estimé 0,5-5 s par chargement selon la latence — contre un chargement de plusieurs minutes ; la variable d'environnement permet d'agrandir les lots si l'observation prod (`[FactureCache]` logue désormais les timings) montrait un surcoût anormal. Gain non chiffrable ici : ne plus jamais demander au SSHFS les 2/3 du fichier pour les jeter.

## 11-12. Reconstructions successives et concurrence

3 reconstructions successives avec ancien cache présent (les deux versions) : heap retenu **stable** (±0 — aucune rétention cumulative, ancienne entrée bien libérée après remplacement) ; pic du run complet 5 578 → 4 607 Mo ; gels max 517-551 → 184-349 ms. Concurrence : 10 appels simultanés même société → **1 seul chargement**, même instance pour tous ; 2 sociétés en parallèle → instances distinctes, comptes exacts. (Comportement préexistant conservé : après `await` du verrou, le résultat n'est pas re-vérifié en cas d'échec du chargement attendu — fragilité notée en 05 BIS §5.3, inchangée ici, hors périmètre.)

## 13. Non-régression (exhaustive)

- **Empreinte SHA-256 de l'INTÉGRALITÉ de l'entrée** (chaque enregistrement champ par champ, chaque index avec son ordre d'insertion, chaque Set du searchIndex, chaque groupe de détails, métadonnées) : **identique** sur QC (455 128 factures, 1 620 929 détails, 400 527 groupes, 497 743 tokens) et bouraïl.
- **Méthodes publiques** : 16 sorties comparées (findByNumfact ×3, getDetailByNumfact ×3 — enrichissement article compris —, getPaginated ×6 combinaisons de filtres/tri/dates, search, getRepresentants, getTypfactStats, getStats) : **identiques**, à l'exception du champ `loadedAt` de `getStats` (horodatage du chargement — différent entre deux exécutions par nature, vérifié caractère par caractère comme seul écart).
- Cas limites : fichier tronqué (comportement **identique** à l'ancien : publication partielle silencieuse, pas de verrou résiduel, chargement sain possible ensuite), société absente (mêmes erreurs `existsSync`).

## 14. Fichiers modifiés pendant la lecture

`recordCount` est capturé **à l'ouverture** (une seule ouverture logique par fichier, comme avant) : un ajout Stock XL pendant la lecture est ignoré dans les deux versions. La fenêtre d'exposition aux écritures concurrentes est **inchangée** : l'ancien `readRecords()` unique lisait déjà séquentiellement pendant ~2 minutes (en interne par paquets de 1 000) ; la durée totale de lecture est équivalente (et même plus courte). Une modification d'un enregistrement déjà lu/pas encore lu produit le même résultat qu'avant (lecture des octets courants à l'offset) ; la détection mtime invalidera le cache au tour suivant, comme avant. **Aucune nouvelle règle de fraîcheur ni de cohérence introduite.**

## 15. Gestion des erreurs

Identique : tout échec (ouverture, lot, stat) remonte dans le même `try`, le verrou est relâché en `finally`, **rien n'est publié** (vérifié au banc : erreur simulée → `cache.get` vide, ancien conservé le cas échéant, verrou absent, chargement suivant sain).

## 16. Impact sur les collecteurs (mesuré, même process)

Bips réels (`addLigneCollecte` phase 03, Atlas dev, collectes de test supprimées après) PENDANT une reconstruction QC : 10 collecteurs — p99 930 → **662 ms**, max 3 091 → **765 ms** ; 5 collecteurs — p95 177 ms, max 371 ; 1 collecteur — max 2 067 ms (pic isolé unique, vraisemblablement GC majeur ou aléa Atlas — signalé, non reproduit aux paliers supérieurs). **Intégrité des quantités : exacte sur tous les runs, 0 erreur.** S'y ajoutent les gains indirects : pression GC moindre (pic ÷3), risque d'OOM pendant l'inventaire fortement réduit.

## 17-18. Gains démontrés / supposés

**Démontrés** : pic −3,99 Go à froid (−69 %), −~1 Go en reconstruction, gels ÷12 au chargement, bip max ÷4 sous reconstruction, durée −10 %, zéro divergence fonctionnelle, zéro rétention nouvelle. **Supposés (prod)** : suppression du scénario « snapshot IA 03:15 + pic 5,8 Go = OOM » pour UNE société — mais le snapshot enchaîne 15 sociétés et les AUTRES causes de 05 BIS demeurent : **cette phase réduit fortement le risque d'OOM, elle ne prétend pas l'éliminer** ; le retenu (1,58 Go/société chargée) est inchangé, c'est un chantier distinct (filtrage plus fin, éviction — 05 BIS P1).

## 19. Risques résiduels

1. Comportements préexistants conservés volontairement : fichier tronqué silencieux, `statSync`/`existsSync` sur le chemin de chargement, `undefined` possible après un verrou dont le chargement a échoué — à traiter dans une phase dédiée si souhaité.
2. Les ~499 ouvertures sur SSHFS restent à observer en prod (logs de timing fournis ; variables d'env en soupape).
3. Le pic de reconstruction (~4,6 Go ancien+nouveau) reste élevé si deux sociétés se reconstruisaient en parallèle — même limite qu'avant, en mieux.
4. Rappel 05 BIS : `max_memory_restart` pm2 non configuré (relevé prod transmis) — recommandation d'exploitation hors périmètre de cette phase.

## 20. Limites des tests

Fichiers locaux (pas de latence SSHFS) ; une seule grosse société réelle (QC) + une petite ; pas de test sur WEL/PB (entêtes DBF à champs dupliqués — couverts par `readMode:"loose"` inchangé, non exercés faute de données volumineuses) ; Atlas dev throttlé pour les bips (ratios fiables, valeurs absolues non).

## 21. Déploiement ultérieur

Avec les phases 01-05 (aucune dépendance d'ordre), redémarrage backend ; rien à configurer. Surveiller la nouvelle ligne `[FactureCache] … (lecture entêtes X ms, lecture détails Y ms, …)` et le RSS pm2 autour de 03:15.

## 22. Retour arrière ciblé

`git checkout -- backend/services/factureCacheService.js` (avant commit) ou revert du commit dédié — **ce fichier n'est porteur d'aucune autre phase** (vérifié : les phases 00-05 ne l'avaient jamais touché), le retour arrière ne les affecte donc pas. Aucun état persistant.

---
Fin de phase. Critères §12 : résultats identiques ✔ (SHA + méthodes), pic en baisse mesurable ✔, aucune rétention nouvelle ✔, reconstructions fiables ✔, erreurs sans publication partielle nouvelle ✔, inventaire non dégradé (amélioré) ✔, phases précédentes intactes ✔. En attente de validation — ProformaCache non commencé.
