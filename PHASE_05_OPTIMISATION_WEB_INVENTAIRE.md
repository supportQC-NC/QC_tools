# Phase 05 — Performances de l'interface web Inventaire par zone

**Date** : 07/12/2026 · **Références** : audit §2 P1-6/P2-13, phases 00-04 vérifiées intactes (les deux dépôts), instrumentation `[InstrInv]` conservée, warmer non réintroduit, app mobile non touchée.
**Fichiers modifiés** : `backend/controllers/inventaireCollecteController.js` (fonction `getAgentsInventaire`), `backend/controllers/inventaireZoneController.js` (fonction `getActiveSession`), `frontend/src/screens/admin/AdminSuiviInventaireScreen.jsx`, `frontend/src/slices/inventaireCollecteApiSlice.js`, `frontend/src/slices/inventaireZoneApiSlice.js`. Aucun schéma Mongo, aucun index créé (phase dédiée à venir), aucun contrat API modifié, aucune fréquence d'actualisation changée. Rien n'est commité ni déployé.

> Corroboration production (relevé pm2 transmis en cours de phase, non exploité autrement) : `Event Loop Latency p95 = 1 728 ms` et ~3 Go de heap — exactement les symptômes que les phases 01-02 traitent.

---

## 1. §4 — GET /agents-inventaire : vérifications et mesures

**Consommateurs** (exhaustif) : écran Agents de l'inventaire (poll 30 s), mur Suivi inventaire (poll 15 s + refetch sur événements socket non-scan + refetch sur variation de `totalPhasesFaites`), dashboard (au montage). Paramètres : `?session=active|toutes|<id>`. Un navigateur sur le mur = 1 appel/15 s + 2 par dépôt/coupon (redondance corrigée au §3).

**Les quatre volumes, mesurés séparément** (fixtures de test isolées `P05TEST` sur la base dev — 60 collectes × 1 000 lignes rattachées à la session active de dev, + 200 lignes de bipage corrigées/inconnues/vérification ; créées puis supprimées, aucun inventaire réel touché) :

| Volume | AVANT | APRÈS |
|---|---|---|
| 1. Lu depuis MongoDB (BSON, collectes) | **14 030 Ko** | **1 709 Ko** (÷8,2) |
| 2. Traité par Node (lean, = lu) | 14 Mo | 1,7 Mo |
| 3. Sérialisé (réponse JSON) | 59 Ko | 59 Ko (identique — contrat) |
| 4. Transmis au navigateur (gzip, `compression()` global) | 3 Ko | 3 Ko |

L'estimation d'audit (20-25 Mo/appel) est confirmée dans son ordre de grandeur : elle correspond à ~90-600 collectes de prod ; à 60 collectes on mesure déjà 14 Mo. **Le problème était bien le volume lu/traité, pas le volume transmis.**

**Champ par champ** (vérifié dans tout le corps de la fonction avant de projeter) : le contrôleur ne lit que `user` (populate nom/prenom/email), `session`, `status`, `totalArticles`, `totalQuantite`, `zoneCode`, `zoneLibelle`, `zoneType`, `estComplement`, `annulee`, `exportedAt`, `createdAt` et `lignes[].scannedAt` (seul usage de `lignes[]`, via `calculerTempsBipage` — relu pour confirmation). Tout le reste des lignes (nart, gencod, désignation, codeScanne, articleOriginal…) était rapatrié pour rien. La projection `zones` des sessions est CONSERVÉE : les boucles de coupons la consomment (l'audit suggérait à tort de la retirer — vérifié et écarté).

## 2. §5 — Optimisations backend retenues

1. **`getAgentsInventaire`** : projection stricte (motif `lignes.scannedAt` du suivi bipage) ; `Entreprise.findById` réduit à `_id` ; les **6 lectures en série** (entreprise → sessions → collectes → users coupons → lignes corrigées → 2 agrégats) deviennent **2 vagues parallèles** (le périmètre de sessions d'abord, puis les 5 autres en `Promise.all`), traitement conservé **dans l'ordre d'origine** ; `classables.includes` O(n²) → `Set`.
2. **`getActiveSession`** : les **7 `populate` User** (émettant jusqu'à 7 requêtes par tour de polling) remplacés par **une** résolution groupée rattachée sur `toObject()`, en reproduisant la sémantique de populate (sélections `nom prenom` / `nom prenom email`, doc introuvable → `by: null`, entrée d'`agents` retirée). Requêtes : 9 → 3 par appel au pire. ⚠️ Sur la session de dev (phases peu cochées) populate n'émettait que peu de requêtes — le plein gain s'exprime en prod (600 zones phasées).
3. **Non faits, assumés** : cache serveur (fraîcheur/isolation à démontrer — non nécessaire une fois les requêtes allégées), index (interdits cette phase ; le tri `createdAt` du suivi bipage reste en mémoire — phase index), `getSuiviBipage`/écarts (déjà optimisés le 27/11), modification de réponses (interdite).

**Préservation prouvée** : les versions AVANT des deux fonctions (restaurées depuis `git show HEAD:` — elles n'avaient été touchées par aucune phase) et les versions APRÈS ont été appelées sur les **mêmes fixtures** : réponses **strictement identiques au byte près** — `agents-inventaire` (session active ET `?session=toutes`, 33-59 Ko) et `active-session` (286 Ko, session réelle de dev avec ses zones). Copies temporaires supprimées après coup.

## 3. §6-§7 — Réseau frontend et temps réel

Cartographie (inchangée par cette phase, conforme à l'audit) : polls 10/15/30/60 s selon écran ; socket `inventaire:maj` filtré par société côté client, type `scan` ignoré partout sauf le mur (débounce 2 s vers le seul suivi bipage) ; `useInventaireMaj` throttle 2 s. **Redondance démontrée et corrigée** : sur le mur, UN dépôt/coupon déclenchait DEUX appels `agents-inventaire` (handler socket + effet sur `totalPhasesFaites` au retour de `/active`). Correction : **coalescence 2 s** (premier appel immédiat, suivants regroupés en un appel de queue — aucune information perdue, aucun retard au-delà de 2 s sur un doublon, même convention que le débounce « scan » existant). L'effet sur `totalPhasesFaites` est conservé : c'est le seul déclencheur hors-poll en prod où les coches du watcher arrivent sans socket. Fréquences de polling : **inchangées**. Comportement du type `scan` : **inchangé**.

**Tags RTK Query scopés par société** (`{type, id: entrepriseId}`, motif déjà en place dans `bipageApiSlice`) pour `InventaireZone` et `SuiviBipage`, fournisseurs tous situés dans les deux slices modifiées ; les invalidations « type seul » émises ailleurs (zones, localisation, bipage) continuent d'atteindre les tags scopés (sémantique RTK vérifiée). Effet : une action sur la société A ne refetche plus les écrans montés sur la société B ; pour une même société, invalidations et fraîcheur **identiques** (un coupon refetche toujours `/active`, recap, suivi, agents de SA société). `Bipage`, `LocalisationInventaire`, `InventaireBilan`, `AgentsInventaire` : non touchés (fournisseurs ailleurs).

## 4. §8 — Rendus React

Analysé : le mur limite déjà ses re-rendus (tick à la minute, `useMemo` sur les progressions) ; les gros coûts constatés étaient réseau/volume, traités ci-dessus. **Aucune virtualisation ni mémoïsation ajoutée** : pas de jank démontré mesurable depuis ce poste (pas de session navigateur sur données de prod), et la directive interdit d'appliquer ces techniques sans justification. À réévaluer sur profil navigateur réel si besoin (protocole : React DevTools Profiler sur le mur et l'écran Agents pendant 10 collecteurs). Aucun écran modifié visuellement.

## 5. §9-§10 — Mesures

**Par appel** (fixtures isolées, Atlas dev, 5 répétitions, p50) :

| Config | Route | AVANT | APRÈS |
|---|---|---|---|
| 30 collectes × 300 lignes | agents-inventaire | 463 ms | **210 ms** |
| 60 collectes × 1 000 lignes | agents-inventaire | **1 639 ms** | **366 ms** (÷4,5) |
| session dev réelle | active-session | 173 ms | 133 ms (gain populate plein en prod seulement) |

**Charge combinée dashboards + collecteurs** (12 s par palier, bips réels via `addLigneCollecte` phase 03, routes web aux cadences condensées, intégrité vérifiée, 0 erreur partout) :

| Palier | bip p99 avant → après | web p50 | web p95 |
|---|---|---|---|
| 1 dashboard + 2 collecteurs | 566 → 212 ms | 379 → 388 ms | 1 538 → 790 ms |
| 1 + 10 | 1 005 → 760 ms | 851 → 803 ms | 2 740 → 2 660 ms |
| 3 + 10 | 1 072 → **747 ms** | 803 → 739 ms | 2 472 → **1 549 ms** |
| 5 + 15 | 1 502 → **883 ms** | 1 195 → 1 165 ms | **7 449 → 2 017 ms** |

Lecture : plus il y a de dashboards ouverts pendant les bipages, plus le gain est net — c'est exactement le scénario de vendredi (mur + écrans de pilotage + 10 collecteurs). ⚠️ Chiffres sur Atlas dev (palier partagé throttlé) : ne pas les présenter comme des valeurs de prod ; les ordres de grandeur et les ratios avant/après sont la mesure fiable. Volumétries sessions 10-500 zones non benchées séparément (une seule session active possible par société en dev) — le coût zones est linéaire et secondaire face aux collectes, signalé comme limite.

## 6. Non-régression

- Réponses byte-identiques (ci-dessus) sur les deux routes modifiées, deux volumétries, trois variantes de paramètres.
- `node --check` backend, parse Babel des trois fichiers front, **démarrage réel du serveur** : routes montées et gardées (401 sans cookie sur les deux routes), aucune erreur.
- Permissions, événements socket, fréquences, écrans, exports : non touchés. Collecteurs déployés : rien ne change pour eux.
- Non testé ici (à l'œil nu au premier déploiement) : rendu visuel des écrans web (aucun JSX d'affichage modifié hormis l'ajout du coalesceur, qui ne rend rien).

## 7. Risques

**Ouverts, reconduits sans traitement (comme demandé)** : deux requêtes simultanées de même bipId · double appui rapide sur Valider · fraîcheur des anciens codes-barres modifiés · perte de focus possible sur ligne virtualisée en édition (mobile) · réécritures concurrentes de `zones[]` (P1-7 — toujours le chantier le plus sensible côté intégrité) · tests matériels mobiles à réaliser (protocole phase 04 §22).

**Nouveaux, résiduels** : (1) la sémantique populate a été reproduite à la main dans `getActiveSession` — prouvée identique sur la session de dev ; un cas exotique (id d'utilisateur supprimé dans `agents[]`) suit la règle populate (entrée retirée), vérifier visuellement les pastilles « fait par » au premier déploiement ; (2) le coalesceur du mur retarde d'au plus 2 s le DOUBLON d'un refetch agents — jamais le premier appel ; (3) les gains p95 web sous forte charge restent bornés par le tri en mémoire du suivi bipage — attendu, c'est la phase index qui le traitera.

## 8. Déploiement / retour arrière

Déployer backend + build front ensemble (aucune dépendance d'ordre : chaque moitié est compatible avec l'autre moitié ancienne). Aucune migration, aucun index, aucune variable. Surveiller `[InstrInv]` + la latence des deux routes. Retour arrière : `git checkout --` des 5 fichiers (avant commit) ou revert — aucun état persistant.

---
Fin de mission : modifications arrêtées, fixtures de test supprimées (60 collectes + 200 lignes), copies « ancien » supprimées. Non faits conformément aux consignes : commit, déploiement, index Mongo, app mobile, risques ouverts listés. En attente de validation.

*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé à l'identique depuis la session de travail.*
