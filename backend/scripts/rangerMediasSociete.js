#!/usr/bin/env node
// backend/scripts/rangerMediasSociete.js
//
// RANGEMENT DES MÉDIAS D'UNE SOCIÉTÉ VERS qctool (16/12/2026, demande client).
//
// Copie les photos d'articles et les fiches techniques depuis le dossier
// historique (plat, tout mélangé) vers une arborescence propre, en NOMMANT
// chaque fichier d'après le NART RÉEL de l'ERP :
//
//   <cible>\medias\<TRIGRAMME>\photos\             <NART>.jpg, <NART>_1.jpg…
//   <cible>\medias\<TRIGRAMME>\fiches_techniques\  <NART>.pdf, <NART>_1.pdf…
//   …\photos\_nart_inconnu\                        aucun NART ERP -> à trier
//   …\fiches_techniques\_nart_inconnu\
//   …\_rapports\                                   rapport détaillé par passage
//
// ⚠️ SCRIPT AUTONOME — il ne modifie RIEN de l'application : pas de mongoose,
// pas de .env, aucun import du code applicatif. Il lit `article.dbf` en
// LECTURE SEULE (paquet `dbffile` déjà présent dans le projet) pour valider
// les NART. C'est une COPIE : les fichiers d'origine restent intacts.
//
// ── RÈGLES DE NOMMAGE (arbitrées avec le client le 16/12/2026) ──────────────
//
// 1. SEULE LA RACINE du dossier source est traitée — les sous-dossiers
//    historiques (« nlles photos oct 14 », « selection laura »…) sont ignorés.
//
// 2. Le NART est EXTRAIT du nom de fichier puis VALIDÉ contre le catalogue :
//      « 670761 (3).JPG » -> 670761 · « 781101-1.jpg » -> 781101
//    La résolution tolère les zéros de tête (l'ERP mélange « 12345 » et
//    « 012345 », cf. utils/codeBarres.js) et le nom de sortie reprend la
//    FORME EXACTE DU CATALOGUE.
//
// 3. UN ARTICLE PEUT AVOIR PLUSIEURS PHOTOS ET PLUSIEURS PDF. Le premier
//    fichier porte le NART seul, les suivants sont numérotés :
//      <NART>.jpg, <NART>_1.jpg, <NART>_2.jpg…
//    Photos et PDF sont numérotés SÉPARÉMENT (dossiers distincts).
//    Qui est « le premier » ? Le fichier dont le nom est EXACTEMENT le NART
//    (c'est la photo principale) ; en cas d'égalité, le PLUS RÉCENT. Les
//    variantes « (2) », « -1 » suivent, dans l'ordre naturel de leur nom.
//
// 4. AUCUNE CORRESPONDANCE DANS L'ERP -> le fichier part dans
//    `_nart_inconnu/` SOUS SON NOM D'ORIGINE (article supprimé du catalogue,
//    code d'une autre société, document qui n'est pas une fiche article…).
//    Rien n'est jamais perdu ni écrasé.
//
// 5. Extensions normalisées : .JPG/.jpeg/.JPEG/.jfif -> .jpg, le reste en
//    minuscules. ⚠️ Les .jfif deviennent ainsi lisibles par l'application,
//    dont utils/photosArticles.js ne connaît pas cette extension.
//
// 6. Fichiers parasites (.tmp, .lnk, Thumbs.db, .crdownload…) ignorés.
//
// Le RAPPORT liste nommément : les noms non conformes (≠ 6 chiffres), les
// fichiers sans correspondance ERP, les articles à plusieurs fichiers (avec
// leur nouveau nom), les parasites et les erreurs.
//
// La conversion PNG et le détourage des fonds font l'objet d'un SECOND script
// (passe 2) : convertir un JPEG en PNG n'apporte aucune qualité et multiplie
// le poids par 3 à 5.
//
// USAGE
//   node backend/scripts/rangerMediasSociete.js QC            # simulation
//   node backend/scripts/rangerMediasSociete.js QC --dossiers # arborescence seule
//   node backend/scripts/rangerMediasSociete.js QC --go       # copie réelle
//   node backend/scripts/rangerMediasSociete.js QC --limite=200 --go
//   node backend/scripts/rangerMediasSociete.js QC --go --cible="D:\test"
//
// La SIMULATION est le mode par défaut : lecture seule, elle annonce
// exactement ce qui serait copié et écrit un rapport consultable.

import fs from "fs";
import path from "path";
import { DBFFile } from "dbffile";

// ── Sources et catalogues par société ───────────────────────────────────────
// Photos ET fiches techniques d'une société vivent dans UN SEUL dossier plat
// (même mapping que PHOTOS_DOSSIER_PAR_TRIGRAMME de photoController).
const RACINE_RCOMMUN = "\\\\192.168.0.250\\Rcommun\\STOCK";
const RACINE_BASES = "\\\\192.168.0.250\\Bases";
// ⚠️ SITEC n'est PAS sur le serveur 192.168.0.250 : ses photos vivent sur un
// partage dédié (192.168.1.252), mais son catalogue reste sous Bases.
const SOCIETES = {
  QC: { source: path.join(RACINE_RCOMMUN, "photos"), dossierDbf: "qc" },
  LD: { source: path.join(RACINE_RCOMMUN, "photo_LD"), dossierDbf: "ld" },
  SIT: { source: "\\\\192.168.1.252\\photos", dossierDbf: "sitec" },
  // Ajoutées le 18/12/2026 pour servir de DONNEUSES à completerPhotosParGencod.js
  // (petits volumes : 199 et 5 fichiers mesurés sur le Rcommun).
  AVB: { source: path.join(RACINE_RCOMMUN, "photo_avb"), dossierDbf: "avbimport" },
  AW: { source: path.join(RACINE_RCOMMUN, "photos_aw"), dossierDbf: "allwoods" },
  // HD = WELDOM (ex Home Dépôt) : 9 607 fichiers dans `photo_HD`. À ranger
  // AVANT completerPhotosParGencod.js, sinon elle recevra des photos qu'elle
  // possède déjà sous son propre nommage.
  HD: { source: path.join(RACINE_RCOMMUN, "photo_HD"), dossierDbf: "homedepot" },
};

const CIBLE_PAR_DEFAUT = "\\\\192.168.0.250\\qctool";
const LONGUEUR_NART = 6;

// Extensions d'IMAGES reconnues -> extension normalisée (jfif = du JPEG).
const EXT_IMAGES = {
  ".jpg": ".jpg",
  ".jpeg": ".jpg",
  ".jfif": ".jpg",
  ".png": ".png",
  ".webp": ".webp",
  ".gif": ".gif",
  ".bmp": ".bmp",
};
const EXT_DOCUMENTS = { ".pdf": ".pdf" };

// ── SOUS-DOSSIERS PAR TYPE DE DOCUMENT (16/12/2026, demande client) ─────────
// Beaucoup de fichiers portent un SUFFIXE PARLANT après le code article —
// « 801826.notice.pdf », « 903006.FT.pdf », « 210364.vueeclatee.pdf »,
// « 740240 Fiche technique.pdf », « 830526_Old1.JPG ». Numéroter en _1/_2
// ferait perdre cette information : on range donc par TYPE.
// Valeur "" = racine du dossier (photos/ ou fiches_techniques/) : une « fiche
// technique » n'a pas à être rangée dans un sous-dossier du même nom.
// Un suffixe INCONNU part dans « divers/ » : il ne s'agit clairement pas du
// média principal de l'article, et il reste identifiable.
const SOUS_DOSSIER_PAR_SUFFIXE = {
  ft: "",
  fichetech: "",
  fichetechnique: "",
  fiche: "",
  caracteristique: "",
  caracteristiques: "",
  notice: "notices",
  notices: "notices",
  manuel: "manuels",
  manuels: "manuels",
  modedemploi: "manuels",
  vueeclatee: "vues_eclatees",
  vueeclate: "vues_eclatees",
  eclatee: "vues_eclatees",
  eclate: "vues_eclatees",
  certificat: "certificats",
  certificats: "certificats",
  pub: "publicites",
  publicite: "publicites",
  old: "anciennes",
  ancienne: "anciennes",
  copie: "divers",
};
const SOUS_DOSSIER_INCONNU = "divers";
// Mots qui ne sont QUE des restes d'extension (« 901930.jpg.jpg ») : ils ne
// désignent aucun type de document, la numérotation normale s'applique.
const SUFFIXES_NON_PARLANTS = new Set([
  "jpg", "jpeg", "jfif", "png", "webp", "gif", "bmp", "pdf", "copy",
]);

// ── README destiné aux UTILISATEURS (16/12/2026, demande client) ────────────
// Déposé à la racine de `medias/` et RÉÉCRIT à chaque passage du script :
// quelqu'un qui ouvre le dossier doit comprendre seul pourquoi il y a tous ces
// sous-dossiers et pourquoi SA photo a atterri à tel endroit.
const README_MEDIAS = `MÉDIAS DES ARTICLES — MODE D'EMPLOI
===================================

Ce dossier contient les PHOTOS et les FICHES TECHNIQUES (PDF) des articles,
une société par sous-dossier (QC, LD, SIT...).

Les fichiers ont été recopiés depuis les anciens dossiers, puis RENOMMÉS
d'après le code article (NART) réel de l'ERP. Les fichiers d'origine n'ont
PAS été touchés : ils sont toujours à leur ancien emplacement.


1) COMMENT LIRE UN NOM DE FICHIER
---------------------------------

   670761.jpg       la photo PRINCIPALE de l'article 670761
   670761_1.jpg     une 2e photo du MÊME article
   670761_2.jpg     une 3e photo, etc.

Un article peut avoir plusieurs photos ET plusieurs fiches techniques. Le
premier fichier porte le code seul, les suivants sont numérotés _1, _2, _3...
Photos et PDF sont numérotés séparément (ils sont dans deux dossiers
différents).

Les extensions ont été uniformisées : tout ce qui était .JPG, .jpeg, .JPEG ou
.jfif est devenu .jpg. Rien d'autre n'a changé dans les images.


2) À QUOI SERT CHAQUE DOSSIER
-----------------------------

<SOCIÉTÉ>/photos/
   Les photos des articles. C'est ici que l'on trouve 99 % des images.

<SOCIÉTÉ>/fiches_techniques/
   Les documents PDF des articles (fiches techniques, documentations).

Les sous-dossiers ci-dessous n'existent QUE si des fichiers les concernent.
Ils ne sont pas là pour compliquer : ils répondent à la question « pourquoi ce
fichier n'est-il pas avec les autres ? ».


   notices/        Le nom du fichier d'origine disait « notice ».
   manuels/        Le nom disait « manuel » ou « mode d'emploi ».
   vues_eclatees/  Le nom disait « vue éclatée » (schéma des pièces).
   certificats/    Le nom disait « certificat ».
   publicites/     Le nom disait « pub » ou « publicité ».

      POURQUOI ? Ces fichiers portaient une indication de CONTENU dans leur
      nom (exemple : « 801826.notice.pdf »). Les renommer simplement en
      « 801826_1.pdf » aurait fait perdre l'information : on ne saurait plus
      lequel est la notice et lequel est la vue éclatée. Ils sont donc rangés
      par nature, et gardent le nom de leur article.
      À NOTER : une « fiche technique » (suffixe FT, fichetech...) reste dans
      fiches_techniques/ — inutile de créer un sous-dossier du même nom.


   anciennes/      Le nom contenait « Old » (exemple : 830526_Old1.JPG).

      POURQUOI ? Ces photos avaient été explicitement marquées comme
      remplacées par la personne qui les a déposées. Elles sont conservées,
      mais écartées pour ne pas être prises pour la photo courante.


   divers/         Le nom contenait une mention que nous n'avons pas su
                   interpréter (exemple : « 112614.fonction.jpg »).

      POURQUOI ? Le fichier appartient bien à un article existant, mais le
      mot ajouté après le code n'est pas répertorié. Plutôt que de le
      numéroter comme une simple 2e photo (et de laisser croire que c'est une
      vue du produit), il est mis de côté. Si vous constatez qu'un même mot
      revient souvent ici, signalez-le : il pourra devenir un vrai dossier.


   _nart_inconnu/  AUCUN article de l'ERP ne correspond à ce fichier.
                   *** C'EST LE SEUL DOSSIER QUI DEMANDE UNE ACTION ***

      POURQUOI ? Le code lu dans le nom du fichier n'existe pas (ou plus) au
      catalogue de la société. Les cas rencontrés :
        - l'article a été supprimé du catalogue depuis la prise de la photo ;
        - le code appartient à une AUTRE société (exemple : ED0389, Q90229) ;
        - le code est aberrant : trop long (91795295), tronqué, mal saisi ;
        - ce n'est pas une fiche article (BUSINESSCATALOGUE.pdf,
          « Fiche vendeur 119436.pdf »).

      Ces fichiers gardent leur NOM D'ORIGINE, sans aucune modification :
      c'est à vous de décider lesquels corriger (renommer avec le bon code et
      les remonter d'un niveau) ou supprimer. Rien n'a été jeté.

      IMPORTANT : un fichier dont le code est trop long n'est JAMAIS raccourci
      pour le faire entrer de force dans un article existant. « 5900185.jpg »
      ne devient pas la photo de l'article 590018 : ce serait afficher la
      mauvaise image sur le mauvais produit.


   _rapports/      La trace écrite de chaque passage du script.

      Chaque rapport liste NOMMÉMENT : les fichiers sans correspondance, les
      articles à plusieurs photos ou plusieurs PDF (avec l'ancien et le
      nouveau nom de chacun), les noms non conformes, les fichiers ignorés et
      les éventuelles erreurs. C'est là qu'il faut chercher pour savoir ce
      qu'est devenu un fichier précis.


3) CE QUI N'A PAS ÉTÉ COPIÉ
---------------------------

   - Les fichiers qui ne sont ni une image ni un PDF : .tmp, .lnk, Thumbs.db,
     .crdownload, .docx, .xls... Ils sont listés dans le rapport.
   - Les SOUS-DOSSIERS des anciens emplacements (« nlles photos oct 14 »,
     « selection laura », « A verifier », « CATALOGUES FOURNISSEURS »...) :
     seuls les fichiers rangés à la racine ont été repris. Ces archives
     restent disponibles à leur ancien emplacement.


4) RÈGLES À RESPECTER POUR LA SUITE
-----------------------------------

   - Nommez un nouveau fichier avec le CODE ARTICLE exact : 123456.jpg
   - Pour une 2e photo du même article : 123456_1.jpg (puis _2, _3...)
   - Pour une notice, un manuel, une vue éclatée : déposez-le dans le
     sous-dossier correspondant, nommé avec le code article.
   - N'inventez pas de nouveaux sous-dossiers sans prévenir : les outils qui
     liront ce dossier doivent savoir où chercher.
`;

/** Écrit (ou rafraîchit) le README à la racine de `medias/`. */
const ecrireReadmeMedias = (racineMedias) => {
  try {
    fs.mkdirSync(racineMedias, { recursive: true });
    const chemin = path.join(racineMedias, "README.txt");
    // BOM UTF-8 : le Bloc-notes de Windows affiche alors les accents
    // correctement, quelle que soit sa version.
    fs.writeFileSync(chemin, "﻿" + README_MEDIAS.replace(/\n/g, "\r\n"), "utf8");
    return chemin;
  } catch (e) {
    console.warn(`⚠️ README non écrit : ${e.message}`);
    return "";
  }
};

// ── Arguments ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const option = (nom) => {
  const trouve = args.find((a) => a.startsWith(`--${nom}=`));
  return trouve ? trouve.slice(nom.length + 3) : null;
};
const aDrapeau = (nom) => args.includes(`--${nom}`);

if (aDrapeau("aide") || aDrapeau("help") || args.length === 0) {
  console.log(`
Rangement des médias d'une société vers qctool (photos + fiches techniques),
nommés d'après le NART réel de l'ERP.

  node backend/scripts/rangerMediasSociete.js <TRIGRAMME> [options]

Options
  --dossiers        Crée SEULEMENT l'arborescence medias/<TRIG>/ (aucune copie)
  --go              Effectue la copie (sans ce drapeau : SIMULATION seule)
  --source=<chemin> Dossier source (défaut : mapping interne par trigramme)
  --cible=<chemin>  Racine du partage cible (défaut : ${CIBLE_PAR_DEFAUT})
  --dbf=<chemin>    article.dbf de la société (défaut : mapping interne)
  --limite=<n>      Ne traite que les n premiers fichiers (test)
  --aide            Affiche cette aide

Sociétés connues : ${Object.keys(SOCIETES).join(", ")}
`);
  process.exit(0);
}

const trigramme = String(args[0] || "")
  .toUpperCase()
  .replace(/[^A-Z0-9]/g, "");
if (!trigramme) {
  console.error("❌ Trigramme manquant. Exemple : node … rangerMediasSociete.js QC");
  process.exit(1);
}

const dossiersSeulement = aDrapeau("dossiers");
const config = SOCIETES[trigramme] || {};
const source = option("source") || config.source;
const cheminDbf =
  option("dbf") ||
  (config.dossierDbf
    ? path.join(RACINE_BASES, config.dossierDbf, "article.dbf")
    : null);

if (!dossiersSeulement) {
  if (!source) {
    console.error(
      `❌ Aucune source connue pour « ${trigramme} ». Sociétés connues : ${Object.keys(
        SOCIETES,
      ).join(", ")}.\n   Précisez-la : --source="\\\\serveur\\dossier"` +
        `\n   (ou --dossiers pour créer seulement l'arborescence)`,
    );
    process.exit(1);
  }
  if (!cheminDbf) {
    console.error(
      `❌ Catalogue article.dbf inconnu pour « ${trigramme} » — il est\n` +
        `   indispensable pour valider les NART. Précisez-le : --dbf="…\\article.dbf"`,
    );
    process.exit(1);
  }
}

const racineCible = option("cible") || CIBLE_PAR_DEFAUT;
const reel = aDrapeau("go");
const limite = Number(option("limite")) || 0;

const dossierMedias = path.join(racineCible, "medias", trigramme);
const dossierPhotos = path.join(dossierMedias, "photos");
const dossierFiches = path.join(dossierMedias, "fiches_techniques");
const dossierPhotosInconnu = path.join(dossierPhotos, "_nart_inconnu");
const dossierFichesInconnu = path.join(dossierFiches, "_nart_inconnu");

// ── Utilitaires ─────────────────────────────────────────────────────────────
const fmtOctets = (n) => {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(2)} Go`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} Mo`;
  if (n >= 1024) return `${(n / 1024).toFixed(0)} Ko`;
  return `${n} o`;
};
const fmtDuree = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${String(s % 60).padStart(2, "0")} s`;
};
const horodatage = () => {
  const d = new Date();
  const p = (v) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(
    d.getHours(),
  )}h${p(d.getMinutes())}`;
};
const mtimeDe = (chemin) => {
  try {
    return fs.statSync(chemin).mtimeMs;
  } catch {
    return 0;
  }
};

// ── En-tête ─────────────────────────────────────────────────────────────────
console.log("\n═══ Rangement des médias — société " + trigramme + " ═══\n");
if (!dossiersSeulement) {
  console.log(`Source    : ${source}`);
  console.log(`Catalogue : ${cheminDbf}`);
}
console.log(`Cible     : ${dossierMedias}`);
console.log(
  `Mode      : ${
    dossiersSeulement
      ? "CRÉATION DES DOSSIERS seulement"
      : reel
        ? "COPIE RÉELLE"
        : "SIMULATION (aucune écriture hors rapport)"
  }`,
);
if (limite) console.log(`Limite    : ${limite} fichier(s) — test`);
console.log("");

if (!fs.existsSync(racineCible)) {
  console.error(`❌ Partage cible introuvable ou inaccessible : ${racineCible}`);
  process.exit(1);
}

// Test d'écriture AVANT de lister 64 000 fichiers : inutile de faire attendre
// l'utilisateur pour échouer ensuite sur un refus de droits.
try {
  const temoin = path.join(racineCible, `._test_ecriture_${Date.now()}.tmp`);
  fs.writeFileSync(temoin, "test");
  fs.unlinkSync(temoin);
} catch (e) {
  console.error(
    `❌ Écriture refusée sur ${racineCible}\n   ${e.message}\n\n` +
      `   Le compte qui lance ce script doit avoir le droit d'écriture sur le\n` +
      `   partage. À voir avec l'administrateur réseau — sur un partage Samba,\n` +
      `   vérifier aussi que le partage lui-même n'est pas en lecture seule.`,
  );
  process.exit(1);
}

// ── Création de l'arborescence SEULE (--dossiers) ───────────────────────────
if (dossiersSeulement) {
  for (const d of [dossierMedias, dossierPhotos, dossierFiches]) {
    const existait = fs.existsSync(d);
    fs.mkdirSync(d, { recursive: true });
    console.log(`  ${existait ? "déjà là" : "créé   "}  ${d}`);
  }
  const readme = ecrireReadmeMedias(path.join(racineCible, "medias"));
  if (readme) console.log(`  README   ${readme}`);
  console.log("\n✔ Arborescence prête. Copie des fichiers :");
  console.log(`   node backend/scripts/rangerMediasSociete.js ${trigramme} --go\n`);
  process.exit(0);
}

if (!fs.existsSync(source)) {
  console.error(`❌ Source introuvable ou inaccessible : ${source}`);
  process.exit(1);
}
if (!fs.existsSync(cheminDbf)) {
  console.error(`❌ Catalogue introuvable ou inaccessible : ${cheminDbf}`);
  process.exit(1);
}

// ── 1 · Catalogue des NART (lecture seule) ──────────────────────────────────
// ⚠️ readMode "loose" OBLIGATOIRE : les .dbf hérités ont des champs dupliqués
// qui font planter l'ouverture stricte (règle du projet).
console.log("Lecture du catalogue articles…");
const debutDbf = Date.now();
const narts = new Set();
try {
  const dbf = await DBFFile.open(cheminDbf, { readMode: "loose" });
  const fiches = await dbf.readRecords(dbf.recordCount);
  for (const f of fiches) {
    const n = String(f.NART || "").trim().toUpperCase();
    if (n) narts.add(n);
  }
} catch (e) {
  console.error(`❌ Lecture du catalogue impossible : ${e.message}`);
  process.exit(1);
}
console.log(`  ${narts.size} NART au catalogue (${fmtDuree(Date.now() - debutDbf)})\n`);

/**
 * Résout un code vers la FORME EXACTE du catalogue, en tolérant les zéros de
 * tête (l'ERP mélange « 12345 » et « 012345 »). Renvoie null si inconnu.
 */
const resoudreNart = (code) => {
  const brut = String(code || "").trim().toUpperCase();
  if (!brut) return null;
  if (narts.has(brut)) return brut;
  if (!/^\d+$/.test(brut)) return null;
  const sansZeros = brut.replace(/^0+/, "") || "0";
  const formes = [];
  if (brut.length < LONGUEUR_NART) formes.push(brut.padStart(LONGUEUR_NART, "0"));
  if (sansZeros.length <= LONGUEUR_NART)
    formes.push(sansZeros.padStart(LONGUEUR_NART, "0"));
  formes.push(sansZeros);
  for (const f of formes) if (narts.has(f)) return f;
  return null;
};

/**
 * Candidats de NART tirés d'un nom de fichier, du plus fidèle au plus nettoyé :
 *   « 670761 (3) » -> 670761 · « 781101-1 » -> 781101
 *
 * ⚠️ CORRECTIF DU 16/12/2026 (bug signalé par le client) : le dernier repli
 * ne tronque QUE si le préfixe est suivi d'un SÉPARATEUR non alphanumérique
 * (espace, point, tiret bas). Sans cette condition, un code trop long était
 * amputé et la photo partait sur UN AUTRE ARTICLE :
 *     « 5900185.JPG » -> 590018 ✘   « 6110017.jpg » -> 611001 ✘
 *     « 1126142.jpg » -> 112614 ✘   (codes à 7 chiffres inexistants)
 * Désormais ces fichiers n'ont AUCUNE correspondance et partent en
 * `_nart_inconnu/`, tandis que les vrais variants restent rattachés :
 *     « 830526_Old1.JPG » -> 830526 ✔  « 740240 Fiche technique.pdf » ✔
 *     « 131266.1.jpg » -> 131266 ✔     « 122880 copie.jpg » -> 122880 ✔
 * Longueur minimale de 4 caractères : en dessous, le signal est trop faible
 * pour engager un rattachement.
 */
const candidatsNart = (base) => {
  const b = base.trim();
  const liste = [b];
  const sansParenth = b.replace(/\s*\(\d+\)\s*$/, "").trim();
  if (sansParenth !== b) liste.push(sansParenth);
  const sansSuffixe = sansParenth.replace(/[-_]\d+$/, "").trim();
  if (!liste.includes(sansSuffixe)) liste.push(sansSuffixe);
  const avecSeparateur = sansSuffixe.match(/^([A-Za-z0-9]{4,6})[^A-Za-z0-9]/);
  if (avecSeparateur && !liste.includes(avecSeparateur[1])) {
    liste.push(avecSeparateur[1]);
  }
  return liste;
};

/**
 * SOUS-DOSSIER de destination d'après le suffixe PARLANT du nom de fichier.
 * Renvoie "" quand il n'y en a pas (ou qu'il n'est qu'un reste d'extension) :
 * le fichier reste alors à la racine et suit la numérotation _1, _2…
 *
 *   « 801826.notice »        -> "notices"
 *   « 903006.FT »            -> ""              (c'est une fiche technique)
 *   « 740240 Fiche technique » -> ""
 *   « 210364.vueeclatee »    -> "vues_eclatees"
 *   « 830526_Old1 »          -> "anciennes"
 *   « 901930.jpg »           -> ""              (reste d'extension)
 *   « 112614.fonction »      -> "divers"        (suffixe non répertorié)
 */
const sousDossierDe = (base, nart) => {
  const b = base.trim();
  // Ce qui suit le code article, séparé par espace / point / tiret / underscore.
  const reste = b.slice(nart.length).replace(/^[\s._-]+/, "");
  if (!reste) return "";
  // Normalisation : minuscules, sans accents, sans espaces ni ponctuation,
  // sans chiffres (« vueeclatee1 » = « vueeclatee », « Old1 » = « old »),
  // et on ignore une éventuelle mention « (2) ».
  const cle = reste
    // NFD décompose les accents en marques combinantes, que le filtre
    // [^a-z] final retire avec le reste de la ponctuation et des chiffres.
    .normalize("NFD")
    .toLowerCase()
    .replace(/\(\d+\)/g, "")
    .replace(/[^a-z]/g, "");
  if (!cle || SUFFIXES_NON_PARLANTS.has(cle)) return "";
  if (Object.prototype.hasOwnProperty.call(SOUS_DOSSIER_PAR_SUFFIXE, cle)) {
    return SOUS_DOSSIER_PAR_SUFFIXE[cle];
  }
  return SOUS_DOSSIER_INCONNU;
};

// ── 2 · Inventaire de la RACINE (sous-dossiers ignorés) ─────────────────────
console.log("Lecture du dossier source…");
const debutLecture = Date.now();
let entrees;
try {
  entrees = fs.readdirSync(source, { withFileTypes: true });
} catch (e) {
  console.error(`❌ Lecture impossible : ${e.message}`);
  process.exit(1);
}
let fichiers = entrees.filter((e) => e.isFile()).map((e) => e.name);
const sousDossiers = entrees.filter((e) => e.isDirectory()).map((e) => e.name);
console.log(
  `  ${fichiers.length} fichier(s) à la racine · ${sousDossiers.length} sous-dossier(s) IGNORÉ(S)` +
    ` (${fmtDuree(Date.now() - debutLecture)})`,
);
if (sousDossiers.length) console.log(`  ignorés : ${sousDossiers.join(", ")}`);
if (limite) fichiers = fichiers.slice(0, limite);
console.log("");

// ── 3 · Classement : NART résolu, type de média, sous-dossier ──────────────
const groupes = new Map(); // "NART|photo|sousDossier" -> [{ nom, exact }]
const parasites = [];
const sansNart = []; // { nom, type }
const nonConformes = []; // noms ≠ 6 chiffres (demande client : à lister)

for (const nom of fichiers) {
  const extBrute = path.extname(nom).toLowerCase();
  const base = path.basename(nom, path.extname(nom));
  const extImage = EXT_IMAGES[extBrute];
  const extDoc = EXT_DOCUMENTS[extBrute];

  if (!extImage && !extDoc) {
    parasites.push(nom);
    continue;
  }
  const type = extImage ? "photo" : "fiche";

  // Demande client : tout nom qui n'est pas exactement 6 chiffres est signalé.
  if (!/^\d{6}$/.test(base)) nonConformes.push(nom);

  let nart = null;
  for (const candidat of candidatsNart(base)) {
    nart = resoudreNart(candidat);
    if (nart) break;
  }
  if (!nart) {
    sansNart.push({ nom, type });
    continue;
  }

  // Suffixe PARLANT (notice, manuel, vue éclatée, certificat…) -> sous-dossier
  // dédié ; "" = racine. La numérotation _1/_2 s'applique DANS chaque dossier.
  const sousDossier = sousDossierDe(base, nart);

  const cle = `${nart}|${type}|${sousDossier}`;
  const liste = groupes.get(cle) || [];
  liste.push({
    nom,
    // « exact » = le nom EST le NART : c'est la photo/fiche principale.
    exact: base.trim().toUpperCase() === nart,
    extNormalisee: extImage || extDoc,
  });
  groupes.set(cle, liste);
}

// ── 4 · Attribution des noms définitifs ─────────────────────────────────────
// Premier = NART seul · suivants = NART_1, NART_2… Photos et PDF numérotés
// séparément (ils vivent dans deux dossiers distincts).
const plan = []; // { source, cible, type, sousDossier }
const multiples = []; // { nart, type, noms: [orig -> final] }
// Compteur par sous-dossier, pour le bilan et le rapport.
const parSousDossier = new Map(); // "photo/notices" -> n

for (const [cle, liste] of groupes) {
  const [nart, type, sousDossier] = cle.split("|");
  const racineType = type === "photo" ? dossierPhotos : dossierFiches;
  const dossier = sousDossier ? path.join(racineType, sousDossier) : racineType;

  // Ordre : les noms EXACTS d'abord (le plus récent en tête, car c'est la
  // photo de référence), puis les variantes dans l'ordre naturel du nom.
  const exacts = liste.filter((f) => f.exact);
  const variantes = liste.filter((f) => !f.exact);
  if (exacts.length > 1) {
    exacts.sort(
      (a, b) => mtimeDe(path.join(source, b.nom)) - mtimeDe(path.join(source, a.nom)),
    );
  }
  variantes.sort((a, b) =>
    a.nom.localeCompare(b.nom, "fr", { numeric: true, sensitivity: "base" }),
  );
  const ordonnes = [...exacts, ...variantes];

  const cleCompteur = `${type}${sousDossier ? `/${sousDossier}` : ""}`;
  parSousDossier.set(
    cleCompteur,
    (parSousDossier.get(cleCompteur) || 0) + ordonnes.length,
  );

  const correspondances = [];
  ordonnes.forEach((f, i) => {
    const nomFinal = `${nart}${i === 0 ? "" : `_${i}`}${f.extNormalisee}`;
    plan.push({
      source: path.join(source, f.nom),
      cible: path.join(dossier, nomFinal),
      type,
      sousDossier,
    });
    correspondances.push(
      `${f.nom} -> ${sousDossier ? `${sousDossier}/` : ""}${nomFinal}`,
    );
  });

  if (ordonnes.length > 1) {
    multiples.push({ nart, type, noms: correspondances });
  }
}

// Sans correspondance ERP : copiés SOUS LEUR NOM D'ORIGINE dans _nart_inconnu
// (pile à trier à la main — on ne renomme rien, on ne perd rien).
// ⚠️ Placés EN TÊTE du plan (16/12/2026) : ce sont les fichiers que l'on veut
// inspecter en premier, et les voir arriver tout de suite prouve que le tri a
// bien eu lieu (avant, copiés en dernier, le dossier semblait vide pendant
// toute la durée de la copie).
plan.unshift(
  ...sansNart.map((f) => ({
    source: path.join(source, f.nom),
    cible: path.join(
      f.type === "photo" ? dossierPhotosInconnu : dossierFichesInconnu,
      f.nom,
    ),
    type: `${f.type}-inconnu`,
  })),
);

const compte = (t) => plan.filter((l) => l.type === t).length;
const nbPhotos = compte("photo");
const nbFiches = compte("fiche");
const nbPhotosInconnu = compte("photo-inconnu");
const nbFichesInconnu = compte("fiche-inconnu");
const multiPhotos = multiples.filter((m) => m.type === "photo").length;
const multiFiches = multiples.filter((m) => m.type === "fiche").length;

// Détail par sous-dossier (notices, manuels, vues éclatées…), trié.
const lignesSousDossiers = [...parSousDossier.entries()]
  .filter(([cle]) => cle.includes("/"))
  .sort((a, b) => b[1] - a[1]);

console.log("── Ce qui sera copié ──");
console.log(`  photos/                        : ${nbPhotos}`);
console.log(`  fiches_techniques/             : ${nbFiches}`);
if (lignesSousDossiers.length) {
  console.log("  dont, rangés par TYPE de document :");
  for (const [cle, n] of lignesSousDossiers) {
    const [t, sd] = cle.split("/");
    console.log(
      `    ${(t === "photo" ? "photos" : "fiches_techniques") + "/" + sd + "/"} : ${n}`,
    );
  }
}
console.log(`  photos/_nart_inconnu/          : ${nbPhotosInconnu}`);
console.log(`  fiches_techniques/_nart_inconnu/ : ${nbFichesInconnu}`);
console.log(`  parasites ignorés              : ${parasites.length}`);
console.log("");
console.log(`  articles à plusieurs photos : ${multiPhotos}   (numérotés _1, _2…)`);
console.log(`  articles à plusieurs PDF    : ${multiFiches}`);
console.log(`  noms non conformes (≠ 6 chiffres) : ${nonConformes.length}`);
if (multiples.length) {
  console.log("\n  Exemples de numérotation :");
  for (const m of multiples.slice(0, 6)) {
    console.log(`    ${m.nart} (${m.type}) : ${m.noms.join("  |  ")}`);
  }
}
console.log("");

// ── 5 · Rapport (écrit dans les DEUX modes) ─────────────────────────────────
const construireRapport = (bilan) =>
  [
    `RANGEMENT DES MÉDIAS — ${trigramme}`,
    `Date      : ${new Date().toLocaleString("fr-FR")}`,
    `Mode      : ${reel ? "COPIE RÉELLE" : "SIMULATION"}`,
    `Source    : ${source}  (racine seule — ${sousDossiers.length} sous-dossier(s) ignoré(s))`,
    `Catalogue : ${cheminDbf}  (${narts.size} NART)`,
    `Cible     : ${dossierMedias}`,
    "",
    "── RÉPARTITION ──",
    `Fichiers racine source           : ${fichiers.length}`,
    `photos/                          : ${nbPhotos}`,
    `fiches_techniques/               : ${nbFiches}`,
    ...(lignesSousDossiers.length
      ? [
          "  dont rangés par TYPE de document :",
          ...lignesSousDossiers.map(
            ([cle, n]) =>
              `    ${(cle.split("/")[0] === "photo" ? "photos" : "fiches_techniques")}/${cle.split("/")[1]}/ : ${n}`,
          ),
        ]
      : []),
    `photos/_nart_inconnu/            : ${nbPhotosInconnu}`,
    `fiches_techniques/_nart_inconnu/ : ${nbFichesInconnu}`,
    `Parasites ignorés                : ${parasites.length}`,
    `Articles à plusieurs photos      : ${multiPhotos}`,
    `Articles à plusieurs PDF         : ${multiFiches}`,
    ...(bilan ? ["", "── COPIE ──", ...bilan] : []),
    "",
    `── NOMS NON CONFORMES — différents de 6 chiffres (${nonConformes.length}) ──`,
    "(ils ont pu être rattachés à un NART malgré tout : voir les sections suivantes)",
    ...nonConformes.map((n) => `  ${n}`),
    "",
    `── SANS CORRESPONDANCE DANS L'ERP (${sansNart.length}) ──`,
    "(copiés tels quels dans _nart_inconnu/ — à trier à la main)",
    ...sansNart.map((f) => `  [${f.type}] ${f.nom}`),
    "",
    `── ARTICLES À PLUSIEURS FICHIERS (${multiples.length}) ──`,
    ...multiples.flatMap((m) => [
      `  ${m.nart} (${m.type}) :`,
      ...m.noms.map((c) => `      ${c}`),
    ]),
    "",
    `── SOUS-DOSSIERS IGNORÉS (${sousDossiers.length}) ──`,
    ...sousDossiers.map((d) => `  ${d}`),
    "",
    `── PARASITES IGNORÉS (${parasites.length}) ──`,
    ...parasites.map((p) => `  ${p}`),
    "",
  ].join("\r\n");

const ecrireRapport = (contenu) => {
  try {
    const dossierRapports = path.join(dossierMedias, "_rapports");
    fs.mkdirSync(dossierRapports, { recursive: true });
    const chemin = path.join(
      dossierRapports,
      `rangement_${trigramme}_${horodatage()}${reel ? "" : "_SIMULATION"}.txt`,
    );
    fs.writeFileSync(chemin, contenu, "utf8");
    return chemin;
  } catch (e) {
    console.warn(`⚠️ Rapport non enregistré : ${e.message}`);
    return "";
  }
};

if (!reel) {
  const chemin = ecrireRapport(construireRapport(null));
  console.log("SIMULATION terminée — aucun fichier média n'a été copié.");
  if (chemin) console.log(`Rapport détaillé : ${chemin}`);
  console.log(
    `\nPour lancer la copie : node backend/scripts/rangerMediasSociete.js ${trigramme} --go\n`,
  );
  process.exit(0);
}

// ── 6 · Copie ───────────────────────────────────────────────────────────────
for (const d of [dossierMedias, dossierPhotos, dossierFiches]) {
  fs.mkdirSync(d, { recursive: true });
}
// README utilisateurs à la racine de medias/ — rafraîchi à chaque passage.
ecrireReadmeMedias(path.join(racineCible, "medias"));
if (nbPhotosInconnu) fs.mkdirSync(dossierPhotosInconnu, { recursive: true });
if (nbFichesInconnu) fs.mkdirSync(dossierFichesInconnu, { recursive: true });
// Sous-dossiers par type (notices, manuels, vues_eclatees…) : créés une fois,
// d'après les destinations réellement présentes dans le plan.
for (const [cle] of lignesSousDossiers) {
  const [t, sd] = cle.split("/");
  fs.mkdirSync(path.join(t === "photo" ? dossierPhotos : dossierFiches, sd), {
    recursive: true,
  });
}

console.log(`Copie de ${plan.length} fichier(s)…\n`);
const debut = Date.now();
let copies = 0;
let sautes = 0;
let octets = 0;
const erreurs = [];

for (let i = 0; i < plan.length; i++) {
  const ligne = plan[i];
  try {
    const st = fs.statSync(ligne.source);
    // REPRISE : un fichier déjà copié à l'identique (même taille) est sauté —
    // le script peut donc être relancé après une coupure réseau.
    if (fs.existsSync(ligne.cible) && fs.statSync(ligne.cible).size === st.size) {
      sautes++;
    } else {
      fs.copyFileSync(ligne.source, ligne.cible);
      // mtime conservée : savoir quand une photo a été ajoutée reste utile.
      fs.utimesSync(ligne.cible, st.atime, st.mtime);
      copies++;
      octets += st.size;
    }
  } catch (e) {
    erreurs.push(`${path.basename(ligne.source)} : ${e.message}`);
  }

  if ((i + 1) % 500 === 0 || i === plan.length - 1) {
    const ecoule = Date.now() - debut;
    const reste = Math.round((ecoule / (i + 1)) * (plan.length - i - 1));
    process.stdout.write(
      `\r  ${i + 1}/${plan.length}  ·  ${copies} copiés, ${sautes} déjà là, ${erreurs.length} erreur(s)  ·  ${fmtOctets(
        octets,
      )}  ·  reste ~${fmtDuree(reste)}        `,
    );
  }
}
console.log("\n");

const bilan = [
  `Copiés                 : ${copies}`,
  `Déjà présents (sautés) : ${sautes}`,
  `Erreurs                : ${erreurs.length}`,
  `Volume copié           : ${fmtOctets(octets)}`,
  `Durée                  : ${fmtDuree(Date.now() - debut)}`,
  "",
  `── ERREURS (${erreurs.length}) ──`,
  ...erreurs.map((e) => `  ${e}`),
];
const cheminRapport = ecrireRapport(construireRapport(bilan));

console.log("── Bilan ──");
console.log(`  copiés : ${copies}   déjà présents : ${sautes}   erreurs : ${erreurs.length}`);
console.log(`  volume : ${fmtOctets(octets)}   durée : ${fmtDuree(Date.now() - debut)}`);
if (erreurs.length) {
  console.log(`\n  ⚠️ ${erreurs.length} erreur(s) :`);
  for (const e of erreurs.slice(0, 15)) console.log(`    ${e}`);
  if (erreurs.length > 15) console.log("    … voir le rapport");
}
if (cheminRapport) console.log(`\n  Rapport : ${cheminRapport}`);
console.log(`\n✔ Terminé. Les fichiers d'origine dans ${source} sont intacts.\n`);
