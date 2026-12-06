# Phase 02 — Optimisation du cache articles (reconstruction non bloquante)

**Date** : 07/12/2026 · **Référence** : `AUDIT_PERFORMANCES_INVENTAIRES.md` §2 P0-2 · **Phase 01** : vérifiée intacte avant intervention (worktree principal propre, instrumentation `[InstrInv]` conservée).
⚠️ Rappel signalé : le worktree `.claude/worktrees/reappro-rayon-zone` contient toujours l'ancien appel au warmer commercial — à purger avant toute fusion (non modifié ici, conformément aux consignes).

**Un seul fichier de code modifié** : `backend/services/articleService.js` (+169/−106). Aucun contrat API, aucun écran, aucune règle de comptage, aucun mécanisme de synchronisation touchés. Les apps collecteur déployées ne voient aucune différence de comportement.

---

## 1. Fonctionnement initial (constaté par lecture + mesures)

- **Un singleton**, `articleCacheService`, cache par société (`Map<nomDossierDBF, entrée>`). Une entrée = `records[]` (les ~50 champs de chaque article, décodés) + **8 structures** : `indexByNart` (clé = NART trim+upper), `indexByGencod` (forme exacte), `indexByGencodCanon` (racine sans zéros de tête, premier arrivé servi), `indexByGroupe`, `indexByGism1`, `indexByFourn`, `articlesEnStock` (S1..S5 > 0), `searchIndex` (plein texte inversé sur NART/DESIGN/DESIGN2/GENCOD/REFER, tokens ≥ 2 car.).
- **Recherche** : `lookupNart`/`lookupGencod` essaient la forme exacte puis les écritures équivalentes (`variantesNart`, `variantesCodeBarres`, repli canonique) — le cœur de la tolérance aux zéros de tête du scan.
- **SWR depuis le 01/12** : une requête ne paie jamais une reconstruction si un cache existe ; seul le tout premier chargement est bloquant (mutualisé par `loadingLocks` — le **single-flight demandé en 5.A existait déjà**, vérifié).
- **Invalidation avant cette phase** : TTL 5 min → reconstruction inconditionnelle en fond ; sinon stat mtime ≤ 1×/30 s → reconstruction si changé ; échec throttlé 30 s ; `invalidate()` manuel (route admin).
- **Traitements synchrones** : le décodage dbffile par tranches internes de 1000 enregistrements (gels de 50-105 ms en rafale pendant ~6 s) et surtout `createCacheEntry` + `buildSearchIndex` : **un bloc synchrone unique de ~730-820 ms** (QC) — le pic de gel identifié P0-2.
- **~30 modules consommateurs** (inventaire, bipage, réappro, préparation, fiches, étiquettes, écarts, analyse CA, assistant IA, API partenaire via artplus…). Le module Inventaire par zones n'utilise pour la **résolution** que NART, GENCOD, GENDOUBL, DESIGN (champs quasi statiques) ; les stocks S1..S5 servent aux affichages et aux sélections réappro/bipage ; **les écarts d'inventaire comparent au snapshot de stock FIGÉ** (`InventaireStockSnapshot`), pas au cache vivant.

## 2. Causes des reconstructions et fréquence observée

| Déclencheur | Avant | Constat terrain (07/12) |
|---|---|---|
| mtime changé (stat ≤ 1×/30 s) | reconstruction | `article.dbf` QC modifié à 07:44:51 puis 08:00:00 pendant la fenêtre d'observation — **il bouge en continu aux heures d'ouverture** (S1..S5 écrits à chaque vente) |
| TTL 5 min écoulé | reconstruction **même fichier inchangé** | `article.dbf` DQ **inchangé depuis le 05/12 12:13** : l'ancien code reconstruisait quand même un cache identique octet pour octet toutes les 5 min, 24 h/24 |
| `invalidate()` admin | suppression + rechargement à froid | inchangé |

→ En journée : une reconstruction QC toutes les ~30-40 s (gel de ~730-820 ms + rafale 50-105 ms à chaque fois) ; la nuit et pour les sociétés fermées : une reconstruction **inutile** toutes les 5 min par société.

## 3. Solutions étudiées (§5 de la directive)

| Piste | Verdict | Pourquoi |
|---|---|---|
| **A. Single-flight** | déjà en place | `loadingLocks` mutualise chargements à froid ET reconstructions de fond (`rechargerEnFond` sort si un chargement est en cours). Vérifié, conservé tel quel. |
| **B. Reconstructions inutiles** | **retenue** (2 mesures) | (1) l'expiration du TTL ne reconstruit plus un fichier **inchangé** (mtime+taille identiques ⇒ contenu identique ⇒ résultat identique — zéro impact fonctionnel, démontré par définition) ; un **filet de sûreté** reconstruit quand même 1×/h au cas où un mtime ne serait pas fiable. (2) **Plancher de 60 s entre deux reconstructions réussies** — analyse de fraîcheur au §9. |
| **C. Reconstruction non bloquante** | **retenue** | Lecture séquentielle par `readRecords(500)` (usage prévu par la lib : son itérateur async fait `readRecords(100)`) + indexation du lot + **cession de l'event loop entre chaque lot** (`setImmediate`). Ce n'est pas un simple passage en async : chaque bloc CPU est physiquement borné à un lot. + micro-optimisation de `tokenize` (chemin rapide ASCII, sortie strictement identique — le gros des ~450 000 appels). |
| **C-bis. Worker thread** | écartée | Le transfert du résultat vers le thread principal (clone structuré de 100 000 objets, ~870 Mo) re-bloquerait l'event loop à la réception ; garder le cache DANS le worker casserait l'API synchrone `lookupNart`/`lookupGencod` utilisée par ~10 services — refonte de contrat interdite ici. Documenté pour mémoire. |
| **D. Remplacement atomique** | déjà en place, préservé | Le nouveau cache est construit dans des structures locales et publié par un unique `this.cache.set(...)` à la fin ; un échec en cours de route (lot illisible, partage tombé) laisse l'ancien cache servir — **jamais de cache partiel exposé**. La gestion d'erreur existante (throttle échec 30 s, cache périmé conservé si le partage est injoignable) est inchangée. |
| **E. Mise à jour incrémentale** | écartée | Le format DBF ne porte ni journal ni horodatage par enregistrement ; détecter « les articles modifiés » imposerait de relire tout le fichier pour diff — aucun gain d'I/O, complexité et fragilité en plus (records/index à recoudre). Exactement le mécanisme « complexe ou fragile » que la directive demande de ne pas construire. |

**Modification du DBF pendant sa lecture** : risque inhérent à la lecture directe d'un fichier vivant, identique avant/après (la lecture était déjà séquentielle par tranches dans la lib) ; mitigation inchangée — le prochain contrôle mtime déclenche une reconstruction propre.

## 4. Implémentation (tout dans `backend/services/articleService.js`)

1. `createCacheEntry` + `buildSearchIndex` (2 passes synchrones) → `creerIndexVides()` + `indexerLot(ix, lot, base)` : **mêmes règles champ par champ, copiées à l'identique**, appliquées lot par lot pendant la lecture (une seule passe).
2. `chargerCache` : boucle `readRecords(LOT_LECTURE = 500)` → indexation du lot → `setImmediate`. Publication atomique inchangée. Log `[ArticleCache]` enrichi (lecture vs indexation, taille de lot).
3. `getArticles` : TTL remplacé par `RECONSTRUCTION_SURETE_MS` (60 min, inconditionnel) ; sinon `verifierMtimeEnFond` (30 s) qui détecte désormais **mtime OU taille**.
4. `rechargerEnFond` : plancher `RECHARGE_MIN_MS` (60 s) entre reconstructions réussies, avec `{ ignorerPlancher }` pour le filet de sûreté ; ne s'applique ni au chargement à froid ni à `invalidate()`.
5. `tokenize` : chemin rapide ASCII (saute `normalize("NFD")` quand il est une identité).

## 5. Tests de référence et non-régression

Protocole : copies **figées** des `article.dbf` QC (71 Mo, 102 679 articles) et DQ (24,1 Mo, 33 706) — mêmes octets avant/après ; snapshot JSON de 176 Ko des résultats de l'API publique du service, rejoué après modification (`test_reference_cache.mjs`, modes baseline/compare).

| Couverture | Cas |
|---|---|
| NART exact + variantes zéros de tête (« 12345 »/« 012345 ») | 808 (QC) + 817 (DQ) |
| GENCOD exact, zéro ajouté, zéros retirés, repli canonique — via `findByGencod` ET `findByCode` | 698 + 455 codes ×3 formes ×2 méthodes |
| Codes inconnus / vides / trop courts | 6 par société |
| `search()` plein texte (requêtes dérivées des désignations réelles, accents compris) + filtres groupe/enStock | 27 + 26 requêtes |
| `getPaginated` (stockFilter, hasGencod, dépréciés), `getGroupes`/`getGism1`/`getGismLevel(2)`/`getTgcRates` avec entrée « VIDE », comptages enStock/tokens/sansGroupe | complets |
| Étiquettes : `findArticlesByGroupe` + sections `findArticlesGroupesParGroupe` (dédoublonnage inter-codes) | 3 groupes/société |
| Recherches **pendant** une reconstruction en fond, puis après | 10 998 (QC) + 3 855 (DQ) vérifications |
| Séparation des sociétés | caches et comptages distincts par `nomDossierDBF` (inchangé — clé de cache non touchée) |

**Résultat : 0 divergence** sur l'ensemble. Articles créés/modifiés/supprimés : non testables sur fichier figé en local ; couverts par construction (chaque reconstruction repart du fichier complet — il n'y a pas de chemin incrémental qui pourrait les rater) et à confirmer en prod via le log `[ArticleCache]` (voir §13).

## 6. Mesures avant / après (copies locales figées, même machine)

| Mesure (QC, 102 679 articles) | AVANT | APRÈS | |
|---|---|---|---|
| **Gel maximal de l'event loop** pendant reconstruction | **816 ms** | **69 ms** | **÷12** |
| Gels > 200 ms pendant reconstruction | 2 | **0** | éliminés |
| p95 des gels | 89 ms | 28 ms | ÷3 |
| Somme des blocages pendant reconstruction | 7 634 ms | 4 667 ms | −39 % |
| Durée totale de reconstruction | 7 954 ms | 7 027 ms | −12 % |
| dont indexation | 729-825 ms (un bloc) | 617-656 ms (répartis en ~206 tranches) | −15 % + étalé |
| Latence `findByCode` pendant reconstruction | p95 1 ms | p95 0-1 ms | identique |
| 2000 résolutions à chaud | 16 ms | 16 ms | identique |
| RSS cache QC / pic de coexistence | 870 Mo / 1 626 Mo | 899 Mo / 1 670 Mo | équivalent (voir §11) |
| DQ : gel max pendant reconstruction | 190 ms | 51 ms | ÷3,7 |

**Nombre de reconstructions** (effet des règles B, par construction) : société inactive (DQ ce week-end) : 288/jour → **24/jour** (−92 %) ; société active en journée : ~90-120/h → **≤ 60/h** (plancher 60 s), chacune désormais non bloquante.

## 7-8. Non-régression hors module et compatibilité

- Les 30 modules consommateurs passent tous par l'API publique du service, dont la **forme de l'entrée de cache est inchangée** (mêmes champs, mêmes types — `getStats` lit toujours `searchIndex.size`, `ecartsZonesService` lit toujours `lookupNart`/`lookupGencod` en synchrone, etc.).
- Démarrage réel du serveur vérifié (port de test) : aucune erreur, routes montées, 401 sans cookie sur `/api/articles/*` et `/api/inventaires-collecte/*`, instrumentation `[InstrInv]` active.
- **Aucun contrat API modifié, aucun écran modifié, aucune règle de comptage ni mécanisme de synchronisation touchés** — les collecteurs déployés fonctionnent sans mise à jour (les changements sont internes au process backend).

## 9. Impact sur la fraîcheur des données

- **Fichier inchangé** (nuit, week-end, sociétés fermées) : aucun impact — un fichier identique donne un cache identique ; le filet horaire couvre l'hypothèse d'un mtime menteur.
- **Fichier changeant** (journée) : pire cas avant ≈ 30 s (stat) + ~8 s (reconstruction) ≈ **38 s** ; après ≈ 60 s (plancher) + 30 s (stat) + ~7 s ≈ **97 s** dans le pire alignement, ~60-70 s typique. Innocuité : (1) la **résolution** d'un article à l'inventaire (NART/GENCOD/GENDOUBL/DESIGN) porte sur des champs qui ne changent qu'à la création/modification de fiche — événement rare, et un article créé pendant l'inventaire apparaît au plus tard ~1,5 min après ; (2) les **écarts d'inventaire** se calculent contre le snapshot figé, pas contre ce cache ; (3) les **stocks affichés** (recherche, réappro) étaient déjà des instantanés vieux jusqu'à ~40 s ; aucune règle métier du dépôt ne lit S1..S5 au moment du bip. Constantes nommées (`RECHARGE_MIN_MS`, `RECONSTRUCTION_SURETE_MS`), réglables en une ligne si un usage exigeant apparaît.
- La détection ajoutée sur la **taille** ne peut que déclencher davantage, jamais moins : fraîcheur améliorée sur ce cas limite.

## 10. Impact sur les autres modules

Positif uniquement : tous subissaient les gels (y compris hors inventaire). La recherche plein texte, les étiquettes, l'analyse CA, l'assistant IA obtiennent les mêmes résultats (vérifié §5). Le premier appel d'une société jamais chargée reste bloquant pour **cet appelant** (comportement historique, mutualisé) — mais découpé en lots, il ne gèle plus les autres requêtes du process.

## 11. Consommation mémoire

Inchangée en régime (~870-900 Mo pour QC — c'est le coût des `records[]` complets, antérieur à cette phase) ; le pic de coexistence pendant une reconstruction reste ~1,67 Go pour QC. La **fréquence** des pics chute fortement (§6). ⚠️ Signalé comme chantier structurel distinct : stocker les articles en structures compactes (modèle `frequentationService`) diviserait ce poste par ~5, mais c'est une refonte interne majeure hors périmètre de cette phase.

## 12. Risques résiduels

1. **~206 ouvertures/fermetures du fichier par reconstruction** (la lib rouvre le descripteur à chaque `readRecords`) : négligeable en local ; sur le partage SMB de prod, peut allonger la reconstruction de quelques dizaines de ms à ~1 s — sans bloquer personne (I/O attendue). Surveiller le log `[ArticleCache]` (durée lecture) après déploiement ; `LOT_LECTURE` est le réglage.
2. **Gels résiduels de ~30-90 ms** par lot sur le VPS (CPU plus lent) : à confirmer via `[InstrInv]` ; réduire `LOT_LECTURE` à 250 si besoin.
3. Si un flux métier exigeant une fraîcheur < 60 s des **stocks** existait sans avoir été identifié, le plancher le retarderait — aucun trouvé dans le code (les chemins critiques utilisent le snapshot figé ou des champs statiques), mais signalé honnêtement.

## 13. Tests non réalisables localement

- Comportement sur le **partage SMB de prod** (latence d'ouverture par lot, CPU du VPS) — à lire dans `[ArticleCache]`/`[InstrInv]` après déploiement, sur plusieurs heures.
- **Création/modification/suppression réelle d'articles** dans l'ERP pendant le service (fichiers figés ici) — à vérifier en prod : créer une fiche, scanner son gencod ~2 min plus tard.
- Charge réelle de 10 collecteurs pendant une reconstruction.

## 14. Procédure de déploiement

1. Déployer `backend/services/articleService.js` (avec les livrables des phases 0-1 si pas déjà faits) ; redémarrer le backend (pm2). Rien à migrer, aucune variable d'environnement nouvelle.
2. Observer 1-2 h en journée : `pm2 logs | grep -E "ArticleCache|InstrInv"` — attendu : reconstructions espacées d'au moins 60 s par société active, aucune pour les sociétés inactives (hors filet horaire), plus aucun `EVENT LOOP BLOQUÉ` imputable au cache.
3. Déployer aussi sur le poste `print-agent` si son process charge le cache articles (fiches de contrôle) — même fichier.

## 15. Procédure de retour arrière

Non commité, non déployé. Avant commit : `git checkout -- backend/services/articleService.js` restaure l'état phase 0/1 (⚠️ ce fichier porte aussi le chronométrage `[InstrInv]` de l'audit — le retour arrière complet du fichier le retire aussi ; l'historique `git diff` permet un revert sélectif). Après commit : `git revert <sha>`. Aucune donnée, aucun schéma, aucun contrat impactés par un aller-retour.

---
Conformément aux consignes de fin de mission : rien n'est commité ni déployé ; `POST /lignes`, le frontend web, l'application mobile et les autres P0/P1 n'ont pas été touchés. En attente de validation.

*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé à l'identique depuis la session de travail. S'y ajoute depuis la phase 03 §0 : la revalidation sur échec de résolution (`revaliderApresEchec`, throttle 30 s, hors plancher) qui ramène l'apparition d'un article créé en cours d'inventaire à ~30-40 s.*
