# CLAUDE.md

Guide de travail pour Claude Code (claude.ai/code) sur ce dépôt.

État vérifié au 31/08/2026 (commit `a64ee21`). L'audit complet qui a servi de base
à ce fichier est dans **`docs/AUDIT_APPLICATION.md`** — il détaille les dérives et
le code mort seulement résumés ici.

## ⛔ Directive impérative — préservation intégrale des fonctionnalités (07/12/2026)

S'applique à **toutes** les interventions d'optimisation des performances du
module Inventaire par zone — frontend web, application mobile (QcApp), backend
et base de données (chantier `AUDIT_PERFORMANCES_INVENTAIRES.md`, phases
`PHASE_XX_*.md`).

**Principe** : optimisations techniques exclusivement, jamais de refonte
fonctionnelle. Aucune fonctionnalité existante ne doit être supprimée,
modifiée, simplifiée, désactivée ou dégradée. Pour les utilisateurs, la seule
différence perceptible doit être la rapidité, la fluidité et la stabilité.
**L'intégrité fonctionnelle prime toujours sur les performances.**

**Contraintes non négociables** — préserver : les règles métier, les parcours
utilisateurs, toutes les fonctionnalités (cas particuliers compris), les
interfaces et comportements, les calculs/quantités/résultats, les phases
d'inventaire, les mécanismes de validation et de dépôt, les **formats des
fichiers générés** (`.dat`, PDF), les permissions et contrôles, le mode hors
ligne, l'intégrité des données. **Rétrocompatibilité obligatoire avec les apps
mobiles déjà installées** : un déploiement backend ne doit jamais exiger une
mise à jour immédiate des collecteurs.

**Méthodologie obligatoire avant chaque optimisation** : 1. identifier le
fonctionnement actuel ; 2. recenser les fonctionnalités concernées (directes et
indirectes) ; 3. identifier dépendances et effets de bord ; 4. établir des
tests de non-régression AVANT modification ; 5. optimiser de façon ciblée ;
6. comparer les résultats fonctionnels avant/après ; 7. exécuter les tests de
non-régression ; 8. mesurer les gains ; 9. documenter modifications et risques
résiduels.

**Interdictions** : supprimer une fonctionnalité ou une validation métier pour
accélérer ; modifier silencieusement un comportement ; casser un contrat API
existant ; sacrifier l'intégrité des données ; masquer une erreur pour simuler
la fluidité ; refonte fonctionnelle sans autorisation explicite du client ;
considérer une compilation réussie comme preuve de non-régression ; déployer
automatiquement en production.

**Conduite** : si une optimisation nécessite une modification fonctionnelle →
ARRÊTER, expliquer, attendre validation. Si un test de non-régression échoue →
corriger avant de poursuivre. Si un comportement n'est pas testable → le
signaler explicitement, ne jamais prétendre que la compatibilité est garantie.

**Critères d'acceptation** : fonctionnalités intégralement opérationnelles,
résultats métier identiques, aucune donnée perdue ou corrompue, aucune
régression constatée, rétrocompatibilité assurée, gains mesurables.

## Vue d'ensemble

Outil interne B2B multi-sociétés pour un groupe de quincailleries de
Nouvelle-Calédonie. Il lit le jeu de données DBF/ERP propre à chaque société et
expose recherche, inventaire, commandes, réception, préparation, réappro,
étiquettes, emailing, analyses et reporting.

Le code, les commentaires et l'UI sont en **français** — s'y tenir. Les
commentaires existants portent souvent le *pourquoi* (arbitrage client, mesure de
perf, piège) : les lire avant de modifier, les mettre à jour en même temps que le
code.

Ordre de grandeur : ~89 000 lignes de backend (75 routeurs, 77 contrôleurs, 82
services, 61 modèles), ~69 000 lignes de front (95 écrans, 63 slices RTK Query).
**Aucun test n'existe dans le dépôt** — ni back ni front. Toute modification doit
donc être vérifiée par lecture et, quand c'est possible, par exécution.

## Commandes

Depuis la racine du dépôt :

- `npm run dev` — backend (nodemon) + frontend (CRA) via concurrently
- `npm run server` — backend seul, `nodemon backend/server.js`
- `npm run client` — frontend seul (port 3000, proxy `/api` → 5000)
- `npm start` — backend en production, `node backend/server.js`
- `npm run print-agent` — agent d'impression local des fiches de contrôle (voir
  « Tâches de fond »)
- `npm run data:import` / `data:destroy` — seed/purge users, permissions, entreprises
- `npm run data:import:envoi-cde` / `data:destroy:envoi-cde` — seed du module Envoi Cde
- `npm run masterconfig:import` / `masterconfig:destroy` — seed des configs master report
- `npm run apikey:list|create|revoke|activate` — clés de l'API partenaire (**CLI
  uniquement**, il n'y a pas d'écran d'admin)
- `npm run pachat:historiser` — historisation des prix d'achat
- `npm run migrate:groupes-prioritaires` — migration ponctuelle
- `cd frontend && npm run build` — build de production (servi par Express si
  `NODE_ENV=production`)

⚠️ **Port** : `server.js` fait `process.env.PORT || 8000`, mais le proxy CRA
(`frontend/package.json` et `frontend/src/setupProxy.js`) vise **5000**. Toujours
définir `PORT=5000` dans `.env` en développement.

⚠️ `npm test` (CRA) existe mais **ne trouve aucun test** — ne pas s'en servir comme
preuve qu'une modification est bonne.

⚠️ Sur ce poste, vider `NODE_OPTIONS` (et `CI`) avant `npm run build`, sinon
`dns-fix.js` échoue.

`backend/loadEnv.js` **doit rester le premier import de `server.js`** : certains
services lisent `process.env` au chargement du module.

## Deux sources de données (le cœur de l'architecture)

Ce n'est **pas** une application CRUD Mongo classique. Il y a deux backends :

1. **MongoDB (Mongoose)** — l'état propre à l'application : utilisateurs,
   permissions, entreprises, sessions/zones d'inventaire, bipages, listes de
   réappro, campagnes email, tâches, messages, abonnements aux rapports, releases
   de l'app mobile. Modèles dans `backend/models/`.
2. **Fichiers DBF hérités** — la source de vérité de l'ERP : articles, clients,
   fournisseurs, commandes, proformas, factures, entrées, balances. Lus avec
   `dbffile`. **Jamais réécrits.** Aucune écriture DBF n'existe dans le code, et
   il ne doit pas en être ajouté.

Tout ce qui vient du DBF est **scopé par société** via le paramètre de route
`:nomDossierDBF`. Un document `Entreprise` associe `nomDossierDBF` + `trigramme`
aux chemins du système de fichiers (`cheminBase`, `cheminExportInventaire`,
`cheminRapportReception`, `cheminPhotos`, `cheminLogoEtiquettes`…).

### Règles DBF non négociables

- **`DBFFile.open` doit toujours recevoir `{ readMode: "loose" }`** — sinon crash
  « Duplicate field name » sur les `.dbf` hérités à champs dupliqués. Les 19
  services concernés respectent la règle ; ne pas l'oublier dans un nouveau.
- Les fichiers DBF sont en **jeu de caractères DOS** et l'application les restitue
  tels quels (`N°` → `Nø`, `À` → `Aÿ`). C'est un comportement **global** : ne pas
  le corriger dans un seul service, ça désaligne les champs entre eux.
- **Les GENCOD commencent parfois par des zéros — ne jamais les retirer.** Le
  champ est un `C(13)` : chez QC 2 456 codes commencent par `0`, et 1 341
  existent sous DEUX écritures du même code (UPC-A `088381121620` / EAN-13
  `0088381121620`, EAN-8 `25927818` / padé `0000025927818`). La douchette n'en
  envoie qu'une : toute recherche par code-barres doit passer par
  `utils/codeBarres.js` (`variantesCodeBarres` / `memeCodeBarres`), qui essaie
  la forme exacte **puis** les écritures équivalentes. Sans ça les articles à
  gencod `0…` sortent « inconnu » (constaté en contrôle de commande). Les zéros
  ne sont retirés d'aucune valeur affichée, exportée ou stockée.
- **Même maladie sur le NART** (`C(6)`) : l'ERP mélange « 12345 » et « 012345 ».
  Passer par `articleCacheService.lookupNart()` / `variantesNart()` plutôt que
  par `cache.indexByNart.get()` en direct — sinon toute une commande peut sortir
  marquée « ? article inconnu » sur la fiche de contrôle réception. La forme
  exacte reste toujours prioritaire, le repli ne joue que si elle est absente.
- **Un GENCOD de 12 chiffres est un UPC-A : il porte DÉJÀ sa clé.** Son EAN-13
  est `0` + le code, surtout pas une clé de plus (`076501207828` imprimé
  `0765012078287` = code-barres inexistant, illisible au rescan). Corrigé dans
  les trois copies de `ean13Bits` (`etiquetteService`, `ficheArticleService`,
  `utils/ean13.js`) via `cleModulo10`.
- **Le champ `CODE(13)` d'un `.dat` Stock XL porte le NART, JAMAIS le GENCOD**
  (aligné le 09/11/2026). Stock XL relit ce champ comme une référence interne,
  et le GENCOD est un champ libre que l'ERP a laissé polluer : la voie
  `gencod || nart`, que seuls `bipageCollecteController` et
  `demandeBipageTransfertService` suivaient (contre cinq générateurs en NART),
  écrivait un code inexploitable pour **3 214 articles de QC** — 1 414 UPC-A à
  12 chiffres complétés par un ESPACE là où la forme ERP porte un zéro de tête,
  878 codes de 9 à 11 chiffres, **71 de 1 à 7 chiffres indiscernables d'un NART
  `C(6)`** (« NART 122041 / GENCOD 935377 » résolvait sur un AUTRE article),
  57 non numériques (`+`, `°°°°°°°°°°°°°`, `utre mot de p` : champ ERP
  corrompu) et 170 articles sous 85 gencods en doublon. Le même article bipé par
  deux modules produisait deux lignes différentes. Le NART est un `C(6)` :
  toujours bien formé, toujours unique, 6 caractères suivis de 7 espaces. Le
  GENCOD ne reste qu'un repli pour une ligne sans NART (scan d'un code inconnu
  du catalogue).
- **La colonne CODE de la FICHE DE CONTRÔLE porte le GENCOD DU CATALOGUE**
  (demande client du 10/11/2026, qui remplace celle du 09/11/2026 « le code
  réellement bipé »). Le contrôleur relit l'étiquette en rayon : il lui faut un
  code-barres, pas une référence interne — et le NART a déjà sa propre colonne.
  Un seul endroit décide : `ficheControleService.construireLignes`
  (`code: e.gencod || e.code`), donc **toutes** les fiches suivent (watcher,
  réimpression `assurerPdfFiche`, récap zone, fiches d'import proforma/Excel) et
  `LigneBipage.eanArticle` devient un vrai EAN. Repli sur le code bipé quand
  l'article n'a pas de gencod ou reste introuvable : une colonne vide ne donnerait
  rien à contrôler.
  ⚠️ Trois codes à ne pas confondre : le `.dat` reste sur le **NART** (écrit par
  `genererContenuFichier`, jamais réaligné sur la fiche) ; la **résolution** de
  l'article part du code **bipé** (`InventaireCollecte.lignes[].codeScanne`,
  renvoyé par `POST /inventaires-collecte/:id/scan` puis reposté par l'app —
  tolérant aux zéros de tête via `findByCode`, **et la chaîne de renvois
  GENDOUBL est suivie jusqu'à la fiche ACTIVE** depuis le 16/11/2026, 10 sauts
  max dans `construireLignes` : sans ça, biper l'ancienne étiquette d'un
  article renvoyé faisait sortir fiche, LigneBipage et écarts sur l'ancienne
  fiche alors que l'app et le `.dat` comptent sur l'active), conservé en base
  et exposé en `row.codeScanne` pour le diagnostic ; l'**affichage** prend le
  gencod.
  `dupKey` reste bâti sur le NART résolu : la détection de doublons (`ATT = D`)
  est inchangée.
- **UNE ZONE D'INVENTAIRE PEUT ÊTRE RE-BIPÉE, ET LE .DAT PORTE LE CUMUL**
  (10/11/2026). L'agent a oublié des références, un second agent vient « biper
  la suite » : il rebipe le QR du rayon, l'app avertit « zone déjà bipée —
  continuer ? » (`resoudreZone` renvoie `dejaBipee`), et s'il accepte ses
  bipages **S'AJOUTENT**. La collecte déposée n'est **jamais réouverte** : la
  reprise crée une collecte de PLUS (`estComplement`), pour que le suivi bipage
  crédite chaque agent de SON travail. C'est au dépôt que la zone est
  recomposée — `services/inventaireCumulService.js` concatène **toutes** les
  collectes déposées de la zone (code + emplacement, session courante).
  ⚠️ **Plus AUCUN cumul par article depuis le 18/11/2026** (remplace
  l'arbitrage du 10/11) : chaque séquence de comptage reste UNE ligne — un
  article re-bipé (autre produit bipé entre deux, ou complément d'un second
  agent) sort en PLUSIEURS lignes sur le `.dat` et la fiche, chacune avec sa
  quantité, marquées `D` ; le `X` de surplus se juge sur le TOTAL de l'article
  (`construireLignes` somme par dupKey). `addLigneCollecte` ne cumule plus que
  les bips CONSÉCUTIFS du même article ; les écarts, eux, cumulent toujours
  par article (totaux inchangés). Le `.dat` écrase le précédent (même nom
  `stock.dat <zone>`) et `inventaireWatchService` relit la même liste :
  la fiche de contrôle complète est régénérée et réimprimée, `LigneBipage`
  porte l'agent **par ligne**. ⚠️ « Recommencer la zone » reste une table rase :
  elle marque les collectes `annulee`, exclues du cumul, du récap et des écarts
  — sans ce drapeau le bipage suivant ferait ressusciter les lignes jetées.
  Le verrou du **coupon** bipage (re-bipage refusé si la fiche est imprimée,
  `inventaireZoneController.biperZone`) est un autre sujet : il n'est pas touché.
- Les tables de l'ERP **ne sont jamais purgées** : tout compteur « en cours » doit
  être borné par une fenêtre glissante explicite, sinon on remonte à 2019.

### Caches DBF

Relire le DBF à chaque requête est trop lent (90 000+ articles, 1,7 M factures et
6,2 M lignes chez QC). Plusieurs services de cache chargent le DBF d'une société
dans une `Map` en mémoire avec des index prêts à l'emploi (par NART, GENCOD,
GROUPE, GISM1, FOURN…) et un TTL. **Préférer toujours le service de cache à
l'ouverture directe d'un `DBFFile`.**

Trois familles coexistent, sans couche commune :

- **classe à état** (`articleService.js`, `clientCacheService.js`,
  `factureCacheService.js`, `proformaCacheService.js`, `commandeService.js`,
  `fournissCacheService.js`…) : `this.cacheTTL` + `loadingLocks` pour éviter les
  chargements concurrents ;
- **module + `Map`** (`artplusService.js`, `balancesService.js`,
  `rapportTgcService.js`, `verifService.js`, `resaEntreesService.js`…) ;
- **index colonnaires en TypedArrays** pour les gros volumes
  (`frequentationService.js`, `commercialService.js`).

Les TTL vont de 30 s à 15 min selon le service. Certains invalident aussi sur
mtime/taille du fichier, d'autres **volontairement pas** (voir l'espace commercial
plus bas). Vérifier la politique du service avant de la changer.

## Bascule dev/prod et variables d'environnement

Les chemins des sociétés sont stockés en UNC Windows (`\\serveur\Bases\…`) pour le
développement local. En production (Ubuntu), des variables d'environnement les
remplacent ou les traduisent **sans aucune migration en base** :

- `DBF_BASE_PATH` remplace `Entreprise.cheminBase` (getter du modèle) ;
- `RCOMMON_STOCK_ROOT` traduit les chemins d'export/collecte en conservant le
  **dernier segment**, propre à chaque société (`collect_sec`, `collect_sec_aw`,
  `collecteur`…) ;
- `STOCK_SHARE_PATH` pour les partages `.dat` / fiches de contrôle.

Les règles exactes sont dans l'en-tête de `backend/models/EntrepriseModel.js`.

⚠️ **`exemple.env` est incomplet** : il documente 15 variables alors que le backend
en lit 33. Liste réelle, par usage :

| Domaine | Variables |
|---|---|
| Base | `NODE_ENV`, `PORT`, `MONGO_URI` (alias `MONGODB_URI`), `JWT_SECRET` |
| Front / CORS | `FRONTEND_URL` (pilote CORS), `FRONTEND_BUILD_PATH` (build servi par Express en prod) |
| Chemins DBF & partages | `DBF_BASE_PATH`, `RCOMMON_STOCK_ROOT`, `RCOMMON_COLLECT_PATH`, `STOCK_SHARE_PATH`, `PHOTOS_BASE_PATH`, `REAPRO_MAG_DIR`, `ANALYSE_CA_DICTIONNAIRE_PATH` |
| Impression fiches | `RUN_FICHE_WATCHER`, `PRINTER_NAME`, `FICHE_AUTOPRINT`, `FICHE_WATCH_INTERVAL_MS`, `DAT_FILENAME_PREFIX`, `DAT_FILENAME_REGEX` |
| Email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM_NAME`, `MAIL_TRACK_SECRET` |
| Envoi Cde Fournisseur | `ENVOI_CDE_TEST_EMAILS` (le mode test se pilote **par société dans l'UI**, plus par `ENVOI_CDE_TEST_MODE`) |
| IA | `OPENAI_API_KEY`, `OPENAI_MODEL`, `TAVILY_API_KEY`, `OPENAI_VEILLE_MODEL`, `OPENAI_VEILLE_MODEL_PRO` |

Côté frontend (CRA, préfixe `REACT_APP_` obligatoire) : `REACT_APP_MAPBOX_TOKEN`
(carte des collecteurs) et `REACT_APP_API_TARGET` (cible du proxy de dev).

`CLIENT_URL` apparaît dans `exemple.env` mais **n'est lu nulle part** — c'est
`FRONTEND_URL` qui compte.

## Authentification, rôles et permissions

L'authentification est un **JWT dans un cookie httpOnly nommé `token`** (pas un
en-tête Bearer) ; le front utilise `credentials: "include"` et CORS est configuré
avec `credentials: true`. L'app mobile, qui ne peut pas lire un cookie httpOnly,
passe le token dans le handshake socket (`POST /api/users/socket-token`).

### Rôles (`UserModel.role`)

- `admin` — tous les modules, **mais scopé à ses sociétés** ;
- `responsable` — droits explicites comme un `user`, plus la gestion d'une ou
  plusieurs équipes (`TeamModel`) et de leurs membres, avec des permissions
  **atténuées** (⊆ les siennes) ;
- `user` — droits explicites uniquement.

Le **super-admin** est un `admin` avec `allEntreprises` (ou un admin hérité sans
document `Permission`). Il est requis pour la gestion des utilisateurs et des
sociétés.

### Contrôle d'accès à deux dimensions

Un utilisateur a besoin **du bon module ET de la bonne société** :

- `protect` — jeton valide (`backend/middleware/authMiddleware.js`). Pose aussi
  `req.masqueDbf` (voir plus bas).
- `admin` — `role === "admin"`.
- `checkModuleAccess(cle, action)` — `read` / `write` / `delete` par module. Les
  admins court-circuitent ce contrôle. Accepte un **tableau** de modules : l'accès
  passe si l'utilisateur a l'action sur au moins un.
- `checkEntrepriseAccess` — scoping société par `:entrepriseId` ou
  `:nomDossierDBF`. **S'applique aussi aux admins.**
- `superAdmin`, `getAccessibleEntreprises`, `checkAnalyseAccess`,
  `getManageableUserScope`, `assertGrantWithinScope`, `canAssignRole`,
  `checkTeamAccess` — `backend/middleware/accessControl.js`.

`assertGrantWithinScope` est la garde anti-escalade : un acteur ne peut jamais
accorder plus que ce qu'il possède, module par module et société par société. Son
miroir **non-sécuritaire** côté client est dans `frontend/src/config/adminModules.js`
(il évite des tentatives vaines, il ne protège rien).

**Décision client** : un responsable gère **tous** les utilisateurs de ses
sociétés (modification et rattachement d'équipe), pas seulement les membres de son
équipe.

⚠️ **Une exception au scoping société, assumée** : la liste des agents
sélectionnables au scan d'un coupon d'inventaire
(`GET /api/inventaires-zones/:entrepriseId/agents-possibles`) renvoie **tous** les
comptes actifs, pas seulement ceux de la société — un inventaire est
régulièrement renforcé par du personnel d'une autre société du groupe, qui doit
pouvoir être crédité de son travail. La route est gardée par le module
`inventaire` (write) + `checkEntrepriseAccess` et ne renvoie que l'identité
(nom, e-mail) : aucun droit, aucune donnée société.

**Accès à l'inventaire par zones (décision client du 24/11/2026)** : les routes
de `/api/inventaires-zones` ne sont plus toutes `admin`. Trois niveaux —
consultation en `checkModuleAccess("inventaire", "read")`, actions de terrain
(coupon, phase manuelle, neutralisation, filtre proformas) en `write`, et le
**cycle de vie reste admin seulement** (init, annuler, supprimer une session,
générer/supprimer un bilan). Un responsable à qui l'admin accorde le module
suit et pilote donc l'inventaire sans pouvoir le créer ni l'annuler ; les
écrans Progression et Bilans masquent ces boutons aux non-admins. Le clone
hérité `/api/inventaires` (§3.2) a été aligné sur ce verrou pour `init` et la
suppression de session.

Chaque compte y porte en plus **`aAccesEntreprise`** (accès à la société de CET
inventaire, même règle que `getAccessibleEntreprises` — `allEntreprises`, société
listée dans `permission.entreprises`, admin hérité sans `Permission`). C'est un
drapeau d'**affichage** : la fenêtre de désignation d'agent n'affiche par défaut
que les comptes de la société (dérouler tout l'annuaire pour trouver l'agent du
magasin n'est pas tenable), et décocher le filtre rouvre la liste entière. Le
périmètre de la route, lui, ne change pas — un renfort reste créditable, et biper
son badge rouvre la liste de lui-même.

### Le registre des modules vit à trois endroits

`backend/config/adminModules.js` (source de vérité), son miroir
`frontend/src/config/adminModules.js` (qui porte en plus `PATH_MODULE_MAP`, la
correspondance chemin d'écran → clé pour `<ModuleRoute>`), et le schéma
`backend/models/PermissionModel.js`.

**En ajoutant un module, mettre à jour les trois.** Ils ont déjà dérivé :
`executables_admin`, `facture_analyse_admin`, `journal_caisse_admin`,
`top_articles_admin` n'existent qu'au front ; `analyse_reappro_admin` et
`reception_suivi_admin` manquent au schéma Mongo. Conséquence : ces écrans ne sont
atteignables que par un admin, le droit n'étant pas persistable. Détail en
§3.1 de l'audit.

### Droits « champ par champ » sur le DBF

`Permission.champsDbf` restreint, **par table de l'ERP**, les champs qu'un
utilisateur peut voir : `{ table: { mode: "tous" | "liste", champs: [...] } }`.
Tables déclarées dans `backend/config/dbfTables.js` ; les noms de champs ne sont
pas figés, ils sont lus dans le DBF réel de la société
(`services/dbfChampsService.js`).

Le masquage est acquis **par construction** : `installerMasqueDbf` est monté
globalement sur `/api` **avant les routeurs** et enveloppe `res.json` ; `protect`
pose `req.masqueDbf`. Un contrôleur ne peut donc pas oublier le filtrage, et le
coût est nul pour un utilisateur sans restriction.

Deux conséquences à connaître :
- le filtrage se fait **par nom de champ**, sur toutes les réponses : un champ
  masqué sur une table l'est partout où ce nom apparaît. C'est volontairement plus
  strict que fin ;
- **seul le JSON passe par là.** Les exports Excel/PDF doivent filtrer à la source
  avec `filtrerColonnes(req, colonnes)` / `champMasque(req, champ)`.

## Espace commercial (profil, pas module)

Un utilisateur peut être marqué **commercial** (`Permission.commercial = { actif,
codes: [{ entreprise, code }] }`). Le rattachement est le couple **société + code
vendeur (REPRES)** — un même commercial a un code différent par société (QC=12,
KQ=08…). Ce profil n'est **pas** un module de permission : il ouvre `/commercial/*`
(front) et `/api/commercial/*` (back), gardés par `requireCommercial` +
`checkCommercialEntreprise` (`backend/middleware/commercialAccess.js`), qui pose
`req.codesCommercial` — seul filtre utilisé par `services/commercialService.js`.
Un commercial ne voit donc jamais les données d'un autre code. Activer le profil
accorde `modules.stock.read` (recherche d'articles), **uniquement à l'activation** :
ensuite l'admin reste libre de le retirer et d'accorder n'importe quel
module/société.

**Un code REPRES n'est pas forcément un commercial** (caisse, vendeur magasin,
compte technique). Le dictionnaire fait foi : `entreprise.vendeurs[].type ===
"commercial"` (onglet Vendeurs de la fiche société). Ce filtre s'applique à l'UI, à
l'enregistrement (`sanitizeCommercial`) **et à chaque requête**
(`getEntreprisesCommercial`) — repasser un code en « vendeur » ferme l'accès
immédiatement. La création/édition d'utilisateur se fait en page plein écran
(`/admin/users/nouveau`, `/admin/users/:id`), plus en modale.

Le service ne duplique rien : il lit les caches existants (`clientCacheService`,
`factureCacheService`, `proformaCacheService`), reprend l'analyse CA de
`commerciauxService` et les alertes de `resaEntreesService`. Seule écriture du
module : `SuiviCommercialModel` (relances de proformas, alertes acquittées) —
l'ERP reste en lecture seule.

**Deux sources distinctes, ne pas les confondre** (constaté sur les données QC,
arbitré avec le client le 14/08/2026) :
- **Réservations & commandes spéciales** = `facture.dbf` **TYPFACT="R"**, `ETAT`
  1 = Réservation Stock, 2 = Commande Spéciale (`entreprise.mappingEtatsReservation`).
  Même source que « Entrées sur réservation » et que les alertes.
- **Proformas** = `proforma.dbf`. Ses états réels chez QC sont 1 (685 doc./12 mois
  pour un seul commercial), 2 = « Commande à preparer », 3/4 = devis. **`ETAT=0`
  n'existe pas** — l'ancienne convention « 0 = commande spéciale » (commentaire de
  l'écran Données ▸ Réservations) est fausse.

⚠️ Le `mappingEtatsProforma` de QC libelle l'ETAT=1 « Reservation », **alors que ce
n'en est pas une**. Dans l'espace commercial on affiche donc le libellé de
catégorie (`CATEGORIES`, ex. « Proforma en attente ») et non le libellé ERP, gardé
en `etatLabelErp` pour l'infobulle. Sans ça, 685 lignes « Reservation » côtoyaient
les 33 vraies réservations et l'écran devenait illisible.

L'ERP **ne purge jamais** ces tables : tous les compteurs « en cours » / « à
relancer » sont bornés par une **fenêtre glissante de 12 mois**
(`FENETRE_MOIS_DEFAUT`, `fenetreMois=0` pour tout l'historique). Sans elle, on
remonte à 2019 (4 686 « réservations en cours » au lieu de 33).

⚠️ **Perf — le dashboard est découpé en trois requêtes** parce que les caches DBF
n'ont pas du tout le même coût à froid sur QC (clients ~3 s, proformas ~35 s,
factures ~140 s pour 1,7 M factures + 6,2 M lignes, et ce cache s'invalide à chaque
facturation) :
1. `GET /dashboard` — portefeuille + documents (caches clients/proformas + index
   réservations) ;
2. `GET /dashboard/ca` — CA, top 3 clients, clients à recontacter (cache factures) ;
3. `GET /:dossier/alertes` — croisement réservations × entrées (`resaEntreesService`,
   scan streaming).

Le front affiche (1) immédiatement et remplit (2) et (3) en différé. **Ne pas
refusionner ces endpoints.**

**Écran Réservations / Commandes spéciales du commercial** — même découpage, pour
la même raison :
- `GET /:dossier/reservations` — la liste (entêtes TYPFACT="R", index facture, rapide) ;
- `GET /:dossier/reservations/disponibilites` — le statut « entré en stock » par
  document, croisement `detail.dbf` × `entrees.dbf`
  (`resaEntreesService.getReservationsIndexes` + `getEntreesParArticle`, **142 s à
  froid en local**) ;
- `GET /:dossier/reservations/:numfact/lignes` — le détail article par article, à
  l'ouverture d'une ligne.

Le statut d'une ligne est « arrivé » quand l'article a une entrée **postérieure ou
égale à la date de la réservation** ; les réservations plus anciennes que la
profondeur du scan des entrées (`FENETRE_DISPO_MOIS` = 24 mois, fenêtre arrondie au
1er du mois pour que la clé de cache soit stable) sont marquées `inconnu` plutôt
qu'« en attente ». « Client prévenu » est un suivi **personnel**
(`SuiviCommercial` type `resa_prevenu`, référence = NUMFACT) : une nouvelle arrivée
postérieure au marquage remet le document « à prévenir ».

L'index des réservations de `resaEntreesService` est lui aussi caché **par TTL
seul** (mêmes raisons).

**L'espace commercial n'utilise ni `factureCacheService` ni `commerciauxService`**
(tous deux chargent `detail.dbf`, 6,2 M lignes, dont il n'a aucun besoin : CA et
marge se calculent sur `MONTANT`/`FACTREV` des entêtes). Il a ses propres index,
dans `commercialService.js` :

- `getIndexFactures` — **une seule** passe streaming sur `facture.dbf` vers un
  index **colonnaire en TypedArrays** (modèle `frequentationService`), qui sert
  d'un coup : réservations TYPFACT="R", liste des factures, CA/marge N vs N-1, et
  date de dernier achat par client.
- `getIndexProformas` — entêtes de `proforma.dbf` seuls (80 k lignes, ~1,5 s) ;
  `proformaCacheService` n'est plus appelé que pour le détail d'un document.

Les deux sont invalidés **par TTL seul (10 min), volontairement pas sur le mtime** :
`facture.dbf` change à chaque facture émise, une invalidation sur fichier ferait
repayer le scan à presque chaque requête.

⚠️ **Le préchauffage périodique (`startCommercialIndexWarmer`) a été SUPPRIMÉ
le 07/12/2026** (phase 01 de l'audit perf inventaires,
`PHASE_01_SUPPRESSION_WARMER_COMMERCIAL.md`) : son scan DBF (~5 min par
société toutes les 8 min, **dans le process de l'API**) gelait l'event loop
pour tous les collecteurs d'inventaire, toutes sociétés confondues. Les index
se reconstruisent donc **à la demande**, au premier appel après expiration du
TTL — c'est l'utilisateur de l'espace commercial qui paie le scan (**188 s
mesurées en production**, 35 s en local : le partage réseau du VPS est 5× plus
lent). Assumé : le mode commercial est appelé à disparaître. **Ne pas
réintroduire de préchauffage dans le process de l'API.**

Mesures après refonte (local, index chaud) : dashboard **1,6 s**, factures **56 ms**,
CA **31 ms** — contre 137 s pour le seul dashboard à l'origine.

## API partenaire (`/api/public/v1`)

Accès externe **en lecture seule** aux articles, produits et clients d'une société,
pour un intégrateur (site marchand SITEC). Documentation destinée au prestataire :
`docs/API_PARTENAIRE.md` — **à mettre à jour en même temps que le code**, c'est le
contrat.

Ce routeur n'utilise ni `protect` ni `checkEntrepriseAccess` (ils supposent un
utilisateur interne avec cookie JWT) mais `apiKeyAuth` → `limiterDebit` →
`requireScope` → `chargerEntrepriseApi` (`middleware/apiKeyAuth.js`). CORS y est
ouvert (`origin: "*"`) mais **sans cookies** : l'authentification passe uniquement
par l'en-tête `X-API-Key`, il n'y a donc pas de requête authentifiée « à l'insu »
d'un navigateur tiers. Les clés sont gérées **en CLI seulement**
(`npm run apikey:list|create|revoke`), jamais par une page d'admin. Deux dimensions
comme en interne : `scopes` (`articles:read`, `clients:read`) × `entreprises`.

**Aucune route d'écriture ne doit être ajoutée ici** sans décision explicite.

**`artplus.dbf` — compléments article** (`services/artplusService.js`) : table
clé/valeur `{NART, INTITULE, CONTENU}`, **facultative** et **sans schéma imposé** —
les intitulés diffèrent par société (qc : 18 dont `02_nom_produit`, `06_groupe`… ;
sitec : 5 dont `01_DESIGN`). Le service ne code aucune liste en dur : il détecte un
**rôle** par convention de nommage (`ROLES`) et expose le dictionnaire réel via
`GET /:societe/attributs`.

Elle sert surtout à **regrouper les références en produits à variantes** (une
serrure en 5 couleurs = 1 produit, 5 NART) : clé = l'identifiant produit quand la
société en tient un (`01_n_produit` chez qc — unicité *vérifiée* au chargement, pas
supposée), sinon un slug du nom (tronqué à 80 caractères + empreinte, sans quoi des
produits distincts fusionnent). Chargement : qc 637 k lignes en ~2,8 s, sitec
~0,3 s ; cache TTL 10 min + invalidation mtime/taille.

**Contrat d'affichage voulu par le client (site marchand)** : `GET /articles` est
**replié par produit** — une ligne par produit, `_variantesNarts` donne les codes
des déclinaisons (`?grouper=0` pour la liste brute) ; `GET /articles/:nart` et
`/articles/gencod/:gencod` renvoient la référence **avec ses déclinaisons** dans
`_variantes` (absent s'il n'y en a pas). `/articles/export` reste **toujours
brut** : c'est un export de synchronisation, pas une liste de catalogue. Coût du
repli : ~120 ms à chaud sur les 100 k articles de qc, contre 9 ms sans.

⚠️ L'API restitue l'encodage DOS tel quel (voir « Règles DBF non négociables »).

## Listes de réappro (`demande_reappro`)

Une **liste de réappro** = un lot d'articles à aller chercher au dock, poussé par
quelqu'un et préparé par un opérateur sur le collecteur. Le modèle est
`DemandeReapproModel.js` (ex « demande magasin ») — il n'y a **pas** de collection
dédiée, on a étendu l'existant. Tout vit sous `/api/demande-reappro` + écran web
`/demandes-reappro` + écran mobile *Réappro ▸ Listes de réappro*.

C'est un module **distinct de `prep_commande`** (préparation de commande client) :
ne pas mélanger les deux, ils n'ont ni le même workflow ni les mêmes droits. La
permission est **`demande_reappro`** ; `analyse_reappro_admin` et `reapro` restent
acceptés en secours sur les routes (l'écran Analyse Réappro et les versions déjà
déployées de l'app mobile s'en servaient).

- `source` = `manuel` | `proforma` | `rapport` (+ `sourceRef` = NUMFACT). Index
  unique **partiel** sur `(entreprise, source, sourceRef)` limité à
  `source: "proforma"` : une proforma ne peut donner qu'une liste.
- **Réappro rayon** (mode mobile *Réappro ▸ Réappro rayon*) : **SANS ÉTAT**,
  comme le réappro libre — **aucune `DemandeReappro` n'est créée** (décision
  client du 23/10/2026, une première version qui créait une liste a été
  retirée). L'agent **choisit d'abord sa zone — dock ou magasin** (27/10/2026,
  mêmes tuiles que « Où ranger ? ») puis bipe le **QR / code-barres de
  l'étiquette du rayon** (l'étiquette encode le code du gisement **brut**, sans
  emplacement ; l'app tolère aussi « code|emplacement » des fiches de zone).
  `POST /mobile/rayon` (body `zone`, défaut `DOCK` — compat apps déployées)
  filtre sur **GISM2 si dock, GISM1 si magasin** (règle « rayon vide »
  partagée, `getArticlesRayonVide` + option `gism2`/`gism1` : S1 = 0, réserve
  S2..S5 > 0, meilleures ventes d'abord), avec
  `qteProposee` = `min(réserve, max(1, ceil(vteMoyMois)))` (formule du module
  réappro magasin) et les DEUX gisements par article — côté dock l'app met en
  avant `gism1`/`rayonMagasin` (destination), côté magasin
  `gism2`/`rayonDock` (où aller chercher). L'app déroule le
  parcours en local : pour valider une référence l'agent doit **la biper**
  (gencode tolérant aux zéros de tête, correspondance locale ; biper un autre
  article du rayon saute à sa ligne ; saisie NART en secours) puis saisit la
  quantité réellement prise — « Passer » reste direct. À la fin,
  `POST /mobile/rayon/transfert` écrit le `.dat` dans le
  `cheminExportInventaire` de la société (collect_sec), **nommé comme le
  réappro classique** : `stock.dat <nom du rayon>_<code rayon>` (même
  sanitisation que `exportReappro`), contenu figé NART(13)|QTE(8)|000.
  Rien n'apparaît dans les listes ni le suivi.
- **Où ranger ?** (mode mobile *Réappro ▸ Où ranger ?*) : consultation pure,
  sans état. L'agent choisit sa zone (dock/magasin, bascule rapide en haut
  d'écran), scanne un article (gencode/NART/référence, renvois GENDOUBL suivis
  vers la fiche active) et `POST /mobile/rangement` renvoie les DEUX
  emplacements + libellés du dictionnaire (`gism2`/`rayonDock`,
  `gism1`/`rayonMagasin`) — l'app met en avant celui de la zone choisie,
  rappelle l'autre en petit, et avertit si la fiche n'a pas de gisement.
- **Quantités décimales** (22/10/2026) : beaucoup d'articles se vendent au mètre —
  plus aucun `parseInt`/`Math.round` à l'unité sur une quantité, ni côté backend
  (helper `round3`, 3 décimales, dans les contrôleurs réappro/bipage/inventaire/
  contrôle/préparation/réception) ni côté app (helpers `parseQte`/`addQteChar`/
  `cleanQteText`/`fmtQte` de `format.js`, touche « , » sur les NumPad — vider =
  appui long sur ⌫). **Les `.dat` Stock XL acceptent AUSSI décimales et
  négatifs depuis le 29/10/2026** (précision client) : champ QTE(8) complété
  de zéros à gauche, « - » et « . » comptant dans les 8 caractères
  (`000001.5`, `00000-52`, `0000-1.5`) — formatage UNIQUE dans
  `utils/qteDat.js` (`fmtQteDat`), utilisé par les 10 générateurs de `.dat`.
  Ne plus jamais réintroduire un `Math.round` à l'écriture d'un `.dat`.
- Cycle : `en_attente` (« À faire ») → `en_cours` → `realisee` (« Terminé », même
  avec des écarts). L'ouverture pose un **verrou** (`operateur.user`) : la liste
  disparaît de l'écran des autres opérateurs jusqu'à ce qu'elle soit terminée ou
  **rendue** (`POST /mobile/:id/liberer`, réservé au porteur du verrou ou à un admin).
- Chaque ligne validée part immédiatement au serveur (`POST /mobile/:id/lignes`) :
  `quantitePrise`, `statutLigne`, `traiteAt`. Le **temps de réappro effectif** est
  le temps ACTIF : on cumule les intervalles entre lignes et on ignore les silences
  de plus de 3 min (`PAUSE_MS`). Sans l'horodatage par ligne il serait incalculable
  a posteriori — ne pas le retirer.
- `POST /mobile/:id/scan` résout un code **dans la liste** (NART, gencode ou
  REFER), puis via le catalogue. Un article du catalogue **absent de la liste est
  refusé (409)** — la liste est figée ; un code totalement inconnu renvoie 404 et
  l'app propose une saisie NART/REFER.
- Fin de liste → `PATCH /mobile/:id/realiser` : fichier de transfert `.dat` dans
  `collect_sec` (`demandeReapproTransfertService.js`, format `NART(13)|QTE(8)|000`,
  identique à la prépa). Aucune écriture DBF. ⚠️ **Le contenu de ce fichier est
  figé** (Stock XL le relit tel quel) : ne jamais y toucher. Seul son **nom** est
  paramétrable par liste — `nommageTransfert` = `gisement` (défaut historique) |
  `proforma` (le NUMFACT, défaut des listes importées) | `libre`
  (`nomTransfertLibre`), avec repli sur le gisement dès que le mode choisi ne donne
  rien. Le nom reste `tsf_reappro_mag_<societe>_<libellé>_<horodatage>.dat`.
- Les listes de plus de **15 jours** ne sont plus affichées
  (`FENETRE_JOURS_DEFAUT` dans le contrôleur, `?jours=0` pour tout l'historique).
  Constante de code : **aucune variable d'environnement** pour ce module.

**Statistiques préparateurs** : `GET /:dossier/stats?debut&fin` (onglet
« Statistiques » de l'écran, export Excel côté client). Par opérateur : nombre de
réappros, de lignes, prises/introuvables, unités, **temps effectif** (somme des
intervalles entre lignes, pauses > 3 min exclues) et **temps brut** (ouverture →
validation), plus la moyenne par ligne. Les listes préparées avant l'horodatage par
ligne sont comptées dans `listesSansTemps` au lieu d'être faussées à 0.

**Source proforma** (`reapproProformaImportService.js` +
`reapproProformaScheduler.js`, démarré par `server.js`) : toute proforma dont
l'**observation `proforma.TEXTE`** commence par « reappro » (casse/accents
indifférents) devient une liste. Mesuré sur QC : 1 147 documents depuis 2019, dont
**1 117 en ETAT 1** et seulement 29 en ETAT 2 — se limiter à l'ETAT 2 (celui de la
prépa de commande) raterait 97 % des réappros, donc on prend **tous les états sauf
les devis (3 et 4)**. `REPRES` donne le demandeur via `entreprise.vendeurs` (repli
« Vendeur 35 » quand l'onglet Vendeurs n'est pas renseigné). L'ERP ne purgeant
jamais ces tables, seules les proformas des **15 derniers jours** sont importées,
sinon le premier passage crée 1 147 listes. Clé d'unicité : société + NUMFACT. Une
liste encore « à faire » est resynchronisée si la proforma bouge, et supprimée si
la proforma n'est plus éligible ; **une liste ouverte par un opérateur n'est jamais
touchée**. Bouton « Importer les proformas » sur l'écran web pour forcer un tour
(`POST /:dossier/import-proformas`).
- La quantité demandée **n'est pas bornée au stock** (la disponibilité n'est pas
  contrôlée au dock) ; le stock reste affiché à titre indicatif.

## Réappro Mécalac (entrepôt → rayon)

Écran web `/reappro-mecalac` (menu **Terrain ▸ Réappro**), API
`/api/reappro-mecalac`, permission **`reapro`** (le même métier et le même
fichier de sortie que le réappro classique — aucun nouveau module de
permission). Le nom vient du client (l'entrepôt MECALAC de QC) ; le module est
**générique** : l'utilisateur choisit l'entrepôt source parmi **S2 à S5**,
nommés dans la fiche société (`mappingEntrepots`).

Parcours : choisir l'entrepôt → **Analyser** → retoucher la liste (quantités,
suppressions, ajout manuel par code-barres / NART / référence) → **Générer le
fichier**.

- **SANS ÉTAT** : rien en Mongo, comme le « réappro rayon » du collecteur. La
  liste vit dans la page et n'existe plus après la génération.
- **Critère de sélection = la règle maison**, simplement restreinte à l'entrepôt
  choisi : `S1 = 0` **et** `Sx > 0`, mêmes exclusions que
  `estAReapprovisionner` (articles techniques NART < 100000, renvois GENDOUBL,
  gisements hors rayon SAV/DOCK/STOP chez QC). Ne pas le faire diverger : la
  liste « rayon vide », l'indicateur de `performanceReapproService` et cet écran
  répondent à la même question.
- **Quantité proposée** : `min(stock Sx, max(1, ceil(vteMoyMois)))` — la formule
  du réappro magasin (couvrir ~1 mois de ventes sans promettre plus que ce que
  l'entrepôt contient). Décimales conservées (articles au mètre).
- Tri **meilleures ventes d'abord** (Σ|V1..V12|), limite 2 000 lignes par défaut
  (5 000 max) ; `tronque` dit au front que la liste est coupée.
- **Fichier** : `stock.dat reappro_<nom entrepôt>_<nom choisi>` (demande
  client — le réappro classique écrit « stock.dat reappro <nom> »), déposé dans
  le `cheminExportInventaire` de la société (collect_sec) ou sur le FTP quand la
  société est en `modeDepotDat = ftp`. Contenu figé `NART(13)|QTE(8)|000`, via
  `utils/qteDat.js` comme tous les autres `.dat`.

Services : `backend/services/reapproMecalacService.js` (sélection, formules,
contenu du `.dat`) ; le contrôleur ne fait que le dépôt et le nommage.

## Fiches papier : contrôle réception et préparation manuelle

Deux modules jumeaux, même forme (liste DBF → aperçu → PDF A4 paysage → suivi
léger des impressions en Mongo, **aucune écriture DBF**) mais deux règles
métier **opposées** :

| | `reception_manuelle` | `prep_commande_manuelle` |
|---|---|---|
| Source | `cmdref` / `cmdetail`, ETAT ≥ 4 | `proforma` / `prodet`, **ETAT = 2** |
| Entête | fournisseur, bateau, arrivée | **client** et **vendeur** (REPRES) |
| Quantités | **jamais imprimées** (comptage à l'aveugle) | **imprimées** (c'est l'instruction) |
| Case vide | Qté reçue / Écart / Observation | **CTRL** (qté réellement prise si écart) |
| Suivi | `FicheReceptionModel` | `FichePreparationModel` |

**Parcours de la fiche de préparation** : le PDF est découpé en deux sections
successives — **1 · DOCK** puis **2 · MAGASIN** — et l'on commence *toujours*
par le dock. Pour chaque article : `qteDock = min(qté demandée, S2)`, le reste
part au magasin (S1). Un article peut donc apparaître **deux fois**, avec la
quantité propre à chaque zone. La répartition et
l'ordonnancement (gisement, priorité de parcours) ne sont **pas redéveloppés** :
`preparationManuelleService` appelle `analyserProforma()` de
`services/preparationService.js`, celui de la préparation scannée.

⚠️ Le reliquat magasin n'est **pas** borné par S1 : si le stock total ne couvre
pas la demande, la ligne part quand même au magasin — l'agent la découvre au
rayon, la fiche ne l'annonce plus (voir les colonnes retirées ci-dessous).

**Colonnes de la fiche**, dans l'ordre : case à cocher, `NL`, `CODE` (NART, 6
caractères), `DÉSIGNATION`, `GENCODE`, `FOURNISSEUR`, `RÉF.`, `GISEMENT` (5
caractères), `RAYON` (le reste de la largeur), puis le trio de droite — `QTÉ
CDE` (ce que le client a commandé, toutes zones confondues), `À PRENDRE` (la
part de cette zone) et `CTRL` (la seule case vide). Ce trio ne change **jamais**
d'ordre : retirer `QTÉ CDE` rend la fiche illisible dès qu'un article est à
cheval — « à prendre 25 » sur une commande de 50 ne dit pas s'il en manque 25 ou
s'ils sont dans l'autre zone. La largeur totale est calée sur `CW` (`RAYON`
absorbe le reste) : toucher une largeur oblige à revérifier que les en-têtes
tiennent, `GISEMENT` était le plus juste.

⚠️ **Retirés le 10/09/2026 à la demande du client** : la colonne de repères qui
suivait `CODE` (`!` rupture probable, `>` article aussi à prendre dans l'autre
zone) et la colonne `DISPO`. Elles ne servaient pas sur le terrain. Les données
restent calculées (`manquant`, `autreZone`, `stockZone` dans
`preparationManuelleService`) et l'aperçu web garde sa colonne « Dispo zone » —
ne pas les réintroduire dans le PDF sans décision explicite. `FOURNISSEUR`
(nom résolu depuis `article.FOURN`) a été ajouté au même moment : au dock, les
arrivages sont rangés par fournisseur.

**Gisement** : la fiche article porte un code d'emplacement **par zone** —
`GISM2` = dock, `GISM1` = magasin. La colonne GISEMENT affiche celui de la zone
parcourue, et son libellé vient du **dictionnaire des rayons** de l'application
(`<TRIG>_dictionnaire_rayons.xlsx`, écran Données ▸ Dictionnaire des rayons),
interrogé sur le couple **code + emplacement** (`buildIndexRayons` /
`lookupRayon`). ⚠️ Le couple est obligatoire : chez QC, **53 codes existent aux
deux emplacements et 34 y portent un libellé différent** (`A_1` = « Ventilateurs
muraux » au magasin, « EPI GANTS » au dock). L'ancien fichier
`<TRIG>_gissement.xlsx`, indexé par code seul, ne sert plus que de **repli** pour
les sociétés sans dictionnaire. Ne pas afficher GISM1 sur une ligne dock : chez QC
les deux diffèrent presque toujours (dock `J_2` vs rayon `C_4`).
`analyserProforma` expose les DEUX jeux (code, libellé, sous-rayon, priorité) et
**ordonne chaque phase sur le gisement de sa zone** : le dock sur GISM2, le
magasin sur GISM1. **Règle de tri (décision client du 09/09/2026)** : la
`priorite` du dictionnaire l'emporte quand elle est renseignée ; à défaut — cas
de QC, où aucune ne l'est — les codes sont rangés dans l'ordre **naturel**
(`comparerCodeGisement` : découpage au premier `_`, allée en alphabétique,
repère en numérique). Un `localeCompare` brut donnait « A_1, A_10, A_11, A_2d »
et faisait redescendre l'allée à l'agent ; on obtient « A_1, A_2d, A_9, A_10 ». **L'app collecteur suit exactement le même
ordre** — elle trie sur les `ordreDock` / `ordreMagasin` calculés par le serveur
et affiche le gisement de la zone en cours ; ne jamais retrier côté mobile, les
deux supports divergeraient. Le repli reste l'ordre de la proforma (NL)
au dock, famille/fournisseur/désignation au magasin, quand le code n'est pas dans
le dictionnaire — cas de toutes les lignes tant que la société n'a pas de fichier
gisements.

⚠️ **Ne jamais arrondir les quantités à l'unité** : `prodet.QTE`, `article.S1`
et `S2` sont des `N(x.3)` et beaucoup d'articles se vendent au mètre (tuyau,
câble). Un `Math.round` transforme « prendre 38,5 m » en « 38 » ou « 39 ».
Le formatage se fait à 3 décimales, zéros de fin supprimés (`fmtNb` du service
PDF, `fmtQte` de l'écran) ; `fmtInt` reste réservé aux compteurs (nb de lignes,
d'articles, d'impressions).

La page d'en-tête ne porte **aucun compteur** (décision client) : ni nombre
d'articles, ni total à prendre, ni part dock/magasin, ni ruptures. Ces volumes
figurent sur le bandeau de chaque section, là où l'agent en a besoin.

## Colisage de la préparation scannée

En fin de préparation l'opérateur déclare un nombre de **colis / palettes /
longueurs** (`PreparationModel.colisage`). Ce nombre est repris sur le rapport
et dans l'email — c'est tout.

⚠️ Les **feuilles de colisage** (une A4 par unité, avec le contenu de son colis)
et la **répartition article par article** (`lignes[].repartitionColis`, écran
« Répartir les articles » du collecteur) ont été **retirées le 09/09/2026** à la
demande du client : seuls les compteurs sont conservés. Ne pas les réintroduire
sans décision explicite — le code correspondant (`ecrirePDFColisage`,
`listerUnitesColisage`, `construireLignesColisage`) a été supprimé, pas mis en
commentaire.

## Analyse Filiales

`backend/services/filialesService.js` est un **portage fidèle** du script Python
de référence `C:\Users\Support\Desktop\analyse_filiale\main.py` (algorithme
détaillé dans son `ALGORITHME.md`, journal d'exécution dans
`output/generate_analyse.log`, snapshots SQLite sous `~/Desktop/DATABASES/`). Les
classeurs produits par ce script **font foi** : une divergence est un bug, pas une
amélioration. Relire `main.py` avant de toucher `consolidate()`.

La consolidation part de **tous** les articles de la mère et cherche l'équivalent
dans chaque filiale, en **trois passes** dont chacune ne comble que ce que la
précédente a laissé vide (un rapprochement acquis n'est jamais écrasé) :

1. **NART** — le numéro de la MÈRE lu dans la fiche de la FILIALE, champ
   **`DESIFRN`**, partie avant le premier « - ». Repli **EXCLUSIF** sur `REFER` :
   uniquement si `DESIFRN` est vide. Périmètre réseau seul.
2. **GENCODE** — EAN-13 strict, périmètre réseau.
3. **GENCODE-HORS** — EAN-13 strict, assortiment complet de la filiale. C'est la
   passe la plus productive (chez QC elle rattrape ~8 900 articles).

Le **périmètre réseau** d'une filiale = les articles dont le fournisseur porte le
trigramme de la mère dans `fourniss.AD1` (jointure interne : sans fournisseur,
pas de périmètre).

⚠️ **Le champ est `DESIFRN`, pas `DESIGN2`.** `DESIGN2` n'existe pas dans les
bases MQ, KQ et SITEC, et il est vide chez WELDOM et DQ : le lire désactive la
règle et force toujours le repli sur `REFER`, ce qui accroche les mauvaises
fiches (SITEC 400045 porte `DESIFRN` « PISTOLET TYPE SQUELETTE PRO » et `REFER`
« 111499 » — le libellé fournisseur fait foi).

⚠️ **Le NART n'est JAMAIS une clé de rapprochement.** C'est une référence interne
à chaque société : QC et MQ partagent 16 569 numéros dont **3,7 %** seulement
désignent le même produit. La passe nommée « NART » rapproche le numéro de la
mère retrouvé chez la filiale, pas une égalité de numéros.

⚠️ **Ne pas relâcher le filtre EAN-13 strict** (treize chiffres, rien d'autre) :
le champ contient aussi « xxx », « * », « SLN » et de la notation scientifique.

Les fiches renvoyées (`GENDOUBL`) sont résolues vers leur fiche active avant
croisement, et une fiche mère renvoyée est **exclue** des passes gencode — sa
fiche active porte déjà le rapprochement.

**Export** — `GET /api/filiales/:reseau/export` (`filialesExcelService.js`)
reproduit `generate_excel()` : 12 colonnes fixes + 6 par filiale, bandeaux
fusionnés en ligne 1 (⚠️ le bandeau porte le **code** `HD`/`SIT`, l'en-tête le
**libellé** `WELDOM`/`SITEC`), couleurs ARGB sur 8 chiffres préfixées `00` comme
openpyxl, `freeze_panes = C3`, autofiltre `A2:…2`. Écriture **en flux** : 101 000
lignes × 36 colonnes, un classeur monté en mémoire n'y tient pas.

⚠️ Côté front, les cellules d'une ligne sont indexées par **libellé**
(`r.filiales["WELDOM"]`), pas par code, et le gisement est `r.GISEMENT`.

**Vérifier une modification** : comparer article par article contre
`analyse_filiale/output/Analyse_Filiales_QC_*.xlsx`, et les compteurs de passe
contre le log du script. Le service expose `rattrapages` (par passe et par
filiale) exactement pour ça. État au 11/09/2026 : 0 article mère perdu,
≥ 99,98 % de concordance par filiale.

## Carte des domaines fonctionnels

Repères pour situer un écran / un routeur. Les préfixes API sont sous `/api/`.

**Gestion (terrain)** — `stock` (recherche article), `inventaire` (zones,
progression, récap, suivi bipage, agents de l'inventaire, fiches de contrôle),
`localisation_inventaire` (où trouver un article, d'après les bipages
conservés), `reapro`,
`demande_reappro` (+ `reapro` pour **Réappro Mécalac**, entrepôt → rayon),
`proforma`, `ctr_commande`, `reception` + `reception_manuelle`,
`prep_commande` + `prep_commande_manuelle`, `envoi_cde_fournisseur`,
`ctrl_info_produit`, `releve`, `etiquettes`, `changement_prix`,
`historique_pachat`, `edition_promo`.

**Demandes de bipage vs suivi d'inventaire** — deux écrans de « suivi bipage »
coexistent et ne doivent pas être confondus : `/admin/suivi-demandes-bipage`
(module `bipage`) suit les **demandes envoyées aux collecteurs** depuis le web
— qui a bipé quoi, combien de lignes, en combien de temps — et vit avec les
documents `DemandeBipage` ; `/admin/suivi-bipage` (module `inventaire`) suit le
**comptage d'inventaire par zone**. Le premier est dans le dossier Terrain ▸
Bipage, le second dans Inventaire Zones.

**Conservation des bipages & Localisation inventaire (24/11/2026)** : la
réinitialisation d'un inventaire **ne purge plus** `InventaireCollecte` ni
`LigneBipage` — chaque session archivée garde ses lignes (seule la photo de
stock figé reste purgée, et « Annuler un inventaire » reste une table rase **de
sa session**). Conséquences : toute requête sur ces collections doit être
**bornée par session** (un filtre « entreprise seule » mélange les années —
audit appliqué le 24/11 : reprise de collecte, liste en-cours, `offlineId`
hors ligne, correction de ligne) ; « Tous les inventaires » du suivi bipage
cumule désormais réellement plusieurs années. ⚠️ Le bucket `session: null`
(collectes sans session active) n'est plus borné dans le temps. Ces données
alimentent le module **`localisation_inventaire`** (écran
`/admin/localisation-inventaire`, dossier Terrain, API
`/api/localisation-inventaire`) : taper un NART / doucher un gencod → les
zones où l'article a été bipé (inventaire au choix, « Localisation inventaire
2026, 2027… »), avec les 3 lignes bipées avant/après dans la même séquence
(`LigneBipage.ordre`) — les voisins physiques de rayon. Renommage du nom
d'affichage d'une session possible (jamais le slug du dossier).

**Vérification point rouge (module `verification_inventaire`, 24/11/2026)** :
dernière passe de l'inventaire — au papillonnage la quantité comptée est
écrite sur un scotch, au bipage un point rouge est collé après chaque scan ;
quand TOUTES les zones d'une **allée** sont contrôlées, un agent bipe les
scotchs sans point rouge (écran
`/admin/verification-point-rouge`, API `/api/verification-inventaire`,
version collecteur `VerificationPointRougeScreen` dans l'onglet Inventaire
de QcApp depuis le 25/11/2026 — même parcours des deux côtés). **Croisement
STRICT PAR ZONE depuis le 26/11/2026** (demande client, remplace le
croisement à l'allée entière) : parcours allée → **bip du QR du rayon**
(l'étiquette de zone — OBLIGATOIRE, `resoudreZoneAllee` le résout dans le
snapshot de la session : EAN principal, EAN de phase, « code|emplacement »,
code brut avec choix MAGASIN/DOCK) → bip des scotchs. Un article peut être à
**plusieurs endroits de la même allée** (scotch « 5 » en A_1 et « 3 » en
A_3) : le total de l'allée faisait mentir le verdict (faux écart 5 ≠ 8) et
la zone de l'ajout était désignée à la main. Trouvé à la bonne quantité dans
**ce rayon** → « conforme » **tracé** (`VerificationInventaireModel`, qui
porte désormais le rayon aussi sur les conformes) ; absent ou quantité
différente → **le scotch fait foi**, ligne de delta (négatif accepté) dans
`LigneBipage`, source **`verification`**, rangée en fin du **rayon bipé**.
Une app qui appelle encore `/verifier` sans zone reçoit un 400 explicite
(mise à jour requise). **L'allée** (`cleAllee`) = 1re lettre du code pour les
codes « lettre + repère » (`A_1` de QC, `B22` de DQ) — mais une zone au
préfixe de **2 lettres ou plus** (`DOCK_DQ`, `SAV`) est **sa propre allée**,
vérifiable dès qu'elle est contrôlée (constaté en prod le 26/11/2026 :
rangée dans « D » 1/50, `DOCK_DQ` contrôlée restait invérifiable).
⚠️ Ces lignes ne touchent **ni les fiches de contrôle
ni les `.dat` de zones** (aucune régénération/impression — `datFileName`
vide) mais comptent dans la feuille d'écarts, le récap/bilan
(`ecartsZonesService`) et l'intégration Stock XL ; elles sont filtrables dans
le Détail des bipages (provenance « Vérif point rouge », pastille rouge).

Les demandes de bipage se créent depuis une **proforma**, un **gisement**, un
**groupe** (famille d'articles), la liste **« rayon vide »** ou un panier manuel — une demande par gisement /
par groupe, pour que deux agents puissent se partager le travail. ⚠️ La sélection
par groupe passe par `bipageSelectionService.getArticlesParGroupes`, **pas** par
`getMagasinArticlesByGisements` du réappro : celui-ci ne retient que les articles
absents du rayon (S1 = 0 et stock > 0), ce qui est la question du réappro, pas
celle du comptage. Elle écarte les articles techniques (NART < 100000) et, par
défaut, ceux sans stock — chez QC le groupe `XXX` compte 13 000 références, dont
4 693 en stock : sans ce garde-fou la demande est inexploitable sur un collecteur.

⚠️ **Réappro et bipage ne posent pas la même question** (décision client du
10/09/2026) : le **réappro** remplit le RAYON — on cherche donc les articles à
`S1 = 0` avec du stock en **réserve `S2..S5`**, et on affiche le gisement du
**DOCK** (`GISM2` + son libellé), là où l'opérateur va chercher. Le **bipage**
est libre : on compte ce qu'on veut, **quel que soit le stock** ; sa sélection
par fournisseur est simplement triée par meilleures ventes (`tri=ventes`).
D'où le partage : la liste « rayon vide » vit sur l'écran **Listes de réappro**,
pas sur les demandes de bipage. Les deux écrans se servent du MÊME service
(`bipageSelectionService`), avec `emplacement` (MAGASIN/DOCK) qui ne change que
**l'affichage**, jamais le critère de sélection.

⚠️ **Les deux gisements d'un article** : `GISM1` = le rayon (emplacement
**MAGASIN**), `GISM2` = la réserve (emplacement **DOCK**). Leur libellé vient du
dictionnaire des rayons interrogé sur le couple **code + emplacement** — chez QC
le même code porte souvent deux noms différents (`D_2d` = « forêt métaux » au
magasin, `H_1` = « VIS AUTO ZN » au dock pour le même article). Les tableaux de
sélection affichent les deux, code en gras et libellé dessous.

La liste **« rayon vide »** (`getArticlesRayonVide`) répond à cette question :
quels articles sont **absents du rayon** (`S1 = 0`) alors qu'il reste du stock en
**réserve** (`S2..S5 > 0`) — soit il y a à descendre, soit le stock ERP est faux.
Elle est triée **meilleures ventes d'abord** (`Σ|V1..V12|`, la formule du réappro
local et de l'analyse réappro) : chez QC 1 906 articles sont concernés, l'ordre
alphabétique n'y servirait à rien. L'utilisateur coche ce qu'il veut et la
sélection part en UNE demande via `/panier`, dont le **libellé est désormais
paramétrable** — sans quoi l'agent lirait « Sélection manuelle » sur son
collecteur. Les articles **renvoyés vers un autre code** (`GENDOUBL` rempli)
sont écartés de toutes ces listes et comptés à part : faire biper un code que
l'ERP n'utilise plus n'a pas de sens.

**Communication** — `mailing` (campagnes clients par blocs, segments,
automatisations, stats d'ouverture/clic, désinscription), `communication_client`
(catalogue nouveautés), `assistant_ia` (chat OpenAI cadré sur les données société
via outils lecture seule, SSE), `veille` (rapports d'actualité hebdomadaires
générés par l'IA, personnels), `mediatheque` (banque d'images/HTML en GridFS avec
lien public `/api/mediatheque/public/<slug>` **sans auth** — les clients mail
chargent les images de signature sans cookie ; le slug est figé à la création
pour ne jamais casser les signatures, le HTML/SVG est servi avec CSP `sandbox`).

**Données (admin)** — `client`, `commandes`, `facture`, `bipage`, `concurrents`,
`inventaire_proforma_admin`, `fiches_controle_admin`, `reception_suivi_admin`,
`suivi_entrees`, `resa_entrees`, `export_gisements_admin` (+ dictionnaire des
rayons).

**Commerciaux** — `commerciaux_outils` (boîte à outils, 1er outil : Top Ventes).

**Analyse** — `commerciaux_admin`, `filiales_admin`, `reappro_local_admin`,
`debit_comptant_admin`, `gencod_doublons_admin`, `analyse_ca_admin` (13 onglets,
générateurs dans `services/analyseCa/`), `analyse_ca_mensuelle_admin`
(restitution intégrale des classeurs Excel mensuels, un par société et par
mois). ⚠️ Les fichiers des écrans Analyse CA (jour) et Analyse CA mensuelle
viennent du **serveur FTPS « robot-documents »** (192.168.0.252 / 202.22.228.91
port 2121, FTPS explicite, certificat auto-signé), synchronisés vers
`backend/.cache-ftp` par `services/ftpDocumentsService.js` (TTL 5 min, le cache
accumule l'historique). **Seule source — aucun repli Rcommun** (décision
client) ; identifiants EN DUR, pas de variable d'env.
`stats_commerciaux_admin` (écran `/admin/stats-commerciaux`) lit le dossier
FTP `stats_commerciaux/` : classeurs `stats_<TRIG>.xlsx` (une ligne par client
avec sa colonne `Commercial`, feuille GLOBAL seule parsée — ignorer les
`stats_<slug>_<TRIG>_<date>.xlsx`, format ancien sans marges mensuelles).
⚠️ « MAGASIN » y est un pseudo-commercial (comptoir) exclu par défaut des
comparaisons ; les % du fichier sont des CHAÎNES (« 12.66% », « ↑ 1% »), les
évolutions sont recalculées depuis N/N-1.
`analyse_stock_admin` (écran `/admin/analyse-stock`) lit le dossier FTP
`analyse_stock/` : classeurs mensuels `analyse_stock_<trig>_MM_AAAA.xlsx`
(même nommage que l'analyse CA mensuelle). Deux feuilles : « Recap stock »
(répartition par code filtre + évolution 12 mois de 5 indicateurs) et
« total stock » (une ligne par article, 24 colonnes). ⚠️ `surtock` [sic] est
une VALEUR en XPF (part excédentaire), `DEPREC` un % de dépréciation,
`Taux marge` un ratio, et le « code filtre » du récap = PREMIÈRE lettre du
CODTAR ; la feuille articles (46 k lignes chez QC) n'est jamais renvoyée
brute — synthèse agrégée côté serveur + explorateur filtré/trié/paginé
serveur (`analyseStockService.js`).
`performance_dock_admin`,
`analyse_reappro_admin`, `collecteurs_admin`, `rapport_tgc` (déclaration fiscale
mensuelle), `balances_clients`, `derniere_facturation_admin` (dernière facture
par client), `frequentation_admin` (plages horaires de passage
en caisse).

**Administration** — `dashboard_admin`, `users_admin`, `entreprises_admin`,
`infobulles_admin` (organisation du menu), `smtp_admin`, `ticket_infodis`
(tickets d'intervention au prestataire réseau Infodis : création + email en
mode test par défaut, date confirmée par le prestataire, saisie du temps =
archivage, qui DÉBITE le contrat d'heures actif — tranches de 50 h
renouvelables, `ContratInfodisModel`, compteur réservé aux demandeurs ; `ticket_infodis_presta` est l'accès du COMPTE INFODIS seul —
écran `/prestataire/tickets`, routes `/api/tickets-infodis/presta/*`, aucune
autre donnée ; ⚠️ aucun scoping société sur ces routes, exception assumée).

**Master report** — socle de configuration interne éditable (`config_rapports`,
hub `/admin/config-rapports`, modèles sous `backend/models/masterConfig/`, seeds
sous `backend/data/masterConfig/`). Les modules TGC, balances et communication
client en sont issus.

**Abonnements aux rapports** — `/api/report-subscriptions`, registre des rapports
envoyables dans `backend/config/reportRegistry.js`. ⚠️ Voir « Tâches de fond » :
le planificateur n'est pas branché.

## Menu et sidebar

Trois couches, à ne pas confondre :

1. **Catalogue** — `frontend/src/config/menuConfig.js` : liste des
   onglets disponibles, libellés, icônes, infobulles par défaut, et les helpers
   `getMenuCatalog`, `getDefaultLayout`, `buildSidebar`. C'est du **code** ; un
   nouvel écran s'y déclare.
2. **Organisation globale** — `MenuLayoutModel` (singleton `scope: "default"`) :
   dossiers ordonnés, rangement des onglets, onglets masqués. Édité par l'admin en
   drag & drop sur `/admin/infobulles` (`@dnd-kit`). C'est la **source de vérité**
   de l'affichage ; repli sur `getDefaultLayout()`. Un nouveau module non rangé
   tombe en « Non classé ».
3. **Organisation personnelle** — `UserMenuLayoutModel` (un doc par utilisateur,
   flag `useCustom`) : chaque utilisateur peut réorganiser SA sidebar via
   `/mon-menu`, sans impacter les autres — dossiers et sous-dossiers compris.

**Dossiers et sous-dossiers** (10/09/2026) : l'arborescence est stockée **à plat**
— chaque dossier porte la `key` de son `parent` (null = racine), et l'ordre du
tableau `chapitres` est l'ordre d'affichage, en profondeur d'abord. À plat plutôt
qu'imbriqué : pas de schéma Mongoose récursif, et les documents antérieurs (sans
`parent`) restent valides tels quels. **Profondeur maximale 2** (dossier >
sous-dossier), appliquée des deux côtés — `PROFONDEUR_MAX` dans
`menuLayoutController.js` (serveur, qui recale aussi les parents inconnus, les
cycles et l'ordre) et dans `MenuBoard.jsx` (le bouton « sous-dossier »
n'apparaît qu'au niveau 1). `buildSidebar` remonte l'arbre : un dossier n'est
rendu que s'il lui reste un onglet visible **ou** un sous-dossier visible, et les
sous-dossiers s'affichent **après** les onglets du dossier.

⚠️ **La sidebar s'ouvre entièrement repliée** (décision client) : l'état des
dossiers ouverts n'est plus persisté en localStorage — le retenir rouvrait la
moitié du menu à chaque démarrage. C'est le **champ de recherche** sous le switch
Défaut/Perso qui sert de chemin rapide : il aplatit tout le menu, filtre sans
accent ni casse (tous les mots saisis doivent être présents) et affiche le
chemin du dossier sous chaque résultat.

**Menu par défaut** : `getDefaultLayout()` calque la structure du code, plus un
dossier **« Terrain »** écrit à la main (`DOSSIER_TERRAIN`) qui regroupe le
travail au collecteur en quatre sous-dossiers — Réappro, Préparation de commande,
Réception de commande, Bipage. Chaque sous-dossier porte à la fois l'écran qui
**crée** les demandes envoyées à l'app mobile et celui qui **suit** ce qui est en
cours. Les onglets qu'il contient sont retirés de leur chapitre d'origine (sinon
ils sortiraient deux fois). ⚠️ Ce défaut ne s'applique QUE si aucun `MenuLayout`
n'existe en base : sur une instance déjà configurée, l'admin doit cliquer
« Recharger le menu par défaut » sur `/admin/infobulles` (recharge l'éditeur sans
rien écrire) puis « Enregistrer l'organisation ».

`<ModuleRoute module="…">` s'appuie sur `PATH_MODULE_MAP` de
`frontend/src/config/adminModules.js` ; `<PrivateRoute>`, `<TeamRoute>`,
`<CommercialRoute>`, `<AccueilRoute>` complètent le gardiennage.

Si un lien de sidebar « manque » alors qu'il est bien dans le DOM, suspecter
`max-height` / `overflow` avant les permissions.

## Temps réel (chat, tâches, équipes, notifications)

`server.js` crée un serveur HTTP + Socket.IO sur la **même origine** que le REST ;
`io` est exposé aux contrôleurs via `req.app.get("io")`.

`backend/socket/chatSocket.js` authentifie chaque socket par le cookie JWT (web)
**ou** un token dans le handshake (app mobile). Salons : `global`, `team:<id>`,
`task:<id>`, plus un salon **personnel** `user:<id>` jamais quitté, qui porte les
notifications ciblées (message non lu, nouvelle tâche) et alimente les badges de la
sidebar. La présence (en ligne / actif / absent / occupé) est tenue **en mémoire**,
seul `lastSeenAt` est persisté.

Non-lus : `User.chatSeenAt` / `User.tasksSeenAt` + `/api/notifications`. Les
discussions de l'espace équipe sont dans `ConversationModel`, les pièces jointes en
GridFS.

**Redémarrer le backend après toute modification du socket.**

## Tâches de fond

Démarrées dans `server.js` :

| Tâche | Rôle |
|---|---|
| `startInventaireWatcher()` | Surveille le partage `.dat`, génère le PDF de fiche de contrôle et l'imprime (SumatraPDF via `pdf-to-printer`). **Ne démarre pas si `RCOMMON_STOCK_ROOT` est défini** (= prod VPS) ; surcharge par `RUN_FICHE_WATCHER`. |
| `startMailingScheduler()` | Envoi des campagnes par lots (25/h). |
| `startAiSnapshotScheduler()` | Snapshots de ventes pour l'assistant IA. |
| `startMeteoScheduler()` | Contexte météo de l'écran Fréquentation. |
| `startReapproProformaScheduler()` | Import horaire des proformas « reappro ». |
| `startVeilleScheduler()` | Génération hebdomadaire des rapports de veille. |

⚠️ **`startReportScheduler()` (`services/reportScheduler.js`) existe mais n'est
appelé nulle part.** Les abonnements aux rapports ne partent donc jamais tout
seuls, alors que l'écran laisse penser le contraire. Le brancher ou retirer
l'écran, mais ne pas laisser l'ambiguïté.

**Impression en production** : le backend est un VPS Ubuntu qui ne peut pas
imprimer. C'est `npm run print-agent` (`backend/printAgent.js`), lancé sur le poste
`192.168.0.250` qui a le Rcommun **et** l'imprimante, qui porte le watcher. Il se
connecte au **même** MongoDB Atlas.

**Poste Localisation HORS LIGNE** (15/12/2026, dossier `poste-localisation/`) :
application Electron autonome pour un poste SANS internet mais avec les
partages (`Bases`, `Rcommun\STOCK`). Elle émule les routes
`/api/localisation-kiosque/*` en local : catalogue/fiche/photos/dictionnaire
lus EN DIRECT sur les partages (services DBF du backend, bundlés par esbuild
— source unique), bipages lus depuis des **snapshots** déposés par le
print-agent (`services/localisationOfflineExportService.js`, toutes les
15 min quand l'inventaire bouge, racine `LOCALISATION_OFFLINE_DIR` sinon
`<partage STOCK>/localisation_offline` ; CLI
`backend/scripts/exporterLocalisationOffline.js`). ⚠️
`poste-localisation/src/bipagesLocaux.mjs` est le MIROIR en mémoire de
`localisationInventaireService` : toute évolution du service Mongo doit y
être reportée. Les extractions « pures » faites pour ce bundle
(`zonesResolutionService`, `resolutionArticleService`,
`localisationAssisteeService`, `utils/photosArticles`) ne doivent JAMAIS
importer un modèle mongoose. Build : `cd frontend && npm run build` puis
`cd poste-localisation && npm run dist` (installeur NSIS) ; config du poste
dans `config.json` (voir `config.exemple.json`).

**DESTINATION du dossier d'inventaire, choisie à l'initialisation** (11/11/2026) :
`InventaireZoneSession.destination` vaut `rcommun` (défaut — partage STOCK,
`config.sharePath` / `STOCK_SHARE_PATH`) ou `collect_sec` (le
`cheminExportInventaire` de la société, pour celles qui n'ont pas de partage
STOCK). Radios dans la modale « Initialiser un inventaire ».

⚠️ **On stocke le MODE, jamais un chemin absolu** : le même Mongo sert au poste
de dev (Windows UNC) et au VPS (Linux, montages), donc la racine est recalculée
à chaque usage par `racineInventaire(destination, entreprise)` puis passée à
`getInventaireDirs(slug, racine)`. `session.dossierDat` reste **indicatif**
(affichage/trace) — ne jamais s'en servir pour écrire ou scanner. Les **six**
endroits qui recalculent cette racine doivent rester alignés, sinon un .dat
atterrit dans un dossier que le watcher ne lit pas : init / dépôt mobile
(`resoudreDossierDepot`) / watcher (`tickOnce`, qui charge désormais
l'entreprise AVANT de calculer la base) / « Annuler » / ZIP local /
« Recommencer la zone ». Les fonctions de **recherche** d'un fichier existant
(`resoudreCheminPdf`, `resoudreCheminDat`) balaient au contraire **toutes** les
racines de la société (`racinesInventaire`) : elles n'ont pas à connaître la
destination, et les inventaires antérieurs à ce choix restent trouvables.

⚠️ **Le FTP n'est PAS une destination** (arbitrage du 11/11/2026). Le watcher
lit un système de fichiers (`fs.readdirSync`) : un inventaire vivant uniquement
sur le FTPS ne produirait ni `FicheControle`, ni `LigneBipage`, ni impression, ni
récap de zone, ni feuille d'écarts. En faire une vraie destination suppose de
déplacer la génération de la fiche du watcher vers `effectuerDepot` (qui a déjà
le cumul de la zone) — non fait, et l'enum ne l'accepte pas.

**L'agent d'impression suit la destination** : `tickOnce` boucle sur les
sessions actives, charge l'entreprise puis recalcule la racine — il scanne donc
`collect_sec/<slug>/` aussi bien que `STOCK/<slug>/`, et les fiches sortent
automatiquement dans les deux cas. Chez QC c'est gratuit : `cheminExportInventaire`
= `\\192.168.0.250\Rcommun\STOCK\collect_sec`, le **même partage** que l'agent
lit déjà, et le `.env` du poste d'impression ne définit pas `RCOMMON_STOCK_ROOT`
(le chemin stocké est utilisé tel quel). Seule condition : que le poste de l'agent
accède au dossier d'export de la société.

**Miroir FTP des inventaires par zones** (29/10/2026) : chaque inventaire a un
dossier de RÉFÉRENCE `inventaire/<TRIG>/<slug>/` sur le FTPS robot-documents
(`services/inventaireFtpService.js`, chemin stocké dans `session.dossierFtp`),
alimenté au dépôt mobile (.dat) et par le watcher (.dat final + PDF). ⚠️ Le
dossier de dépôt local reste le **flux opérationnel** (watcher → FicheControle +
LigneBipage + impression) : les écritures FTP sont best-effort et ne bloquent
jamais le terrain ; « Annuler » supprime aussi le dossier FTP. **Activable par
société** depuis le 11/11/2026 — `Entreprise.miroirFtpInventaire` (case à cocher,
onglet Chemins de la fiche société), **défaut `true`** = comportement historique ;
le helper `miroirInventaireActif()` ne coupe le miroir que sur un `false`
explicite, pour qu'un `select` partiel ne le désactive jamais par accident.
Indépendant de `modeDepotDat` (qui ne concerne que les .dat réappro / bipage /
prépa). ⚠️ Tout `populate`/`select` d'entreprise sur un chemin d'inventaire doit
inclure `cheminExportInventaire` **et** `miroirFtpInventaire` (les trois de
`inventaireCollecteController` les portent) : un champ absent fait silencieusement
retomber la racine sur le partage STOCK.
« Enregistrer en local » = `GET /api/inventaires-zones/:id/dossier-zip[?sessionId=]`
(fusion FTP + dossier de dépôt, ZIP streamé — archiver v8 : `new ZipArchive(...)`,
plus d'export par défaut), bouton sur l'écran Progression + historique ; il
interroge le FTP **même miroir coupé** (un inventaire plus ancien peut y être
archivé, la lecture est sans effet de bord).

Depuis le web on **ne réimprime plus à distance** : l'écran Fiches de contrôle
propose l'**aperçu** et le **téléchargement** du PDF
(`GET /api/fiches-controle/:entrepriseId/:id/pdf[?download=1]`), et l'utilisateur
imprime depuis son poste. Le PDF est **regénéré à la volée** (`assurerPdfFiche`)
quand il n'est plus sur le partage — d'abord depuis le .DAT, sinon depuis les
`LigneBipage` déjà stockées : l'aperçu fonctionne donc même depuis le VPS, qui
n'a pas toujours accès au Rcommun. Le drapeau `FicheControle.reprintRequested`
reste traité par l'agent local, mais plus aucun écran ne le pose.

## Clients mobiles

- **`test-app-qc/QcApp`** — application collecteur (Expo / React Native 0.81,
  socket.io-client, expo-sqlite). **Dépôt git séparé**, exclu de ce repo par
  `.gitignore`. C'est elle qui gère le scan/collecte d'inventaire par rayon, le
  bipage, les listes de réappro et la messagerie — pas l'application web.
- Endpoints qui lui sont dédiés : `/api/demande-reappro/mobile/*`,
  `/api/demande-bipage/mobile/*`, `/api/reception-suivi/mobile/*`,
  `/api/inventaires-collecte`, `/api/bipage-collecte`, `/api/collecteurs`,
  `/api/app-release` (`GET /current` est **public** : page d'installation).
- **Inventaire HORS LIGNE** (29/10/2026) : l'agent télécharge EN LIGNE une
  image de la base articles (`GET /api/inventaires-collecte/catalogue-offline/
  :entrepriseId`, texte `NART|GENCOD|GENDOUBL|DESIGN`, ~6 Mo chez QC →
  SQLite local `offlineInventaire.js`), bipe ses zones sans réseau (écran
  `InventaireOfflineScreen`, résolution locale zéros de tête tolérés), les
  dépose SUR LE COLLECTEUR, puis les renvoie à la reconnexion
  (`POST /api/inventaires-collecte/depot-horsligne`, **idempotent par
  `offlineId`**) — même chaîne que le dépôt en ligne (cœur partagé
  `effectuerDepot` : .dat partage + miroir FTP + phase bipage). Après l'envoi
  complet, l'app PROPOSE d'effacer l'image locale (jamais d'office).
- **L'app de scan réception est un client RN sur un autre backend** ; le Mongo est
  un Atlas cloud partagé. Le vérifier avant de conclure qu'un correctif ne marche
  pas.
- L'app vise `robot-nc.com`, dont la **base Mongo est différente** de celle du
  poste de dev (même `JWT_SECRET`). L'adresse du serveur est modifiable sur l'écran
  de connexion.

## Conventions de code

**Backend** — routes → contrôleurs → services :

- `backend/routes/*Routes.js` câblent les chaînes de middleware (presque toujours
  `protect` en premier, puis `checkEntrepriseAccess` / `checkModuleAccess`).
  Plusieurs routeurs définissent des tableaux de gardes réutilisables
  (`const read = [protect, checkEntrepriseAccess, checkModuleAccess(MODULE, "read")]`).
- `backend/controllers/*Controller.js` sont **minces**, enveloppés dans
  `asyncHandler` ; les erreurs remontent à `notFound` / `errorHandler`. Ce contrat
  n'est pas tenu sur les plus gros modules (réception : 3 226 lignes) — ne pas
  aggraver.
- `backend/services/*` portent la vraie logique : cache DBF, génération
  Excel/PDF (`exceljs`, `pdfkit`), envoi de rapports, construction de chemins
  (`utils/*Paths.js`).
- Un nouveau routeur doit être **importé ET monté** (`app.use()`) dans
  `backend/server.js`, sous `/api/...`.
- ESM (`"type": "module"`) : `import`/`export`, et `__dirname` dérivé de
  `path.resolve()`.

**Frontend** — React 19 (CRA) + Redux Toolkit + RTK Query :

- Un seul store (`frontend/src/store.js`) ; tout le HTTP passe par `apiSlice.js`
  (RTK Query, un `injectEndpoints` par slice de feature dans
  `frontend/src/slices/*ApiSlice.js`). Ajouter les nouveaux tags de cache au
  tableau `tagTypes` d'`apiSlice.js`.
- Slices d'état non-API : `authSlice`, `entrepriseGlobalSlice` (société
  sélectionnée — un sélecteur **global** dans le header remplace progressivement
  les sélecteurs par module), `inventaireSelectionSlice`.
- Le routage est dans `frontend/src/index.js`. Écrans dans `screens/user/`,
  `screens/admin/`, `screens/commercial/`.
- `BASE_URL` (`frontend/src/constants.js`) vaut `""` : l'app suppose la **même
  origine** (proxy en dev, Express servant le build en prod).
- Les variables `--admin-*`, `color-scheme: dark` et `option{}` sont définies
  **globalement** dans `index.css`. ⚠️ collision de la classe globale `.info-card`
  (fond blanc) → scoper.
- ⚠️ `frontend/src/setupProxy.js` est indispensable : le champ `proxy` de
  `package.json` ne relaie pas les requêtes de navigation (`Accept: text/html`), ce
  qui casse `window.open("/api/...")`. **Redémarrer le front après toute
  modification de ce fichier.**

## Pièges connus et dette identifiée

Détail complet et priorisation dans `docs/AUDIT_APPLICATION.md`.

- **Registres de permission désynchronisés** (3 sources, 6 clés divergentes) —
  §3.1. Vérifier les trois fichiers avant de conclure qu'un droit « ne marche pas ».
- **`backend/routes/InventaireRoutes.js` ne contient plus les routes
  d'inventaire** : depuis le commit `7c5bf4f` (09/07/2026) c'est un clone des
  routes de zones. `/api/inventaires` et `/api/inventaires-zones` servent donc les
  mêmes routes avec deux politiques d'accès différentes, et
  `backend/controllers/inventaireController.js` (1 052 lignes) est orphelin. Les
  écrans concernés ne sont plus dans le menu — §3.2.
- **Deux routeurs montés sur `/api/filiales`** (`fillialeRoutes.js` = comparatif
  par article ; `filialesRoutes.js` = analyse réseau DQ/QC/LD). Ça ne marche que
  parce que leurs formes d'URL ne se recouvrent pas — §3.3.
- **Code mort** : `AdminProformaScreen.jsx`, `AdminDoublonsGencodeScreen.jsx`,
  `frontend/src/utils/api.js` (utilise `NEXT_PUBLIC_*`, jamais exposé par CRA),
  `/api/dashboard/*` sans consommateur web — §3.4.
- **`exemple.env` ne suffit pas** à monter une instance — §3.5.
- **Aucun test.** Les fonctions pures à fort enjeu (calcul TGC, format `.dat`,
  `assertGrantWithinScope`, périmètre commercial) n'ont aucun filet.
- **Pas de limitation de débit sur `/api/users/login`** (`limiterDebit` n'existe
  que pour l'API partenaire).
- **États des documents** : les pastilles proforma/facture/commande/réservation
  viennent des `mappingEtats*` de la fiche société — **jamais de libellés en dur**.
  `mappingEtatsFacture` est vide partout.

## Notes

- Les `.dbf` sont ignorés par git ; ceux de `backend/data/` sont des échantillons
  locaux.
- Email via `nodemailer` (`backend/utils/sendEmail.js`). La configuration SMTP est
  surchargeable en base : **module > global > `.env`** (écran `/admin/smtp`,
  périmètres dans `backend/config/smtpScopes.js`, miroir front
  `frontend/src/config/smtpScopes.js`).
- ⚠️ Garde-fous d'envoi : les tests de mailing ne doivent atteindre que
  `communication@` / `support@quincaillerie.nc` et `krysto.contact@gmail.com`,
  **jamais la base clients**. Le module Envoi Cde Fournisseur est en **mode test
  par défaut** (piloté par société dans l'UI).
- Uploads : GridFS (avatars, documents de tâches, exécutables) et `uploads/` pour
  les fichiers temporaires ; `multer` est utilisé par 13 routeurs.
