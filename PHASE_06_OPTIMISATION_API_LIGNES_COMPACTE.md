# PHASE 06 — Réponse compacte de `POST /api/inventaires-collecte/:id/lignes`

Date : 07/12/2026 · Chantier : `AUDIT_PERFORMANCES_INVENTAIRES.md` · Précède
l'inventaire QC du 11/12/2026 (≥ 10 collecteurs).

> ⚠️ **Amendé par la phase 06 BIS**
> (`VALIDATION_INTERMEDIAIRE_PHASE_06_BIS_AVANT_PUSH.md`) : la détection de
> divergence par les seuls TOTAUX (§4, §8) laissait passer deux écritures qui
> se COMPENSENT — remplacée par le compteur serveur `revision` (le champ `rev`
> de la réponse compacte porte désormais `revision`, plus `__v`), totaux en
> second rideau. Le réalignement des totaux au DÉPÔT a aussi été ajouté. Les
> contrats, benchs et garanties à jour sont dans le rapport 06 BIS.

> Directive impérative respectée : optimisation **technique uniquement** —
> aucune règle métier, aucun calcul, aucun parcours, aucun format de fichier
> modifié ; rétrocompatibilité totale avec les applications mobiles déployées
> (preuves §11) ; non-régression vérifiée par rejeu du référentiel historique
> (§14). **Rien n'a été commité, poussé, déployé ni buildé.**

---

## 1. Objet et périmètre

Rendre le temps de validation d'un bip **indépendant de la taille de la zone**
(« le 2 000ᵉ bip doit être aussi rapide que le premier », phase 05 SEPTIES),
en ajoutant à `POST /lignes` une **réponse compacte opt-in** demandée par le
corps de requête (`reponse: "compacte"`).

Fichiers modifiés (3, aucun autre) :

| Fichier | Nature du changement |
|---|---|
| `backend/controllers/inventaireCollecteController.js` | `addLigneCollecte` : mode compact (projection réelle), idempotence bipId rendue atomique |
| `test-app-qc/QcApp/api.js` | le corps du bip porte `reponse: 'compacte'` |
| `test-app-qc/QcApp/InventaireScreen.js` | merge incrémental de la réponse compacte + détection de divergence + resync |

Aucune modification de modèle, **aucune migration**, aucun index ajouté
(phase index distincte, en attente), watcher et CRON intouchés.

## 2. Diagnostic de départ (rappel 05 SEPTIES)

Après la phase 03, `/scan` est O(1) démontré et l'écriture du bip est
atomique ; le **O(n) restant** du chemin chaud était triple :

1. `findOneAndUpdate({ new: true })` **renvoie le document complet** — Mongo
   retransfère toutes les lignes de la zone à chaque bip (31 → 195 ms de
   10 à 10 000 lignes, mesure 05 SEPTIES) ;
2. la **réponse HTTP** grossit avec la zone : 4 Ko → 2,66 Mo brut
   (185 Ko gzip) à 10 000 lignes ;
3. l'app **parse et re-rend** ce document entier à chaque bip (coût mobile,
   aggravé tant que la P04 n'est pas déployée).

La phase 06 supprime les trois d'un coup pour les apps à jour, sans rien
changer pour les autres.

## 3. Contrat d'API — mode complet : STRICTEMENT INCHANGÉ

Sans `reponse: "compacte"` dans le corps, la route renvoie **exactement** le
document complet comme depuis toujours (y compris le filet de réalignement
des totaux hérités, conservé sur ce chemin — §5). Preuve : rejeu du
référentiel historique P03, §14 (0 divergence).

## 4. Contrat d'API — réponse compacte (nouveau, opt-in)

Corps : les champs historiques + `reponse: "compacte"`. Réponse :

```json
{
  "_id": "…",             // id de la collecte
  "status": "en_cours",
  "totalArticles": 1234,   // totaux SERVEUR après l'écriture (source de vérité)
  "totalQuantite": 2456.5,
  "ligne": { …la seule ligne écrite (créée ou cumulée), avec son _id… },
  "cumulee": false,        // true = la dernière ligne a été cumulée
  "rejoue": false,         // true = bipId déjà traité, rien compté (pas de champ ligne)
  "rev": 42                // __v, informatif (voir §7 — PAS un détecteur)
}
```

Taille mesurée : **352–358 octets** bruts (~245 gzip), **constante quelle que
soit la taille de la zone** (§15). Un rejeu (`rejoue: true`) ne porte pas de
`ligne` : l'app n'ajoute rien et vérifie ses totaux.

## 5. Implémentation serveur : projection RÉELLE

Exigence du cahier des charges : ne **pas** récupérer le document complet
pour fabriquer la réponse compacte. C'est le cas — en mode compact,
`findOneAndUpdate` reçoit une projection :

```js
options.projection = {
  status: 1, entreprise: 1, totalArticles: 1, totalQuantite: 1, __v: 1,
  lignes: { $elemMatch: { _id: cibleLigneId } },
};
```

Seuls le statut, les totaux, `__v` et **la ligne écrite** remontent de Mongo :
le volume transféré Atlas → backend ne dépend plus de la zone. En mode
complet, aucune projection — document entier, comme toujours.

Le **filet de réalignement des totaux** (hérité du `calculerTotaux()` de
l'ancien `save()`) exige toutes les lignes : il est conservé **uniquement en
mode complet** (commentaire en place dans le code). Un document dont les
compteurs auraient divergé par héritage est réparé au premier bip en mode
complet ou à la première correction/suppression (qui passent par
`calculerTotaux`). Les `$inc` atomiques du chemin compact ne peuvent pas
créer de divergence par eux-mêmes (démontré en charge, §16 : intégrité
parfaite sur tous les paliers).

## 6. La ligne écrite : ciblée par `_id`, jamais « la dernière du tableau »

Exigence : ne jamais supposer que la dernière ligne du tableau est celle du
bip. Pour un **cumul**, la cible est le `_id` de la ligne existante (lu par la
pré-lecture `$slice: -1`, ciblé par `arrayFilters`). Pour une **création**, le
`_id` est **généré côté serveur avant l'écriture** et injecté dans le `$push` :

```js
cibleLigneId = new InventaireCollecte.base.Types.ObjectId();
maj.$push.lignes = { _id: cibleLigneId, … };
```

Le `$elemMatch` de la projection récupère donc **exactement** la ligne
écrite, même si un autre collecteur pousse une ligne entre l'écriture et la
projection (c'est la même commande atomique, mais la garantie tient aussi
face aux écritures concurrentes antérieures). Les tests fonctionnels
vérifient pour chaque bip que `ligne._id` correspond bien à une ligne du
document en base (§12).

## 7. Audit de `__v` : pourquoi `rev` n'est PAS le détecteur de divergence

Exigence : ne pas utiliser `__v` comme compteur monotone sans preuve.
Audit du comportement réel :

- `save()` de Mongoose ne bumpe `__v` **que** lorsqu'une opération modifie
  potentiellement les positions d'un tableau (`$push`, `$pull`…). Une
  **correction de quantité** (`PUT /lignes/:ligneId` → `ligne.quantite = …`
  + `save()`) ne touche pas aux positions : **`__v` ne bouge pas** ;
- le `findOneAndUpdate` du bip bumpe `__v` dans les mêmes conditions que
  `save()` (règle posée en phase 03, conservée).

Conclusion : `__v` n'est **pas** monotone sur toutes les écritures — un
détecteur de divergence bâti dessus raterait précisément la correction de
quantité concurrente. `rev` est donc exposé **à titre informatif seulement**
(diagnostic), et la détection repose sur les **totaux serveur** (§8). Cet
audit est consigné en commentaire dans le contrôleur.

## 8. Cohérence côté app : totaux serveur + resynchronisation

À la réception d'une réponse compacte, l'app applique la seule ligne écrite
(remplacement de la dernière ligne par son `_id` si `cumulee`, ajout sinon)
puis fait un contrôle **O(1), sans recalcul métier** :

```js
const totalAttendu = (collecte.totalQuantite || 0) + (c.rejoue ? 0 : q);
const coherent = lignes !== null
  && lignes.length === c.totalArticles
  && Math.abs(c.totalQuantite - totalAttendu) < 1e-6;
```

- `lignes.length === totalArticles` attrape l'ajout/suppression concurrente ;
- `totalQuantite === total local + quantité de CE bip` attrape la
  **correction de quantité** concurrente (qui ne change pas le nombre de
  lignes — c'est le cas que le premier critère seul laissait passer, trouvé
  et corrigé pendant les tests, §13) ; les quantités ayant ≤ 3 décimales par
  construction serveur (`round3`), l'égalité est exacte à l'epsilon près ;
- un rejeu (`rejoue: true`) n'attend **aucun** changement de total.

Toute divergence → `setCollecte(await getCollecteById(id))` : une
**resynchronisation complète** par `GET /:id` (la même source que la reprise
de zone), sous `try/catch` — un échec réseau garde l'état local et la resync
se retente au bip suivant. Log `[InstrInv] resync collecte (divergence
totaux)` pour le diagnostic terrain. L'affichage ne peut donc jamais rester
faux : soit l'état incrémental est prouvé cohérent avec les totaux serveur,
soit l'app rapatrie l'état exact.

## 9. Idempotence bipId rendue ATOMIQUE (défaut préexistant corrigé)

Exigence : « un même bipId ne doit JAMAIS compter deux fois », y compris deux
requêtes **simultanées**. Le contrôle historique (pré-lecture de
`derniersBipIds` puis écriture) laissait une fenêtre de quelques
millisecondes : deux requêtes jumelles pouvaient toutes deux passer la
pré-lecture et compter deux fois — défaut **préexistant** à la phase 06,
reproduit au banc (double comptage constaté avant correctif).

Correctif : le filtre du `findOneAndUpdate` porte désormais l'absence du
bipId —

```js
const filtre = { _id: req.params.id, status: "en_cours" };
if (idBip) filtre.derniersBipIds = { $ne: idBip };
```

Une seule écriture gagne ; l'autre ne matche pas, est départagée par
relecture (`status` + `derniersBipIds`) et répond **comme un rejeu**
(état courant, rien compté) — dans les deux modes. Aucune règle métier
changée : c'est la sémantique déjà promise par l'idempotence du 03/12/2026,
désormais tenue sous concurrence. Preuve : 20 paires simultanées × 2 modes,
**0 double comptage** (§13). Les apps sans bipId gardent le comportement
historique (aucun filtre ajouté).

## 10. Modifications côté app

- **`api.js`** — `addLigneCollecte` ajoute `reponse: 'compacte'` au corps
  (`const body = { …payload, bipId, reponse: 'compacte' }`). L'enveloppe
  existante (3 tentatives, 8 s, même bipId rejoué) est inchangée.
- **`InventaireScreen.js`** — `validerQuantite` détecte la forme de la
  réponse : un **tableau `lignes`** = réponse complète → `setCollecte(c)`
  (chemin historique, inchangé au caractère près) ; sinon merge incrémental
  + contrôle de cohérence + resync (§8). `q = parseQte(quantite)` — la
  quantité envoyée — est la valeur utilisée par le contrôle.

Le mode **hors ligne** n'est pas concerné : le dépôt hors ligne passe par
`/depot-horsligne`, pas par `/lignes`.

## 11. Rétrocompatibilité : les 4 combinaisons, toutes prouvées

| # | Backend | App | Comportement | Preuve |
|---|---|---|---|---|
| 1 | ancien | ancienne | Rien ne change (aucun des deux ne connaît le champ) | trivial |
| 2 | **nouveau** | ancienne | L'app n'envoie pas `reponse` → mode complet, réponse byte-identique | référentiel P03 rejoué : **0 divergence** (§14) |
| 3 | ancien | **nouvelle** | `reponse:"compacte"` **ignoré** par l'ancien backend (il ne destructure que ses champs) → réponse complète → l'app la détecte (`Array.isArray(c.lignes)`) et suit le chemin historique ; idempotence bipId conservée | test dédié sur la copie `git show HEAD:` : **4/4 OK** (document complet renvoyé, totaux justes, rejeu non compté) |
| 4 | **nouveau** | **nouvelle** | Réponse compacte | suites §12–§13 |

Un déploiement backend n'exige donc **aucune** mise à jour mobile, et une
app mise à jour fonctionne face à un backend non déployé. Le bénéfice
complet (réponse O(1)) n'arrive qu'avec les deux à jour — par construction.

## 12. Tests fonctionnels (suite « compact », harnais `harnais_p06.mjs`)

8 scénarios, chacun joué sur **des collectes jumelles** en compact et en
complet — l'état Mongo final doit être identique — plus une **simulation
pas-à-pas du merge mobile** (réplique exacte du code de l'app) dont l'état
local final est comparé au document Mongo :

nouvelle ligne · cumul consécutif · cumul UPC-A/EAN-13 (zéros de tête) ·
re-bip après article intercalé (nouvelle ligne, pas de fusion) · article
inconnu · rejeu même bipId · rejeu après plusieurs bips · zone déposée → 400.

Résultat : **44/44 OK** — état Mongo compact ≡ complet partout, chaque
`ligne._id` renvoyé existe en base, état mobile simulé ≡ Mongo, **0 resync
parasite** (les resyncs ne se déclenchent que quand il le faut).

## 13. Tests de concurrence (suite « concurrence »)

| Scénario | Résultat |
|---|---|
| Même bipId, 2 requêtes **simultanées**, ×20, mode complet | 0 double comptage |
| Même bipId, 2 requêtes **simultanées**, ×20, mode compact | 0 double comptage |
| 3 retries séquentiels même bipId (compact) | compté 1×, `rejoue:true`, merge mobile n'ajoute rien |
| 2 bipIds différents, même article | cumul légitime (4 = 2+2) |
| PUT (correction web) **en même temps** qu'un bip compact | aucune perte **silencieuse** : PUT appliqué, ou rejeté avec erreur visible (VersionError — le PUT est resté sur l'ancien motif `save()`, dette P03 §17.3 hors périmètre) ; le merge mobile finit sur l'état Mongo exact dans les deux issues |
| PUT appliqué **avant** le bip, non vu par l'app (déterministe) | divergence détectée par les totaux → resync → état juste. **C'est ce cas qui a fait échouer la première version du contrôle de cohérence** (le nombre de lignes ne change pas sur une correction) et a motivé le second critère sur `totalQuantite` (§8) |
| DELETE concurrent d'un bip compact | totaux = somme réelle des lignes |
| Bip sur zone passée `exporte` pendant la requête | 400 propre, rien écrit |

Résultat : **12/12 OK**.

## 14. Référentiel historique P03 rejoué : 0 divergence

Les 12 scénarios du référentiel de la phase 03 (`harnais_lignes.mjs`) —
réponses complètes normalisées et comparées champ à champ — ont été
recapturés sur le contrôleur phase 06 **en mode historique** (sans
`reponse`) et comparés à la capture de la validation intermédiaire
(comportement actuellement déployé) : **0 divergence**. Le mode complet est
inchangé, y compris 404/400, fenêtre bipIds à 100, app sans bipId,
`codeScanne` premier conservé, renvois.

## 15. Benchmarks : le bip devient O(1)

12 bips mesurés par taille de zone, dev local → Atlas (RTT ~27 ms ; le
plancher ~55–60 ms = 2 allers-retours réseau : pré-lecture projetée +
écriture). `ancien` = HEAD déployé.

| Lignes | ancien complet p50 | nouveau complet p50 | **nouveau compact p50** | réponse complet (brut/gzip) | **réponse compacte (brut/gzip)** | CPU complet | **CPU compact** |
|---|---|---|---|---|---|---|---|
| 10 | 59,1 ms | 59,3 ms | **57,7 ms** | 3,6 Ko / 730 o | **352 o / 241 o** | 7,9 ms | 9,1 ms |
| 100 | 61,6 | 62,7 | **60,7** | 25 Ko / 2,4 Ko | **354 / 240** | 7,8 | 6,6 |
| 300 | 66,4 | 62,9 | **60,5** | 74 Ko / 6,2 Ko | **354 / 243** | 7,8 | 5,2 |
| 500 | 65,6 | 62,8 | **59,8** | 123 Ko / 9,9 Ko | **355 / 242** | 6,5 | 3,9 |
| 1 000 | 69,4 | 68,1 | **59,7** | 244 Ko / 19 Ko | **356 / 245** | 10,3 | 3,9 |
| 2 000 | 78,8 | 78,2 | **64,6** | 488 Ko / 38 Ko | **356 / 244** | 10,4 | 3,9 |
| 5 000 | 114,8 | 115,4 | **74,0** | 1,22 Mo / 94 Ko | **357 / 245** | 41,7 | 3,9 |
| 10 000 | 203,2 | 198,8 | **90,9** | 2,44 Mo / 186 Ko | **358 / 246** | 75,5 | **2,6** |

```
p50 du bip (ms)                       taille de la réponse (brut)
250┤                                  2,5 Mo┤                        ● complet
   │                    ● complet           │                    ●
200┤                 ●                2,0 Mo┤
   │                                        │
150┤                                  1,5 Mo┤
   │              ●                         │              ●
100┤                      ○ compact   1,0 Mo┤
   │   ● ● ●  ●       ○                     │
 50┤   ○ ○ ○  ○  ○  ○                     0 ┤●--●--●--●--●
   └──┬──┬──┬──┬──┬──┬──┬──┬─               └○──○──○──○──○──○──○──○─ compact (≈355 o)
     10 100 300 1k 2k 5k 10k                 10    1k   2k   5k  10k   (constant)
```

Lectures :

- **complet, ancien ≡ nouveau** à l'écart de mesure près (59↔59, 203↔199 ms) :
  le chemin historique n'a pas bougé, chiffres compris ;
- **compact : latence quasi plate** (58 → 91 ms de 10 à 10 000 lignes).
  Le résiduel à très grande zone vient de Mongo lui-même (réécrire un gros
  document a un coût serveur), plus du tout du transfert ni de la
  sérialisation — qui étaient les postes dominants ;
- **réponse : ~355 octets constants contre 2,44 Mo** à 10 000 lignes
  (**÷ 6 900** brut, ÷ 760 gzip). Sur le wifi d'un entrepôt, c'est la
  différence entre un paquet et un téléchargement ;
- **CPU serveur par bip : ~4 ms constants contre 75–85 ms** à 10 000 lignes
  (**÷ 20–30**) — c'est du temps d'event loop rendu à TOUS les collecteurs ;
- côté app, le gain s'ajoute : plus de parse JSON de 2,4 Mo ni de
  reconstruction d'un tableau de 10 000 objets à chaque bip — le merge est
  O(1) (une ligne + deux totaux).

## 16. Charge multi-collecteurs, boot, et limites de mesure

Charge en mode compact, zones de 2 000 lignes, 15 bips par collecteur :

| Collecteurs | p50 | p95 | p99 | max | erreurs | intégrité (totaux = somme des lignes) |
|---|---|---|---|---|---|---|
| 1 | 67 ms | 78 | 78 | 78 | 0 | parfaite |
| 5 | 63 | 74 | 99 | 99 | 0 | parfaite |
| 10 | 63 | 736 | 753 | 912 | 0 | parfaite |
| 15 | 73 | 840 | 920 | 1 040 | 0 | parfaite |

Les p95 élevés à 10–15 collecteurs sont le **throttling de l'Atlas dev**
depuis le poste local (pool de connexions partagé, limite déjà constatée aux
phases 03/05 SEPTIES sur les mêmes paliers — les p50 restent à ~65–73 ms) ;
la prod a son Mongo local au VPS. L'essentiel : **0 erreur, intégrité
parfaite** sous 15 écrivains.

Boot smoke test : `node backend/server.js` démarre, écoute sur 5000, tous
les planificateurs se lancent, l'API répond (401 attendu sans cookie),
stderr vide après 30 s. Parse Babel de `InventaireScreen.js` et `api.js` :
OK. (Aucun build EAS — interdit par le cahier des charges.)

Limites : mesures dev (Atlas distant, RTT 27 ms, fixtures P06TEST) ; aucune
mesure sur collecteur physique (pas d'adb) — protocole §17 ; le bench
« parse/rendu mobile » n'est pas mesurable sur poste, mais le volume parsé
passe de O(n) à ~355 octets par construction.

## 17. Risques, retour arrière, protocole terrain, GO/NO GO

**Risques résiduels et parades :**

- *L'app affiche un état faux après une écriture concurrente* → impossible
  par construction : cohérence prouvée par les totaux serveur sinon resync
  complète (§8, testé §13) ;
- *Un rejeu compte deux fois* → idempotence désormais atomique, 0 double
  sur 40 paires simultanées (§9, §13) ;
- *Un backend déployé casse les collecteurs non mis à jour* → combinaison 2
  prouvée byte-identique (§11, §14) ;
- *Une app mise à jour casse face au backend actuel* → combinaison 3 prouvée
  (§11) ;
- *Divergence silencieuse des compteurs en compact* → les `$inc` sont
  atomiques et l'intégrité est vérifiée sous charge ; le filet du mode
  complet et `calculerTotaux` des PUT/DELETE réparent tout document hérité.

**Retour arrière :** les trois fichiers sont les seuls touchés et ne sont
**pas commités** — `git checkout` les restaure. Côté backend seul : retirer
le champ `reponse` du corps (app) ou redéployer HEAD suffit, chaque côté
étant autonome (§11). Aucune donnée à migrer dans un sens ni dans l'autre.

**Protocole collecteurs physiques (avant toute publication d'APK,
complète le §22 de la phase 04) :** sur un collecteur réel, zone de test
≥ 500 lignes : (1) chronométrer bip → « Ajouté » sur 20 bips (attendu :
stable, plus de dégradation avec la taille) ; (2) couper le wifi après
validation, vérifier le rejeu (une seule ligne, `[InstrInv]` sans resync
parasite) ; (3) faire corriger une quantité depuis le web pendant le bipage,
vérifier le log `resync collecte (divergence totaux)` et l'affichage juste ;
(4) déposer la zone et comparer le `.dat` / la fiche à l'identique d'une
zone bipée en mode complet.

**GO / NO GO :**

- **GO** pour commit du backend (repo principal) — mode complet prouvé
  inchangé, bénéfice immédiat nul mais risque nul tant que les apps
  n'envoient pas le champ ;
- **GO** pour le commit local QcApp (le dépôt n'a pas de remote) — mais
  **NO GO pour tout build/publication d'APK** avant le protocole terrain
  ci-dessus et la validation explicite du client (inclut la P04 déjà en
  attente) ;
- **NO GO déploiement VPS** tant que des inventaires sont en cours en
  production (règle du chantier) — à planifier sur une fenêtre calme avec
  les phases 05 QUATER → 06.

---

*Harnais reproductibles (scratchpad de session) : `harnais_p06.mjs`
(modes `compact` / `concurrence` / `bench [ancien|nouveau]` / `charge` /
`cleanup`, données `P06TEST` auto-nettoyées), `test_combo3_p06.mjs`
(compat ancien backend + nouvelle app), `harnais_lignes.mjs`
(`referentiel` / `comparer`, captures `p03_referentiel_*.json`).*
