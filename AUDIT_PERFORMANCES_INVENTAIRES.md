# Audit de performance — Module Inventaires

**Date** : 07/12/2026 · **Échéance** : inventaire QC du vendredi 11/12/2026, ≥ 10 collecteurs simultanés
**Contexte** : inventaire DQ — dégradation forte avec plusieurs collecteurs, ANR Android (« L'application ne répond plus »), incidents quasi simultanés chez QC et DQ, zone FACOM bipée en 4 h, ajouts manuels très lents.

**Méthode** : lecture exhaustive du code (backend, app collecteur QcApp, front web, modèles Mongo), mesures réelles sur le poste de dev (cache articles, RTT Atlas, index de la base), **aucune modification de comportement** — seule une instrumentation passive a été posée (voir §8). Aucune donnée de production touchée.

---

## 1. Architecture actuelle : le parcours d'un bipage

### 1.1 Chaîne complète (mode en ligne)

```mermaid
sequenceDiagram
    participant D as Douchette (HID clavier)
    participant A as App collecteur (RN/Expo)
    participant S as Backend (VPS, Node mono-thread)
    participant M as Mongo Atlas (~30 ms RTT)
    participant F as Partage SMB / DBF

    D->>A: 13 caractères, 1 toutes les 5-20 ms
    Note over A: TextInput caché CONTRÔLÉ →<br/>12 re-rendus complets de l'écran
    A->>S: POST /inventaires-collecte/:id/scan (timeout 20 s)
    S->>M: User.findById (protect, NON caché)
    S->>M: Collecte.findById .select(status) .lean()
    Note over S: article résolu dans le cache RAM<br/>(SWR, O(1), <1 ms) + chaîne GENDOUBL
    S-->>A: articleInfo (léger)
    Note over A: agent saisit la quantité<br/>(1 re-rendu complet PAR CHIFFRE)
    A->>S: POST /:id/lignes (timeout 8 s × 3 tentatives)
    S->>M: User.findById (protect, encore)
    S->>M: Collecte.findById — document COMPLET (toutes les lignes)
    S->>M: collecte.save()
    S--)A: Socket broadcast "inventaire:maj" à TOUS les sockets
    S-->>A: réponse = la collecte COMPLÈTE (toutes les lignes + 100 bipIds)
    Note over A: JSON.parse de ~100 Ko en fin de zone,<br/>setCollecte(complet) → ~15-20 rendus/article
```

**Par article bipé** : 2 appels API bloquants (l'agent attend chacun), ~5 allers-retours Atlas, une réponse qui **grossit linéairement avec la zone**, ~15-20 re-rendus React Native complets.

Au **dépôt de zone** (`POST /:id/export`) s'ajoutent : lecture du cumul de la zone, `fs.existsSync`/`mkdirSync`/`writeFileSync` **synchrones sur le partage réseau**, `session.save()` du tableau `zones[]` **entier** (~600 zones), miroir FTP (lui, correctement non-attendu), broadcast socket.

### 1.2 Mode hors ligne
Catalogue compact (`GET /catalogue-offline`, ~6 Mo texte) → SQLite locale (`offlineInventaire.js`, import par lots, index, WAL : **bien construit**) → bipage 100 % local → dépôt différé idempotent par `offlineId` (`POST /depot-horsligne`). Points faibles : la chaîne de 6 Mo traverse le thread JS en entier (deux copies, pic ~25-30 Mo, candidat ANR), et la génération serveur est une boucle synchrone de 90 000 itérations sans protection contre les appels concurrents.

### 1.3 Synchronisation et rafraîchissement des écrans web
Un seul événement socket `inventaire:maj`, **broadcast à tous les sockets connectés** (toutes sociétés, collecteurs compris — qui ne l'écoutent pas mais le décodent). Côté web, le hook `useInventaireMaj` **ignore le type `scan`** et throttle le reste à 2 s — c'est bien fait. Le polling de filet : `/active` toutes les 10-15 s (session complète + 6 `populate`), `/suivi-bipage` 15-30 s, `/agents-inventaire` 15-30 s (**sans projection : ~20-25 Mo par appel**). Le mur relance `/suivi-bipage` toutes les 2 s tant que ça bipe, et `/agents-inventaire` **deux fois** par dépôt.

### 1.4 Traitements déclenchés inutilement après chaque bipage
- Réponse `/lignes` = document complet + `derniersBipIds` (100 ids inutiles à l'app) ;
- broadcast socket vers des clients qui n'en font rien (collecteurs, autres sociétés) ;
- côté app : reconstruction de la liste du récap (`lignes.map`) à chaque rendu **même récap fermé**, `reportSession` démonté/remonté à chaque bip (re-rendu de la racine et de tous les onglets montés).

---

## 2. Goulots d'étranglement, classés par impact × urgence

| # | Goulot | Où | Impact | Statut |
|---|---|---|---|---|
| **P0-1** | **Warmer commercial dans le process API** : scan de `facture.dbf` + `detail.dbf` (6,2 M lignes, ~165 s + ~142 s PAR société) **toutes les 8 min**, séquentiellement pour chaque société à commercial actif | `server.js` (`startCommercialIndexWarmer`) · `commercialService.js:1553-1593` | Pendant ces minutes, le CPU et l'I/O sont volés au bipage de **tous** les collecteurs, **toutes sociétés confondues** → explique les incidents **simultanés QC + DQ** | CONFIRMÉ (code + ≥1 commercial actif en base) |
| **P0-2** | **Réindexation synchrone du cache articles** rejouée en boucle : `article.dbf` bouge à chaque vente, le mtime est re-contrôlé toutes les 30 s, et le rechargement n'est **pas throttlé sur succès** → relecture DBF + `createCacheEntry`/`buildSearchIndex` (~450 000 `tokenize` avec `normalize("NFD")`) en **bloc synchrone non interruptible** | `articleService.js:46-142, 271-302, 340-401` | Gels périodiques du serveur pour tous les collecteurs. **Mesuré** (§4) : 7,7 s par cycle en local dont pics de ~750 ms + rafale continue de blocages 50-100 ms ; en prod (partage 5× plus lent, VPS) : bien pire, quasi en continu en journée | CONFIRMÉ + MESURÉ |
| **P0-3** | **`POST /lignes` lit ET renvoie la collecte complète** → coût **O(n²)** sur une zone : au 300ᵉ bip, ~60-100 Ko lus d'Atlas, ré-sérialisés, renvoyés sur wifi faible, re-parsés par l'app | `inventaireCollecteController.js:1565, 1647` · app `InventaireScreen.js:349` | **Cause principale des « 4 h FACOM »** avec P0-4 : la latence par bip croît avec l'avancement de la zone ; cumul ~20-25 Mo transférés pour une zone de 450 lignes ; déclenche les timeouts 8 s → retries ×3 → **amplification de charge** au pire moment | CONFIRMÉ |
| **P0-4** | **App : récap non virtualisé + écran re-rendu par caractère** : `ScrollView` + `lignes.map()` évalué à CHAQUE rendu (même modale fermée), champ scanner **contrôlé** (12 rendus/code), aucun `React.memo` dans `ui.js` → ~70 000 allocations/article ; ouverture du récap = montage de milliers de vues en une passe (Fabric, thread UI) | `InventaireScreen.js:293-311, 770-819` · `InventaireOfflineScreen.js:564-578` · `ui.js` | **Candidat ANR n°1** (ouverture du récap sur une grosse zone) + lenteur croissante + « la saisie manuelle colle » (chaque frappe reconstruit la liste) | CONFIRMÉ — le correctif existe déjà dans `ReceptionScreen.js:3324-3334` (FlatList montée seulement récap ouvert) et n'a jamais été porté sur l'inventaire |
| **P1-5** | **`fs.existsSync/mkdirSync/writeFileSync` synchrones sur le partage réseau au dépôt de chaque zone** (et dans `recomposerZoneCollecteur`) | `inventaireCollecteController.js:1802-1820, 2430-2458` | Un dépôt gèle l'event loop pour tous (100 ms → plusieurs s, timeout SMB entier si le partage tousse) | CONFIRMÉ |
| **P1-6** | **`GET /agents-inventaire` sans projection** : toutes les lignes de toutes les collectes (~20-25 Mo/appel) + 6 requêtes Atlas séquentielles, pollé 15 s + 2× par dépôt | `inventaireCollecteController.js:2941, 2922-2925, 3145-3334` | Dizaines de Mo/min tirés d'Atlas en concurrence directe avec les bips | CONFIRMÉ |
| **P1-7** | **Réécriture du tableau `session.zones[]` ENTIER par `save()` depuis 6 chemins concurrents** (dépôt ×10 agents, coupon, watcher avec un document périmé de tout un tick, coche manuelle, neutralisation, recommencer) alors que le code documente lui-même la règle `$push` atomique | `inventaireCollecteController.js:1890-1891` · `inventaireZoneController.js:679, 950, 1061` · `inventaireWatchService.js:554` · `bipageController.js:2424` | ⚠️ Au-delà de la perf (centaines de Ko réécrits par dépôt) : **risque de perte silencieuse de phases validées** (lost update) — un coupon bipé pendant le `save()` d'un autre chemin peut disparaître sans erreur | CONFIRMÉ (motif) / HYPOTHÈSE (perte effective à reproduire) |
| **P1-8** | **Retries mobiles ×3 à 8 s** sur `/lignes` : amplifient le trafic précisément quand le serveur est lent (boucle d'auto-aggravation) ; pas de garde `busy` sur `doScanArt` (bips concurrents possibles + course sur l'article affiché) | app `api.js:809-853` · `InventaireScreen.js:276-279` | Multiplication de charge au pire moment ; l'idempotence `bipId` protège les données, pas la charge | CONFIRMÉ |
| **P1-9** | **Index Mongo manquants / COLLSCAN du watcher** : `FicheControle.find({reprintRequested:true})` = COLLSCAN **toutes les 5 s** (collection jamais purgée) ; `Session.find({statut:"actif"})` = COLLSCAN 5 s avec documents de ~600 zones ; tris en mémoire sur `/suivi-bipage` et écarts (risque « Sort exceeded memory limit » 32 Mo) | `inventaireWatchService.js:615, 716` · `inventaireCollecteController.js:2790` · `ecartsZonesService.js:44-50` · modèles (§5.2) | Charge Atlas de fond permanente + requêtes du mur plus lentes | CONFIRMÉ (plans déduits des modèles ; base dev vide → explain prod à faire, §8) |
| **P1-10** | **`protect` fait un `User.findById` Atlas NON caché sur chaque requête** (seule brique d'auth non cachée) | `authMiddleware.js:32` | +~30 ms incompressibles sur CHAQUE appel, ×2 par bip, ×10 collecteurs | CONFIRMÉ |
| **P2-11** | Watcher de fiches : `readdirSync` sur UNC toutes les 5 s + PDFKit (CPU synchrone) + 2 connexions FTP/TLS neuves par fiche — **dans le process API en dev** ; en prod il est censé être coupé (`RCOMMON_STOCK_ROOT`) → **à vérifier sur le VPS** | `inventaireWatchService.js` · `server.js` | Si le VPS n'a pas `RCOMMON_STOCK_ROOT`, le watcher tourne EN PROD dans l'API | CONFIRMÉ en dev / À VÉRIFIER en prod |
| **P2-12** | `GET /catalogue-offline` : boucle synchrone 90 000 itérations (~200-500 ms de gel), aucune protection contre 10 appels simultanés (début d'inventaire = pire moment) ; côté app, `res.text()` + `split('\n')` de 6 Mo sur le thread JS (candidat ANR n°2) | `inventaireCollecteController.js:1933-1957` · app `api.js`, `offlineInventaire.js:44-45` | Gels en début d'inventaire | CONFIRMÉ |
| **P2-13** | Connexion Mongoose sans aucune option (`socketTimeoutMS` infini, pas de `minPoolSize`, `autoIndex` on) ; `getActiveSession` avec 6 `populate` pollé 10 s ; tags RTK Query non scopés (un coupon bipé refetch jusqu'à 7 requêtes lourdes) ; divers N+1 et awaits séquentiels sur chemins tièdes | `config/db.js:5` · `inventaireZoneController.js:755-763` · `inventaireZoneApiSlice.js:83-84` | Latence et fragilité sous charge | CONFIRMÉ |
| P3 | App : `reportSession` à chaque bip (re-rendu racine + tous onglets via closures inline `Tab.Screen`), GPS `Accuracy.Highest` sans timeout (peut cesser définitivement d'émettre en intérieur), timers non nettoyés, polling Réception 5 s si l'onglet reste monté, socket `polling` d'abord | app `App.js`, `location.js`, `ReceptionScreen.js` | Bruit de fond, batterie, trafic N² | CONFIRMÉ |

### Lecture des symptômes à travers ces causes

- **« Fluide à 2 collecteurs, dégradé à plusieurs »** : les gels globaux (P0-1, P0-2, P1-5) sont partagés — plus il y a d'agents, plus chacun a de chances de bipper PENDANT un gel ; les retries (P1-8) et le broadcast (P3) croissent en N à N².
- **« ANR Android »** : P0-4 (récap non virtualisé, thread UI), P2-12 (catalogue 6 Mo), pression GC de P0-3+P0-4. L'ANR est **majoritairement côté app** — le serveur lent en est le déclencheur, pas la cause du gel UI.
- **« QC et DQ au même moment »** : un seul process Node sert toutes les sociétés — P0-1 et P0-2 gèlent tout le monde à la fois.
- **« FACOM en 4 h »** : P0-3 (coût par bip qui croît avec la zone) × P0-4 (rendus de plus en plus chers) × P1-8 (attentes de 8-26 s par article en wifi faible) × gels P0-1/P0-2. 450 articles × quelques secondes à dizaines de secondes = l'arithmétique y est.
- **« Ajouts manuels lents »** : surtout **du rendu local** (chaque frappe re-rend l'écran entier, clavier logiciel = relayout complet), puis les 2 RTT habituels.

---

## 3. Preuves techniques et fichiers concernés

Les références précises `fichier:ligne` sont dans le tableau §2. Compléments vérifiés :

- `scanArticleCollecte` a déjà été optimisé (projection + lean + cache entreprise 60 s + suppression du `existsSync` — commentaires datés dans le code) : **le chemin `/scan` serveur est sain à chaud** (<1 ms de résolution article, mesuré). Le déséquilibre est sur `/lignes`, jamais repris.
- L'idempotence `bipId` (app `api.js:806-818` + contrôleur `1575-1585`) est **solide** — à conserver telle quelle ; elle protège les données mais ne réduit pas la charge.
- Le front web est **discipliné** sur le socket (`useInventaireMaj` : `scan` ignoré, throttle 2 s) — la piste « le dashboard web écroule le serveur à chaque bip » est **fausse** à une exception près : le mur (`AdminSuiviInventaireScreen`) relance `/suivi-bipage` toutes les 2 s et `/agents-inventaire` 2× par dépôt.
- `ReceptionScreen.js:3324-3334` contient le correctif FlatList exact (avec commentaire expliquant ce bug précis) jamais porté sur `InventaireScreen` / `InventaireOfflineScreen`.
- Modèle de données sain par ailleurs : une collecte par (agent, zone), pas de `save()` concurrents sur un même document en usage normal ; watcher et collecteurs écrivent des collections disjointes ; `verificationsControle[]` utilise déjà `$pull`/`$push` atomiques (le motif à généraliser à `zones[]`).

## 4. Mesures initiales (07/12/2026, poste de dev)

| Mesure | Valeur | Interprétation |
|---|---|---|
| RTT Mongo Atlas (ping) | **~27 ms** | Chaque aller-retour évitable = ~30 ms gagnés ; ~5 RTT/bip aujourd'hui |
| `findOne` session active | 123 ms | Document de session lourd (77 Ko en moyenne en dev) |
| Chargement cache articles QC (102 678 art.) | **7,7 s** | Dont lecture DBF et construction d'index — voir nouveau log `[ArticleCache]` séparant les deux |
| Blocages event loop pendant ce chargement | **rafale de 50-105 ms** + **2 pics ~750 ms** | Confirmé par sonde : pendant ces fenêtres, AUCUNE requête n'est servie |
| Chargement cache articles DQ (33 706 art.) | 2,6 s (blocages 50-77 ms + pics 160 ms) | Même mécanisme, échelle DQ |
| `findByCode` à chaud | 1 000 scans en 10 ms | La résolution article n'est PAS le problème |
| Base dev | `inventairecollectes` et `lignebipages` **vides** | Les mesures sur données réelles (taille du doc FACOM, explain) sont à prendre **en prod, lecture seule** — script prêt (§8) |

⚠️ En production : partage réseau mesuré **5× plus lent** depuis le VPS (188 s vs 35 s sur les scans facture, source CLAUDE.md) → extrapolation du cycle cache articles QC : **30-60 s par rechargement**, relancé dès que `article.dbf` bouge (chaque vente), soit potentiellement en quasi-continu aux heures d'ouverture.

## 5. Causes confirmées / hypothèses restantes

### Confirmées (lecture de code + mesures)
P0-1 → P2-13 du tableau §2, sauf mentions contraires ci-dessous.

### À vérifier (dans l'ordre)
1. **`RCOMMON_STOCK_ROOT` est-il défini sur le VPS ?** Sinon le watcher fiches tourne EN PROD dans l'API (P2-11). → `grep RCOMMON /chemin/.env` sur le VPS.
2. **Combien de sociétés ont un commercial actif en prod ?** Chaque société active ajoute ~5 min de scan DBF au cycle de 8 min du warmer (P0-1).
3. **Taille réelle du document FACOM** et plans d'exécution réels : exécuter `node backend/scripts/auditPerfMongoInventaire.mjs` (lecture seule) avec le `MONGO_URI` de prod, hors heures d'inventaire.
4. **Lost update sur `zones[]`** (P1-7) : à reproduire en dev (deux dépôts + un coupon simultanés).
5. **Traces ANR réelles** : récupérer via ADB sur un collecteur ayant affiché « ne répond plus » :
   ```
   adb bugreport anr_collecteur.zip          # contient les traces ANR complètes
   adb logcat -b events -d | findstr am_anr  # confirme l'ANR et le process
   adb logcat -d -t 2000 > logcat.txt        # + chercher [InstrInv] (nouvelle instrumentation)
   adb shell dumpsys meminfo com.anonymous.QcApp
   adb shell top -n 1 | findstr qcapp
   ```
   La pile du thread principal dans le bugreport dira si c'est le montage du récap (P0-4), le parse du catalogue (P2-12) ou autre.

## 6. Corrections rapides possibles (avant vendredi 11/12)

Classées par rapport gain/risque. **Aucune n'est encore appliquée** — validation attendue sur ce rapport.

| Ordre | Correctif | Fichiers | Gain | Risque |
|---|---|---|---|---|
| 1 | **Désactiver (ou sortir du process) le warmer commercial pendant les inventaires** — au minimum : ne pas le lancer les jours d'inventaire, au mieux : process séparé | `server.js` | Élimine des minutes de gel toutes les 8 min | **Faible** (les commerciaux paient le scan à la première requête, comme avant le warmer) |
| 2 | **Throttler le rechargement du cache articles sur succès** (ex. 10 min min entre deux rechargements d'une même société) | `articleService.js` (`verifierMtimeEnFond`/`rechargerEnFond`) | Divise les gels par ~20 ; le stock affiché au scan peut dater de 10 min — sans enjeu pour un comptage d'inventaire | **Nul** |
| 3 | **`fs.promises.*` dans `effectuerDepot`** (le chemin de scan l'a déjà fait, copier le motif) | `inventaireCollecteController.js:1802-1820` | Supprime le gel collectif au dépôt | **Nul** |
| 4 | **Projection sur `getAgentsInventaire`** (`"… lignes.scannedAt"`, comme `getSuiviBipage`) + retirer `zones` de la projection sessions + `Promise.all` sur les 3 requêtes LigneBipage/User | `inventaireCollecteController.js:2922-2943` | ÷20 sur la route la plus pollée | **Nul** |
| 5 | **Index Mongo** : `fichecontroles {reprintRequested:1}` partiel · `inventairecollectes {entreprise,session,createdAt:-1}` · `lignebipages {session,source}` · `inventairezonesessions {statut:1}` (+ options de connexion : `maxPoolSize:50, minPoolSize:5, socketTimeoutMS:45000, serverSelectionTimeoutMS:10000`) | modèles + `config/db.js` | Supprime 17 000 COLLSCAN/jour + tris en mémoire | **Faible** (création d'index en ligne, hors heures d'inventaire) |
| 6 | **App : FlatList du récap** (copier `ReceptionScreen.js:3327-3334`, monter seulement récap ouvert) + garde `busy` sur `doScanArt` + champ scanner non contrôlé (buffer en `useRef`) | `InventaireScreen.js`, `InventaireOfflineScreen.js` | Supprime le candidat ANR n°1 et la lenteur croissante ; nécessite un **rebuild EAS + déploiement** avant vendredi | **Moyen** (rebuild + test terrain obligatoire) |
| 7 | **Ne plus broadcaster le type `scan`** vers les collecteurs (room par société, ou filtrage serveur) | `inventaireEvents.js` | Supprime le trafic N² | **Faible** |
| 8 | **Cacher `User.findById` de `protect`** (TTL 30-60 s, motif `permissionCacheService`) | `authMiddleware.js:32` | −1 RTT sur toutes les requêtes | **Faible** (invalider à la désactivation d'un compte) |
| 9 | **Throttle du double `refetchAgents`** sur le mur | `AdminSuiviInventaireScreen.jsx:201-227` | Halve la charge par dépôt | **Nul** |

## 7. Optimisations structurelles (après vendredi, sur décision)

1. **`POST /lignes` ne renvoie plus le document complet** : lecture en projection (`lignes: {$slice:-1}` suffit au cumul consécutif), écriture par `$push`/`$inc`, réponse `{ligneId, totalArticles, totalQuantite}` — **supprime le O(n²)**. Impacte le contrat app → à déployer de façon compatible (l'app tolère déjà un objet ; prévoir un champ de version ou garder la réponse complète si l'app est ancienne).
2. **File d'attente de bips côté app** (enregistrement local immédiat, envoi en arrière-plan — le `bipId` rend déjà l'opération sûre) : seule mesure qui **découple le rythme de l'agent de la latence du wifi**. C'est la vraie réponse aux 4 h de FACOM.
3. **Résolution article locale** (l'image SQLite du mode hors ligne existe déjà) → supprime 1 RTT sur 2.
4. **Sortir la construction des index articles du thread principal** (worker_threads) ou rendre `buildSearchIndex` paresseux — le scan ne l'utilise pas.
5. **Remplacer les 6 `session.save()` plein tableau par `updateOne` + `arrayFilters`** (motif déjà présent dans `bipageController.js:2476-2494`) — corrige la perf ET le risque de perte de phases.
6. **Catalogue offline en streaming** (serveur et app) ; sérialiser watcher ↔ `recomposerZoneCollecteur` ; scoper les tags RTK Query par société ; supprimer les index redondants de `lignebipages` (`{session}`, `{zoneCode}`, `{zoneType}` seuls) et `inventairecollectes.{nomDossierDBF}`.

## 8. Instrumentation posée (ce commit)

Passive, sans effet métier, logs préfixés **`[InstrInv]`** (`pm2 logs | grep InstrInv` en prod) :

| Sonde | Où | Ce qu'elle mesure |
|---|---|---|
| Event loop | `backend/services/instrumentationInventaireService.js` (démarrée dans `server.js`) | Alerte immédiate si un tour de boucle > 250 ms (« pendant ce temps AUCUN bip n'est servi ») + résumé p50/p99/max par minute + requêtes inventaire en vol |
| Chrono routes collecteur | middleware `chronoInventaire` sur `/api/inventaires-collecte` et `/api/bipage-collecte` | Durée par requête (log immédiat > 500 ms avec **bipId de corrélation** + taille réponse + requêtes simultanées), résumé p50/p95/max par route et par minute |
| Cache articles | `articleService.js` (log `[ArticleCache]` enrichi) | Sépare lecture DBF (I/O) et construction d'index (CPU synchrone = gel) |
| App : scan → retour visuel | `QcApp/InventaireScreen.js` | Log si > 800 ms, avec le temps serveur et la taille de la zone |
| App : requêtes lentes | `QcApp/api.js` | Log si > 1,2 s ou échec, avec chemin, taille de réponse et **bipId** — le même id apparaît dans les logs serveur : une opération se suit de bout en bout |
| Base (à la demande) | `backend/scripts/auditPerfMongoInventaire.mjs` (lecture seule) | Stats collections, index réels, 8 plus gros documents, `explain("executionStats")` des requêtes de suivi |

**Aucune donnée sensible journalisée** : durées, chemins normalisés, tailles, bipId (identifiant technique aléatoire).

## 9. Plan d'intervention proposé avant vendredi 11/12

- **J-4 (lun 07/12, aujourd'hui)** — Valider ce rapport. Appliquer les correctifs backend sans risque (§6 n° 1, 2, 3, 4, 9). Vérifier `RCOMMON_STOCK_ROOT` sur le VPS. Déployer l'instrumentation en prod, observer les logs `[InstrInv]` en journée réelle.
- **J-3 (mar 08/12)** — Créer les index (§6 n° 5) hors heures ouvrées, options de connexion Mongoose. Appliquer n° 7 et 8. Lancer le rebuild EAS de l'app avec n° 6 (+ instrumentation déjà incluse).
- **J-2 (mer 09/12)** — Test terrain de l'APK sur 2-3 collecteurs chez QC (zone test, base dev ou zone neutre — **jamais un inventaire prod en cours**). Récupérer un bugreport ADB si un ANR survient encore. Mesurer : temps scan→retour < 1 s à 400 lignes de zone, aucun `[InstrInv] EVENT LOOP BLOQUÉ` > 1 s en journée.
- **J-1 (jeu 10/12)** — Déploiement de l'APK sur les 10 collecteurs (piste interne Play Store), gel des changements. Brief des agents : préférer le mode hors ligne si le wifi est mauvais (il est sain et idempotent).
- **Jour J (ven 11/12)** — Surveillance live `pm2 logs | grep InstrInv`. Si dégradation malgré tout : couper le warmer commercial à chaud, fermer les murs de suivi surnuméraires, basculer les zones à wifi faible en mode hors ligne.
- **Après** — chantier structurel §7 (file de bips locale + réponse allégée `/lignes` en tête).

---
*Audit réalisé par lecture de code et mesures locales, sans modification des données ni des comportements. Les seuls changements de ce commit sont l'instrumentation du §8.*
