#!/usr/bin/env node
// backend/scripts/completerPhotosParGencod.js
//
// PARTAGE DES PHOTOS ENTRE SOCIÉTÉS PAR LE GENCOD (18/12/2026, demande client).
//
// Seules QC, LD et SIT (et bientôt AVB, AW) ont des photos d'articles. Or les
// autres sociétés du groupe vendent en grande partie LES MÊMES PRODUITS : le
// même code-barres s'y retrouve sous un NART différent. Ce script comble les
// trous — pour chaque article SANS photo d'une société, il cherche le MÊME
// GENCOD chez une société qui en a une, copie la photo dans le dossier de la
// société et la RENOMME au NART local :
//
//   medias\QC\photos\670761.jpg   (gencod 3276000123456)
//        -> medias\DQ\photos\104523.jpg   (même gencod, NART de DQ)
//
// ⚠️ SCRIPT AUTONOME — aucun import du code applicatif, pas de mongoose, pas
// de .env. Il lit les `article.dbf` en LECTURE SEULE (paquet `dbffile` déjà
// présent dans le projet) et ne fait que des COPIES : aucune photo d'origine
// n'est déplacée, modifiée ni écrasée.
//
// ── RÈGLES ARBITRÉES AVEC LE CLIENT (18/12/2026) ───────────────────────────
//
// 1. CHAÎNE qctool -> qctool : on lit les photos DÉJÀ RANGÉES par
//    rangerMediasSociete.js (`medias\<TRIG>\photos\`, nommées au NART réel) et
//    on écrit dans `medias\<TRIG>\photos\` de la société receveuse. Le dossier
//    est CRÉÉ s'il n'existe pas. Rien n'est touché sur Rcommun.
//
// 2. La photo empruntée atterrit À LA RACINE sous le NART local, exactement
//    comme une photo propre (`<NART>.jpg`) : l'application la trouve sans
//    aucune modification de code. La traçabilité vit dans le rapport et dans
//    le fichier `emprunts_<horodatage>.csv` (société donneuse, NART donneur,
//    gencod) — c'est lui qui permettra de revenir en arrière.
//
// 3. TOUTES les photos du donneur sont reprises : la principale puis ses
//    variantes `_1`, `_2`… renumérotées à partir du NART local.
//
// 3-bis. LES FICHES TECHNIQUES SUIVENT LES MÊMES RÈGLES (précision client du
//    18/12/2026) : les PDF de `fiches_techniques\` sont partagés exactement
//    comme les photos, en une seconde passe du même script (`--type=fiches`,
//    `--type=photos`, ou les deux par défaut). Les deux types sont comptés et
//    numérotés SÉPARÉMENT, chacun dans son dossier — une notice produit vaut
//    pour toutes les sociétés qui vendent la référence.
//
// 4. Un article qui a DÉJÀ au moins une photo n'est JAMAIS servi ni complété :
//    on ne remplit que les trous.
//
// 5. RENVOIS (GENDOUBL) résolus DES DEUX CÔTÉS, 10 sauts max comme la fiche de
//    contrôle (cf. services/resolutionArticleService.js) :
//      - une photo rangée sous un NART renvoyé est attribuée à sa fiche ACTIVE ;
//      - un article renvoyé ne REÇOIT pas de photo — c'est sa fiche active qui
//        en reçoit une, et c'est le gencod de l'active qui sert de clé.
//
// 6. CLÉ DE RAPPROCHEMENT = le gencod, en codes-barres STRICTS : 8, 12, 13 ou
//    14 chiffres, comparés sur leur forme canonique (zéros de tête retirés,
//    même logique que utils/codeBarres.js : « 088381121620 » et
//    « 0088381121620 » sont le même code). Tout le reste est écarté et compté
//    au rapport — l'ERP a laissé passer « xxx », « * », « SLN », de la
//    notation scientifique et des codes de 9 à 11 chiffres indiscernables
//    d'une saisie approximative. ⚠️ Ne pas relâcher ce filtre : rattacher la
//    photo d'un AUTRE produit est pire que pas de photo du tout.
//
// 7. Quand plusieurs sociétés ont une photo pour le même gencod, l'ORDRE DE
//    PRIORITÉ fixe `DONNEUSES` tranche (QC d'abord) : deux passages donnent
//    toujours le même résultat.
//
// USAGE
//   node backend/scripts/completerPhotosParGencod.js              # simulation
//   node backend/scripts/completerPhotosParGencod.js --go         # copie réelle
//   node backend/scripts/completerPhotosParGencod.js --type=fiches --go
//   node backend/scripts/completerPhotosParGencod.js --societe=DQ  # une seule receveuse
//   node backend/scripts/completerPhotosParGencod.js --cible="C:\…\test_qctool"
//   node backend/scripts/completerPhotosParGencod.js --limite=200 --go
//
// La SIMULATION est le mode par défaut : lecture seule, elle annonce
// exactement ce qui serait copié et écrit un rapport consultable.

import fs from "fs";
import path from "path";
import { DBFFile } from "dbffile";

// ── Sociétés ────────────────────────────────────────────────────────────────
// Trigramme -> dossier DBF sous \\192.168.0.250\Bases.
// ⚠️ KQ (Koné) est dans `quinckone`, PAS dans `konequincaillerie` comme
// l'annonce backend/data/entreprises.js (vérifié le 18/12/2026 : ce dossier
// n'existe pas sur le partage). QK = Koumac, à ne pas confondre.
const SOCIETES = {
  AW: "allwoods",
  AVB: "avbimport",
  BB: "bourailbricolage",
  DQ: "ducosquincaillerie",
  FMB: "fmb",
  HD: "homedepot",
  LD: "ld",
  LB: "lebroussard",
  MQ: "meare",
  PB: "paitabricolage",
  QC: "qc",
  QK: "quincailleriekoumac",
  VKP: "quincaillerievkp",
  KQ: "quinckone",
  SIT: "sitec",
};

// Sociétés DONNEUSES, par ordre de priorité décroissante (décision client).
// Seules les sociétés dont les photos ont été RANGÉES dans qctool peuvent
// donner : le nommage au NART réel y est garanti.
// HD/WELDOM figure EN DERNIER : ses 9 607 photos ne comptent qu'une fois son
// rangement terminé (le garde-fou `rangementTermine` l'écarte sinon), et cette
// place garantit qu'elle ne prend jamais le pas sur QC, LD ou SIT.
const DONNEUSES = ["QC", "LD", "SIT", "AVB", "AW", "HD"];

// Sociétés écartées du traitement — ni donneuses, ni receveuses.
// ⚠️ TOUTES les sociétés de `Bases` sont traitées (précision client du
// 18/12/2026), HD/WELDOM comprise : elle doit RECEVOIR les photos disponibles
// ailleurs. Elle n'est simplement pas DONNEUSE tant que ses 9 607 photos
// (`STOCK\photo_HD`) n'ont pas été rangées par rangerMediasSociete.js — une
// fois rangées, il suffit de l'ajouter à DONNEUSES.
// ⚠️ À ranger AVANT de la servir : sinon le script, ne voyant aucune photo
// dans `medias\HD\photos`, lui recopiera des photos qu'elle possède déjà sous
// son propre nommage.
const EXCLUES = new Set();

const RACINE_BASES = "\\\\192.168.0.250\\Bases";
const CIBLE_PAR_DEFAUT = "\\\\192.168.0.250\\qctool";

// Extensions d'images reconnues dans un dossier photos/ déjà rangé.
const EXT_IMAGES = new Set([".jpg", ".png", ".webp", ".gif", ".bmp"]);

// Les FICHES TECHNIQUES suivent EXACTEMENT les mêmes règles que les photos
// (demande client du 18/12/2026) : même clé gencod, même résolution des
// renvois, même priorité de donneuses, même « on ne remplit que les trous ».
// Elles vivent simplement dans un autre dossier — une notice produit vaut
// pour toutes les sociétés qui vendent la référence.
const EXT_DOCUMENTS = new Set([".pdf"]);

const TYPES = {
  photos: {
    cle: "photos",
    dossier: "photos",
    extensions: EXT_IMAGES,
    un: "photo",
    plusieurs: "photos",
  },
  fiches: {
    cle: "fiches",
    dossier: "fiches_techniques",
    extensions: EXT_DOCUMENTS,
    un: "fiche technique",
    plusieurs: "fiches techniques",
  },
};

// Longueurs de gencod acceptées comme code-barres (EAN-8 / UPC-A / EAN-13 /
// ITF-14). Les longueurs 9 à 11 sont volontairement REFUSÉES : chez QC elles
// correspondent à des saisies tronquées, pas à des codes-barres.
const LONGUEURS_GENCOD = new Set([8, 12, 13, 14]);

// ── Arguments ───────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
const option = (nom) => {
  const p = args.find((a) => a.startsWith(`--${nom}=`));
  return p ? p.slice(nom.length + 3) : "";
};
const aDrapeau = (nom) => args.includes(`--${nom}`);

if (aDrapeau("aide") || aDrapeau("help")) {
  console.log(`
Partage des photos entre sociétés par le GENCOD.

  node backend/scripts/completerPhotosParGencod.js [options]

Options
  --societe=DQ[,MQ] Limite les sociétés RECEVEUSES (défaut : toutes${
    EXCLUES.size ? `, sauf ${[...EXCLUES].join(", ")}` : ""
  })
  --type=photos     Photos seules | --type=fiches : fiches techniques seules
                    (défaut : les deux)
  --sans-controle   Traite aussi une société dont le rangement n'est pas fini
                    (⚠️ risque : des photos empruntées par-dessus les siennes)
  --donneuses=QC,LD Remplace l'ordre de priorité des donneuses
                    (défaut : ${DONNEUSES.join(" > ")})
  --cible=CHEMIN    Racine qctool (défaut : ${CIBLE_PAR_DEFAUT})
  --bases=CHEMIN    Racine des bases DBF (défaut : ${RACINE_BASES})
  --limite=N        N premières copies seulement (test)
  --go              COPIE RÉELLE (sans ce drapeau : simulation)
  --aide            Cette aide
`);
  process.exit(0);
}

const racineCible = option("cible") || CIBLE_PAR_DEFAUT;
const racineBases = option("bases") || RACINE_BASES;
const reel = aDrapeau("go");
const limite = Number(option("limite")) || 0;

const donneuses = (option("donneuses") || "")
  .split(",")
  .map((t) => t.trim().toUpperCase())
  .filter(Boolean);
const ordreDonneuses = donneuses.length ? donneuses : DONNEUSES;

// Types de médias traités : photos, fiches (techniques) ou les deux.
const typeDemande = (option("type") || "tout").toLowerCase();
const typesDemandes =
  typeDemande === "photos"
    ? ["photos"]
    : typeDemande === "fiches"
      ? ["fiches"]
      : ["photos", "fiches"];

const receveusesDemandees = (option("societe") || "")
  .split(",")
  .map((t) => t.trim().toUpperCase())
  .filter(Boolean);

const dossierMedias = path.join(racineCible, "medias");
const dossierTrace = path.join(dossierMedias, "_photos_partagees");

// ── Utilitaires d'affichage ─────────────────────────────────────────────────
const fmtOctets = (n) => {
  if (n < 1024) return `${n} o`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} Ko`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} Mo`;
  return `${(n / 1024 ** 3).toFixed(2)} Go`;
};
const fmtDuree = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${String(s % 60).padStart(2, "0")} s`;
};
const horodatage = () => {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}h${p(d.getMinutes())}`;
};

// ── Codes-barres et NART : copies autonomes de utils/codeBarres.js ──────────
// (le script ne doit importer AUCUN module applicatif — même règles, même
// commentaires de référence ; toute évolution de l'util doit être reportée ici)

/** Forme canonique d'un code-barres : les chiffres sans les zéros de tête. */
const canoniserGencod = (valeur) => {
  const brut = String(valeur ?? "").trim();
  if (!/^\d+$/.test(brut)) return null;
  if (!LONGUEURS_GENCOD.has(brut.length)) return null;
  const canon = brut.replace(/^0+/, "");
  // Un code réduit à moins de 7 chiffres n'est plus un code-barres : c'est un
  // compteur ou un NART padé. On ne lui invente pas de correspondance.
  if (canon.length < 7) return null;
  return canon;
};

/** Écritures équivalentes d'un NART (« 12345 » ↔ « 012345 »). */
const variantesNart = (nart) => {
  const brut = String(nart ?? "").trim().toUpperCase();
  if (!brut) return [];
  if (!/^\d+$/.test(brut)) return [brut];
  const formes = [brut];
  const canon = brut.replace(/^0+/, "") || "0";
  if (!formes.includes(canon)) formes.push(canon);
  const pade = canon.padStart(6, "0");
  if (!formes.includes(pade)) formes.push(pade);
  return formes;
};

// ── 1 · Lecture des catalogues ──────────────────────────────────────────────

/**
 * Charge un `article.dbf` et construit les index nécessaires au rapprochement.
 * ⚠️ readMode "loose" OBLIGATOIRE : les .dbf hérités ont des champs dupliqués
 * qui font planter l'ouverture stricte (règle du projet).
 */
const chargerCatalogue = async (trig, chemin) => {
  const dbf = await DBFFile.open(chemin, { readMode: "loose" });
  const fiches = await dbf.readRecords(dbf.recordCount);

  const articles = []; // { nart, gencod, gendoubl } dans l'ordre du DBF
  const nartParVariante = new Map(); // écriture -> forme exacte du catalogue
  const gendoublParNart = new Map(); // NART exact -> NART cible du renvoi

  for (const f of fiches) {
    const nart = String(f.NART ?? "").trim().toUpperCase();
    if (!nart) continue;
    const gencod = String(f.GENCOD ?? "").trim();
    // ⚠️ GENDOUBL porte un NUMÉRO D'ARTICLE, pas un code-barres (malgré son
    // nom). Le champ est absent du catalogue de QK : d'où le ?? "".
    const gendoubl = String(f.GENDOUBL ?? "").trim().toUpperCase();
    articles.push({ nart, gencod, gendoubl });
    // La FORME EXACTE du catalogue est prioritaire sur toute variante : deux
    // articles « 12345 » et « 012345 » peuvent coexister.
    nartParVariante.set(nart, nart);
    if (gendoubl) gendoublParNart.set(nart, gendoubl);
  }
  // 2e passe : les écritures équivalentes ne comblent que ce qui manque.
  for (const a of articles) {
    for (const v of variantesNart(a.nart)) {
      if (!nartParVariante.has(v)) nartParVariante.set(v, a.nart);
    }
  }

  /**
   * Résout un NART vers sa fiche ACTIVE en suivant la chaîne de renvois
   * GENDOUBL — 10 sauts max, arrêt sur la dernière fiche trouvée (même règle
   * que resolutionArticleService.resoudreArticleActif).
   */
  const actif = (nart) => {
    let courant = nartParVariante.get(String(nart ?? "").trim().toUpperCase());
    if (!courant) return null;
    for (let sauts = 0; sauts < 10; sauts++) {
      const cible = gendoublParNart.get(courant);
      if (!cible) break;
      const suivant = nartParVariante.get(cible);
      if (!suivant || suivant === courant) break;
      courant = suivant;
    }
    return courant;
  };

  return { trig, articles, nartParVariante, gendoublParNart, actif };
};

// ── 2 · Inventaire des fichiers déjà rangés ─────────────────────────────────

/**
 * Liste les fichiers d'un type (photos ou fiches techniques) présents à la
 * RACINE de `medias/<TRIG>/<dossier>`, groupés par NART. Les sous-dossiers
 * (_nart_inconnu, notices, anciennes, divers…) sont volontairement ignorés :
 * on ne partage que ce dont le rattachement au catalogue est certain.
 *
 * @returns {Map<string, Array>} NART exact -> [{ chemin, ext, num, taille }]
 */
const inventorierFichiers = (trig, catalogue, typeCfg) => {
  const dossier = path.join(dossierMedias, trig, typeCfg.dossier);
  const parNart = new Map();
  const horsCatalogue = [];
  if (!fs.existsSync(dossier)) return { dossier, parNart, horsCatalogue };

  let entrees = [];
  try {
    entrees = fs.readdirSync(dossier, { withFileTypes: true });
  } catch {
    return { dossier, parNart, horsCatalogue };
  }

  for (const e of entrees) {
    if (!e.isFile()) continue;
    const ext = path.extname(e.name).toLowerCase();
    if (!typeCfg.extensions.has(ext)) continue;
    const base = e.name.slice(0, e.name.length - path.extname(e.name).length);
    // « 670761_2 » -> NART 670761, variante n° 2 ; « 670761 » -> principale.
    const m = base.match(/^(.*?)(?:_(\d+))?$/);
    const codeBrut = (m?.[1] || base).toUpperCase();
    const num = m?.[2] ? Number(m[2]) : 0;
    const nart = catalogue.nartParVariante.get(codeBrut);
    if (!nart) {
      horsCatalogue.push(e.name);
      continue;
    }
    let taille = 0;
    let mtime = 0;
    try {
      const st = fs.statSync(path.join(dossier, e.name));
      taille = st.size;
      mtime = st.mtimeMs;
    } catch {
      /* fichier disparu entre le listing et le stat : ignoré */
    }
    if (!parNart.has(nart)) parNart.set(nart, []);
    parNart.get(nart).push({
      chemin: path.join(dossier, e.name),
      nom: e.name,
      ext,
      num,
      taille,
      mtime,
    });
  }

  // Principale (num 0) d'abord, puis _1, _2… : l'ordre du donneur est conservé.
  for (const liste of parNart.values()) liste.sort((a, b) => a.num - b.num);
  return { dossier, parNart, horsCatalogue };
};

/**
 * Regroupe les photos d'un NART RENVOYÉ sous sa fiche ACTIVE (règle 5) :
 * `medias/QC/photos/830526.jpg` où 830526 renvoie vers 901930 devient une
 * photo de 901930, placée APRÈS les photos propres de l'active.
 */
const replierSurFichesActives = (catalogue, parNart) => {
  const replie = new Map();
  const renvois = []; // { nartRenvoye, nartActif, nb }
  const entrees = [...parNart.entries()];
  // Les fiches actives d'abord : leurs photos gardent le premier rang.
  entrees.sort((a, b) => {
    const aRenvoi = catalogue.gendoublParNart.has(a[0]) ? 1 : 0;
    const bRenvoi = catalogue.gendoublParNart.has(b[0]) ? 1 : 0;
    return aRenvoi - bRenvoi;
  });
  for (const [nart, photos] of entrees) {
    const cible = catalogue.actif(nart) || nart;
    if (cible !== nart) renvois.push({ nartRenvoye: nart, nartActif: cible, nb: photos.length });
    if (!replie.has(cible)) replie.set(cible, []);
    replie.get(cible).push(...photos);
  }
  return { replie, renvois };
};

// ── En-tête ─────────────────────────────────────────────────────────────────
console.log("\n═══ Partage des photos entre sociétés (clé GENCOD) ═══\n");
console.log(`Racine médias : ${dossierMedias}`);
console.log(`Catalogues    : ${racineBases}`);
console.log(`Donneuses     : ${ordreDonneuses.join(" > ")}`);
console.log(
  `Mode          : ${reel ? "COPIE RÉELLE" : "SIMULATION (aucune écriture hors rapport)"}`,
);
if (limite) console.log(`Limite        : ${limite} copie(s) — test`);
console.log("");

if (!fs.existsSync(dossierMedias)) {
  console.error(
    `❌ Dossier médias introuvable : ${dossierMedias}\n` +
      `   Lancer d'abord rangerMediasSociete.js, ou préciser --cible=`,
  );
  process.exit(1);
}

if (reel) {
  // Test d'écriture AVANT de lire 350 000 fiches articles : inutile de faire
  // attendre l'utilisateur pour échouer ensuite sur un refus de droits.
  try {
    const temoin = path.join(dossierMedias, `._test_ecriture_${Date.now()}.tmp`);
    fs.writeFileSync(temoin, "test");
    fs.unlinkSync(temoin);
  } catch (e) {
    console.error(
      `❌ Écriture refusée sur ${dossierMedias}\n   ${e.message}\n\n` +
        `   Le compte qui lance ce script doit avoir le droit d'écriture sur le\n` +
        `   partage. À voir avec l'administrateur réseau — sur un partage Samba,\n` +
        `   vérifier aussi que le partage lui-même n'est pas en lecture seule.`,
    );
    process.exit(1);
  }
}

/**
 * Le rangement de cette société est-il TERMINÉ ?
 *
 * ⚠️ GARDE-FOU ESSENTIEL (18/12/2026) : lire un dossier photos à moitié copié
 * est le pire scénario de ce script. Une société donneuse incomplète donne
 * moins qu'elle ne devrait (bénin), mais une société RECEVEUSE incomplète voit
 * ses articles comme « sans photo » et reçoit la photo d'une autre société
 * par-dessus celle qu'elle possède en réalité (grave, et difficile à défaire).
 *
 * Preuve utilisée : rangerMediasSociete.js écrit son rapport dans
 * `medias\<TRIG>\_rapports\` À LA FIN de la copie réelle, et les rapports de
 * simulation portent le suffixe `_SIMULATION`. Un rapport définitif = une
 * copie allée à son terme. `--sans-controle` passe outre.
 */
const rangementTermine = (trig) => {
  const dossierRapports = path.join(dossierMedias, trig, "_rapports");
  try {
    return fs
      .readdirSync(dossierRapports)
      .some((n) => n.startsWith(`rangement_${trig}_`) && !n.includes("_SIMULATION"));
  } catch {
    return false;
  }
};

// Sociétés qui possèdent un fonds média PROPRE (dossier source sur le Rcommun
// ou le partage SITEC), donc les seules qui puissent être EN COURS de
// rangement. Doit rester aligné sur SOCIETES de rangerMediasSociete.js.
const SOURCES_PROPRES = new Set(["QC", "LD", "SIT", "AVB", "AW", "HD"]);

const sansControle = aDrapeau("sans-controle");
// ⚠️ NE PAS revenir à « un dossier photos existe » comme signal d'alerte
// (bogue constaté le 18/12/2026) : ce script CREE lui-même le dossier photos
// des 15 sociétés, si bien qu'au second passage DQ, MQ, KQ… passaient pour des
// rangements inachevés et étaient écartées — 9 receveuses perdues en silence.
// Est suspecte une société qui a un fonds propre, ou dont le rangement a
// laissé une trace (`_rapports`), sans rapport DÉFINITIF.
const nonRangees = Object.keys(SOCIETES).filter(
  (t) =>
    (SOURCES_PROPRES.has(t) ||
      fs.existsSync(path.join(dossierMedias, t, "_rapports"))) &&
    !rangementTermine(t),
);
if (nonRangees.length) {
  console.log(
    `⚠️ Rangement NON terminé (aucun rapport définitif dans _rapports) : ${nonRangees.join(", ")}`,
  );
  console.log(
    sansControle
      ? "   --sans-controle : traitée malgré tout, à tes risques.\n"
      : "   → société ÉCARTÉE (ni donneuse, ni receveuse). Relancer après la copie,\n" +
          "     ou forcer avec --sans-controle.\n",
  );
}
const ecarteeRangement = (t) => !sansControle && nonRangees.includes(t);

// Sociétés réellement traitables : catalogue présent sur le partage.
const trigrammes = Object.keys(SOCIETES).filter((t) => {
  if (receveusesDemandees.length) {
    // Une société explicitement demandée reste traitée même si elle est exclue
    // par défaut, mais les donneuses doivent rester chargées.
    if (!receveusesDemandees.includes(t) && !ordreDonneuses.includes(t)) return false;
  } else if (EXCLUES.has(t) && !ordreDonneuses.includes(t)) {
    return false;
  }
  return fs.existsSync(path.join(racineBases, SOCIETES[t], "article.dbf"));
});

const manquantes = Object.keys(SOCIETES).filter(
  (t) => !fs.existsSync(path.join(racineBases, SOCIETES[t], "article.dbf")),
);
if (manquantes.length) {
  console.log(`⚠️ Catalogue introuvable, société ignorée : ${manquantes.join(", ")}\n`);
}

// ── 3 · Chargement ──────────────────────────────────────────────────────────
console.log("Lecture des catalogues articles…");
const debutDbf = Date.now();
const catalogues = new Map();
for (const trig of trigrammes) {
  const chemin = path.join(racineBases, SOCIETES[trig], "article.dbf");
  const t0 = Date.now();
  try {
    const cat = await chargerCatalogue(trig, chemin);
    catalogues.set(trig, cat);
    console.log(
      `  ${trig.padEnd(4)} ${String(cat.articles.length).padStart(7)} articles  (${fmtDuree(Date.now() - t0)})`,
    );
  } catch (e) {
    console.log(`  ${trig.padEnd(4)} ❌ ${e.message}`);
  }
}
console.log(`  → ${fmtDuree(Date.now() - debutDbf)}\n`);

// ── 4 · Index des donneuses, puis rapprochement — UNE PASSE PAR TYPE ───────
// Photos et fiches techniques suivent la même mécanique de bout en bout : on
// la joue une fois par type demandé, et les deux plans s'additionnent dans un
// seul `plan` — une seule copie, un seul rapport, un seul journal CSV.
const plan = []; // { source, cible, type, trig, nart, donneuse, nartDonneur, cle }
const renvoisDonneuses = []; // { type, trig, nartRenvoye, nartActif, nb }
const ambigus = []; // { type, trig, cle, narts }

const traiterType = (typeCfg) => {
// ── 4 · Index des donneuses : gencod -> photos ──────────────────────────────
console.log(`Inventaire des ${typeCfg.plusieurs} disponibles…`);
const index = new Map(); // trig donneuse -> { parNart, parGencod, dossier }

for (const trig of ordreDonneuses) {
  const cat = catalogues.get(trig);
  if (!cat) continue;
  // Garde-fou : une donneuse dont la copie de rangement n'est pas finie
  // donnerait un inventaire partiel.
  if (ecarteeRangement(trig)) continue;
  const { dossier, parNart, horsCatalogue } = inventorierFichiers(trig, cat, typeCfg);
  const { replie, renvois } = replierSurFichesActives(cat, parNart);
  for (const r of renvois) renvoisDonneuses.push({ type: typeCfg.cle, trig, ...r });

  // gencod canonique -> NART actif portant des fichiers de ce type.
  const parGencod = new Map();
  for (const a of cat.articles) {
    // Un article renvoyé n'entre pas dans l'index : c'est sa fiche active qui
    // porte le rapprochement (et ses photos, repliées juste au-dessus).
    if (cat.gendoublParNart.has(a.nart)) continue;
    const cle = canoniserGencod(a.gencod);
    if (!cle) continue;
    if (!replie.has(a.nart)) continue;
    if (!parGencod.has(cle)) parGencod.set(cle, []);
    parGencod.get(cle).push(a.nart);
  }
  // Ambiguïté : deux articles DIFFÉRENTS de la même société sous le même
  // code-barres, chacun avec sa photo. On tranche (plus de photos, puis la
  // plus récente) et on le signale au rapport.
  for (const [cle, narts] of parGencod.entries()) {
    if (narts.length > 1) {
      narts.sort((a, b) => {
        const pa = replie.get(a) || [];
        const pb = replie.get(b) || [];
        return pb.length - pa.length || (pb[0]?.mtime || 0) - (pa[0]?.mtime || 0);
      });
      ambigus.push({ type: typeCfg.cle, trig, cle, narts: [...narts] });
    }
  }

  index.set(trig, { dossier, parNart: replie, parGencod, horsCatalogue });
  const nbFichiers = [...replie.values()].reduce((s, l) => s + l.length, 0);
  console.log(
    `  ${trig.padEnd(4)} ${String(nbFichiers).padStart(6)} fichiers · ${String(replie.size).padStart(6)} articles servis · ${String(parGencod.size).padStart(6)} gencods exploitables${
      horsCatalogue.length ? ` · ${horsCatalogue.length} hors catalogue` : ""
    }`,
  );
}
console.log("");

const donneusesActives = ordreDonneuses.filter((t) => index.get(t)?.parGencod.size);
if (!donneusesActives.length) {
  console.warn(
    "❌ Aucune société donneuse n'a de fichiers rangés dans ce dossier médias.\n" +
      "   Vérifier --cible= (la copie de rangement est-elle terminée ?).",
  );
  return { index, statsParSociete: [] };
}

// ── 5 · Rapprochement ───────────────────────────────────────────────────────
const receveuses = trigrammes.filter(
  (t) =>
    !ecarteeRangement(t) &&
    (receveusesDemandees.length
      ? receveusesDemandees.includes(t)
      : !EXCLUES.has(t)),
);

console.log("Rapprochement par gencod…");
const statsParSociete = [];

for (const trig of receveuses) {
  const cat = catalogues.get(trig);
  if (!cat) continue;
  const { parNart: dejaServis } = inventorierFichiers(trig, cat, typeCfg);
  const dossierCible = path.join(dossierMedias, trig, typeCfg.dossier);

  const stat = {
    trig,
    articles: cat.articles.length,
    dejaFichier: 0,
    renvois: 0,
    sansGencod: 0,
    sansCorrespondance: 0,
    servis: 0,
    fichiers: 0,
    parDonneuse: new Map(),
    // Couverture POTENTIELLE : combien d'articles chaque donneuse pourrait
    // servir, indépendamment de l'ordre de priorité. Sans ce compteur, une
    // donneuse qui passe après QC paraît marginale alors qu'elle couvre en
    // réalité une bonne part du catalogue — c'est le cas de LD, grossiste qui
    // vend à presque toutes les entités du groupe (remarque client du
    // 18/12/2026).
    couverture: new Map(),
  };

  for (const a of cat.articles) {
    // Règle 5 : un article renvoyé ne reçoit rien, sa fiche active est servie.
    if (cat.gendoublParNart.has(a.nart)) {
      stat.renvois++;
      continue;
    }
    // Règle 4 : on ne remplit que les trous.
    if (dejaServis.has(a.nart)) {
      stat.dejaFichier++;
      continue;
    }
    const cle = canoniserGencod(a.gencod);
    if (!cle) {
      stat.sansGencod++;
      continue;
    }

    // Règle 7 : ordre de priorité fixe des donneuses. On parcourt TOUTES les
    // donneuses malgré tout — la première trouvée gagne, les suivantes ne
    // servent qu'à mesurer la couverture potentielle.
    let trouve = null;
    for (const d of donneusesActives) {
      if (d === trig) continue;
      const narts = index.get(d).parGencod.get(cle);
      if (!narts || !narts.length) continue;
      const nartDonneur = narts[0]; // déjà trié : plus de photos, plus récente
      const photos = index.get(d).parNart.get(nartDonneur);
      if (!photos || !photos.length) continue;
      stat.couverture.set(d, (stat.couverture.get(d) || 0) + 1);
      if (!trouve) trouve = { donneuse: d, nartDonneur, photos };
    }
    if (!trouve) {
      stat.sansCorrespondance++;
      continue;
    }

    // Règle 3 : TOUS les fichiers du donneur, renumérotés sous le NART local.
    trouve.photos.forEach((p, i) => {
      plan.push({
        source: p.chemin,
        cible: path.join(dossierCible, `${a.nart}${i ? `_${i}` : ""}${p.ext}`),
        dossierCible,
        type: typeCfg.cle,
        trig,
        nart: a.nart,
        donneuse: trouve.donneuse,
        nartDonneur: trouve.nartDonneur,
        nomDonneur: p.nom,
        cle,
        gencod: a.gencod,
        taille: p.taille,
      });
    });
    stat.servis++;
    stat.fichiers += trouve.photos.length;
    stat.parDonneuse.set(
      trouve.donneuse,
      (stat.parDonneuse.get(trouve.donneuse) || 0) + 1,
    );
  }

  statsParSociete.push(stat);
  console.log(
    `  ${trig.padEnd(4)} ${String(stat.servis).padStart(6)} article(s) à servir · ${String(stat.fichiers).padStart(6)} fichier(s)` +
      `   [déjà : ${stat.dejaFichier} · renvois : ${stat.renvois} · sans gencod : ${stat.sansGencod} · sans équivalent : ${stat.sansCorrespondance}]`,
  );
}
console.log("");

return { index, statsParSociete };
};

const resultatsParType = new Map();
for (const cleType of typesDemandes) {
  console.log(`═══ ${TYPES[cleType].plusieurs.toUpperCase()} ═══
`);
  resultatsParType.set(cleType, traiterType(TYPES[cleType]));
}

const planLimite = limite ? plan.slice(0, limite) : plan;
const volume = planLimite.reduce((s, l) => s + l.taille, 0);
const totalServis = [...resultatsParType.values()].reduce(
  (s, r) => s + r.statsParSociete.reduce((n, x) => n + x.servis, 0),
  0,
);

// ── 6 · Rapport et journal des emprunts ─────────────────────────────────────
const construireRapport = (bilan) => {
  const l = [];
  l.push("PARTAGE DES PHOTOS ENTRE SOCIÉTÉS — CLÉ GENCOD");
  l.push(`Date            : ${new Date().toLocaleString("fr-FR")}`);
  l.push(`Racine médias   : ${dossierMedias}`);
  l.push(`Catalogues      : ${racineBases}`);
  l.push(`Donneuses       : ${ordreDonneuses.join(" > ")}`);
  l.push(`Mode            : ${reel ? "COPIE RÉELLE" : "SIMULATION"}`);
  if (limite) l.push(`Limite          : ${limite} copie(s)`);
  l.push("");
  l.push(`Articles servis : ${totalServis}`);
  l.push(`Fichiers copiés : ${planLimite.length}  (${fmtOctets(volume)})`);
  l.push("");
  for (const [cleType, res] of resultatsParType) {
    const tc = TYPES[cleType];
    l.push(`══ ${tc.plusieurs.toUpperCase()} ══`);
    l.push("");
    l.push("── DISPONIBLES CHEZ LES DONNEUSES ──");
    for (const t of ordreDonneuses) {
      const idx = res.index.get(t);
      if (!idx) continue;
      const nb = [...idx.parNart.values()].reduce((n, x) => n + x.length, 0);
      l.push(
        `  ${t.padEnd(4)} ${String(nb).padStart(6)} fichiers · ${String(idx.parNart.size).padStart(6)} articles · ${String(idx.parGencod.size).padStart(6)} gencods`,
      );
    }
    l.push("");
    l.push("── COUVERTURE PAR DONNEUSE (toutes receveuses confondues) ──");
    l.push("   « retenus » = articles effectivement servis par elle (ordre de priorité)");
    l.push("   « possible » = articles qu'elle aurait pu servir, même battue par une autre");
    for (const d of ordreDonneuses) {
      const retenus = res.statsParSociete.reduce((n, x) => n + (x.parDonneuse.get(d) || 0), 0);
      const possible = res.statsParSociete.reduce((n, x) => n + (x.couverture.get(d) || 0), 0);
      if (!retenus && !possible) continue;
      l.push(
        `  ${d.padEnd(4)} retenus ${String(retenus).padStart(6)} · possible ${String(possible).padStart(6)}`,
      );
    }
    l.push("");
    l.push("── DÉTAIL PAR SOCIÉTÉ RECEVEUSE ──");
    for (const st of res.statsParSociete) {
      l.push(
        `  ${st.trig.padEnd(4)} ${String(st.articles).padStart(7)} articles | servis ${String(st.servis).padStart(6)}` +
          ` (${st.fichiers} fichiers) | déjà ${String(st.dejaFichier).padStart(6)} | renvois ${String(st.renvois).padStart(5)}` +
          ` | sans gencod ${String(st.sansGencod).padStart(6)} | sans équivalent ${String(st.sansCorrespondance).padStart(6)}`,
      );
      const rep = [...st.parDonneuse.entries()].map(([d, n]) => `${d}:${n}`).join(" · ");
      if (rep) l.push(`        donneuses retenues   : ${rep}`);
      const cov = ordreDonneuses
        .filter((d) => st.couverture.get(d))
        .map((d) => `${d}:${st.couverture.get(d)}`)
        .join(" · ");
      if (cov) l.push(`        couverture possible  : ${cov}`);
    }
    l.push("");
  }
  if (ambigus.length) {
    l.push("");
    l.push(
      `── GENCODS PORTÉS PAR PLUSIEURS ARTICLES PHOTOGRAPHIÉS CHEZ LA DONNEUSE (${ambigus.length}) ──`,
    );
    l.push("   (la 1re référence a été retenue : plus de photos, puis la plus récente)");
    for (const a of ambigus.slice(0, 200)) {
      l.push(
        `  ${a.trig} ${TYPES[a.type].plusieurs}  gencod ${a.cle}  ->  ${a.narts.join(", ")}`,
      );
    }
    if (ambigus.length > 200) l.push(`  … et ${ambigus.length - 200} autre(s)`);
  }
  if (renvoisDonneuses.length) {
    l.push("");
    l.push(
      `── PHOTOS RATTACHÉES À LA FICHE ACTIVE (renvois GENDOUBL, ${renvoisDonneuses.length}) ──`,
    );
    for (const r of renvoisDonneuses.slice(0, 200)) {
      l.push(
        `  ${r.trig} ${TYPES[r.type].plusieurs}  ${r.nartRenvoye} -> ${r.nartActif}  (${r.nb} fichier(s))`,
      );
    }
    if (renvoisDonneuses.length > 200) {
      l.push(`  … et ${renvoisDonneuses.length - 200} autre(s)`);
    }
  }
  const hors = [...resultatsParType.values()].flatMap((res) =>
    ordreDonneuses.flatMap((t) =>
      (res.index.get(t)?.horsCatalogue || []).map((n) => `${t}  ${n}`),
    ),
  );
  if (hors.length) {
    l.push("");
    l.push(`── PHOTOS DONT LE NOM N'EST PAS UN NART DU CATALOGUE (${hors.length}) ──`);
    l.push("   (non partagées : rattachement incertain)");
    for (const h of hors.slice(0, 100)) l.push(`  ${h}`);
    if (hors.length > 100) l.push(`  … et ${hors.length - 100} autre(s)`);
  }
  if (bilan) {
    l.push("");
    l.push("── BILAN DE LA COPIE ──");
    l.push(...bilan.map((x) => `  ${x}`));
  }
  l.push("");
  return l.join("\n");
};

const ecrireTrace = (contenu, prefixe, ext = "txt") => {
  try {
    fs.mkdirSync(dossierTrace, { recursive: true });
    const chemin = path.join(
      dossierTrace,
      `${prefixe}_${horodatage()}${reel ? "" : "_SIMULATION"}.${ext}`,
    );
    fs.writeFileSync(chemin, contenu, "utf8");
    return chemin;
  } catch (e) {
    console.warn(`⚠️ ${prefixe} non enregistré : ${e.message}`);
    return "";
  }
};

// Journal des emprunts : c'est LUI qui permet de revenir en arrière (chaque
// ligne = un fichier déposé chez une société qui ne le possédait pas).
const construireCsv = () =>
  [
    "type;societe_receveuse;nart_receveur;gencod;societe_donneuse;nart_donneur;fichier_donneur;fichier_depose",
    ...planLimite.map((l) =>
      [
        l.type,
        l.trig,
        l.nart,
        l.gencod,
        l.donneuse,
        l.nartDonneur,
        l.nomDonneur,
        path.basename(l.cible),
      ].join(";"),
    ),
  ].join("\r\n");

const dossiersManquants = Object.keys(SOCIETES).flatMap((trig) =>
  ["photos", "fiches_techniques"]
    .map((sd) => path.join(dossierMedias, trig, sd))
    .filter((d) => !fs.existsSync(d)),
);

if (!reel) {
  console.log("── Simulation ──");
  console.log(`  articles à servir : ${totalServis}`);
  console.log(`  fichiers à copier : ${planLimite.length}  (${fmtOctets(volume)})`);
  if (dossiersManquants.length) {
    console.log(`  dossiers à créer  : ${dossiersManquants.length}`);
    for (const d of dossiersManquants) console.log(`     ${d}`);
  }
  const rapport = ecrireTrace(construireRapport(null), "partage_photos");
  const csv = ecrireTrace(construireCsv(), "emprunts", "csv");
  if (rapport) console.log(`\n  Rapport  : ${rapport}`);
  if (csv) console.log(`  Emprunts : ${csv}`);
  console.log(
    "\nSIMULATION terminée — aucun fichier n'a été copié." +
      "\nPour lancer la copie : node backend/scripts/completerPhotosParGencod.js --go\n",
  );
  process.exit(0);
}

// ── 7 · Copie ───────────────────────────────────────────────────────────────
// ⚠️ TOUTES les entités de `Bases` ont leur dossier dans `medias`, même celles
// qui n'ont aucune photo à elles et aucun équivalent trouvé ailleurs (demande
// client du 18/12/2026) : l'arborescence doit être complète et prévisible, et
// un dossier vide dit « cherché, rien trouvé » là où un dossier absent laisse
// croire que la société a été oubliée.
const dossiersCrees = [];
for (const trig of Object.keys(SOCIETES)) {
  for (const d of [
    path.join(dossierMedias, trig, "photos"),
    path.join(dossierMedias, trig, "fiches_techniques"),
  ]) {
    if (!fs.existsSync(d)) {
      dossiersCrees.push(d);
      fs.mkdirSync(d, { recursive: true });
    }
  }
}
if (dossiersCrees.length) {
  console.log(`Dossiers créés (${dossiersCrees.length}) :`);
  for (const d of dossiersCrees) console.log(`  ${d}`);
  console.log("");
}

console.log(`Copie de ${planLimite.length} fichier(s)…\n`);
const debut = Date.now();
let copies = 0;
let sautes = 0;
let octets = 0;
const erreurs = [];

for (let i = 0; i < planLimite.length; i++) {
  const ligne = planLimite[i];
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
    erreurs.push(`${ligne.trig} ${ligne.nart} <- ${ligne.donneuse} ${ligne.nomDonneur} : ${e.message}`);
  }

  if ((i + 1) % 250 === 0 || i === planLimite.length - 1) {
    const ecoule = Date.now() - debut;
    const reste = Math.round((ecoule / (i + 1)) * (planLimite.length - i - 1));
    process.stdout.write(
      `\r  ${i + 1}/${planLimite.length}  ·  ${copies} copiés, ${sautes} déjà là, ${erreurs.length} erreur(s)  ·  ${fmtOctets(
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
const cheminRapport = ecrireTrace(construireRapport(bilan), "partage_photos");
const cheminCsv = ecrireTrace(construireCsv(), "emprunts", "csv");

console.log("── Bilan ──");
console.log(`  copiés : ${copies}   déjà présents : ${sautes}   erreurs : ${erreurs.length}`);
console.log(`  volume : ${fmtOctets(octets)}   durée : ${fmtDuree(Date.now() - debut)}`);
if (erreurs.length) {
  console.log(`\n  ⚠️ ${erreurs.length} erreur(s) :`);
  for (const e of erreurs.slice(0, 15)) console.log(`    ${e}`);
  if (erreurs.length > 15) console.log("    … voir le rapport");
}
if (cheminRapport) console.log(`\n  Rapport  : ${cheminRapport}`);
if (cheminCsv) console.log(`  Emprunts : ${cheminCsv}`);
console.log("\n✔ Terminé. Aucun fichier d'origine n'a été modifié.\n");
