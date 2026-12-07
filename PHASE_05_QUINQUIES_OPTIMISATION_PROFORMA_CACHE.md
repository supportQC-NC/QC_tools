# Phase 05 QUINQUIES — Optimisation ProformaCache

**Date** : 07/12/2026 · **Fichier de code modifié** : `backend/services/proformaCacheService.js` (+161/−130) — **unique**. Phase 05 QUATER conservée intacte (watcher non retouché). Aucun TTL, horaire, règle de fraîcheur/sélection/calcul, contrat API ou fonctionnalité modifiés. Rien n'est commité ni déployé ; fixtures locales uniquement (copie unique des DBF, 272 Mo, aucune lecture massive répétée sur les partages) ; données de test Mongo supprimées.

---

## 1. Diagnostic initial (constats 05 BIS re-vérifiés dans le code actuel)

Tous confirmés : TTL 5 min (`cacheTTL`) ; **2 `statSync` par accès au cache** (chemin chaud de TOUS les consommateurs, `isCacheValid`) + 2 `existsSync` par chargement ; `readRecords()` **sans argument ×2 en `Promise.all`** (84 099 entêtes + 1 180 926 lignes matérialisées d'un coup) ; indexation en **un bloc synchrone** de ~1,27 M itérations (`createCacheEntry`) ; `prodetRecords` conservé dans l'entrée ; double tampon pendant reconstruction (ancienne entrée publiée jusqu'au `set` final) ; single-flight correct (`loadingLocks`). Reconstructions périodiques : le tour réappro-proforma horaire (HH:05, toutes les sociétés actives) — **horaire et TTL non modifiés ici, conformément au §5** (le découplage TTL/tour horaire reste une proposition 05 BIS P0.2 en attente).

**`prodetRecords` est réellement inutilisé** (vérification exhaustive demandée au §3) : grep sur tout le backend — aucun consommateur externe n'y accède (ils lisent `proformaRecords`, `prodetByNumfact` et les index) ; en interne, seuls le log de chargement et `getStats().prodetCount` lisaient sa longueur. Particularité reproduite : ce compteur inclut les lignes à NUMFACT vide (lues mais non groupées).

## 2. Consommateurs (exhaustif)

Écran Proformas (`proformaController` : pagination, détail, recherche, représentants, structure, invalidate, cache-stats) ; **Inventaire Proforma** (`inventaireProformaController`, 6 appels — fiches, documents, exports .DAT par zone) ; **import de proformas vers l'inventaire par zone** (`bipageImportService`, 4 appels) ; **import réappro horaire** (`reapproProformaImportService` + scheduler) ; préparation (scannée, manuelle, rapports — dont `preparationReportService:898`) ; étiquettes ; édition promo ; composition KG ; espace commercial (détail d'un document) ; assistant IA. Consommations directes de l'entrée : `proformaRecords` (15 sites), `prodetByNumfact` (12 sites), index — **tous préservés tels quels**.

## 3-4. Modifications

1. **Lecture par lots, séquentielle** (`readRecords(10000)` entêtes puis `readRecords(20000)` détails — tailles héritées du banc 05 TER, surchargeables par `PROFORMA_CACHE_LOT_ENTETES/_DETAILS`) ; **indexation des entêtes au fil de l'eau** (`indexerEntete`, copie champ par champ de l'ancienne passe — mêmes clés, même ordre d'insertion) ; **lignes de détail groupées directement dans `prodetByNumfact`** (même règle : NUMFACT vide compté, non groupé) ; **`setImmediate` entre chaque lot**.
2. **Suppression de `prodetRecords`** de l'entrée (remplacé par le compteur `prodetCount` — `getStats` inchangé au champ près, même valeur).
3. **`isCacheValid` asynchrone** (2 `fs.promises.stat` en parallèle) — supprime les 2 gels réseau PAR ACCÈS ; règles de fraîcheur identiques (TTL puis mtimes, fichier illisible = invalide). Atomicité du single-flight vérifiée : aucun `await` entre la vérification et la pose du verrou.
4. **`existsSync` ×2 → `fs.promises.stat`** avec les mêmes messages d'erreur.
5. Conservés : publication atomique (un `cache.set` final ; échec = ancienne entrée toujours servie), single-flight, `Promise.all` des stats finaux, log de chargement (même forme + mention des lots), toutes les méthodes publiques.

**Plus un seul accès fs synchrone dans le service** (vérifié par grep).

## 5. Mesures avant/après (fixtures figées QC : proforma.dbf 44,3 Mo + prodet.dbf 226,9 Mo, mêmes conditions, pic RSS observé en externe)

| Mesure | AVANT | APRÈS |
|---|---|---|
| **Gel event loop max pendant un chargement à froid** | **231 ms** | **41 ms** (÷5,6) |
| Gels max pendant 3 reconstructions successives | 30-48 ms (local rapide) | 34-38 ms |
| Mémoire retenue après GC (1er chargement / stabilisée après rebuilds) | 462-466 / 419 Mo | 468-472 / **409 Mo** (−10 Mo = les pointeurs de `prodetRecords`) |
| Dérive sur 3 reconstructions | 0 | 0 (aucune rétention nouvelle) |
| Pic RSS externe (chargement / rebuild avec ancien cache présent) | 565 / 996 Mo | 566 / 1 022 Mo (équivalent — voir §8) |
| Durée de chargement (locale) | 12,1 s | 11,7 s |
| `statSync` réseau par accès au cache (tous consommateurs) | **2** | **0** |

**Honnêteté sur le pic** : contrairement à FactureCache (qui jetait 2/3 du fichier après l'avoir matérialisé — pic ÷3 en 05 TER), ProformaCache conserve TOUT par conception (pas de filtre d'année — règle non modifiable ici, §5) : le pic de reconstruction reste ~2× le cache, c'est le double tampon ancien+nouveau, inchangé. Les gains réels de cette phase sont **l'event loop** (chargement ÷5,6 en gel max, indexation étalée en ~68 tranches au lieu d'un bloc de 1,27 M itérations) et **la suppression des gels réseau du chemin chaud** (2 stats bloquants par accès — en prod SSHFS, chaque stat = un gel de sa latence) ; en prod, la lecture par lots remplace aussi les ~1 180 blocs de décodage de 50-105 ms enchaînés par des lots espacés de cessions.

## 6. Tests fonctionnels (AVANT puis APRÈS, mêmes fixtures)

- **Empreinte SHA-256 exhaustive de l'entrée** (chaque entête champ par champ, chaque index avec ordre d'insertion, chaque groupe de détails ligne par ligne, 101 701 tokens, métadonnées) : **identique** sur QC (84 099 proformas, 1 180 926 lignes, 74 972 groupes) et bouraïl (44/136).
- **16 sorties de méthodes publiques identiques** par société : `findByNumfact` ×3, `getProdetByNumfact` ×3 (enrichissement article compris — résolution des articles vérifiée), `getPaginated` ×7 (états, `maxEtat`, `interne` exclure/seulement, dates, repres, recherche — quantités et montants inclus dans les hash), `search`, `getRepresentants`, `getStats` (seul l'horodatage `loadedAt` diffère, vérifié caractère par caractère). Les imports d'inventaire/réappro consomment exclusivement ces structures prouvées identiques.
- **Reconstruction après modification d'un DBF** : exercée par les 3 rebuilds (TTL forcé) — mêmes résultats, aucune dérive.
- **Erreurs** : fichier absent → même message « Fichier prodet.dbf non trouvé: … », aucun verrou résiduel, chargement sain ensuite ; fichier tronqué → même comportement que l'ancien (lecture partielle silencieuse — trait préexistant de dbffile, non durci, identique à 05 TER §19).
- **Concurrence** : 10 appels simultanés → **1 seul chargement**, même instance ; 2 sociétés en parallèle → entrées distinctes, comptes exacts (identique avant/après).

## 7. Tests de charge (bips réels `addLigneCollecte` pendant reconstructions EN CONTINU, Atlas dev, intégrité vérifiée à chaque run)

| Collecteurs | p50 avant → après | p95 | max | Erreurs / intégrité |
|---|---|---|---|---|
| 1 | 81 → 70 ms | 202 → 185 | 202 → 185 | 0 / exacte |
| 5 | 93 → 74 ms | 154 → 291 | 180 → 332 | 0 / exacte |
| 10 | 102 → 80 ms | 622 → 685 | 677 → 708 | 0 / exacte |
| 15 | 99 → 87 ms | 814 → 811 | 1 067 → 1 058 | 0 / exacte |

p50 systématiquement meilleur ; p95/p99 équivalents aux paliers élevés — bornés par le throttling du cluster Atlas dev (même plafond dans les deux versions, constat identique aux phases 03/05 TER). Sur fixtures **locales rapides**, les gels sync de l'ancien sont courts : le gain des gels s'exprime pleinement sur la latence SSHFS de prod (démontré par la mesure dédiée ÷5,6 et, en 05 QUATER, par le banc à fs ralenti).

## 8. Risques résiduels

1. Le **pic de double tampon (~2× le cache, ~1 Go QC)** demeure — inhérent au remplacement atomique d'un cache qui conserve tout ; le réduire exigerait un filtre de rétention (changement de règle → autorisation, voir §10).
2. Le **tour horaire ×15 sociétés** et le TTL 5 min < période restent les déclencheurs structurels des reconstructions (05 BIS P0.2, hors périmètre ici).
3. Gains p95 sous forte charge bornés par Mongo (phase index à venir).
4. Lecture partielle silencieuse d'un DBF tronqué : préexistant, conservé.

## 9. Limites des tests

Fixtures locales (latence SSHFS non reproduite — ratios fiables, valeurs absolues de prod à confirmer par `pm2 logs` après déploiement) ; une seule grosse société réelle (QC) ; sociétés aux entêtes DBF dupliqués (bricowell) non exercées en volume (`readMode:"loose"` inchangé) ; Atlas dev throttlé pour les bips.

## 10. Optimisations nécessitant votre autorisation (NON appliquées)

| Proposition | Gain | Nature du changement |
|---|---|---|
| Ne pas reconstruire quand les fichiers sont INCHANGÉS à l'expiration du TTL (motif phase 02 : mtime+taille font foi, filet horaire) | supprime la quasi-totalité des reconstructions nocturnes/week-end ×15 sociétés du tour horaire | règle de fraîcheur (TTL actuel re-valide inconditionnellement) → interdit par §5 sans votre accord — **c'est la reco 05 BIS P0.2, fortement conseillée** |
| Décaler le tour réappro-proforma de HH:05 à HH:35 | sort le tour des fenêtres 03:15/18:00 (crashs OOM) | horaire de tâche planifiée → interdit par §5 — reco 05 BIS |
| Filtre de rétention du détail (ex. proformas < N mois, comme factureCache) | retenu et pic ÷3 à ÷5 | règle de sélection des données → changement fonctionnel assumé, à arbitrer |

## 11. Retour arrière

`git checkout -- backend/services/proformaCacheService.js` (avant commit) ou revert du commit dédié — fichier porteur de cette seule phase (aucune phase précédente ne l'avait modifié). Aucun état persistant, aucune variable d'environnement obligatoire (2 optionnelles).

## 12. Recommandation

**GO** pour inclure cette phase au prochain déploiement : résultats prouvés identiques (SHA + 32 sorties publiques sur 2 sociétés), gel max de chargement ÷5,6, zéro stat réseau bloquant sur le chemin chaud, zéro rétention nouvelle, single-flight et publication atomique intacts, erreurs identiques. Recommandation complémentaire : statuer sur les deux premières propositions du §10 (reco 05 BIS P0.2) — ce sont elles qui réduiront la FRÉQUENCE des reconstructions, cette phase ayant réduit leur COÛT.

---
Fin de phase. Interdictions respectées : aucun commit/push/déploiement/redémarrage, aucun .env ni donnée de prod, watcher non retouché, phase suivante non commencée. En attente de votre validation.
