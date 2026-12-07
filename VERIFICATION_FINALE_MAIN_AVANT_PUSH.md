# VÉRIFICATION FINALE — `main` prête pour votre push habituel

Date : 07/12/2026. Réintégration intégrale demandée : plus de branches de
livraison séparées, tout dans `main`, push et mise en production par vos
soins via `update-site`. **Aucun push effectué, aucune branche créée ni
supprimée, aucun reset, aucune intervention VPS, aucun build EAS.**

---

## 1. Ce qui a été fait

`main` était restée à `1f4213e` (= `origin/main` = le commit déployé en
production), et `chantier/perf-inventaire-07-12` portait l'intégralité du
chantier — le merge-base étant `main` elle-même, l'intégration s'est faite en
**fast-forward pur** (`git merge --ff-only`) : **aucun merge-commit, aucun
conflit, aucune modification possible du contenu**. `main` pointe désormais
exactement le même arbre que la branche chantier (vérifié au SHA d'arbre
près : `05bda27…` des deux côtés), plus le commit de ce rapport.

## 2. Preuves demandées (sorties réelles)

```
$ git branch --show-current
main

$ git status
On branch main
Your branch is ahead of 'origin/main' by 5 commits.
  (use "git push" to publish your local commits)
nothing to commit, working tree clean

$ git branch -vv
  chantier/perf-inventaire-07-12 ef407f9 [origin/chantier/perf-inventaire-07-12] docs: rapport de livraison intermediaire phases 04/06/06 BIS
  livraison/bip-compact-06       5a199b8 [origin/livraison/bip-compact-06] perf(inventaire): reponse compacte opt-in POST /lignes + compteur de revision
* main                           ef407f9 [origin/main: ahead 5] docs: rapport de livraison intermediaire phases 04/06/06 BIS
  perf/optimisations-05          c7d1e0c [origin/perf/optimisations-05] perf(memoire): subarray->slice, fuites SSE/_analyseCache/TGC, photo [InstrMem]
  (+ worktree-reappro-rayon-zone, ancien worktree hors chantier)

$ git log --oneline origin/main..main
ef407f9 docs: rapport de livraison intermediaire phases 04/06/06 BIS
b73462e perf(inventaire): reponse compacte opt-in POST /lignes + compteur de revision
aa62af7 perf(memoire): subarray->slice, fuites SSE/_analyseCache/TGC, photo [InstrMem]
620045d perf(proforma): cache proformas - lecture DBF par lots, pic memoire borne
4b9cc76 perf(watcher): inventaireWatchService asynchrone + instrumentation [WatchInv]

$ git diff --stat origin/main..main
 … 27 files changed, 7303 insertions(+), 192 deletions(-)

$ git diff --stat main chantier/perf-inventaire-07-12
 (vide — main strictement identique à la branche chantier)

$ git rev-list --left-right --count origin/main...main
0	5
```

(Relevés AVANT le commit de ce rapport ; après lui, `main` est en avance de
**6** commits, le 6ᵉ étant ce document seul.)

## 3. Contenu de `main` — contrôle phase par phase

| Attendu | Présent dans `main` | Preuve |
|---|---|---|
| Optimisations déjà déployées (phases 00→05 TER) | ✅ | elles étaient DANS `1f4213e` (le commit déployé), ancêtre direct — un fast-forward ne retire jamais rien |
| Phase 05 QUATER (watcher asynchrone) | ✅ | commit `4b9cc76` + `PHASE_05_QUATER_…md` |
| Phase 05 QUINQUIES (ProformaCache) | ✅ | commit `620045d` + `PHASE_05_QUINQUIES_…md` |
| Phase 05 SEXIES (mémoire globale, [InstrMem]) | ✅ | commit `aa62af7` + `PHASE_05_SEXIES_…md` |
| Phase 05 SEPTIES (audit) et ses rapports | ✅ | `PHASE_05_SEPTIES_…md` dans `aa62af7` |
| Phase 06 (réponse compacte) | ✅ | commit `b73462e` — 4 occurrences `modeCompact` dans le contrôleur |
| Phase 06 BIS (revision, dépôt réaligné) | ✅ | champ `revision` au modèle (l.206), `calculerTotaux` au dépôt |
| Correctif révision atomique `$inc` | ✅ | `collecte.$inc("revision", 1)` lignes **1857** (PUT) et **1890** (DELETE) du contrôleur |
| Tous les rapports | ✅ | 15 fichiers `PHASE_*/VALIDATION_*/LIVRAISON_*` à la racine (01→06 BIS + livraison) |
| Harnais reproductibles | ✅ | `backend/scripts/perf/` : 4 harnais + 3 référentiels + README |

Aucune perte possible par construction (fast-forward), et vérifiée : diff
`main ↔ chantier` vide, arbres identiques. Les branches
`livraison/bip-compact-06` et `perf/optimisations-05` (cherry-picks des
MÊMES modifications) ne sont **pas** intégrées en plus — elles sont
désormais redondantes ; je ne les ai pas supprimées (interdit), vous pourrez
le faire quand vous voudrez (`git push origin --delete …`), leur contenu est
intégralement dans `main`.

## 4. Vérifications techniques rejouées SUR `main`

| Vérification | Résultat |
|---|---|
| Suite monotonie révision (15 checks, courses PUT/DELETE∥bip) | **tout OK** |
| Cohérence adversariale stratégie revision (20 checks, lignes comparées intégralement) | **tout OK** |
| Dépôt de bout en bout (entreprise jetable → dossier local) | **tout OK** |
| Suite compacte (44 checks) | **tout OK** |
| Suite concurrence (13 checks) | **tout OK** |
| Boot backend (30 s, serveur vivant, API répond 401 attendu, stderr vide) | **OK** |

(Le build frontend de production et le bundle Android Hermes avaient été
validés plus tôt ce jour sur un arbre identique — aucun fichier n'a changé
depuis ces builds.)

## 5. QcApp — vérifié

Branche **`master`**, working tree **propre**, HEAD `9994f8e` :

```
9994f8e perf(inventaire): fluidite P04 + reponse compacte P06/06BIS - pilote 1.0.19
837027d regularisation: chantiers oct-dec 2026 embarques dans les builds 1.0.17/1.0.18
fa4f084 fix reapro   ← le commit référencé par tous les builds EAS distribués
```

Contenu vérifié dans HEAD : `reponse: 'compacte'` dans `api.js` (phase 06),
`ChampDouchette` (5 occurrences, phase 04) et le contrôle `revLocale`
(phase 06 BIS) dans `InventaireScreen.js` ; `app.json` = version **1.0.19**,
versionCode **6** (aller-retour avec la 1.0.18 distribuée sans perte de
données locales). Le dépôt n'a pas de remote : rien à pousser côté mobile.

## 6. Confirmation explicite

**OUI — toutes les modifications du chantier sont dans `main`, vous pouvez
effectuer votre push habituel** : il publiera les 6 commits (watcher,
proforma, mémoire, 06+06 BIS avec le correctif `$inc`, le rapport de
livraison, ce rapport) et `update-site` déploiera alors l'ensemble des
optimisations d'un coup. Rappels pour la mise en production (à votre main) :

- fenêtre calme de préférence (le redémarrage pm2 coupe quelques secondes ;
  les collecteurs retentent d'eux-mêmes, et l'idempotence bipId protège les
  bips en vol) ;
- après redémarrage : vérifier dans les logs pm2 que `[InstrInv]` /
  `[InstrMem]` apparaissent et qu'**aucun watcher ne démarre sur le VPS** ;
- le backend seul suffit : les collecteurs actuels (1.0.18) continuent à
  l'identique (mode complet prouvé inchangé) ; le gain « bip O(1) » arrive
  avec l'APK pilote 1.0.19 (build EAS à votre feu vert, commande dans
  `LIVRAISON_INTERMEDIAIRE_PHASE_06.md` §6) ;
- retour arrière : redéployer `1f4213e` (le champ `revision` résiduel en
  base est inerte pour l'ancien code).
