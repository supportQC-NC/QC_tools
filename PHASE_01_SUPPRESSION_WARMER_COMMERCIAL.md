# Phase 01 — Suppression définitive du warmer commercial

**Date** : 07/12/2026 · **Référence** : `AUDIT_PERFORMANCES_INVENTAIRES.md` §2 P0-1
**Décision** : suppression définitive (pas de worker, pas de désactivation temporaire), validée par le responsable de l'application. Le mode commercial à la création d'utilisateur disparaîtra lors d'une intervention distincte.

---

## 1. Résumé de l'intervention

Le préchauffage périodique des index de l'espace commercial (`startCommercialIndexWarmer`) scannait `facture.dbf` + `detail.dbf` (~165 s + ~142 s **par société** à commercial actif, mesures du code lui-même) **toutes les 8 minutes, dans le process de l'API**. Node étant mono-thread, ce travail volait le CPU et l'I/O à tous les collecteurs d'inventaire, toutes sociétés confondues — cause P0-1 de l'audit, cohérente avec les incidents simultanés QC + DQ.

Le mécanisme a été **entièrement supprimé** (démarrage, timers, fonction de préchauffage, constante d'intervalle, import, entrée d'export, mentions dans la documentation). Les index eux-mêmes (`getIndexFactures`, `getIndexProformas`, etc.) sont **conservés** : ils sont partagés avec d'autres modules et se reconstruisent désormais **à la demande**, au premier appel après expiration de leur TTL de 10 min — exactement le comportement d'avant l'introduction du warmer.

Aucun code n'a été commenté « au cas où » : le bloc est supprimé, remplacé par un commentaire-tombstone expliquant pourquoi il ne faut pas le réintroduire.

## 2. Analyse des dépendances (réalisée avant suppression)

### Exclusif au warmer — supprimé
| Élément | Localisation (avant) |
|---|---|
| `startCommercialIndexWarmer()` (démarrage + garde anti-double) | `backend/services/commercialService.js:1610-1619` |
| `prechaufferUneFois()` (le traitement périodique) | `commercialService.js:1556-1604` |
| `PRECHAUFFE_MS` (8 min) et `prechauffeTimer` (`setTimeout` 15 s + `setInterval`) | `commercialService.js:1553-1554, 1616-1618` |
| Entrée `startCommercialIndexWarmer` de l'export par défaut | `commercialService.js:1622` |
| Import + appel + commentaire dans le serveur | `backend/server.js:90, 440-442` |
| Log de démarrage `[Commercial] Préchauffage des index toutes les 8 min` et logs d'échec associés | supprimés avec les fonctions |

- **Variables d'environnement / configuration** : aucune — l'intervalle était une constante de code. Rien à retirer de `.env` / `exemple.env`.
- **Autres points de démarrage** : aucun. `printAgent.js`, les scripts CLI et les autres services n'appelaient pas le warmer (vérifié par grep sur tout le dépôt). Aucun mécanisme ne le relance indirectement.

### Partagé — conservé intact
`getIndexFactures`, `getIndexProformas`, `getReservationsIndexes`, `getEntreesParArticle`, `fenetreEntrees`, `getIndexDetail` (commercialAnalyseService) : tous utilisés par les routes de l'espace commercial, et par deux modules **hors** espace commercial :
- **Dernière facturation** (`derniereFacturationService.js`) lit `getIndexFactures().dernieresFactures` ;
- **Analyse Proforma** (`proformaAnalyseService.js`) lit `getIndexProformas()`.

Ces caches n'étaient pas « exclusivement alimentés » par le warmer : chaque getter se reconstruit seul à l'appel. **Aucune dépendance fonctionnelle cassée** — seule la latence du premier appel change (voir §7).

### Continue de fonctionner après suppression (vérifié au démarrage)
Watcher fiches (dev), mailing, snapshots IA, météo, réappro-proforma, veille, snapshot réappro, Socket.IO, instrumentation `[InstrInv]`.

## 3. Fichiers modifiés

| Fichier | Nature |
|---|---|
| `backend/services/commercialService.js` | **−75 lignes** (bloc warmer complet + entrée d'export) +9 (tombstone + commentaire `getIndexProformas` actualisé) |
| `backend/server.js` | import supprimé, appel remplacé par un commentaire-garde « ne pas rebrancher » |
| `backend/services/derniereFacturationService.js` | commentaire d'en-tête actualisé (coût du premier appel désormais payé à la demande) |
| `backend/services/proformaAnalyseService.js` | idem |
| `backend/services/instrumentationInventaireService.js` | mention du warmer retirée d'un commentaire (instrumentation **inchangée** par ailleurs) |
| `CLAUDE.md` | tâche retirée du tableau « Tâches de fond », section Espace commercial mise à jour avec l'avertissement « ne pas réintroduire » |
| `docs/architecture/ARCHITECTURE_WEB.md` | nœud `CIW` retiré du diagramme des tâches de fond |

Fonctions supprimées : `startCommercialIndexWarmer`, `prechaufferUneFois`. Aucune fonction partagée supprimée. Bilan net sur le code serveur : **~79 lignes de code actif supprimées** (le reste des diffs = commentaires et documentation).

## 4. Vérifications réalisées

| Vérification | Résultat |
|---|---|
| Syntaxe (`node --check`) des 5 fichiers backend modifiés | ✅ OK |
| Démarrage réel du backend (port de test 5600, Mongo Atlas dev connecté) | ✅ démarre, aucune erreur stdout/stderr |
| Absence du log `[Commercial] Préchauffage…` au boot, et aucun scan `facture.dbf`/`detail.dbf` observé sur ~90 s (l'ancien premier passage partait à +15 s) | ✅ confirmé |
| Références résiduelles au warmer dans le code actif (grep `startCommercialIndexWarmer\|prechauffe`) | ✅ aucune — seules restent les mentions historiques du rapport d'audit, les tombstones, et le worktree `reappro-rayon-zone` (voir §7) |
| Timers orphelins | ✅ aucun (`prechauffeTimer` supprimé avec son module ; les autres timers du serveur sont ceux des planificateurs conservés) |
| Routes Inventaires montées et gardées | ✅ `GET /` → 200 ; `POST /api/inventaires-collecte/resoudre-zone` sans cookie → 401 (comportement attendu) |
| Instrumentation `[InstrInv]` intacte et vivante | ✅ chrono de route (`POST /resoudre-zone : 3 ms`) et résumé event-loop 60 s émis pendant le test |
| Application web / mobile | ✅ aucun des deux ne référence le warmer (mécanisme 100 % serveur, sans route API) — non-régression structurelle ; un passage fonctionnel sur les écrans commerciaux reste à faire à la prochaine session de test (voir §7) |

## 5. Mesures de performance

**Avant** (établi lors de l'audit du 07/12, code + mesures) : un cycle warmer = `getIndexFactures` + `getIndexProformas` + `getIndexDetail` (~165 s) + `getReservationsIndexes` (~142 s) + `getEntreesParArticle`, **par société à commercial actif, toutes les 8 min**, en séquence dans l'event loop de l'API. Au moins un commercial actif confirmé en base dev ; en prod les scans étaient mesurés à **188 s** (partage réseau 5× plus lent).

**Après** (observation locale de ~90 s, couvrant l'ancien premier passage à +15 s) :
- aucun scan DBF commercial déclenché ; plus aucune lecture périodique de `facture.dbf` / `detail.dbf` par ce mécanisme (les seules lectures restantes de ces fichiers sont à la demande, sur les écrans concernés) ;
- event loop au repos : `[InstrInv] event-loop 60s: p50=31ms p99=41ms max=68ms` (bruit de fond = watcher fiches en dev, normal).

**Non réalisable ici, à faire en prod après déploiement** (les logs `[InstrInv]` sont prévus pour) : comparaison CPU/RAM du process, nombre et durée des blocages sur plusieurs anciens cycles (≥ 30 min, soit ~4 cycles de 8 min), temps de réponse des API Inventaires en charge réelle, activité du partage réseau. Aucun chiffre n'est inventé : la base dev est vide de collectes et le poste de dev n'a ni la charge ni la latence du VPS.

## 6. Procédure de retour arrière

Les changements ne sont **pas commités ni déployés**. Retour arrière :
- avant commit : `git checkout -- backend/services/commercialService.js backend/server.js backend/services/derniereFacturationService.js backend/services/proformaAnalyseService.js CLAUDE.md docs/architecture/ARCHITECTURE_WEB.md` (⚠️ `server.js` et `instrumentationInventaireService.js` portent AUSSI l'instrumentation de l'audit — un revert sélectif doit la préserver) ;
- après commit : `git revert <sha du commit phase 01>` ;
- manuel : le bloc supprimé est intégralement lisible dans `git diff` / l'historique — recoller les lignes 1547-1619 de `commercialService.js` et l'import + appel dans `server.js` suffit, aucune donnée ni schéma n'a changé.

## 7. Risques résiduels et suites

1. **Latence à froid pour les écrans qui partageaient ces index** — assumé par la décision : le premier utilisateur après chaque expiration de TTL (10 min) paie le scan. Concerne l'**espace commercial** (dashboard ~35 s local / jusqu'à ~188 s prod à froid, écran Réservations ~142 s pour la colonne Stock), **Dernière facturation** et **Analyse Proforma** (~1,5 s, négligeable). Si Dernière facturation devient pénible au quotidien, la solution minimale sera un préchauffage *à la connexion de l'écran concerné* — pas un retour du timer global.
2. **Worktree `.claude/worktrees/reappro-rayon-zone`** : il contient encore l'ancien `server.js` avec l'appel au warmer. Une fusion de cette branche telle quelle **ressusciterait l'appel**. À purger/rebaser avant toute fusion (règle existante : les worktrees doivent être livrés dans `main`).
3. **Passage fonctionnel écrans commerciaux** non rejoué dans cette intervention (dashboard commercial, réservations, dernière facturation) : à vérifier à l'occasion — le comportement attendu est « plus lent à froid, identique ensuite ».
4. Le rapport d'audit mentionne toujours le warmer : conservé volontairement (document historique daté).

## 8. Éléments commerciaux restant à supprimer (future intervention, hors périmètre ici)

- Le **profil commercial** à la création/édition d'utilisateur (`Permission.commercial`, écrans `/admin/users/*`, `sanitizeCommercial`) ;
- les routes et écrans `/commercial/*` + `/api/commercial/*`, middlewares `requireCommercial` / `checkCommercialEntreprise` ;
- les index de `commercialService.js` / `commercialAnalyseService.js` **une fois** leurs deux consommateurs externes migrés ou arbitrés (`derniereFacturationService`, `proformaAnalyseService`) — à ne pas supprimer avant ;
- `SuiviCommercialModel` et ses données (décision de conservation/archivage à prendre) ;
- l'onglet Vendeurs (`entreprise.vendeurs[].type === "commercial"`) reste utilisé par d'autres modules (import réappro-proforma, préparation) : **ne pas y toucher**.

Conformément aux consignes : rien n'a été déployé, aucune autre optimisation de l'audit n'a été entamée, les caches articles / bipage / synchronisation / rendu mobile sont inchangés, et l'instrumentation `[InstrInv]` est intégralement conservée.

---
*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé à l'identique depuis la session de travail.*
