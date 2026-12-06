# Phase 03 — Optimisation de POST /lignes (traitement des bipages)

**Date** : 07/12/2026 · **Référence** : `AUDIT_PERFORMANCES_INVENTAIRES.md` §2 P0-3 · Phases 01-02 vérifiées intactes.
**Code modifié** : `backend/controllers/inventaireCollecteController.js` (fonction `addLigneCollecte` uniquement) + `backend/services/articleService.js` (§0, revalidation sur échec). **Aucun contrat API modifié, aucun écran touché, apps déployées compatibles sans mise à jour.** Rien n'est commité ni déployé.

---

## 0. Vérification complémentaire de la phase 02 (fraîcheur 38 s → 97 s)

| Scénario | Analyse | Conclusion |
|---|---|---|
| **Article créé dans Stock XL pendant l'inventaire, bipé dans la foulée** | seul vrai cas dégradé : « Article inconnu » jusqu'à ~97 s au pire (vs ~38 s avant) | **corrigé** (voir ci-dessous) |
| Modification d'un code-barres | le NOUVEAU code introuvable au scan → même mécanique que l'article créé (corrigé) ; l'ANCIEN code résout encore l'article pendant la fenêtre de staleness — fenêtre qui existait déjà avant la phase 02, simplement plus courte | acceptable, inchangé dans sa nature |
| Correction d'un NART / d'une désignation | l'ancienne valeur s'affiche quelques dizaines de secondes de plus ; aucun chemin métier ne s'y fie (le `.dat` et les écarts reprennent ce qui a été bipé/résolu au moment du bip, comme avant) | sans incidence |
| Article absent du cache mais présent dans le DBF actualisé | = cas n°1 | **corrigé** |
| Autres modules consommateurs | affichages de stocks S1..S5 décalés de ~+30 s au pire ; aucun n'écrit ni ne valide sur la base de ces valeurs (écarts = snapshot figé) | sans incidence |

**Correctif ciblé implémenté** (`articleService.js`, `revaliderApresEchec`) : un **échec de résolution** (`findByCode`/`findByNart`/`findByGencod` → null) déclenche — throttlé à 1×/30 s par société — un contrôle mtime+taille du fichier et une reconstruction **en fond, hors plancher** si le fichier a changé. L'article tout juste créé redevient visible dans la fenêtre d'avant-phase-02 (~30-40 s), **sans** réintroduire les reconstructions continues (un cache à jour ne reconstruit rien ; les codes réellement inconnus sont throttlés). Testé sur un DBF **synthétique créé par le test** (jamais un fichier ERP) : création d'un article après chargement → 1er bip null → revalidation → 2e bip le trouve ; throttle vérifié. La suite de non-régression phase 02 complète a été rejouée après ce correctif : **0 divergence** (y compris les 14 853 vérifications pendant reconstruction).

## 1-3. Architecture, consommateurs, contrat, causes — vérifiés dans le code actuel

**Chaîne** : `POST /api/inventaires-collecte/:id/lignes` → `chronoInventaire` (instrumentation, passif) → `protect` (JWT cookie + `User.findById`, hors périmètre) → `addLigneCollecte`. Pas d'autre middleware ni service : tout est dans le contrôleur + `InventaireCollecteModel` (aucun hook, aucun virtual, `calculerTotaux` = `lignes.length` + somme brute). Événement temps réel : `emitInventaireMaj(entreprise, "scan")` (broadcast, débouncé/ignoré côté web). Idempotence : fenêtre `derniersBipIds` (100). Gestion d'erreurs : 404 « Collecte non trouvée », 400 « Cette zone est déjà déposée », erreurs → `errorHandler`.

**Consommateurs de la route** (recherche exhaustive) : **uniquement l'app collecteur** (`QcApp/api.js:843`, enveloppe retry 3×8 s + bipId ; `InventaireScreen.validerQuantite` stocke la réponse complète — il a besoin de `lignes[]` pour le récap et l'édition, et de `totalArticles`/`totalQuantite`). Le front web n'a **aucune** mutation sur cette route ; le mode hors ligne passe par `/depot-horsligne` (non touché) ; aucun script. `bipage-collecte/:id/lignes` est une route **distincte** (module bipage) au même motif — non modifiée, candidate à la même optimisation dans une phase ultérieure.

**Contrat existant** (préservé à l'identique) : réponse 200 = le document collecte **complet** (tous champs, dont `lignes[]`, `derniersBipIds`, totaux, `__v`) ; mêmes codes et messages d'erreur ; rejeu d'un `bipId` connu = état courant sans comptage.

**Causes des ralentissements, confirmées et mesurées** : lecture du document complet (le `find` passait de 27 à 48 ms de 10 à 2 000 lignes), **hydratation Mongoose de toutes les lignes** + `calculerTotaux` + sérialisation `toJSON` (CPU 26 → 154 ms par bip), réponse O(n) (6 → 490 Ko) ; et, découvert au banc : **pertes de mises à jour** en écritures concurrentes (deux `save()` parallèles → totaux faux ; une correction web écrasée par un bip simultané).

## 4-5. Solutions étudiées et retenues

- **Lecture projetée** : `findById().select({status, entreprise, derniersBipIds, lignes: {$slice: -1}}).lean()` — seule la DERNIÈRE ligne sert à la règle du cumul consécutif. Lecture constante (~26 ms) quelle que soit la zone.
- **Écriture atomique conditionnée** : `findOneAndUpdate({_id, status: "en_cours"}, …, {new: true, runValidators: true})` — cumul par **`$inc` du delta** (deux bips concurrents s'additionnent au lieu de s'écraser) ciblé par **`arrayFilters` sur l'`_id` de la ligne** (insensible à un `$push` concurrent) ; nouvelle ligne par `$push` casté/validé ; `derniersBipIds` par `$push $each/$slice:-100` atomique ; `__v` incrémenté **exactement comme `save()` le faisait** (uniquement sur modification de tableau) pour préserver la détection de version des autres chemins ; totaux par `$inc` + **filet de réalignement** (si les compteurs stockés divergent de la somme des lignes — document hérité d'une ancienne course — ils sont réalignés, garantie que `save()+calculerTotaux` offrait déjà à chaque bip).
- **Réponse** : le `findOneAndUpdate({new:true}).lean()` renvoie le document complet en UN aller-retour — **le contrat ne change pas d'un champ** ; on économise la 2ᵉ descente du document complet, l'hydratation et le `toJSON` (sérialisation 38 → 8 ms à 2 000 lignes).
- **Écartés** : nouvel endpoint (interdit inutilement) ; champ/paramètre compact immédiat (l'app actuelle consomme `lignes[]` — proposition pour une future version mobile au §16) ; compression (déjà globale via `compression()`) ; transactions multi-documents (un seul document écrit).
- **`zones[]` réécrit intégralement par 6 chemins (audit P1-7)** : `addLigneCollecte` ne touche PAS à la session — aucune interaction nouvelle. Le risque P1-7 demeure sur les chemins de dépôt/coupon/watcher, **hors périmètre ici** : il nécessitera sa propre phase (demande de validation à prévoir, comme exigé).

## 6, 12-13. Idempotence et concurrence (suite exécutée avant ET après)

| Scénario | Avant | Après |
|---|---|---|
| 2 bips simultanés du même article (somme attendue 5) | lignes OK mais **totaux faux** (`totalArticles`=6 pour 7 lignes) | **OK** |
| 10 articles différents en parallèle, même collecte | OK | OK |
| 3 envois séquentiels du même `bipId` (timeout/rejeu/double clic) | compté une fois | compté une fois |
| Correction de quantité (PUT) pendant 2 bips parallèles | **correction PERDUE** (écrasée par un `save()` concurrent) | **OK (99 appliqué, totaux justes)** |
| 3 zones parallèles (collectes distinctes) | **totaux faux** | OK |
| Fenêtre `bipId` à 105 envois | 100 conservés, bons totaux | identique |
| 2 comptages légitimes du même article (sans bipId / bipIds différents) | additionnés | additionnés (identique) |
| Zone déposée pendant le vol de la requête | fenêtre de course (ligne écrite sur une collecte exportée possible) | l'écriture est **conditionnée** `status:"en_cours"` → 400 habituel, plus aucune écriture après dépôt |

Non testé (limite identique avant/après, fenêtre de quelques ms) : deux requêtes **simultanées** portant le **même** `bipId` encore en vol — l'idempotence couvre le rejeu séquentiel, comme aujourd'hui ; l'app n'émet pas deux fois le même bipId en parallèle (envoi bloquant).

## 7, 9-11. Mesures (harnais appelant le VRAI contrôleur, Atlas dev, données de test `P03TEST` créées puis supprimées — 149 collectes nettoyées)

**Par taille de zone** (20 bips mesurés par taille) :

| Lignes | p50 avant → après | CPU/bip | Sérialisation (p95) | Gel event loop max | Réponse | Requêtes Mongo/bip |
|---|---|---|---|---|---|---|
| 10 | 61 → 59 ms | 26 → 13 ms | 1,9 → 2,4 ms | 26 → 26 ms | 6,2 Ko (=) | 2 → 2 |
| 100 | 62 → 64 ms | 27 → 9 ms | 2,0 → 2,7 ms | 17 → 17 ms | 27,9 Ko (=) | 2 → 2 |
| 300 | 72 → 66 ms | 30 → 17 ms | 5,6 → 5,4 ms | 19 → 20 ms | 76,4 Ko (=) | 2 → 2 |
| 500 | 86 → 67 ms | 52 → 17 ms | 17,3 → 6,3 ms | 48 → 19 ms | 124,9 Ko (=) | 2 → 2 |
| 1000 | 115 → 71 ms | 99 → 15 ms | 27,3 → 6,1 ms | 73 → 22 ms | 246,2 Ko (=) | 2 → 2 |
| **2000** | **166 → 86 ms** | **154 → 34 ms** | **37,9 → 8,4 ms** | **121 → 36 ms** | 489,6 Ko (=) | 2 → 2 |

La lecture est devenue **constante** (~26 ms quelle que soit la zone, contre 27→48 ms croissants) ; l'écriture (`findAndModify`, qui ramène le document pour la réponse) porte seule le O(n) restant — incompressible tant que le contrat exige la réponse complète (§16). La **croissance de la latence avec la zone est divisée par ~4**, et surtout le **CPU/gel par bip par ~4** : c'est ce que les 10 collecteurs partagent.

**Montée en charge** (zones de 300 lignes, 20 bips/collecteur, intégrité vérifiée à chaque run) :

| Collecteurs | p50 avant → après | Durée totale | Débit | Erreurs | Intégrité |
|---|---|---|---|---|---|
| 1 | 81 → 66 ms | 1 748 → 1 481 ms | 11 → 14/s | 0 | OK |
| 2 | 74 → 62 ms | 1 702 → 1 374 ms | 24 → 30/s | 0 | OK |
| 5 | 103 → 60 ms | 2 207 → 1 685 ms | 45 → 59/s | 0 | OK |
| 10 | 176 → 73 ms | 4 175 → 3 639 ms | 48 → 55/s | 0 | OK |
| 15 | 257 → 86 ms | 5 814 → 5 469 ms | 52 → 56/s | 0 | OK |

⚠️ Les p95/p99 sous charge (jusqu'à ~800-1 000 ms dans les DEUX versions) plafonnent sur le **throttling du cluster Atlas dev (palier partagé ~100 ops/s)** — les deux versions saturent ce plafond (~55 bips/s × 2 ops), l'« après » l'atteint plus vite puisque chaque bip est plus court. Reproductible sur deux runs. **Ne pas extrapoler en performances de production** (cluster et RTT différents) ; les gains fiables sont le p50, le CPU, les gels et le débit total.

## 8, 14-15. Non-régression et compatibilité anciens collecteurs

Référentiel de 12 scénarios capturé AVANT puis rejoué APRÈS sur fixtures identiques (réponses normalisées structurellement + états finaux en base) : nouvelle ligne · cumul consécutif NART · cumul par écritures équivalentes UPC-A/EAN-13 · re-bip après article intercalé (nouvelle ligne, règle du 18/11) · rejeu de `bipId` · app ancienne **sans** `bipId` (double bip = cumul légitime, `__v` non incrémenté sur cumul — reproduit) · article inconnu · renvoi avec `articleOriginal` · `codeScanne` premier conservé · 400 zone déposée · 404 · fenêtre de 100 `bipIds`. **Résultat : 0 divergence** (y compris messages d'erreur, totaux, `__v`). Dashboard web et synchronisation : l'événement socket est inchangé (`"scan"`), aucun écran web ne consomme la route. Permissions : chaîne de middlewares intacte (vérifiée au boot : 401 sans cookie). Codes HTTP et messages inchangés. Le seul comportement resserré — l'impossibilité d'écrire une ligne sur une collecte **déjà exportée** dans la fenêtre de course — applique la règle que la route affichait déjà (400).

## 16. Proposition de réponse compacte (future version mobile — NON implémentée)

Quand une mise à jour de l'app sera planifiée : l'app enverra `reponse: "compacte"` (champ body optionnel, ignoré par le backend actuel jusqu'au déploiement) ; le serveur répondra alors `{ _id, status, totalArticles, totalQuantite, ligne }` (la ligne créée/cumulée seule) et l'app maintiendra sa liste localement. Ancien comportement conservé par défaut à vie : aucun champ supprimé, aucun nouvel endpoint. Gain attendu : réponse ~0,5 Ko au lieu de 76-490 Ko → le dernier O(n) du bip disparaît (surtout sensible sur wifi faible). À coupler avec la file de bips locale (audit §7).

## 17. Risques résiduels

1. p95/p99 de production à confirmer (le banc local sature le palier Atlas dev) — l'instrumentation `[InstrInv]` donnera les vrais percentiles dès le déploiement.
2. Le filet de réalignement des totaux corrige silencieusement les documents dont les totaux étaient déjà faux (séquelles de l'ancienne course) — c'est la définition documentée de `calculerTotaux`, et `save()` faisait ce recalcul à chaque bip ; signalé par transparence.
3. `PUT`/`DELETE /lignes/:ligneId` et `bipage-collecte` gardent l'ancien motif lecture-complète/`save()` (fréquence faible) — candidats à une phase ultérieure, tout comme le P1-7 (`zones[]`).

## 18. Tests non réalisables localement

Percentiles sous charge sur le cluster de prod ; wifi réel des collecteurs ; 10 agents physiques ; comportement de `protect` (hors périmètre) dans la latence totale.

## 19. Procédure de déploiement

Déployer `backend/controllers/inventaireCollecteController.js` + `backend/services/articleService.js` (avec phases 0-2), redémarrer le backend. Aucune migration, aucun changement d'environnement, pas de mise à jour mobile requise. Surveiller `pm2 logs | grep InstrInv` : la route `POST …/:id/lignes` doit afficher des p50 stables quelle que soit l'avancée des zones.

## 20. Procédure de retour arrière

Avant commit : restaurer les deux fichiers depuis git (`git diff` conserve tout). Après commit : `git revert <sha>`. Aucun état persistant nouveau : un retour arrière redonne exactement l'ancien comportement (y compris ses courses d'écritures).

---
Fin d'intervention : modifications arrêtées, en attente de validation. Non commencé, conformément au §9 : frontend web, écrans RN, champ scanner, récap mobile, hors ligne, synchronisation, dashboard, autres P0/P1.

*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé à l'identique depuis la session de travail.*
