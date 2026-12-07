# LIVRAISON INTERMÉDIAIRE — Phases 04, 06 et 06 BIS

Date : 07/12/2026 · Préparée pour les tests sur collecteur physique avant
l'inventaire QC du 11/12/2026. **Aucun déploiement, aucun redémarrage VPS,
aucun build EAS, aucune publication, `.env` intact, `main` intouchée (locale
ET distante).**

---

## 1. Dernière vérification bloquante (§1) — anomalie trouvée, corrigée, re-prouvée

Nouveau mode `monotone` du harnais (`backend/scripts/perf/harnais_p06bis.mjs`),
lignes et quantités comparées **intégralement** (empreinte `_id|nart|q|code`,
ordre compris) :

**Anomalie détectée au banc** : `revision` était écrite par PUT/DELETE via
`revision = (valeur lue) + 1` + `save()` — un `$set` d'une valeur périmée qui
**écrase/réutilise** la révision sous course : M1 (deux corrections
simultanées) 9 anomalies/10, M2 (correction ∥ suppression) 7/10, M3
(DELETE ∥ bip) 3/10. Aucune ligne perdue dans aucun cas — seul le compteur
était réutilisé, ce qui aurait pu masquer une écriture à l'app.

**Correctif minimal appliqué** (présenté ici, 2×4 lignes, uniquement dans les
deux routes déjà touchées par la 06 BIS) : l'incrément devient **atomique** —
`collecte.$inc("revision", 1)` (Mongoose envoie `$inc` au `save()` au lieu
d'un `$set` de valeur lue), repli `= 1` quand le champ n'existe pas encore
(un `$inc` et un `$set` du même chemin seraient en conflit Mongo ; sur un
document antérieur au champ, l'app est de toute façon en repli totaux).

**Résultats après correctif — 3 runs complets, tout vert** :

| Test | Résultat |
|---|---|
| M1 — deux corrections simultanées ×10 | quantités exactes, révision **= +1 par écriture réussie** |
| M2 — correction ∥ suppression ×10 | lignes exactes, révision +1/écriture |
| M3 — correction/suppression ∥ nouveau bip ×10+10 | ligne bipée jamais perdue, révision **jamais en recul, jamais réutilisée** (la réponse compacte ne porte jamais une révision ≤ à celle d'avant) |
| M5 — resync échouée puis nouveau bip | divergence détectée aux deux bips, état final == Mongo (empreinte complète) |
| M6 — première réponse compacte sur une collecte **sans** révision | 1ᵉʳ bip en repli totaux (pas de resync parasite), révision installée, 2ᵉ bip en contrôle fort, lignes == Mongo |

Suites de non-régression **rejouées après le correctif** : cohérence
adversariale (20), compteurs (9), dépôt de bout en bout (6), fenêtre bipId
(3), compact (44), concurrence (13), compat ancien backend + nouvelle app
(4) — toutes vertes ; référentiel historique recapturé
(`p03_referentiel_livraison06.json`) et diffé contre la capture du
comportement déployé : **0 divergence hors le champ additif `revision`**.

## 2. Commits et SHA

### Dépôt principal (`supportQC-NC/QC_tools`) — `main` = `1f4213e` (= `origin/main` = commit déployé en production le 07/12 10:38, vérifié identique)

| Branche | Commits (anciens → récents) | Contenu |
|---|---|---|
| `chantier/perf-inventaire-07-12` | `4b9cc76` watcher · `620045d` proforma · `aa62af7` mémoire · `b73462e` 06+06 BIS · + le commit de ce rapport | intégrale du chantier (base `1f4213e`) |
| `livraison/bip-compact-06` | `5a199b8` (cherry-pick de `b73462e`) | **livraison minimale** : phases 06 + 06 BIS seules (base `1f4213e`) |
| `perf/optimisations-05` | `9f50933` · `06005c0` · `c7d1e0c` (cherry-picks de C1–C3) | phases 05 QUATER / QUINQUIES / SEXIES, conservées séparément (base `1f4213e`) |

Les trois branches sont **poussées** sur origin (aucun CI/hook/webhook sur le
dépôt — re-vérifié : pas de `.github`, pas de hook local actif — et `main`
n'a reçu aucun commit : un push de branches est inerte). Tous les `git add`
ont utilisé des **listes explicites de fichiers** ; diffs relus, aucun
secret, aucun fichier temporaire (la copie de bench `__p06_ancien_…` est
régénérée/supprimée par les harnais, jamais commitée), rapports et harnais
conservés (`backend/scripts/perf/`, chemins relatifs, re-testés depuis le
repo).

### Dépôt QcApp (local, branche `master`, **aucun remote** — rien à pousser)

| Commit | Contenu |
|---|---|
| `fa4f084` (HEAD précédent) | « fix reapro » — le commit référencé par TOUS les builds EAS |
| `837027d` | régularisation : chantiers oct.–déc. (scan unifié, badge+PIN, Localisation inventaire, Vérification point rouge, UI, directive CLAUDE.md) |
| `9994f8e` | **pilote** : P04 (fluidité) + P06/06 BIS (réponse compacte) + version 1.0.19 |

**Dernière version mobile réellement distribuée — preuve EAS** (`eas
build:list`) : 5 builds Android, tous profil **preview**, tous
**versionCode 6**, tous référencés sur `fa4f084` (EAS archive le *working
tree* du moment) ; le dernier : **1.0.18 du 03/12/2026**. Le working tree du
07/12 ne diffère de cet état que par les phases 04/06/06 BIS (+ directive
CLAUDE.md) — c'est une **présomption documentée** (le tree du 03/12 n'a
jamais été commité), cohérente avec l'historique du chantier : aucune
modification mobile entre le 03/12 et le début des phases. Le commit
`837027d` l'énonce explicitement.

## 3. Diff exact de la livraison minimale (`main..livraison/bip-compact-06`)

```
backend/controllers/inventaireCollecteController.js | 131 + / 5 −   ← le CODE
backend/models/InventaireCollecteModel.js           |  16 + / 0 −   ← le CODE
PHASE_06_OPTIMISATION_API_LIGNES_COMPACTE.md        | 395 +  (doc)
VALIDATION_INTERMEDIAIRE_PHASE_06_BIS_AVANT_PUSH.md | 386 +  (doc)
backend/scripts/perf/ (4 harnais + 3 référentiels + README) ≈ 5 344 + (outillage, jamais monté)
12 fichiers, 6 272 insertions, 5 suppressions
```

Seuls **deux fichiers de code** changent, aucun n'est importé au démarrage
autrement qu'aujourd'hui (pas de nouveau module monté dans `server.js` sur
cette branche). Aucune migration, aucun index, aucune variable d'environnement.

## 4. État des deux dépôts après préparation

- **Principal** : `main` locale == `origin/main` == `1f4213e` (prod) —
  working tree **propre** sur `chantier/perf-inventaire-07-12` (seul ce
  rapport s'y ajoute) ; 3 branches poussées.
- **QcApp** : `master` à `9994f8e`, working tree **propre**, pas de remote
  (en créer un si vous voulez une sauvegarde distante — dites-le).
- Données de test Mongo purgées (P06TEST/P06BTEST, entreprise jetable
  supprimée) ; aucun fichier écrit hors repo/scratchpad.

## 5. Procédure de déploiement compatible `update-site`

⚠️ Le script `update-site` n'existe pas dans le repo : il vit sur le VPS et
**je n'ai pas pu le lire** (aucune intervention prod autorisée). **Avant tout
déploiement, vérifier sur le VPS** :

```bash
cat /opt/QC_tools/update-site*   # ou: which update-site && cat $(which update-site)
git -C /opt/QC_tools branch --show-current && git -C /opt/QC_tools remote -v
```

Deux cas :

- **`update-site` tire `main`** (le plus probable) : il est AUJOURD'HUI
  inoffensif — `main` ne porte rien de nouveau. Pour déployer la livraison
  minimale SANS exposer les autres phases : `git -C /opt/QC_tools fetch
  origin && git -C /opt/QC_tools checkout livraison/bip-compact-06` puis la
  suite habituelle d'update-site (build front inutile : la livraison ne
  touche pas le front ; redémarrage pm2 requis). ⚠️ Tant que le VPS est sur
  cette branche, un `update-site` ultérieur basé sur `main` peut vouloir
  rebasculer — à clarifier après lecture du script. L'alternative propre,
  quand vous DÉCIDEZ de livrer : fusionner `livraison/bip-compact-06` dans
  `main` (fast-forward impossible, merge simple) et laisser update-site
  faire son travail normal — c'est VOTRE action explicite, jamais la mienne.
- **`update-site` tire une autre branche** : me le dire, j'adapterai.

Dans tous les cas : **fenêtre calme, aucun inventaire en cours** ; après
redémarrage, vérifier dans les logs pm2 qu'aucun watcher ne démarre sur le
VPS et que `[InstrInv]` répond.

## 6. Génération de l'APK pilote (NON exécutée — interdite dans cette phase)

```powershell
cd "test-app-qc\QcApp"
$env:NODE_OPTIONS=''
npx eas-cli build --platform android --profile preview
```

Configuration vérifiée : `eas.json` profil `preview` = `distribution:
internal` + `buildType: apk` ✓ ; `app.json` : version **1.0.19**,
**versionCode 6 volontairement INCHANGÉ** → l'APK pilote s'installe
PAR-DESSUS la 1.0.18 distribuée (même signature, même versionCode = mise à
jour acceptée par Android) **et** la 1.0.18 se réinstalle par-dessus la
pilote de la même façon : **aller ET retour sans désinstallation, donc sans
perte des données locales** (URL serveur AsyncStorage, catalogue SQLite,
collectes hors ligne non déposées). Pour une publication Play Store
ultérieure, passer `versionCode: 7` (le Store refuse un code déjà utilisé).

## 7. Procédure de retour arrière

- **Backend** : le VPS redéployé sur `main` (`1f4213e`) = exactement la prod
  actuelle ; ou `git revert 5a199b8` sur la branche. Le champ `revision`
  résiduel en base est inerte pour l'ancien code (ignoré, comme `__v`).
  Aucune donnée à nettoyer, chaque sens est autonome (rétrocompat prouvée
  dans les deux sens).
- **Mobile** : réinstaller l'APK 1.0.18 (artefact EAS du 03/12, lien dans
  `eas build:list`) PAR-DESSUS la pilote — même versionCode, données locales
  conservées. Par précaution, **déposer les collectes hors ligne avant**
  tout changement de version.
- **Git** : `main` n'ayant pas bougé, il n'y a rien à défaire ; supprimer
  les branches suffit à tout effacer (`git push origin --delete …`).

## 8. Risques résiduels

1. PUT/DELETE restent sur `findById+save()` : sous course avec un bip, les
   **compteurs affichés** peuvent être périmés (lignes jamais perdues,
   révision désormais exacte, réparation au prochain bip complet/PUT/DELETE/
   dépôt) — la refonte atomique (P1) reste proposée, non autorisée.
2. Fenêtre d'idempotence bipId = 100 derniers (re-prouvée : recompté à 101,
   reconnu à 99) — préexistant.
3. Convergence de l'affichage mobile ≤ 1 bip après une écriture étrangère
   strictement simultanée (documenté §1.4 du rapport 06 BIS).
4. Watcher (livré séparément sur `perf/optimisations-05`) : double
   `tickOnce` possible, route `watch/start` sans garde de rôle, course
   `FICHE_AUTOPRINT` — correctifs proposés **en attente de votre arbitrage**.
5. P04 : aucune mesure sur appareil physique — c'est l'objet du pilote.
6. La « version distribuée » mobile est reconstituée par présomption
   (builds EAS sur working tree jamais commité) — assumé et tracé.
7. `update-site` non lu : la procédure §5 est conditionnelle à sa
   vérification.

## 9. Verdict

| Composant | Verdict |
|---|---|
| Tests bloquants §1 (monotonie révision) | **CONCLUANTS après correctif `$inc`** (anomalie démontrée, corrigée, 3 runs verts + toutes suites rejouées) |
| Commits + push branches backend (`livraison/bip-compact-06`, `perf/optimisations-05`, `chantier/perf-inventaire-07-12`) | **FAIT** — `main` locale/distante intouchées |
| Commits locaux QcApp (`837027d`, `9994f8e`) | **FAIT** (pas de remote) |
| Déploiement VPS de la livraison minimale | **GO sous conditions** : vérification `update-site` (§5) + fenêtre calme sans inventaire — à VOTRE main |
| Build EAS pilote (commande §6) | **PRÊT, non lancé** — attend votre feu vert explicite |
| Déploiement des phases 05 Q/QQ/SX (`perf/optimisations-05`) | **GO séparément**, après la livraison 06 si vous voulez isoler les effets |
| Publication Play Store | **NO GO** avant protocole pilote concluant (et versionCode 7) |

Protocole de test sur collecteur pilote : §7.4 du rapport 06 BIS (inchangé).

**Même application. Mêmes fonctionnalités. Mêmes résultats. Meilleures
performances.** — Je m'arrête ici et j'attends votre validation.
