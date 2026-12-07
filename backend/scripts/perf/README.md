# Harnais de non-régression & benchmarks — API inventaire par zones

Scripts des phases 03 / 06 / 06 BIS du chantier `AUDIT_PERFORMANCES_INVENTAIRES.md`.
Ils appellent les **contrôleurs réels** (`inventaireCollecteController`) avec des
req/res factices, sur la base du `MONGO_URI` du `.env` racine. Données de test
préfixées `P03TEST` / `P06TEST` / `P06BTEST`, **auto-nettoyées** en fin de run
(`cleanup` pour forcer). ⚠️ À lancer sur la base de DÉVELOPPEMENT uniquement —
jamais sur la prod, jamais pendant un inventaire réel.

Sur le poste de dev : `$env:NODE_OPTIONS=''` d'abord (le dns-fix global est
absent) — les scripts posent leurs propres DNS pour les SRV Atlas.

| Script | Usage |
|---|---|
| `harnais_lignes.mjs` | `referentiel <tag>` capture les réponses du **mode complet** (12 scénarios, normalisées) ; `comparer <tagA> <tagB>` les diffe. Références : `p03_referentiel_valid.json` (comportement déployé 07/12/2026) et `p03_referentiel_p06bis.json` (phase 06 BIS — seul écart attendu : champ additif `revision`). Autres modes : `mesures`, `charge`, `concurrence`. |
| `harnais_p06.mjs` | Réponse compacte : `compact` (8 scénarios, état Mongo compact ≡ complet + merge mobile simulé), `concurrence` (idempotence bipId atomique, PUT/DELETE ∥ bip), `bench [ancien\|nouveau]` (latence/taille/CPU par taille de zone — `ancien` exige une copie `__p06_ancien_inventaireCollecteController.js` tirée de `git show`), `charge` (1/5/10/15 collecteurs). |
| `harnais_p06bis.mjs` | `coherence [totaux\|revision]` (8 scénarios adversariaux §1 — lignes comparées par empreinte complète, pas seulement les totaux), `compteurs` (compteurs hérités faux §2), `depot` (dépôt de bout en bout vers une **entreprise jetable → dossier local**, aucun partage réel ni FTP), `fenetre` (limite des 100 bipIds), `cumulrace`, `copies` (coût des copies de tableaux côté app). |
| `test_combo3_p06.mjs` | Compatibilité « ancien backend + nouvelle app » : exige la copie `__p06_ancien_…` (voir ci-dessus). |

La réplique `mergeMobile` de ces harnais doit rester **identique** à la logique
de `QcApp/InventaireScreen.js` (`validerQuantite`) — la mettre à jour en même
temps que l'app, sinon les suites ne testent plus ce qui tourne.
