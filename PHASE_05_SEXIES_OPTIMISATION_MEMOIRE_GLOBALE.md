# Phase 05 SEXIES — Optimisation globale de la mémoire backend

**Date** : 07/12/2026 · Phases 00-05 TER déployées, 05 QUATER/QUINQUIES conservées intactes (watcher non retouché). Rien n'est commité ni déployé ; fixtures locales uniquement ; aucune action en production.

---

## 1-2. Cartographie et budget mémoire (constats 05 BIS re-vérifiés dans le code ACTUEL)

| Poste | État après les phases précédentes | Mesure (dev, retenu après GC) |
|---|---|---|
| ArticleCache | traité (02 : lots, plancher) — régime inchangé | 747 Mo QC (+241/+159/+95 par société supplémentaire) |
| FactureCache | traité (05 TER : pic 5,8 → 1,8 Go) — retenu inchangé | ≈ 1 577 Mo QC |
| ProformaCache | traité (05 QUINQUIES : gels ÷5,6, −10 Mo) | 462-472 Mo QC |
| **Index commerciaux (`subarray`)** | **TRAITÉ CETTE PHASE** | voir §5 |
| Artplus | non traité (31 Mo QC — faible) | — |
| `entreesRangeCache`/`entreesByDate` (clé datée, jamais purgée) | non traité → proposition §10 | croissance/jour |
| Caches classeurs Excel/FTP (par chemin, sans TTL) | non traité (purge = changement de fraîcheur) → §10 | par fichier consulté |
| RapportTgc | **single-flight ajouté cette phase** (seul cache sans verrou) | agrégats seuls (sain) |
| `_analyseCache` IA (promesses) | **purge opportuniste ajoutée cette phase** | — |
| SSE heartbeat | **fuite corrigée cette phase** | — |
| Timers/listeners/verrous | sains (vérifié 05 BIS, re-confirmé) | — |
| Budget de régime estimé (QC seule, tout chaud) | — | ≈ 1,8-2,1 Go ; multi-sociétés + tours planifiés → 4-6 Go ; + un pic de reconstruction → la zone des crashs |

## 3-4. Causes des accumulations et des crashs V8 (inchangées dans leur structure)

Accumulation multi-sociétés sans AUCUNE éviction + pics de double tampon + tours planifiés superposés (03:05/03:15/18:00-18:05 — fenêtres des 4 crashs) + rétentions `subarray`/clés datées. Les phases 01→05 QUINQUIES ont réduit les PICS (facture ÷3) et les COÛTS ; **la fréquence des tours et l'absence d'éviction restent les causes structurelles** → propositions §10.

## 5. Optimisations réalisées (équivalence démontrée pour chacune)

| # | Modification | Fichier | Preuve d'équivalence |
|---|---|---|---|
| 1 | **Compactage `subarray` → `slice`** des 6 TypedArrays + troncature des 2 `Array(capacité)` (`numfact`, `noms` — renvoyés à PLEINE capacité 1,75 M pour n = 391 k) | `commercialService.js` (buildFactureIndex) | consommateurs tous bornés par `idx.n` (vérifié par grep) ; SHA élément-par-élément de TOUT l'index (colonnes + resas + dernierAchat + dernieresFactures + parNumfact) **identique** |
| 2 | Compactage `slice` des 7 TypedArrays du détail (capacité 6,41 M) | `commercialAnalyseService.js` | SHA des 5 292 770 lignes + dictionnaires **identique** |
| 3 | Compactage `slice` des 5 colonnes (jamais tronquées, capacité 1,75 M) | `frequentationService.js` | boucle unique bornée par `n` (vérifié) ; SHA des résultats `getFrequentation` ×3 appels (pas 60/30/15, filtre jour), champs volatils normalisés, **identique** |
| 4 | **`res.on("close")` sur le heartbeat SSE** (timer + closure fuyaient sur connexion abandonnée pendant un appel OpenAI pendant) | `aiAssistantController.js` | flux normal inchangé (clearInterval idempotent) |
| 5 | **Purge opportuniste des entrées EXPIRÉES de `_analyseCache`** (promesses retenant les agrégats, une clé par couple de dates, jamais purgées) | `aiAssistantService.js` | une entrée expirée est de toute façon rejetée à la lecture — la supprimer ne change aucun résultat |
| 6 | **Single-flight sur `getRapportTgc`** (seul cache du backend sans verrou : N appels simultanés = N scans parallèles facture+detail) | `rapportTgcService.js` (corps extrait tel quel dans `calculerRapportTgc`) | SHA du rapport **identique** ; 5 appels simultanés → même résultat pour tous |
| 7 | **Instrumentation `[InstrMem]`** : 1 ligne/5 min — rss/heapUsed/heapTotal/external/arrayBuffers + entrées par cache (`.size`, O(1), aucun parcours d'objets, aucun GC forcé) + chargements en cours ; logs internes seulement | `instrumentationMemoireService.js` (nouveau) + 2 lignes `server.js` | passif |

**Fichiers modifiés (liste exacte)** : `backend/services/commercialService.js`, `commercialAnalyseService.js`, `frequentationService.js`, `rapportTgcService.js`, `aiAssistantService.js`, `backend/controllers/aiAssistantController.js`, `backend/server.js`, + nouveau `backend/services/instrumentationMemoireService.js`.

## 6-7. Mesures (fixtures figées QC : facture 390 Mo, detail 1 169 Mo, clients ajouté ; mesures réelles, pic échantillonné + retenu après GC)

| Mesure | AVANT | APRÈS |
|---|---|---|
| `getIndexFactures` : retenu / arrayBuffers | 213 Mo / 63 Mo | **192 Mo / 28 Mo** |
| `getIndexDetail` : arrayBuffers cumulés | 309 Mo | **230 Mo** |
| Fréquentation : arrayBuffers cumulés | 341 Mo | **258 Mo** |
| **Total ArrayBuffers retenus par les 3 index (QC)** | **341 Mo** | **258 Mo (−83 Mo/société, −24 %)** |
| Durées de construction | 30,0 / 91,6 / 33,0 s | 30,3 / 90,8 / 31,8 s (équivalent) |
| Dérive après 50 cycles d'accès à chaud | — | **+1 Mo** (aucune rétention nouvelle) |
| TGC : 5 appels simultanés d'un même mois | 5 résultats identiques | identiques, partagés (1 calcul) |

Lecture honnête : (a) le gain du détail est limité **parce que** `parNumfact` toutes-années fait légitimement retenir 82 % des lignes (5,29 M sur 6,41 M — mesuré ; le commentaire du code qui annonce « N/N-1 » est faux, comportement conservé tel quel) — le borner serait un changement fonctionnel (§10) ; (b) en prod, les volumes diffèrent (dev ≈ prod sur facture.dbf) ; (c) le heapUsed ne bouge pas sur ces postes : les TypedArrays vivent dans `external/arrayBuffers`, c'est là que le gain se lit — et dans le RSS.

## 8. Tests de non-régression

4 SHA byte-à-byte ancien/nouveau **identiques** (index factures complet avec ses 5 structures annexes ; détail 5,29 M lignes + dictionnaires ; fréquentation 3 appels publics ; rapport TGC) — versions « avant » matérialisées depuis `git show HEAD:` (= la prod déployée) avec imports croisés recâblés. Concurrence TGC testée. Boot serveur réel OK (`[InstrMem]` émet, 0 stderr). `node --check` sur les 8 fichiers. Aucune fonctionnalité/règle/contrat/horaire/fraîcheur modifiés ; watcher intact. **Limite** : `analyser()` (agrégats commerciaux) non exerçable sur les fixtures dev — `clientCacheService` plante sur un champ null des données dev (bug préexistant noté en 05 BIS §16, indépendant de cette phase) ; ses agrégats dérivent entièrement de l'index détail, SHA-é élément par élément. Latences collecteurs 1/5/10/15 : non re-mesurées ici — aucune des zones modifiées n'est sur le chemin du bip (vérifié : aucun consommateur commun), et les bancs des phases 05 TER/QUINQUIES couvrent déjà ce scénario pendant les reconstructions lourdes.

## 9. Risques résiduels

Pics de double tampon inchangés (proforma ~1 Go, article ~0,74 Go) ; accumulation multi-sociétés sans éviction (le cœur du problème — §10) ; tours planifiés superposés ; `subarray` : il reste `resaEntreesService` (spread de header par ligne, ~10-15 Mo, non touché — changement de forme d'objets) ; clientCache préexistant (bug champ null + `tiers.dbf` non surveillé).

## 10. Propositions nécessitant votre autorisation (par priorité)

**P0 — avant vendredi** :
1. **Balayeur d'éviction des entrées EXPIRÉES** (toutes les N min, supprimer des Maps les entrées au TTL dépassé — qui sont de toute façon rejetées à la lecture : fraîcheur mathématiquement inchangée). Protection « inventaire actif » : ne jamais évincer l'articleCache d'une société à session d'inventaire active. Gain : les sociétés consultées une fois cessent de résider à vie (le multiplicateur ×15 tombe) ; risque : premier accès suivant plus lent (reconstruction) — c'est l'état d'avant consultation. C'est l'arbitrage listé en 05 BIS P1, devenu le levier n°1 restant.
2. **ProformaCache : ne pas reconstruire quand les DEUX fichiers sont inchangés** (mtime+taille font foi, filet horaire — motif phase 02 éprouvé). Chiffré : le tour horaire reconstruit ×15 sociétés même la nuit → ~24 reconstructions/jour/société économisées hors heures ouvrées ; fraîcheur inchangée par définition sur fichier inchangé ; risque SSHFS (mtime paresseux) couvert par le filet horaire + détection de taille. 
3. **Désynchroniser les tours planifiés** (03:05 vs 03:15 vs 18:00/18:05) et garde de réentrance + `isActive:true` sur le snapshot IA. Sans toucher fréquence ni périmètre : un simple verrou GLOBAL « un seul tour lourd à la fois » (file d'attente séquentielle) les empêche de s'additionner — aucun tour supprimé, seulement différé de quelques minutes. ⚠️ décale l'heure effective d'exécution → votre feu vert requis.

**P1** : budget mémoire global avec LRU par société (hors sociétés à inventaire actif) ; purge par fenêtre des caches à clé datée (`entreesRangeCache`, `entreesByDate`, classeurs FTP — change la fraîcheur de fait pour les classeurs : à arbitrer) ; borner `parNumfact` + l'index détail aux années N/N-1 (aligne le code sur son propre commentaire — **change les résultats de l'écran Analyse commerciale si des documents anciens y figurent** : à valider fonctionnellement).
**P2** : structures compactes pour articleCache (~747 → ~150 Mo) ; sortir les analyses lourdes du process API.

## 11. Stratégie mémoire recommandée avant vendredi

(1) Déployer 05 QUATER + QUINQUIES + SEXIES avec les phases déjà en prod (fenêtre calme, votre feu vert) ; (2) autoriser P0.1 + P0.2 ci-dessus — ce sont eux qui cassent l'accumulation ×15 sociétés ; (3) surveiller `[InstrMem]` (la photo 5 min dira enfin QUELS caches portent le heap de prod et combien de sociétés résident) ; (4) mesures d'exploitation hors code déjà recommandées en 05 BIS (à votre main) : `max_memory_restart` pm2 en garde-fou, redémarrage programmé ~02:30 tant que P0 non déployés — sans en faire la solution.

## 12. Retour arrière

Avant commit : `git checkout --` des 7 fichiers modifiés + suppression d'`instrumentationMemoireService.js` (⚠️ `server.js` porte aussi les phases 00/01 déjà commitées — le checkout le ramène à HEAD qui les contient : sans risque). Après commit : revert du commit dédié. Aucun état persistant, aucune variable d'environnement.

## 13. Recommandation

**GO** pour inclure cette phase au prochain déploiement : −83 Mo d'ArrayBuffers par société sur les index commerciaux (−24 %), 3 fuites réelles corrigées (SSE, promesses IA, scans TGC parallèles), instrumentation mémoire en place, 4 référentiels byte-identiques, zéro dérive sur 50 cycles, aucune fonctionnalité touchée. Les crashs nocturnes ne seront durablement éliminés qu'avec P0.1/P0.2/P0.3 du §10 — en attente de votre arbitrage.

---
Fin de phase. Interdictions respectées (aucun commit/push/déploiement/redémarrage, .env et prod intacts, aucun benchmark sur les partages de prod, CRON/PM2/limite heap inchangés, watcher non retouché). Phase suivante non commencée. En attente de votre validation.
