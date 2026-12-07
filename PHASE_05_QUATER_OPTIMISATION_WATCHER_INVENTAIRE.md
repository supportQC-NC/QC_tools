# Phase 05 QUATER — Optimisation et sécurisation du watcher d'inventaire

**Date** : 07/12/2026 · **Fichier de code modifié** : `backend/services/inventaireWatchService.js` (+127/−36) — **unique**. Aucun contrat API, aucune route, aucun écran, aucune règle métier, aucun TTL/intervalle changés. Rien n'est commité ni déployé ; aucune action en production ; tests sur fixtures locales uniquement (données de test bouraïl créées puis supprimées, zéro lecture massive sur les partages de prod).

---

## 1-2. Diagnostic et architecture réelle

**Rôles prévus** : le VPS (`server.js`) sert l'API et NE démarre PAS le watcher quand `RCOMMON_STOCK_ROOT` est défini (message « Watcher fiches NON démarré… » — observé en prod) ; l'**agent local** (`printAgent.js`, poste 192.168.0.250, imprimante + Rcommun en local) porte la surveillance et l'impression. Surcharge : `RUN_FICHE_WATCHER` ; impression : `FICHE_AUTOPRINT` (**défaut TRUE**) ; intervalle : `FICHE_WATCH_INTERVAL_MS` (5 000 ms) ; racine : `STOCK_SHARE_PATH`.

**Cause confirmée de l'anomalie B** : un **troisième point de démarrage** existe — `POST /api/fiches-controle/watch/start` → `demarrerSurveillance` → `startInventaireWatcher()` **sans aucune vérification du rôle de l'instance**. Le bouton « Démarrer » de l'écran Fiches de contrôle l'appelle (`toggleWatch`) : l'instance qui reçoit la requête est **le VPS** → il scanne `/mnt/rcommun/STOCK` (SSHFS) toutes les 5 s avec des appels **synchrones**. Les deux logs contradictoires s'expliquent : le refus au boot, puis le démarrage par la route. Le statut interrogé (15 s) reflète l'instance backend (le VPS), jamais l'agent local — l'utilisateur croit piloter l'agent, il pilote le VPS.

**Conséquences du watcher sur le VPS** (au-delà des gels) : `autoprint` étant true par défaut, si le `.env` du VPS ne le force pas à false, le VPS **participe à la course de réservation** (verrou atomique Mongo session+datFileName) ; quand il gagne, il génère fiche + PDF + LigneBipage correctement **mais son impression échoue** (pas d'imprimante) — l'agent local voit ensuite « déjà traité » : **la fiche ne sort pas sur l'imprimante automatiquement** (elle reste imprimable depuis l'écran). Pas de perte de données, mais un raté d'impression silencieux possible. Il exécute aussi `traiterReimpressions` (et les « réimprime » en échec). La protection existante `scanManuel` (refus si `!intervalHandle`) est **contournée** dès que la route a démarré le watcher : `intervalHandle` existe alors sur le VPS.

**Cycle (toutes les 5 s)** : sessions actives (COLLSCAN connu, phase index à venir) → par session : `Entreprise.findById` + `readdir` racine + `readdir` par sous-dossier non réservé → par `.DAT` : résolution de zone (1-2 requêtes `Zone`), rangement (`deplacerVers`), `stat`, verrou `FicheControle` (findOne + create/updateOne conditionnel — **anti double-traitement inter-processus, vérifié solide**), relecture des collectes (find+populate), `LigneBipage` deleteMany+insertMany, PDF, impression, `findOneAndUpdate`, éventuel `session.save()` de phase (le P1-7 connu, non touché ici), miroirs FTP best-effort → puis `FicheControle.find({reprintRequested})` (COLLSCAN connu).

**Verrouillage inter-processus** : uniquement le verrou Mongo ci-dessus — il empêche le double-TRAITEMENT d'un même fichier, pas la double-LECTURE des dossiers ni les courses de `deplacerVers` (voir §7 concurrence).

## 3. Causes confirmées / hypothèses

**Confirmées** : les 5 accès synchrones listés (+ `copyFileSync`/`unlinkSync`/`mkdirSync` de `deplacerVers` et `imprimerPdf`, `rmSync` des PDF temporaires) traversaient le SSHFS en gelant l'event loop ; démonstration au banc (fs ralenti à 25 ms, cache articles préchauffé) : **p99 d'event loop pendant un cycle 1 063 → 92 ms, p95 91 → 25 ms** à code métier identique. Le démarrage VPS par la route est confirmé par lecture (contrôleur sans garde). **Hypothèse restante** : la part exacte du watcher dans la fenêtre 2 de prod (p99 786 ms / max 3 917 ms) — compatible avec nos mesures (chaque `readdir`/`stat` SSHFS = un gel de sa latence ; un cycle = 1 + N readdir + stats), mais la nouvelle instrumentation `[WatchInv]` le chiffrera précisément en prod. Le max 10 s du scan article (10 007 ms) reste multi-causes possibles (gel + GC + SSHFS) — à relire avec `[WatchInv]` corrélé à `[InstrInv]`.

## 4-5. Modifications (toutes dans `inventaireWatchService.js`)

1. **Asynchronisation complète du chemin du cycle** (`fs.promises`) : `readdir` racine et sous-dossiers, `stat`, `readFile` du `.dat`, `deplacerVers` (mkdir/unlink/copyFile/unlink — passée async ; consommée uniquement dans ce fichier, vérifié), `imprimerPdf` (copyFile/unlink), `rm` des PDF temporaires. **Plus un seul `fs.*Sync` dans le service** (vérifié par grep). Conservés à l'identique : ordre racine-puis-sous-dossiers, traitement **séquentiel** fichier par fichier (`no-await-in-loop` maintenu — aucun parallélisme ajouté sur le partage), règles de sélection (`estFichierDat`, exclusion des `.pdf`), dossiers réservés, gestion ENOENT (« dossier absent = normal »), codes/messages d'erreur, verrou Mongo, règles de reprise, intervalle 5 000 ms. L'équivalence `existsSync+unlinkSync(try vide)` → `unlink().catch(()=>{})` est exacte (supprimer si présent, ignorer l'échec, l'écrasement est retenté par la copie).
2. **Instrumentation agrégée `[WatchInv]`** : par cycle — durée totale, sessions, dossiers, fichiers examinés/traités, temps fs / Mongo / PDF / impression (chronos posés autour des opérations existantes), compteur cumulatif de **cycles sautés** (tick refusé car un passage court encore — le signal « le cycle déborde »). Anti-saturation : une ligne par cycle actif ou > 2 s, sinon un résumé toutes les 10 min. L'event loop p50/p95/p99/max est déjà couvert par la sonde `[InstrInv]` du serveur ; sur le print-agent (sans cette sonde), les durées de cycle + cycles sautés donnent l'équivalent exploitable.
3. **Aucune nouvelle condition de concurrence introduite** : les nouveaux points d'attente vivent sous la même garde `isRunning` du tick ; le traitement reste séquentiel ; le verrou Mongo par fichier est inchangé. Vérifié au banc (§7).

## 6. Mesures avant/après (fixtures locales figées, mêmes conditions)

| Scénario | AVANT | APRÈS |
|---|---|---|
| Cycle à vide, 1/10/50/100/500 dossiers (fs local rapide) | 136-173 ms | 131-190 ms (équivalent — sur disque local les Sync sont rapides : le gain est ailleurs) |
| Event loop p99 à 500 dossiers | 83 ms | 60 ms |
| **Cycle à latence réseau simulée (25 ms/op, cache articles chaud) : event loop p95 / p99** | **91 / 1 063 ms** | **25 / 92 ms** |
| **Bips d'un collecteur pendant cycles ralentis : p95 / max** | **1 093 / 1 093 ms** | **287 / 287 ms** |
| Bips à 5/10/15 collecteurs : p50 | 86 / 105 / 134 ms | 75 / 58 / 87 ms |

⚠️ Lecture honnête : (1) le max résiduel ~1,1 s présent des deux côtés aux paliers 5-15 est un **artefact du harnais** (le ralentisseur patche aussi les `readFileSync` internes de PDFKit — fontes lues une fois ; en prod elles sont sur disque local) ; (2) les gains réels de prod dépendront de la latence SSHFS réelle — c'est `[WatchInv]` qui les chiffrera ; (3) sur fs local rapide, avant et après sont équivalents (attendu).

## 7. Non-régression (exécutée AVANT/APRÈS sur les mêmes fixtures)

- **Photo complète byte-identique** entre ancien et nouveau : arborescence finale (rangement `MAGASIN/`, `zone_non_trouvee/`, noms et tailles des `.dat`, présence des PDF), documents `FicheControle` (zone, type, printed, réédition, stats), `LigneBipage` (ordre, codes, quantités, found, source), phases de session cochées (bipage ⇒ papillonnage). Scénarios couverts : dépôt racine avec suffixe d'emplacement, zone inconnue, fichier déjà en sous-dossier, fichier non-dat ignoré, **2e passage stable (« inchangé », aucun retraitement)**, fichier modifié → retraitement, dossier de session absent (ENOENT silencieux — la session réelle de dev l'a exercé à chaque tick), erreurs de lecture d'un sous-dossier (chemin conservé).
- **Concurrence** : deux `tickOnce` simultanés (équivalent du scan manuel après l'attente de 10 s) → aucun doublon de fiche (verrou Mongo OK), aucune perte de fichier, dans les deux versions — MAIS le banc a révélé un **défaut PRÉEXISTANT** (ancien code compris, parfois pire : 0 LigneBipage écrite sur les 2 zones) : les deux passages se disputent `deplacerVers` et le perdant sort en « erreur de rangement » ; selon l'entrelacement, une fiche peut rester réservée (mtime enregistrés) **sans PDF ni lignes**, et « déjà traité » aux passages suivants. Non aggravé par cette phase ; correctif proposé au §9.
- Fichier **supprimé pendant le traitement** : erreur localisée au fichier, aucun crash, cycle poursuivi (identique avant/après).
- **Démarrage réel du serveur** avec le nouveau service : OK (GET / 200, 0 stderr, watcher dev démarré normalement).
- Compatibilité : agent local et collecteurs inchangés (aucune interface modifiée) ; `tickOnce`/`scanManuel`/`isWatching`/`start`/`stop` gardent leurs signatures ; `diagInventaire.js` et `printAgent.js` intacts.

## 8. Risques résiduels

1. Opérations synchrones **hors cycle**, conservées (fréquence faible, fonctions partagées avec les contrôleurs web) : `resoudreCheminPdf` (jusqu'à ~8 `existsSync` par fiche en réimpression), `assurerPdfFiche`/`enteteFicheImport` (readFileSync d'un `.dat` au plus), `ensureInventaireDirs` (init de session). À asynchroniser dans une phase dédiée si `[WatchInv]` montre un poids réel.
2. La boucle des réimpressions reste séquentielle avec `save()` par fiche (volontaire, volumes faibles).
3. Le `session.save()` plein tableau à la coche de phase = P1-7 connu, hors périmètre.
4. COLLSCAN `reprintRequested` et `statut:"actif"` toutes les 5 s : phase index (interdite ici).
5. Les gains prod restent à confirmer par `[WatchInv]` (latence SSHFS réelle non reproduite exactement).

## 9. Modifications fonctionnelles NÉCESSITANT votre autorisation (étudiées, NON appliquées)

| Proposition | Mécanisme | Conséquences |
|---|---|---|
| **A. Verrou de rôle sur le démarrage** | `startInventaireWatcher()` refuse (ou `demarrerSurveillance` répond 409) quand l'instance n'est pas porteuse du rôle d'impression — critère proposé : `RCOMMON_STOCK_ROOT` défini ET `RUN_FICHE_WATCHER` non true (la règle déjà utilisée au boot) | Le bouton « Démarrer » du web ne pourra PLUS démarrer le watcher du VPS (c'est le but) ; le statut affiché devrait alors dire « porté par l'agent local » au lieu de « arrêté » — **changement de comportement du bouton et de la réponse API** → votre arbitrage. Variante minimale sans changement d'API : forcer `FICHE_AUTOPRINT=false` dans le `.env` du VPS (1 ligne d'exploitation, le VPS cesserait d'imprimer/de voler des fiches mais continuerait de scanner s'il est démarré). |
| **B. Arrêt immédiat recommandé (exploitation, sans code)** | Cliquer « Arrêter » sur l'écran Fiches de contrôle **en étant routé sur le VPS** (`POST /watch/stop`) | Stoppe le watcher VPS fautif sans redémarrage ni déploiement ; l'agent local continue. À faire dès que possible — c'est l'action n°1 contre la fenêtre 2 observée. |
| **C. Sérialisation réelle du scan manuel** | Remplacer l'attente bornée à ~10 s de `scanManuel` par le partage de la promesse du tick en cours (file d'attente à 1) : plus jamais deux `tickOnce` simultanés | Supprime le défaut démontré au §7 ; le scan manuel peut répondre plus lentement (il attend la fin réelle du cycle au lieu de doubler) — changement de comportement observable → votre validation. |
| **D. Auto-réparation des fiches orphelines** | Au contrôle « déjà traité », exiger aussi `pdfFileName` non vide avant de conclure « inchangé » | Répare le cas « réservée sans PDF/lignes » ; risque faible mais touche la règle de reprise → validation. |

## 10. Tests physiques restants

Impression réelle sur le poste agent (SumatraPDF) après déploiement ; un cycle réel sur le SSHFS du VPS avec `[WatchInv]` pour chiffrer fs/mongo/pdf par cycle ; vérification que le `.env` VPS force (ou non) `FICHE_AUTOPRINT=false`.

## 11. Retour arrière

`git checkout -- backend/services/inventaireWatchService.js` (avant commit) ou revert du commit dédié — fichier porteur de cette seule phase (vérifié : aucune phase précédente ne l'avait modifié). Aucun état persistant nouveau.

## 12. Recommandation

**GO** pour inclure cette phase au prochain déploiement (avec les phases 00-05 TER) : gains démontrés, photo métier byte-identique, aucun changement de contrat. **Actions d'exploitation recommandées en parallèle, à votre main** : (1) cliquer « Arrêter » sur l'écran Fiches de contrôle (stoppe le watcher VPS fautif, immédiat, réversible) ; (2) décider de la proposition A (verrou de rôle) pour que cela ne se reproduise plus ; (3) vérifier `FICHE_AUTOPRINT` dans le `.env` du VPS.

---
Fin de phase. Restrictions respectées : aucun commit/push/déploiement, aucune action prod, aucune modification fonctionnelle appliquée, ProformaCache non commencé. En attente de votre validation.
