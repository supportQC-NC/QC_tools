# Phase 04 — Fluidité de l'app mobile Inventaire par zone

**Date** : 07/12/2026 · **Références** : audit §2 P0-4, phases 00-03 vérifiées intactes (dépôt principal ET dépôt QcApp — aucune modification écrasée, instrumentation `[InstrInv]` conservée des deux côtés).
**Fichiers modifiés** : `test-app-qc/QcApp/InventaireScreen.js` et `test-app-qc/QcApp/InventaireOfflineScreen.js` — **uniquement**. `ui.js`, `App.js`, `api.js`, `offlineInventaire.js`, `ReceptionScreen.js` (référence, non touché), backend, contrats API, dépendances, versions Expo/RN : inchangés. Rien n'est commité, poussé, déployé ni publié.

---

## 1-4. Fonctionnement initial, parcours d'un bipage, causes des lenteurs et des ANR

**Conclusions de l'audit toutes re-vérifiées dans le code actuel** :

| Constat d'audit | Vérification |
|---|---|
| Champ scanner CONTRÔLÉ (`value={buffer}`) → ~12 rendus d'écran par EAN-13 | confirmé (`InventaireScreen.js`, champs cachés zone et article contrôlés par l'état de l'écran ; douchette HID = 1 caractère / 5-20 ms) |
| Récap non virtualisé, `lignes.map()` évalué À CHAQUE rendu même modale fermée | confirmé — le JSX du récap vivait dans le rendu de la phase count ; ~10 éléments + 2 closures PAR ligne PAR rendu (zone de 450 lignes ≈ 4 500 allocations/rendu) |
| Ouverture du récap = montage de toutes les lignes en une passe (thread UI, Fabric) | confirmé — **candidat ANR n°1** |
| `reportSession` dépendait de l'OBJET `collecte` (neuf à chaque bip) → effet démonté/remonté, re-rendu de la racine | confirmé |
| Timers non nettoyés (bannière, focus, debounce scan) | confirmé |
| Correctif FlatList déjà présent dans `ReceptionScreen.js:3324-3334` | confirmé, utilisé comme modèle |

**Parcours d'un bipage (12 étapes)** : douchette → champ caché contrôlé (12 rendus) → déclenchement (plancher `LONGUEUR_MINI_SCAN` + 250 ms, 13 chiffres immédiats, fin de trame) → `POST /scan` → carte article (2-3 rendus) → quantité (1 rendu complet PAR chiffre) → `POST /lignes` → réponse complète (jusqu'à 490 Ko, `JSON.parse` sur le thread JS) → `setCollecte` (1-2 rendus) → récap re-évalué à chaque rendu → `focusInput` → prêt. **≈ 15-20 rendus complets d'écran par article**, chacun au coût O(taille de zone) à cause du récap. Causes d'ANR, par probabilité : montage du récap non virtualisé, pression GC des allocations par rendu, parse des réponses volumineuses (réduit côté coût par la phase 03 serveur mais la taille réseau reste, contrat oblige).

## 5. Mesures avant modification — ⚠️ cadre honnête

**Aucun collecteur physique ni émulateur n'est accessible depuis ce poste** (`adb devices` vide, pas d'émulateur). Conformément à la consigne, **aucune mesure d'appareil n'a été inventée** : les chiffres « avant » ci-dessus sont des comptages établis par analyse du code (nombre de `setState` par événement × portée du rendu), cohérents avec les mesures backend de la phase 03 (tailles de réponses) et avec l'audit. Les mesures réelles (appareil, build de production) sont à produire avec le protocole du §22 — les valeurs d'un mode développement ne devront pas être présentées comme représentatives d'un build de production.

## 6-7. Solutions étudiées / retenues

| Piste | Décision |
|---|---|
| Champ scanner **non contrôlé** (`useRef` + `defaultValue`) | écartée : le champ doit être vidé programmatiquement à chaque scan et la logique de temporisation lit le texte cumulé — un composant ISOLÉ à état propre donne le même gain sans changer la mécanique éprouvée |
| **Isolation du champ douchette** dans un composant à état propre (`ChampDouchette`, niveau module — règle CLAUDE.md sur les champs cachés respectée) | **retenue** — une frappe ne re-rend plus que ce composant invisible ; logique de déclenchement **copiée verbatim** des anciens handlers (zone ET article) |
| Saisie manuelle isolée aussi | écartée volontairement : saisie humaine à basse fréquence, et la garder contrôlée par le parent préserve à l'identique tous les comportements (y compris le quirk « douchette en mode manuel avec carte affichée » qui alimente le tampon parent) — risque nul contre gain marginal une fois le récap sorti du rendu |
| **Récap : FlatList virtualisée construite seulement récap ouvert** (motif `ReceptionScreen`) + **ligne mémoïsée** (`LigneRecap`, JSX strictement identique) + callbacks stables (refs → pas de stale closure) | **retenue** — supprime le coût par rendu ET le montage massif à l'ouverture ; `getItemLayout` NON utilisé (hauteur variable en édition, comme exigé) ; `extraData` sur l'état d'édition ; données toujours lues de `collecte.lignes` (réponse serveur = source de vérité) — une ligne remontée par la virtualisation relit la quantité à jour |
| `reportSession` sur le **booléen** `!!collecte` | **retenue** — même signal envoyé au shell, plus de démontage/remontage par bip |
| **Nettoyage des timers** (bannière, focus, debounce du scan) au démontage | **retenue** — comportements à l'écran inchangés |
| `React.memo` sur les composants `ui.js` (`ScanTarget`, `NumPad`…) | **écartée dans cette phase** : composants PARTAGÉS avec 12 autres écrans — §13 exige analyse des consommateurs + validation avant d'élargir ; devenue secondaire une fois les re-rendus taris à la source |
| Garde `busy` sur `doScanArt` | **écartée** : la directive §7 interdit de modifier la règle actuelle de prise en charge des scans pendant une requête en cours |
| Réponse compacte, comptage optimiste, file locale | non faits (interdits par §10) |
| `App.js` (closures inline `Tab.Screen`), GPS, polling Réception en fond | hors périmètre (§13), documentés pour une phase ultérieure |

## 8-9. Modifications et rendus avant/après (analytique, à confirmer sur appareil)

| Événement | Rendus d'écran avant | Après |
|---|---|---|
| 1 caractère douchette | 1 rendu COMPLET (avec évaluation du récap N lignes) | 1 rendu du seul `ChampDouchette` (un `TextInput` invisible) |
| 1 code EAN-13 (12 frappes) | ~12 rendus complets | 0 rendu d'écran (12 rendus du champ isolé) |
| Résolution + carte article | 2-3 rendus complets O(N) | 2-3 rendus d'écran devenus O(1) (récap plus évalué fermé) |
| 1 chiffre de quantité | 1 rendu complet O(N) | 1 rendu O(1) |
| Validation (réponse serveur) | 2-3 rendus complets O(N) + racine app re-rendue (`reportSession`) | 2-3 rendus O(1), racine non re-rendue |
| **Total par article (zone 450 lignes)** | **~15-20 rendus × ~4 500 allocations** ≈ 70 000 allocations | **~6-8 rendus légers**, allocations récap = 0 fermé |
| Ouverture du récap (450 lignes) | montage de ~4 500 vues en une passe | ~15 lignes montées (virtualisation), le reste au défilement |

## 10. Traitement des réponses API

Conservé conforme au contrat : la réponse complète reste parsée et stockée telle quelle (`setCollecte`), source de vérité. Les opérations redondantes supprimées sont **en aval** : plus de reconstruction du récap à chaque rendu, plus de re-rendu racine. Aucun nouveau format, aucun cache local supplémentaire.

## 11. Mode hors ligne

Architecture SQLite, synchronisation, dépôt idempotent : **non touchés**. Seule modification : le récap de `InventaireOfflineScreen` passe en FlatList (rendu, ordre, clés `nart-index`, suppression par index, boutons de pied **strictement identiques**, via `ListFooterComponent`). Le champ douchette hors ligne n'est PAS isolé : son écho « Code reçu : … » est une aide au diagnostic exigée par les règles du projet et son rendu est léger (le récap y REMPLACE l'écran de scan, il n'était pas évalué pendant les bips). Les tests de bout en bout hors ligne (perte/retour réseau, dépôt, réouverture) nécessitent un appareil — protocole au §22, **non simulés ici**.

## 12-16. Tests réalisés / non réalisables

**Réalisés sur ce poste** :
- **Équivalence de la logique de déclenchement du scan** : ancien handler et nouveau composant modélisés en machines à états à horloge virtuelle — **2 013 flux** (EAN-13 ±CR, UPC-A 12, 11 chiffres sans clé, EAN-8, NART 6, zéros de tête, sous-plancher, deux scans rapprochés, corrections/effacements, CR tardif après temporisation armée, + 2 000 flux aléatoires) : **émissions strictement identiques** (codes ET instants), y compris les particularités préexistantes conservées telles quelles (double déclenchement latent sur fin de trame après temporisation armée — comportement d'origine, reproduit à l'identique).
- **Parse Babel** des 3 fichiers de l'app + **bundle Hermes de production complet** (`expo export --platform android`, 3,58 Mo) : compilation entière réussie. ⚠️ Une compilation réussie n'est pas une preuve de non-régression — elle valide seulement imports et syntaxe.
- Relecture ligne à ligne : JSX du récap identique (icônes, couleurs, tailles, hitSlop, textes, ordre des lignes = ordre serveur, totaux depuis `totalArticles`/`totalQuantite` inchangés).

**Non réalisables ici (aucun appareil)** — à exécuter via le protocole §22 : scanner physique (KeyboardEmulator), 100/300/500/1 000 bips, double scan légitime, scan pendant requête, arrière-plan/retour, navigation, récap 2 000 lignes, mode hors ligne de bout en bout, mémoire/FPS/ANR réels.

## 17. Compatibilité backend

Aucun appel réseau ajouté/retiré/modifié : mêmes routes, mêmes corps (y compris `bipId`), mêmes traitements de réponse. L'app optimisée fonctionne avec le backend actuel ET avec le backend des phases 1-3 ; les anciennes versions d'app restent compatibles (rien ne change côté serveur dans cette phase).

**§4 — risques ouverts des phases précédentes, analysés** :
1. *Deux requêtes simultanées de même `bipId`* : l'app **ne peut pas** les produire — tous les envois d'`api.js` sont séquentiels (`await` + retries en série, réutilisation du bipId d'un échec uniquement au rejeu suivant). Seule fenêtre : double-appui sur « Valider » dans la même frame (~16 ms) avant que `disabled={busy}` ne s'applique → deux bips à bipIds **différents** (double comptage) — préexistant, inchangé, une garde à l'entrée de `validerQuantite` serait le correctif (changement de règle → validation requise).
2. *Reconnaissance retardée d'un ancien code-barres modifié dans Stock XL* : non amplifié par le mobile (une résolution serveur par scan, pas de cache de résolution côté app) ; le mode hors ligne utilise son image SQLite datée du téléchargement — comportement existant, inchangé. Test complémentaire : créer/modifier une fiche en prod et scanner à ~1-2 min (déjà listé phase 02 §13).

## 18. Risques résiduels

1. Les gains sont établis par analyse + simulation, **pas encore mesurés sur appareil** — le protocole §22 est le juge de paix avant vendredi.
2. `removeClippedSubviews` : une ligne en cours d'édition défilée loin hors écran peut être démontée (sa valeur est conservée dans l'état parent et re-affichée au retour ; seul le focus clavier peut se perdre dans ce cas limite).
3. Le quirk préexistant « CR tardif → second /scan du même code » est conservé (préexistant) — sans effet métier (re-résolution du même article).
4. Non traités (volontairement, hors périmètre) : re-rendus par chiffre du NumPad (désormais bon marché), closures inline `Tab.Screen` d'`App.js`, GPS `Accuracy.Highest`, polling Réception en fond.

## 19-20. Build, déploiement, retour arrière

**Build** : `cd test-app-qc/QcApp` → bump `android.versionCode` dans `app.json` → `eas build --profile preview` (APK de test terrain) puis `--profile production` + piste interne Play Store (procédure habituelle du projet). **Ne pas publier sans le protocole §22 validé sur au moins un collecteur physique.**
**Retour arrière** : les deux fichiers seuls portent la phase — `git checkout -- InventaireScreen.js InventaireOfflineScreen.js` dans QcApp (⚠️ retire aussi l'instrumentation `[InstrInv]` de l'écran, incluse dans ces fichiers avant commit) ; après commit, `git revert`. Les anciens APK restent fonctionnels à tout moment (aucune dépendance serveur).

## 21-22. Protocole de validation sur UN collecteur physique (~20 min)

1. **Installer** l'APK de test (piste interne ou `adb install`). Brancher le collecteur : `adb devices` doit le lister.
2. **Journal** : `adb logcat -s ReactNativeJS:V | findstr InstrInv` dans un terminal (les sondes scan→affichage et ajout→retour loguent au-delà de 800 ms).
3. **Scanner physique** (zone de test DEV, jamais un inventaire réel) : biper un QR de rayon ; puis 10 articles variés — EAN-13, un code commençant par 0, un UPC-A 12 chiffres, un EAN-8, un NART tapé en manuel, un code inconnu, deux fois le même article de suite (cumul), le même après un autre article (nouvelle ligne). **Attendu : identique à l'app actuelle** (mêmes cartes, mêmes messages, mêmes cumuls).
4. **Rafale** : 30 bips le plus vite possible en alternant 2 articles. Vérifier au récap : 30 lignes/quantités exactes, aucune perte, aucun doublon technique.
5. **Récap 300+ lignes** (reprendre une grosse zone de test) : ouverture **sans gel** (< 1 s), défilement fluide, modifier une quantité en haut, défiler en bas, revenir : valeur juste ; supprimer une ligne ; totaux justes.
6. **Résistance** : laisser l'écran ouvert 10 min en bipant par vagues ; `adb shell dumpsys meminfo <package>` au début/fin (pas de croissance continue) ; aucun « ne répond plus ».
7. **Hors ligne** : télécharger la base, couper le wifi, biper une zone de 30 lignes (dont corrections/suppressions au récap), déposer localement, rallumer le wifi, « Tout déposer » : la zone arrive au serveur, quantités exactes, pas de doublon au re-dépôt.
8. **Focus** : après chaque validation/erreur/navigation/retour d'arrière-plan, le bip suivant fonctionne sans toucher l'écran.
Si un point échoue : ne pas déployer, me transmettre le logcat.

---
Fin de mission : modifications arrêtées. Non faits, conformément aux consignes : commit, push, déploiement, publication mobile, frontend web, autres phases.

*Note du 07/12/2026 (validation intermédiaire) : ce fichier, livré puis disparu de la racine du dépôt, a été recréé à l'identique depuis la session de travail.*
