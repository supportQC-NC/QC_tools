# PHASE 06 BIS — Validation finale avant livraison intermédiaire

Date : 07/12/2026 · Chantier : `AUDIT_PERFORMANCES_INVENTAIRES.md` · Objectif :
préparer une livraison intermédiaire pour tests sur collecteurs physiques
(inventaire QC du 11/12/2026). **Rien n'a été commité, poussé, déployé ni
buildé via EAS ; aucune intervention en production ; `.env` intact.**

---

## 1. Vérifications de cohérence mobile (§1) — constats, correction, preuves

### 1.1 Constat : les totaux seuls ont deux trous, démontrés au banc

Les huit scénarios demandés ont été joués contre l'implémentation de la
phase 06 (harnais `backend/scripts/perf/harnais_p06bis.mjs`, mode
`coherence totaux`), en comparant **toutes les lignes** de l'état local simulé
à MongoDB — empreinte `_id | nart | quantité | codeScanne`, **ordre compris** —
et pas seulement les totaux :

| Scénario | Détection par les totaux | Lignes locales |
|---|---|---|
| S1 — deux corrections de quantité qui se compensent (+2 / −2 depuis le web) | **NON DÉTECTÉ** | **FAUSSES** (quantités périmées) |
| S2 — suppression + ajout de même quantité | **NON DÉTECTÉ** | **FAUSSES** (ligne supprimée encore affichée, ligne ajoutée absente) |
| S3 — réponse reçue après une modification concurrente non compensée | détecté → resync | justes |
| S4 — resync échouant (coupure réseau) | l'app **garde l'état d'avant** (try/catch), n'invente rien | périmées, assumé |
| S5 — nouveau bip après resync échouée | divergence **toujours détectée** → resync → | justes |
| S6 — rejeu dont la première réponse a été perdue | détecté (rejeu → +0 attendu) → resync ; compté UNE fois | justes |
| S7 — deux validations simultanées, bipIds différents | état exact **au plus tard au bip suivant** (voir 1.4) | justes |
| S8 — cumul concurrent + ajout d'une autre ligne | aucune perte (voir 1.5) | — |

Mongo, lui, reste **toujours intègre** (totaux = somme des lignes dans tous
ces scénarios) : le trou était purement côté affichage mobile.

### 1.2 Stratégie de révision retenue et blocage documenté

Un détecteur sans trou exige un **compteur monotone bumpé par TOUTE écriture
des lignes**. L'audit de `__v` (phase 06 §7) l'exclut : Mongoose ne le bumpe
que sur les écritures de tableau, pas sur `ligne.quantite = …` + `save()`.
Alternatives étudiées et écartées : `updatedAt` (une écriture intercalée
entre la pré-lecture et l'écriture du bip est masquée définitivement par le
timestamp du bip lui-même) ; hash des lignes (O(n), contraire à l'objectif).

**Correction appliquée — champ `revision`** :

- `InventaireCollecteModel.js` : `revision: { type: Number, default: 0 }` —
  **aucune migration** : les documents antérieurs n'ont pas le champ, `$inc`
  le crée au premier bip, et l'app retombe sur le contrôle par totaux tant
  qu'elle n'a pas reçu une première valeur ;
- `addLigneCollecte` : `$inc revision: 1` sur toute écriture (cumul compris) ;
  la réponse compacte et la réponse de rejeu portent `rev = revision` ;
- **⚠️ Blocage documenté — routes hors périmètre** : le cas principal du trou
  est précisément la correction/suppression **web** ; sans incrément dans ces
  routes, le compteur ne détecte rien. Modification minimale appliquée,
  conformément au cahier des charges (« documenter … proposer la modification
  minimale nécessaire avant de l'appliquer ») : **une ligne** dans
  `updateLigneCollecte` et **une ligne** dans `deleteLigneCollecte`
  (`collecte.revision = (collecte.revision || 0) + 1;` avant `save()`).
  Aucune autre route ne modifie `lignes[]` pendant `en_cours` (vérifié :
  seuls add/PUT/DELETE écrivent les lignes ; « Recommencer la zone » pose des
  drapeaux sans toucher aux lignes).
- `InventaireScreen.js` : la cohérence exige désormais
  `rev serveur === rev local + 1` (+ 0 pour un rejeu), **totaux conservés en
  second rideau**, repli totaux quand l'une des deux révisions manque ;
  `revision` est stockée à chaque merge et par la resync `GET /:id`.

**Écart de contrat ADDITIF, assumé et mesuré** : la réponse **complète** porte
désormais le champ `revision` (comme elle porte déjà `__v`). Référentiel
historique P03 recapturé : **18 divergences, toutes** `revision: undefined vs
number` ; le même diff **hors ce champ : 0 divergence** (preuve exécutée).
Les apps déployées ignorent les champs inconnus — aucun impact.

### 1.3 Résultats après correction (`coherence revision`) : 20/20 OK

S1 et S2 sont **détectés** (resync → lignes locales strictement égales à
Mongo, empreintes complètes) ; S3→S7 inchangés ; aucune resync parasite dans
les suites fonctionnelles (compact : 44/44, 0 resync hors besoin).

### 1.4 Garantie exacte offerte (à connaître)

L'app ne peut jamais **rester** fausse : chaque réponse compacte est soit
prouvée cohérente (compteur + totaux), soit suivie d'une resync complète. La
convergence est **au plus tard au bip suivant** : une écriture étrangère qui
survient entre l'écriture du bip et sa réponse (S7) peut être invisible de
CETTE réponse — elle est détectée à l'échange suivant. Une divergence
résiduelle d'AFFICHAGE ne touche jamais les données : le `.dat`, la fiche et
les écarts sont générés **depuis MongoDB**, pas depuis l'état local de l'app.

### 1.5 Règle métier du cumul consécutif sous concurrence

- **Séquentiel** (le parcours réel : une collecte = un agent = un collecteur) :
  X, Y, X → **deux lignes X distinctes** avec leurs quantités — re-vérifié
  avec empreintes complètes, identique à la règle du 18/11/2026.
- **Deux bips strictement simultanés** (cumul de X ∥ ajout de Y, 10
  répétitions, sur l'implémentation NOUVELLE **et** sur l'ANCIENNE
  déployée) : aucune perte, totaux justes ; l'issue observée (cumul sur X,
  Y ensuite) correspond à la linéarisation « X d'abord, Y ensuite » — un
  ordre que deux requêtes simultanées autorisent toutes deux. Comportement
  identique ancien/nouveau : **pas une régression**, et le cas n'existe pas
  dans le parcours réel (l'app est séquentielle : un bip à la fois).

## 2. Compteurs historiques (§2) — constats, correctif, garanties

Rappel établi par lecture de code ET par test : les compteurs stockés
`totalArticles`/`totalQuantite` n'alimentent **ni le `.dat`** (généré depuis
`cumul.lignes`), **ni la fiche, ni les écarts** — ils servent à l'affichage
(suivi bipage, récap, bandeau de l'app).

| Cas (harnais `compteurs` / `depot`) | Complet | Compact |
|---|---|---|
| `totalArticles` faux (+5) | **réparé** par le filet (Mongo + réponse) | non réparé à ce bip (constat) |
| `totalQuantite` faux (−3) | réparé | non réparé ; l'app affiche le chiffre hérité (lignes justes) |
| compteurs **absents** (`$unset`) | réparé | `$inc` repart de 0 → faux jusqu'à réparation |
| quantités décimales (0.5 / 1.25, compteur décalé) | réparé **exactement** (1.875) | non réparé à ce bip |
| premier PUT/DELETE après héritage faux | répare (`calculerTotaux`) | idem (mêmes routes) |

**Correctif appliqué — réalignement au dépôt** : `effectuerDepot` appelle
désormais `collecte.calculerTotaux()` avant `save()` (le document complet est
déjà en mémoire, coût nul, même règle que le filet). **Garantie exigée par le
cahier et prouvée de bout en bout : aucune collecte ne peut être déposée avec
des totaux incorrects.** Test réel exécuté : dépôt complet via
`exportCollecte` sur une **entreprise jetable** dont le dossier d'export
pointe un répertoire local (aucune session active → pas de miroir FTP, pas de
coche de session, rien n'atteint le partage réel) — collecte aux compteurs
cassés (99/777) : `.dat` exact (depuis les lignes), totaux réalignés en base,
statut `exporte`. Avant correctif, le même test montrait les totaux 99/777
conservés après dépôt (constat capturé).

**Reste assumé et documenté** : un compteur hérité faux peut s'afficher
pendant le bipage en mode compact, jusqu'au premier bip complet, PUT, DELETE
ou dépôt. Le réparer au bip compact exigerait de relire toutes les lignes —
exactement le coût que la phase 06 supprime. Les sources possibles d'héritage
ont par ailleurs quasi disparu : P03 a éliminé les courses du `save()` du bip ;
il reste le lost-update PUT/DELETE ∥ bip (préexistant, §3.3).

## 3. Idempotence (§3) — garanties et limites

Le correctif atomique (`filtre derniersBipIds: { $ne: idBip }`) est conservé.

| Cas | Comportement vérifié |
|---|---|
| Première réponse perdue | retry = rejeu (`rejoue:true`), compté UNE fois ; l'app détecte qu'il lui manque la ligne (rev +1 ≠ +0) → resync (S6) |
| Première réponse reçue, doublon réseau | rejeu, rien n'est ajouté, pas de resync (S6bis) |
| Deux retries simultanés, même bipId | 0 double sur 20 paires × 2 modes (×3 runs) — le perdant répond comme un rejeu |
| Zone déposée pendant la requête | 400 propre, rien écrit |
| **bipId hors fenêtre des 100** | **LIMITE (préexistante, 03/12/2026)** : testé — après 100 autres bips, le rejeu du même bipId est **recompté** (somme 14 au lieu de 7). À 99 d'écart il est encore reconnu. En pratique les retries suivent l'échec de quelques secondes : 100 bips d'écart ≈ plusieurs minutes de bipage ininterrompu entre l'échec et le re-bip. |

Garantie : *un même bipId ne compte jamais deux fois tant qu'il est dans la
fenêtre des 100 derniers*, y compris sous requêtes simultanées. Hors fenêtre,
le comportement redevient celui d'un bip neuf (jamais de perte, seulement un
double possible — le même qu'avant l'idempotence).

## 4. Performances finales (§4)

Benchs **rejoués après toutes les corrections** (harnais `bench`, dev →
Atlas, RTT ~27 ms ≈ plancher 55–60 ms pour 2 allers-retours) :

| Lignes | ancien complet p50 | nouveau complet p50 | **compact p50** | réponse complète | **compacte** | CPU complet/bip | **compact** |
|---|---|---|---|---|---|---|---|
| 10 | 64,6 ms | 62,0 | **59,3** | 3,6 Ko | **352 o** | 19,6 ms | 9,1 |
| 100 | 59,3 | 64,9 | **59,2** | 25 Ko | **354 o** | 22,2 | 9,2 |
| 300 | 61,9 | 63,8 | **60,2** | 74 Ko | **354 o** | 14,3 | 5,3 |
| 500 | 63,9 | 66,0 | **59,5** | 123 Ko | **355 o** | 3,9 | 9,1 |
| 1 000 | 68,8 | 69,0 | **62,5** | 244 Ko | **356 o** | 16,9 | 9,2 |
| 2 000 | 80,5 | 78,5 | **66,4** | 488 Ko | **356 o** | 23,5 | 9,1 |
| 5 000 | 116,9 | 122,3 | **72,7** | 1,22 Mo | **357 o** | 35,2 | 6,5 |
| 10 000 | 203,5 | 221,5 | **90,1** | 2,44 Mo | **358 o** | 92,4 / 62,5 | **5,3** |

La **projection reste réelle** : vérifiée dans le code (le `findOneAndUpdate`
compact projette `status/totaux/revision` + la seule ligne par `$elemMatch`)
et par la taille de réponse constante (~355 octets, le document complet ne
transite jamais). Charge compacte rejouée (zones 2 000 lignes) : 1/5/10/15
collecteurs → p50 63–71 ms, **0 erreur, intégrité parfaite** ; les p95 à
10–15 collecteurs (735–967 ms) sont le throttling du pool Atlas dev déjà
documenté (p50 stables).

**Copies de tableaux côté app, mesurées** (`copies`) : `[...base, ligne]` —
copie de pointeurs — coûte 0,48 µs à 100 lignes, 4 µs à 2 000, **22 µs à
10 000** (Node ; compter ~2–5× sur Hermes). C'est 3 à 4 ordres de grandeur
sous le parse JSON du document complet qu'elle remplace.

**Énoncé honnête — le cycle n'est PAS intégralement O(1)** :

- O(1) mesuré : taille de réponse, transfert, sérialisation, parse app,
  contrôle de cohérence, CPU applicatif serveur par bip ;
- **reste O(n)** : la lecture/réécriture du document DANS le moteur Mongo
  (le `$push` sur un gros document — c'est le +31 ms de p50 entre 10 et
  10 000 lignes), la copie de pointeurs côté app (µs, ci-dessus), et le rendu
  du récap mobile quand il est OUVERT (FlatList virtualisée depuis P04).
  Formulation exacte : *le coût par bip ressenti est quasi plat ; le résiduel
  O(n) vit dans le moteur de stockage et reste < 31 ms à 10 000 lignes.*

## 5. Validation Git intermédiaire (§5)

### 5.1 Dépôt principal — 11 modifiés + 7 non suivis, tous rattachés

| Fichier | Phase | Diff vérifié | Dépendances | Étranger au chantier ? |
|---|---|---|---|---|
| `backend/services/inventaireWatchService.js` (+163/−?) | 05 QUATER | fs.*Sync → fs.promises + [WatchInv] | aucune (consommé par server/printAgent/ficheControleController, signatures compatibles) | non |
| `backend/services/proformaCacheService.js` (±291) | 05 QUINQUIES | lecture par lots, pic borné | aucune | non |
| `backend/services/commercialService.js` / `commercialAnalyseService.js` / `frequentationService.js` (subarray→slice), `rapportTgcService.js` (single-flight), `aiAssistantService.js` (+ balayage `_analyseCache`), `backend/controllers/aiAssistantController.js` (`res.on("close")`), `backend/services/instrumentationMemoireService.js` (nouveau), `backend/server.js` (+4 : import + démarrage [InstrMem]) | 05 SEXIES | relus un à un ce jour | `commercialAnalyseService` importe `commercialService` → même commit ; `server.js` importe le nouveau service → même commit | non |
| `backend/controllers/inventaireCollecteController.js` (+127) | 06 + 06 BIS | relu intégralement (compact, projection, idempotence atomique, revision, calculerTotaux au dépôt) | `InventaireCollecteModel` (champ revision) → même commit | non |
| `backend/models/InventaireCollecteModel.js` (+16) | 06 BIS | champ `revision` + commentaire | — | non |
| `backend/scripts/perf/*` (6 fichiers + README, nouveaux) | 03/06/06 BIS | harnais + référentiels, chemins relatifs, re-testés depuis le repo | lisent `.env` racine | non (outillage demandé §5) |
| `PHASE_05_QUATER/QUINQUIES/SEXIES/SEPTIES`, `PHASE_06`, ce rapport | docs | — | — | non |

Aucune modification étrangère au chantier détectée. La copie de bench
`__p06_ancien_…` a été **supprimée** (ne pas commiter ; elle se régénère par
`git show HEAD:`). `procedure_inventaire_zones_QC_CAC.pdf` (doc utilisateur
hors chantier) n'apparaît plus dans `git status`.

### 5.2 Dépôt QcApp — 20 modifiés + 2 non suivis

⚠️ Rappel (validation intermédiaire du 07/12) : **QcApp n'a aucun remote** et
son working tree cumule TOUS les chantiers depuis le dernier commit
(`dc4c80b`) — pas seulement ce chantier perf :

| Fichiers | Chantier |
|---|---|
| `BipageScreen/ControleScreen/DemandeBipageScreen/DemandeReapproScreen/PreparationScreen/RangementScreen/ReapproRayonScreen/ReapproScreen/ReceptionScreen/RechercheWebScreen/ScanScreen/format.js` (~15-30 l. chacun) | scan unifié plancher + délai (09/11) — **état déployé** |
| `App.js`, `LoginScreen.js`, `ui.js`, `app.json` (version 1.0.18), `LocalisationInventaireScreen.js`, `VerificationPointRougeScreen.js` (nouveaux) | chantiers badges / localisation / point rouge (nov.) |
| `CLAUDE.md` | directive impérative (07/12) |
| `InventaireOfflineScreen.js` | **phase 04** (FlatList récap offline) |
| `InventaireScreen.js` (±564) | **phases 04 + 06 + 06 BIS** (hunks entrelacés dans le même écran) |
| `api.js` (±165) | [InstrInv] (audit) + anti-doublon bipId (03/12) + badge + **phase 06** (`reponse:'compacte'`) |

### 5.3 Commits proposés

Dépôt principal (ordre libre, chaque commit autonome) :

1. **`perf(watcher): inventaireWatchService asynchrone + [WatchInv]`** —
   `inventaireWatchService.js` + `PHASE_05_QUATER_*.md` ;
2. **`perf(proforma): lecture DBF par lots, pic mémoire borné`** —
   `proformaCacheService.js` + `PHASE_05_QUINQUIES_*.md` ;
3. **`perf(mémoire): subarray→slice, fuites SSE/_analyseCache/TGC, [InstrMem]`**
   — les 7 fichiers SEXIES + `server.js` + `PHASE_05_SEXIES_*.md` (+
   `PHASE_05_SEPTIES_*.md`, audit pur) ;
4. **`perf(inventaire): réponse compacte opt-in POST /lignes + révision`** —
   `inventaireCollecteController.js` + `InventaireCollecteModel.js` +
   `PHASE_06_*.md` + ce rapport + `backend/scripts/perf/*`.

QcApp (commits locaux, pas de push possible) :

1. **`régularisation: état déployé + chantiers scan/badges/localisation/point rouge`**
   — tous les fichiers SAUF `InventaireScreen.js`, `InventaireOfflineScreen.js`,
   `api.js` ;
2. **`perf(inventaire): fluidité P04 + réponse compacte P06/06BIS`** —
   `InventaireScreen.js`, `InventaireOfflineScreen.js`, `api.js`. Les hunks
   P04 et P06 d'`InventaireScreen` sont entrelacés dans le même écran : les
   séparer exigerait de reconstituer un état intermédiaire jamais testé — un
   commit combiné au message détaillé est plus sûr et plus honnête.

### 5.4 Périmètre MINIMAL pour tester les phases 04 et 06

- **Phase 04 seule** : commit QcApp n° 2 → APK de test (préview EAS, après
  autorisation). **Aucun déploiement backend requis** (P04 est purement UI).
- **Phase 06** : commit principal n° 4 déployé sur le VPS **+** le même APK.
  Le commit n° 4 est **indépendant** des n° 1–3 (aucun import croisé —
  vérifié) : on peut livrer 06 sans watcher/proforma/mémoire. Sens pratique :
  les n° 1–3 sont à faible risque et déjà validés, mais s'il faut minimiser,
  `git cherry-pick` du n° 4 suffit aux tests collecteurs.
- Rétrocompat dans les DEUX sens prouvée (§7.3) : l'APK peut précéder le
  backend et inversement.

### 5.5 Risques résiduels des phases précédentes, signalés explicitement

- **Watcher (05 QUATER)** : (a) deux `tickOnce` simultanés restent possibles
  (scanManuel après le timeout de 10 s) → une fiche peut être réservée sans
  PDF/lignes — défaut PRÉEXISTANT démontré, correctif proposé non autorisé ;
  (b) `POST /api/fiches-controle/watch/start` reste **sans garde de rôle**
  (c'est lui qui avait démarré le watcher sur le VPS) ; (c) `FICHE_AUTOPRINT`
  vaut true par défaut : si le watcher tourne sur le VPS ET sur le poste
  d'impression, le VPS peut gagner la course de réservation et la fiche ne
  s'imprime pas automatiquement. Les propositions (verrou de rôle, bouton
  « Arrêter », sérialisation, réparation des fiches orphelines) **attendent
  votre arbitrage**.
- **Fonctionnalités non testées** : P04 n'a AUCUNE mesure sur appareil
  physique (pas d'adb) — c'est l'objet de cette livraison pilote ; QUATER a
  été validé au banc sur fixtures locales (bouraïl), pas d'impression réelle
  depuis le poste de dev ; QUINQUIES/SEXIES validés au banc, pas encore
  observés en prod ([InstrMem] est là pour ça) ; PUT/DELETE restent sur
  l'ancien motif (P1 proposé, non autorisé).

## 6. Validation technique (§6) — exécuté vs lu

**Réellement exécuté ce jour :**

| Vérification | Résultat |
|---|---|
| Suite compacte (44 checks) | OK, 0 resync parasite |
| Suite concurrence (13 checks) | OK ×3 runs (les deux issues de la course PUT∥bip observées) |
| Cohérence adversariale avant/après (20 checks × 2 stratégies) | trous démontrés puis comblés |
| Compteurs hérités (9 checks) | conformes |
| Dépôt de bout en bout (6 checks, entreprise jetable → dossier local) | OK, totaux réalignés, `.dat` exact |
| Fenêtre bipId (3 checks) | limite à 100 confirmée, borne 99 OK |
| Cumul concurrent (ancien ET nouveau serveur) | aucune perte |
| Référentiel P03 recapturé + double diff | seul écart : champ additif `revision` |
| Compat combo 3 (ancien backend copie `git show` + nouvelle app) | 4/4 OK |
| Benchs tailles ×3 modes + charge 1/5/10/15 | tableaux §4 |
| Micro-bench copies de tableaux | tableau §4 |
| Boot backend 30 s (serveur vivant, API 401 attendu, stderr vide) | OK |
| Build frontend production (`npm run build`) | OK |
| **Bundle Android local** (`npx expo export --platform android`, Hermes) | OK (3,58 Mo), refait après la dernière retouche |
| Parse Babel `InventaireScreen.js` / `api.js` | OK |
| Harnais re-testés depuis `backend/scripts/perf/` | OK |

**Vérifié par lecture de code uniquement :** le miroir FTP et la coche de
phase de session au dépôt (non exécutables sans toucher au FTPS réel/à la
session dev — le correctif `calculerTotaux` est AVANT ces blocs, inchangés) ;
l'impression réelle d'une fiche ; l'absence d'autres écrivains de `lignes[]`
(grep exhaustif des update/save sur `InventaireCollecte`) ; le comportement
EAS production (seul le bundle local a été compilé — build EAS interdit).

**Compatibilité anciens collecteurs** : combinaison 2 (nouveau backend +
ancienne app) re-prouvée par le référentiel (seul le champ additif `revision`
apparaît, ignoré par les apps) ; combinaison 3 (ancien backend + nouvelle
app) re-testée ce jour après 06 BIS : réponse complète détectée par
`Array.isArray`, chemin historique, idempotence conservée.

## 7. Procédures

### 7.1 Déploiement recommandé (dans l'ordre, après votre GO)

1. Commits (plan §5.3) + push du dépôt principal (inerte : aucun hook/CI —
   vérifié à la validation intermédiaire) ;
2. **Fenêtre calme sans inventaire en cours** : sur le VPS, `git pull` +
   redémarrage pm2 de `qc-tools` ; vérifier `[InstrInv]`/`[InstrMem]` dans
   les logs et qu'AUCUN watcher ne démarre sur le VPS ;
3. APK **preview** EAS (après votre autorisation explicite — hors périmètre
   de cette phase) installé sur UN collecteur pilote ;
4. Protocole §7.4 sur le pilote ; si concluant, piste interne Play Store.

### 7.2 Retour arrière backend

`git revert` du commit n° 4 (ou redéploiement du commit précédent) ; aucun
état à migrer : le champ `revision` résiduel dans les documents est inerte
(l'ancien code ne le lit pas ; il peut apparaître dans les réponses `lean()`,
champ ignoré par les apps comme `__v`). Les commits n° 1–3 se revertent
indépendamment. Aucune donnée créée par la 06/06 BIS n'est nécessaire à
l'ancien code.

### 7.3 Retour arrière mobile

Réinstaller l'APK précédent (piste interne : promouvoir l'ancienne release).
L'ancienne app face au nouveau backend = combinaison 2, prouvée identique.
Aucune donnée locale à nettoyer (le mode hors ligne n'est pas touché).

### 7.4 Protocole de test sur collecteur pilote

Sur UN collecteur, zone de test dédiée (hors inventaire réel), ≥ 500 lignes :

1. **Fluidité (P04/P06)** : 20 bips chronométrés bip → « Ajouté » en début et
   en fin de zone — l'écart doit rester stable ; ouvrir le récap à 500 lignes
   (fluide, FlatList) ;
2. **Réseau** : couper le wifi juste après « Valider » → vérifier UNE seule
   ligne après reconnexion (log `[InstrInv]`, pas de double) ;
3. **Divergence** : pendant le bipage, corriger une quantité depuis le web →
   au bip suivant, log `[InstrInv] resync collecte (divergence totaux)` et
   récap mobile exact (y compris une correction **compensée** : +2 sur une
   ligne, −2 sur une autre) ;
4. **Dépôt** : déposer la zone, comparer `.dat` et fiche à une zone témoin
   bipée en mode complet (anciens collecteurs) — identiques ;
5. **Hors ligne** : une zone complète en mode offline (non touché) pour
   non-régression ;
6. Relever les compteurs affichés (app, suivi bipage web) = somme réelle.

## 8. GO / NO GO par composant

| Composant | Verdict |
|---|---|
| Commit + push dépôt principal (4 commits §5.3) | **GO** |
| Commits locaux QcApp (2 commits §5.3) | **GO** (pas de remote — signaler si un remote doit être créé) |
| Déploiement VPS des commits 1–4 | **GO uniquement sur fenêtre calme, aucun inventaire en cours** ; sinon NO GO |
| Build EAS preview + installation pilote | **NO GO dans cette phase** (interdit) — à autoriser explicitement ensuite ; prérequis : protocole §7.4 |
| Publication Play Store (piste interne) | **NO GO** avant le protocole pilote concluant |
| Watcher : correctifs proposés (verrou de rôle, « Arrêter », sérialisation, fiches orphelines) | **EN ATTENTE de votre arbitrage** — rien d'appliqué |
| PUT/DELETE atomiques (P1) | **EN ATTENTE** — rien d'appliqué au-delà de l'incrément de révision |

---

*Harnais et référentiels conservés dans `backend/scripts/perf/` (README
inclus) — reproductibles depuis le repo, re-testés après copie. Données de
test P06TEST/P06BTEST nettoyées, entreprise jetable supprimée, aucun fichier
hors scratchpad/repo.*

**Même application. Mêmes fonctionnalités. Mêmes résultats. Meilleures
performances.** — J'attends votre validation avant tout commit.
