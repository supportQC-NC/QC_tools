# Phase 05 SEPTIES — Audit exhaustif des performances API du module Inventaire par zones

**Date** : 07/12/2026 · **Phase d'audit et de benchmark UNIQUEMENT** : aucun code applicatif modifié, aucune action en production. Bancs sur Atlas dev (données `P07TEST` créées puis supprimées) avec le code ACTUEL (phases 00-05 TER déployées + 05 QUATER/QUINQUIES/SEXIES locales). Conventions : **[M]** mesuré · **[H]** hypothèse · **[E]** estimation.

---

## 1-2. Cartographie exhaustive des API du module (consommateurs réels vérifiés)

### Routes MOBILES (QcApp — `protect` seul, préfixe `/api/inventaires-collecte`)
| Route | Écran / déclencheur | Fréquence | Dépend de la taille de zone ? |
|---|---|---|---|
| GET `/session-active/:entrepriseId` | InventaireScreen — entrée + revalidation au focus | par navigation | non |
| POST `/resoudre-zone` | scan du QR rayon | 1×/zone | non (2-5 requêtes Zone+cumul) |
| POST `/` (createCollecte) | confirmation de zone | 1×/zone | non (5 RTT série — connu P1) |
| GET `/en-cours/:entrepriseId` | liste de reprise | par navigation | non (index couvrant, [M] 40 clés/14 docs mais **SORT mémoire**) |
| GET `/:id` (getCollecteById) | reprise d'une zone | 1×/reprise | **OUI — doc complet O(n)** |
| **POST `/:id/scan`** | **chaque article bipé** | **~1×/4 s/collecteur** | **NON — [M] O(1), p50 26-28 ms de 10 à 10 000 lignes** |
| **POST `/:id/lignes`** | **chaque quantité validée** | **~1×/4 s/collecteur** | **OUI — réponse = doc complet (contrat) : [M] p50 62→258 ms, 4 Ko→2,66 Mo de 10→10 000 lignes** |
| PUT `/:id/lignes/:ligneId` | correction au récap | occasionnel | **OUI — [M] p50 245 ms à 2 000 lignes (ancien motif findById complet + save)** |
| DELETE `/:id/lignes/:ligneId` | suppression au récap | occasionnel | **OUI — [M] 174 ms (même motif)** |
| POST `/:id/export` | dépôt de zone | 1×/zone | oui (cumul + .dat + session.save zones[] — P1-7) |
| DELETE `/:id` | annuler la zone | rare | non |
| GET `/catalogue-offline/:entrepriseId` | préparation hors ligne | rare | non (90 k articles, ~6 Mo — P2-12 connu) |
| POST `/depot-horsligne` | retour réseau | par zone hors ligne | oui (lignes[] du body) |

Retries mobiles : `/lignes` 3× à 8 s + `bipId` ; `/scan` 20 s sans retry. Socket : l'app reçoit (sans l'écouter) le broadcast `inventaire:maj`.

### Routes WEB (admin — gardées module `inventaire`)
| Route | Écran / fréquence | Coût (après phases 03/05) |
|---|---|---|
| GET `/api/inventaires-zones/:id/active` | mur 10 s, Récap 10 s, Progression 15 s + socket non-scan | session complète ~286 Ko ; populate groupé (P05) |
| GET `…/suivi-bipage/:entrepriseId` | mur 15 s + débounce scan 2 s ; Suivi 30 s ; Dashboard 60 s | projeté `lignes.scannedAt` ; **[M] SORT en mémoire (pas d'index {ent,session,createdAt})** |
| GET `…/agents-inventaire/:entrepriseId` | mur 15 s (coalescé P05), Agents 30 s | projeté + parallèle (P05) |
| GET `…/recap-zones/:entrepriseId?resume=1` | Écarts/Dashboard, bouton | lean+projection ; **[M] SORT mémoire (tri zoneCode+updatedAt)** |
| GET `/api/fiches-controle/:entrepriseId` | écran Fiches 15 s | session + agrégat LigneBipage |
| GET `/api/bipages/:entrepriseId` | Détail des bipages, à la demande | plafond 5000 + tronque |
| POST `/api/inventaires-zones/:id/bip` + phases/neutralisation/init/annuler/bilans/zip | actions ponctuelles | tags RTK scopés société (P05) |
| `/api/localisation-inventaire`, `/api/verification-inventaire` | écrans dédiés | bornés session (sain, audit P0) |

Routes « inventaire » SANS consommateur du module (exclues, vérifié) : `/api/inventaires` (clone hérité, écrans hors menu), `/api/inventaire-proforma` (module distinct Inventaire Proforma), `/api/bipage-collecte` (module bipage).

## 3. Cycle de bipage (diagramme) et §4-5 : étapes, variantes, complexités

```
Douchette ──12 car.──▶ App [prod actuelle : 12 rendus O(n) — P04 NON déployée]
  ──POST /scan──▶ protect [User.findById ~30 ms NON caché] ─▶ findById projeté O(1)
     ─▶ cache articles RAM O(1) ─▶ réponse légère  [M] p50 26-28 ms CONSTANT (10→10 000 l.)
App (carte article, quantité) ──POST /lignes──▶ protect ─▶ find projeté $slice:-1 O(1) [M] ~26 ms
  ─▶ findOneAndUpdate atomique {new:true} : écrit O(1) MAIS RENVOIE LE DOC COMPLET
       [M] 31→195 ms de 10→10 000 lignes  ◀── LE O(n) SERVEUR RESTANT
  ─▶ res.json(doc complet) [M] sérialisation 1,4→34 ms ; 4 Ko→2,66 Mo (gzip 1→185 Ko)
App : JSON.parse O(n) ─▶ setCollecte(doc) ─▶ rendus [prod : O(n) par rendu ; P04 : O(1)]
  ─▶ focus ─▶ prêt
```

**Variantes [M] (zone 2 000 lignes, p50)** : nouvel article 89,5 ms · cumul consécutif 88 · article déjà présent plus haut (nouvelle ligne, règle 18/11) 90,7 · inconnu 91,5 · rejeu bipId 96,8 (lecture seule + relecture complète — même O(n) de réponse) — **homogènes** ✓ ; **PUT quantité 245 ms et DELETE 174 ms** : restés sur l'ancien motif `findById` complet + hydratation Mongoose de n sous-docs + `save()` (dette notée en P03 §17.3, désormais chiffrée).

**Complexités** : scan O(1) ; ajout : lecture O(1), écriture O(1), **retour+sérialisation+réseau+parse O(n)** ; PUT/DELETE O(n) (hydratation + save) ; `calculerTotaux` O(n) sur PUT/DELETE seulement ; reprise `getCollecteById` O(n) ; dépôt O(n) (légitime) ; côté mobile prod : rendus O(n) (corrigé en P04, non déployé) ; SQLite hors ligne O(log n) (sain). **BSON [M]** : 452 Ko à 2 000 lignes, 2,26 Mo à 10 000 — la limite 16 Mio serait approchée vers **~70 000 lignes/zone [E]** : non réaliste, risque écarté.

## 6-7. Benchmarks par taille et par collecteurs [M]

**Par taille** (15 rép./taille, cache chaud ; à froid : premier /scan = **10 059 ms** — chargement du cache articles QC, reproduisant EXACTEMENT le « max 10 007 ms » du relevé prod → cause du pic identifiée) :

| Lignes | BSON | /scan p50 | /lignes p50 / p95 | findAndModify | Réponse brute / gzip | CPU/bip |
|---|---|---|---|---|---|---|
| 10 | 3 Ko | 27,1 | 62 / 74 | 31 ms | 4 / 1 Ko | — |
| 300 | 68 Ko | 26,2 | 65 / 74 | 35 ms | 80 / 6 Ko | 16 ms |
| 1 000 | 225 Ko | 26,0 | 76 / 101 | 46 ms | 266 / 19 Ko | 29 ms |
| 2 000 | 452 Ko | 26,4 | 89 / 145 | 58 ms | 531 / 38 Ko | 31 ms |
| 5 000 | 1,13 Mo | 27,9 | 188 / 277 | 146 ms | 1,33 Mo / 93 Ko | 98 ms |
| 10 000 | 2,26 Mo | 27,9 | **258 / 284** | 195 ms | **2,66 Mo / 185 Ko** | 177 ms |

**Par collecteurs** (zones distinctes, 15 bips/collecteur, intégrité vérifiée, 0 erreur partout) :

| | 1 | 5 | 10 | 15 |
|---|---|---|---|---|
| 300 l. : p50 / p95 / débit | 66 / 148 / 13 | 67 / 123 / 58 | 72 / 720 / 50 | 85 / 840 / 51 bips/s |
| 2 000 l. : p50 / p95 / débit | 92 / 160 / 10 | 113 / 220 / 28 | 183 / 327 / 26 | 255 / 477 / **33 bips/s** |

→ **le débit de flotte est ÷2 quand les zones passent de 300 à 2 000 lignes** : le O(n) de la réponse pèse collectivement, pas seulement par bip. (p95 à 300 l./10+ coll. bornés par le palier Atlas dev, constante des bancs précédents.)

**Écritures concurrentes sur UNE collecte** [M] : 2/5/10 écrivains simultanés → lignes et totaux EXACTS (524/560/620 attendus = obtenus), p95 178→687 ms (sérialisation des findAndModify sur le même document — Mongo verrouille par doc). Intégrité démontrée, latence dégradée au-delà de 5 écrivains — scénario réel rare (une collecte = un agent).

## 8. Causes DÉMONTRÉES du ralentissement progressif (le « 2 000ᵉ bip »)

1. **[M] Réponse complète de `/lignes`** (contrat préservé en P03) : réseau + `findAndModify({new:true})` qui rapatrie le doc + sérialisation + **parse mobile O(n)**. En local : 62→258 ms de p50 ; **sur le wifi réel des collecteurs [E] : + téléchargement de 531 Ko (2 000 l.) à 2,66 Mo (10 000 l.) par bip** — c'est la composante dominante du ressenti terrain (le gzip la réduit à 38-185 Ko si l'app l'accepte — à vérifier côté RN, [H] fetch RN accepte gzip par défaut).
2. **[M prod] Rendus mobiles O(n)** : la P04 (récap virtualisé, champ isolé) n'est PAS déployée sur les collecteurs — chaque bip re-rend aujourd'hui ~15-20 fois un écran au coût O(n). Les deux causes se multiplient.
3. **[M] PUT/DELETE O(n)** (hydratation+save) : les corrections au récap ralentissent avec la zone (245 ms à 2 000 l. en local, davantage sur wifi faible).
4. Écarté par mesure : `/scan` (O(1) constant), l'écriture Mongo elle-même (O(1)), l'idempotence, la variante d'article.

## 9. Analyse MongoDB [M] (explain sur 40 collectes × 1 000 lignes rattachées à la session active dev)

| Requête | Plan | Verdict |
|---|---|---|
| addLigne findById (chemin chaud) | `EXPRESS_IXSCAN _id_` 1 clé/1 doc | parfait |
| cumul de zone {session,zoneCode,zoneType,status} | `IXSCAN` index dédié, 1/1 | parfait |
| en-cours {ent,user,status,session} tri updatedAt | IXSCAN (préfixe) + **SORT mémoire** | mineur (volume par agent) |
| suivi-bipage {ent,session} tri createdAt | IXSCAN entreprise + **SORT mémoire**, 26 ms à 40 docs | **l'index {ent,session,createdAt} de la phase index le supprimera** |
| écarts {ent,session,annulee} tri zoneCode+updatedAt | **SORT mémoire** | idem phase index |

Atomicité/intégrité : `$inc`/`$push`/`arrayFilters` conditionnés `status:"en_cours"` (P03) — re-démontré sous 10 écrivains concurrents : **zéro perte, zéro double, totaux exacts**. Risques résiduels inchangés : PUT/DELETE en `save()` (course possible avec un bip simultané — fenêtre faible, corrections rares), `zones[]` au dépôt (P1-7, hors bip).

## 10-11. Réponses API et étude de la réponse compacte (NON implémentée)

Proposition consolidée (faisabilité vérifiée contre le code actuel) :
- **Opt-in client** : champ body `reponse: "compacte"` (ignoré par le backend actuel → déploiement backend-d'abord possible ; anciens collecteurs : réponse complète À VIE par défaut).
- **Contenu** : `{ _id, status, totalArticles, totalQuantite, ligne (créée ou cumulée, avec son _id), cumulee: bool, rev }` où `rev = __v` renvoyé pour détection de divergence.
- **Mise à jour locale mobile** : `setCollecte` devient une mise à jour incrémentale (push ou remplacement de la dernière ligne par `_id`) — le récap FlatList (P04) n'a besoin que du tableau local ; totaux pris de la réponse (source serveur, pas de recalcul local).
- **Divergence/resync** : si `rev` reçu ≠ `rev` local + 1 attendu (correction web concurrente, retry perdu), l'app refait UN `GET /:id` complet (resynchronisation totale) — même garantie qu'aujourd'hui où chaque réponse EST la resync.
- **Retries/bipId** : inchangés — le rejeu d'un bipId connu renverrait la forme compacte avec `rejoue: true` et les totaux courants ; hors ligne : non concerné (SQLite local, dépôt en bloc).
- **Corrections/suppressions** : PUT/DELETE garderaient la réponse complète (occasionnels) dans un premier temps.
- **Gain [E]** : réponse ~0,6 Ko au lieu de 531 Ko à 2 000 lignes → le dernier O(n) du bip disparaît côté réseau ET parse mobile ; combiné à P04 déployée, **le 2 000ᵉ bip ≈ le 1ᵉʳ** (objectif §2 atteignable).
- **Pré-requis** : mise à jour mobile (build EAS + protocole terrain P04 §22) ; tests de non-régression : référentiel P03 rejoué en mode complet (inchangé) + nouveau référentiel compact (ligne/totaux/rev) + scénarios de divergence.

## 12. Concurrence et intégrité — synthèse

[M] 10 écrivains même collecte : intégrité parfaite. [M] 15 collecteurs multi-zones : 0 erreur, totaux exacts. Résiduels connus (inchangés, hors bip) : PUT/DELETE `save()`, `zones[]` au dépôt (P1-7), double-tap Valider (2 bipIds, préexistant), deux scans manuels watcher (05 QUATER §9-C).

## 13. Classement des optimisations

| API / zone | Problème [source] | Optimisation | Gain | Compat. anciens collecteurs | MAJ mobile ? | Difficulté | Priorité |
|---|---|---|---|---|---|---|---|
| POST /lignes | réponse O(n) [M] | **réponse compacte opt-in (§11)** | bip O(1) de bout en bout | OUI (défaut complet) | OUI (pour en profiter) | moyenne | **P0** |
| App mobile (prod) | rendus O(n) [M prod] | **déployer la P04** (déjà codée+testée) | ÷N rendus, ANR éliminé | n/a | OUI (build) | faible (protocole terrain) | **P0** |
| Cache articles à froid | 1ᵉʳ scan 10 s [M] | préchauffage au boot/à l'init d'inventaire des sociétés à session active (1 appel `preload` — aucun contrat changé) | supprime le pic de 10 s | OUI | non | faible | **P0** |
| PUT/DELETE lignes | O(n) hydratation+save [M] | même motif atomique que P03 (arrayFilters/$pull + réponse inchangée) | 245→~70 ms + supprime la course résiduelle | OUI (réponse identique) | non | faible | **P1** |
| suivi-bipage / écarts / en-cours | SORT mémoire [M] | index {ent,session,createdAt} + {ent,session,zoneCode} (phase index déjà promise) | tris gratuits | OUI | non | faible | **P1** |
| getCollecteById (reprise) | doc complet O(n) | acceptable (1×/reprise, l'app a besoin des lignes) — à revoir seulement avec la réponse compacte (resync) | — | — | — | — | P2 |
| createCollecte / resoudre-zone | 5 RTT série [audit] | Promise.all + `getEntrepriseCachee` | −100 ms/zone | OUI | non | faible | P2 |
| catalogue-offline | 6 Mo monolithique [audit] | streaming | début d'inventaire plus doux | OUI | non | moyenne | P2 |

## 14. Feuille de route recommandée

1. **Prochaine phase (implémentation)** : réponse compacte opt-in de `/lignes` + mise à jour mobile associée (sur la base P04) + préchauffage du cache articles des sociétés à inventaire actif + PUT/DELETE atomiques. Tests : référentiels P03 (mode complet inchangé) + nouveau référentiel compact + protocole terrain P04 §22.
2. Phase index Mongo (déjà promise — lève les 3 SORT).
3. Déploiements : backend d'abord (totalement rétrocompatible), puis APK après validation terrain.

## 15. Limites des mesures

Atlas dev throttlé (p95 multi-collecteurs plafonnés — ratios fiables, valeurs de prod à confirmer via `[InstrInv]`) ; pas de wifi réel ni de collecteur physique (**temps de décodage/rendu mobile réels non mesurables ici** — le coût réseau de la réponse est calculé, pas vécu) ; harnais appelant les contrôleurs en direct (sans Express/`protect` : +~30 ms/requête en prod, constant) ; cache chaud sauf mention.

## 16. Recommandation

Le ralentissement progressif est **démontré, chiffré et localisé** : réponse complète de `/lignes` (serveur+réseau+parse) × rendus mobiles O(n) de la version déployée. Les deux correctifs sont prêts à être engagés (l'un étudié §11, l'autre déjà codé en P04). **GO pour une phase d'implémentation « bip O(1) »** sur le périmètre du §14.1 — en attente de votre validation.

---
Fin de phase : audit/benchmark uniquement, aucun code modifié, données de test supprimées, aucune action prod. En attente de votre validation.
