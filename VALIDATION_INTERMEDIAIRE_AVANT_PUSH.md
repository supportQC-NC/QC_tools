# Validation intermédiaire avant push — phases 00 à 05 TER

**Date** : 07/12/2026 · Aucun commit, push ou déploiement effectué. Inventaires en cours en production : respectés (aucune action prod, aucune lecture massive répétée sur les partages).

---

## 1. Verdict

| Composant | État | Recommandation |
|---|---|---|
| **Backend** | ✅ PRÊT (syntaxe, boot, 4 suites de non-régression rejouées au vert, build-compatible) | **GO commit + push** (le push est inerte, voir §6) |
| **Frontend** | ✅ PRÊT (build de production réussi, parse OK) | **GO commit + push** |
| **QcApp** | ⚠️ code prêt (bundle Hermes OK, protocole terrain §22 phase 04 à faire avant publication) — **mais le dépôt n'a AUCUN remote** et porte 16 fichiers d'un chantier antérieur non commité | **GO commit LOCAL en 2 commits** (voir §5) ; push impossible sans remote ; publication APK = après protocole terrain |
| **Déploiement VPS** | — | **NO GO tant que des inventaires tournent** — à programmer sur une fenêtre calme, avec votre feu vert explicite |

## 2. Dépôt principal (`supportQC-NC/QC_tools`, branche `main`)

- **13 fichiers modifiés**, tous identifiés phase par phase : `backend/server.js` (00+01), `backend/services/articleService.js` (00+02+03§0), `backend/services/commercialService.js`, `derniereFacturationService.js`, `proformaAnalyseService.js` (01), `backend/controllers/inventaireCollecteController.js` (03+05), `inventaireZoneController.js` (05), `factureCacheService.js` (05 TER), `frontend/src/screens/admin/AdminSuiviInventaireScreen.jsx`, `frontend/src/slices/inventaireCollecteApiSlice.js`, `inventaireZoneApiSlice.js` (05), `CLAUDE.md`, `docs/architecture/ARCHITECTURE_WEB.md` (docs).
- **Nouveaux fichiers à inclure** : `backend/services/instrumentationInventaireService.js` (00), `backend/scripts/auditPerfMongoInventaire.mjs` (audit, lecture seule), les 8 rapports (`AUDIT_…` + `PHASE_01…05_TER`).
- **Modification étrangère au chantier** : `procedure_inventaire_zones_QC_CAC.pdf` (652 Ko, votre document, présent avant le chantier) — **non inclus dans ma proposition de commit**, à votre décision.
- **Incident signalé** : les rapports `PHASE_01` → `PHASE_05_BIS` avaient **disparu de la racine** entre leur livraison et cette validation (ni déplacés dans le dépôt, ni sur le Bureau). **Recréés à l'identique** depuis la session (note de recréation en pied de chaque fichier). Si vous les aviez déplacés volontairement, dites-le : je les retire de la liste.
- Hygiène : `.env` bien ignoré ; **aucun secret dans les diffs** (scan effectué) ; aucun `.dbf`/`.dat`/fichier de test volumineux (copies figées et harnais vivent hors dépôt, dans le scratchpad de session) ; pas de worktree inclus ; dépendances **inchangées** (aucun `package.json` modifié) ; aucune migration ; aucune nouvelle variable d'environnement obligatoire (2 optionnelles : `FACTURE_CACHE_LOT_ENTETES/_DETAILS`).
- **Aucune optimisation écrasée** (chaque phase a vérifié les précédentes ; diff relu globalement ce jour), **aucune fonctionnalité supprimée** (toutes les phases sont à réponses/écrans identiques, prouvé par les suites du §4).

## 3. Rétrocompatibilité collecteurs (backend optimisé ↔ QcApp déployée)

| Parcours | Statut | Preuve |
|---|---|---|
| Scan article (`POST /:id/scan`) | **inchangé** (aucune phase n'a touché la route) | lecture de code |
| **Validation quantité (`POST /:id/lignes`)** | **DÉMONTRÉ identique** | référentiel 12 scénarios byte-comparés avant/après (phase 03), **rejoué ce jour : 0 divergence** — y compris app ancienne sans `bipId`, cumuls, erreurs 400/404, `__v` |
| Correction/suppression de ligne (`PUT`/`DELETE`) | **inchangé** (code non touché) | lecture de code |
| Zone : résolution, création, reprise, dépôt, hors ligne (`resoudre-zone`, `POST /`, `en-cours`, `export`, `depot-horsligne`, `catalogue-offline`) | **inchangé** | lecture de code (aucune phase n'a modifié ces fonctions) |
| Authentification / sélection société / erreurs | **inchangé** | lecture de code + boots de test (401 sans cookie vérifié sur chaque route sondée) |
| Routes web (suivi, agents, session active) | **DÉMONTRÉ identique** | référentiels byte-à-byte phase 05, **rejoués ce jour : « réponses strictement identiques »** |
| Cache articles (résolution scan, recherche, étiquettes…) | **DÉMONTRÉ identique** | suite phase 02 **rejouée ce jour : 0 divergence** (14 903 vérifications pendant reconstruction comprises) |
| FactureCache (écrans factures/CA/IA) | **DÉMONTRÉ identique** | SHA-256 exhaustif phase 05 TER, **re-vérifié ce jour** (`1025a7b5…` identique) |

**Aucune mise à jour QcApp requise par le déploiement backend.** Les seules évolutions mobiles (phases 00+04) sont optionnelles et compatibles avec le backend actuel ET optimisé.

## 4. Vérifications techniques finales (toutes ce jour)

`node --check` sur tous les fichiers backend modifiés ✅ · **démarrage dev réel** (Mongo connecté, GET / = 200, 0 stderr) ✅ · **build frontend de production réussi** ✅ · parse Babel des fichiers front et QcApp ✅ · dépendances inchangées ✅ · migrations : aucune ✅ · routes : aucune signature modifiée ✅ · **4 suites de non-régression rejouées : phase 02 (0 divergence), phase 03 (0 divergence), phase 05 (byte-identique), phase 05 TER (SHA identique)** ✅ · optimisations précédentes présentes (grep tombstones + diff global) ✅. Aucun code modifié pour « faire passer » un test.

## 5. Plan de commits proposé (à exécuter APRÈS votre validation)

**Dépôt principal** — 2 commits sur `main` :
```
git add backend/ frontend/src CLAUDE.md docs/architecture/ARCHITECTURE_WEB.md
git commit -m "PERF INVENTAIRE phases 00-05TER : instrumentation [InstrInv], suppression warmer commercial, cache articles par lots + revalidation sur échec, POST /lignes atomique, routes web projetées/parallélisées + tags RTK scopés, FactureCache en lecture par lots (pic 5,8->1,8 Go)"
git add AUDIT_PERFORMANCES_INVENTAIRES.md PHASE_0*.md VALIDATION_INTERMEDIAIRE_AVANT_PUSH.md
git commit -m "DOCS perf inventaire : audit + rapports de phases 00-05TER"
git push origin main
```
(Le PDF `procedure_…` reste volontairement hors commit.)

**QcApp** — 2 commits locaux sur `master` (pas de remote configuré) :
```
# 1) le chantier antérieur DÉJÀ DÉPLOYÉ (plancher de longueur scan 09/11 + v1.0.18)
git add App.js BipageScreen.js ControleScreen.js DemandeBipageScreen.js DemandeReapproScreen.js LoginScreen.js PreparationScreen.js RangementScreen.js ReapproRayonScreen.js ReapproScreen.js ReceptionScreen.js RechercheWebScreen.js ScanScreen.js app.json format.js ui.js
git commit -m "ETAT DEPLOYE 09/11 : plancher LONGUEUR_MINI_SCAN/DELAI_SCAN_MS sur les 13 ecrans de scan, v1.0.18"
# 2) notre chantier (non publié — protocole terrain requis avant APK)
git add InventaireScreen.js InventaireOfflineScreen.js api.js CLAUDE.md LocalisationInventaireScreen.js VerificationPointRougeScreen.js
git commit -m "PERF INVENTAIRE phases 00+04 : instrumentation [InstrInv], champ douchette isole, recaps virtualises"
```
⚠️ À confirmer par vous : (a) les 16 fichiers du commit 1 correspondent bien à l'état déployé (c'est ce que décrit le CLAUDE.md de l'app — chantier du 09/11 — mais je ne peux pas le prouver sans l'APK) ; (b) les 2 écrans non suivis (`LocalisationInventaireScreen`, `VerificationPointRougeScreen`) sont des modules livrés fin novembre, jamais commités — je propose de les inclure au commit 1 ou 2 selon votre préférence ; (c) souhaitez-vous créer un remote GitHub pour QcApp ?

## 6. Impact du push sur la production

**Vérifié : AUCUN mécanisme automatique.** Pas de répertoire `.github` au dépôt (aucun workflow), aucun hook git actif, aucun script `deploy` dans les `package.json`, aucun webhook trouvé dans le code ou la doc. **Un `git push origin main` est donc inerte pour la prod** : le VPS ne bouge que par une intervention manuelle (SSH → pull → build → pm2). Prod actuelle : `/opt/QC_tools`, pm2 `qc-tools`, à `dc4c80b` ou antérieur (le warmer y tourne encore).

## 7. Procédure de déploiement (plus tard, sur fenêtre calme + votre feu vert)

```
ssh root@<vps>                                   # 1. sauvegarde du point actuel
cd /opt/QC_tools && git rev-parse HEAD > /root/rollback_sha.txt
git pull origin main                             # 2. récupérer les phases
cd frontend && npm run build && cd ..            # 3. build front (serveur Express le sert)
pm2 reload qc-tools                              # 4. redémarrage contrôlé (PAS pendant un inventaire)
pm2 logs qc-tools --lines 100                    # 5. vérifications immédiates :
#   - boot sans erreur ; AUCUN "[Commercial] Préchauffage" ;
#   - "[InstrInv] event-loop 60s" présent ;
#   - "[ArticleCache] ... par lots de 500" et "[FactureCache] ... par lots de 10000/20000" aux premiers chargements ;
#   - un bip de test sur un collecteur (zone de test) ; écran mur + agents OK ;
#   - RSS pm2 stable, plus de pic >5 Go au premier écran Factures.
```
Aucune dépendance à installer (`npm ci` seulement si `package-lock` différait — il est inchangé). Aucune migration. **Retour arrière** : `git checkout $(cat /root/rollback_sha.txt) && cd frontend && npm run build && cd .. && pm2 reload qc-tools` — aucun état persistant introduit par les phases, les anciens collecteurs fonctionnent avec les deux versions.

## 8. Tests non réalisés / risques résiduels (inchangés, consolidés)

Non réalisés : protocole terrain mobile sur collecteur physique (phase 04 §22 — **préalable à toute publication APK**) ; percentiles prod ; parcours visuel écrans web/commerciaux au premier déploiement ; WEL/PB (entêtes DBF dupliqués) sur le nouveau FactureCache (readMode loose inchangé). Risques ouverts reconduits : même bipId simultané (non productible par l'app), double-appui Valider (1 frame), fraîcheur codes modifiés (~30-40 s), focus ligne éditée virtualisée, **réécritures concurrentes de `zones[]` (P1-7, chantier restant le plus sensible)**, OOM nocturne réduit mais pas éliminé (snapshot IA 03:15 ×15 sociétés — reco P0 de 05 BIS en attente), `max_memory_restart` pm2 non configuré.

## 9. Recommandation

**GO** pour : commits + push du dépôt principal (inerte pour la prod), commits locaux QcApp (sous réserve §5), selon le plan ci-dessus.
**NO GO maintenu** pour : déploiement VPS (inventaires en cours — attendre une fenêtre calme et votre feu vert), publication APK (protocole terrain d'abord), et les sujets 05 BIS P0 restants (snapshot IA, proformaCache) qui feront l'objet des phases suivantes.

J'attends votre validation explicite avant d'exécuter le moindre `git commit` / `git push`.
