// backend/services/inventaireWatchService.js
import fs from "fs";
import path from "path";
import os from "os";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import Zone from "../models/ZoneModel.js";
import FicheControle from "../models/FicheControleModel.js";
import LigneBipage from "../models/LigneBipageModel.js";
import InventaireCollecte from "../models/InventaireCollecteModel.js";
// Enregistre le modèle User pour le populate ci-dessous.
// ⚠️ La casse EXACTE du chemin compte : sous Windows, "userModel.js" et
// "UserModel.js" désignent le même fichier mais forment deux specifiers ESM
// distincts → le module est évalué deux fois et mongoose lève
// « Cannot overwrite `User` model once compiled ».
import "../models/UserModel.js";
import {
  config,
  parseDat,
  construireLignes,
  ecrirePDF,
  extraireCodeZone,
  estFichierDat,
  getInventaireDirs,
  racineInventaire,
  resoudreCheminPdf,
  assurerPdfFiche,
  sanitizeName,
} from "./ficheControleService.js";
import {
  deposerFichierInventaireFtp,
  miroirInventaireActif,
} from "./inventaireFtpService.js";
import { fusionnerLignesCollectes } from "./inventaireCumulService.js";
import { deposerDocumentFtp } from "./documentsFtpService.js";
import { emitInventaireMaj } from "../socket/inventaireEvents.js";
import { enteteFicheImport } from "./bipageImportService.js";

let isRunning = false;
let intervalHandle = null;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ─── INSTRUMENTATION DU CYCLE (phase 05 QUATER, 07/12/2026) ─────────────────
// Agrégats par passage, remis à zéro à chaque tickOnce. Quatre chronomètres
// (réseau fs / Mongo / PDF / impression) alimentés par `chrono()`, posé
// autour des opérations EXISTANTES sans en changer l'ordre ni la sémantique.
// Journalisation anti-saturation : une ligne par cycle seulement s'il a eu de
// l'activité ou duré plus de SEUIL_CYCLE_LOG_MS ; sinon un résumé toutes les
// RESUME_CYCLE_MS. Les cycles SAUTÉS (un passage encore en cours) sont
// comptés — c'est le signal « le cycle déborde de son intervalle ».
const SEUIL_CYCLE_LOG_MS = 2000;
const RESUME_CYCLE_MS = 10 * 60 * 1000;
const statsCycle = {
  sessions: 0,
  dossiers: 0,
  fichiersExamines: 0,
  fichiersTraites: 0,
  fsMs: 0,
  mongoMs: 0,
  pdfMs: 0,
  impressionMs: 0,
};
let cyclesSautes = 0;
let cyclesDepuisResume = 0;
let dernierResumeAt = Date.now();
const resetStatsCycle = () => {
  statsCycle.sessions = 0;
  statsCycle.dossiers = 0;
  statsCycle.fichiersExamines = 0;
  statsCycle.fichiersTraites = 0;
  statsCycle.fsMs = 0;
  statsCycle.mongoMs = 0;
  statsCycle.pdfMs = 0;
  statsCycle.impressionMs = 0;
};
const chrono = async (poste, fn) => {
  const t0 = Date.now();
  try {
    return await fn();
  } finally {
    statsCycle[poste] += Date.now() - t0;
  }
};
const loguerCycle = (dureeMs) => {
  cyclesDepuisResume += 1;
  const actif = statsCycle.fichiersTraites > 0 || dureeMs > SEUIL_CYCLE_LOG_MS;
  const ligne =
    `[WatchInv] cycle ${dureeMs}ms: sessions=${statsCycle.sessions} ` +
    `dossiers=${statsCycle.dossiers} examines=${statsCycle.fichiersExamines} ` +
    `traites=${statsCycle.fichiersTraites} | fs=${statsCycle.fsMs}ms ` +
    `mongo=${statsCycle.mongoMs}ms pdf=${statsCycle.pdfMs}ms ` +
    `impression=${statsCycle.impressionMs}ms | sautes=${cyclesSautes}`;
  if (actif) {
    console.log(ligne);
  } else if (Date.now() - dernierResumeAt > RESUME_CYCLE_MS) {
    console.log(`${ligne} (résumé de ${cyclesDepuisResume} cycles calmes)`);
    dernierResumeAt = Date.now();
    cyclesDepuisResume = 0;
  }
};

/**
 * Impression silencieuse via pdf-to-printer.
 * On copie d'abord le PDF vers un fichier local temporaire SANS espaces :
 * SumatraPDF (utilisé par pdf-to-printer) échoue souvent sur les chemins
 * réseau UNC et/ou contenant des espaces.
 */
export const imprimerPdf = async (filePath) => {
  const mod = await import("pdf-to-printer").catch(() => null);
  if (!mod) {
    throw new Error("pdf-to-printer non installé (npm i pdf-to-printer)");
  }
  const ptp = mod.default && mod.default.print ? mod.default : mod;

  const tmp = path.join(
    os.tmpdir(),
    `fiche_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`,
  );
  // Phase 05 QUATER : fs.promises — la copie depuis le partage réseau (SSHFS
  // en prod) bloquait l'event loop pour toute sa latence.
  await fs.promises.copyFile(filePath, tmp);
  try {
    const options = {};
    if (config.printerName) options.printer = config.printerName;
    await ptp.print(tmp, options);
  } finally {
    await fs.promises.unlink(tmp).catch(() => {
      /* ignore */
    });
  }
};

/**
 * Déplace un fichier vers un dossier (copie + suppression).
 * Plus robuste que rename sur un partage réseau SMB.
 * Les erreurs NE SONT PAS avalées : elles remontent à l'appelant.
 * Phase 05 QUATER : asynchrone (fs.promises) — chaque étape traversait le
 * partage réseau en bloquant l'event loop. Mêmes étapes, même ordre, mêmes
 * erreurs remontées ; le `unlink(dest)` préalable garde son « échec ignoré »
 * (l'écrasement est retenté par la copie, comme avant). Consommée uniquement
 * dans ce fichier (vérifié) : le passage en async ne casse aucun appelant.
 */
export const deplacerVers = async (srcPath, destDir, nouveauNom = "") => {
  await fs.promises.mkdir(destDir, { recursive: true });
  const dest = path.join(destDir, nouveauNom || path.basename(srcPath));
  // Déplacement "sur lui-même" (même fichier, éventuellement à la casse près sous
  // Windows) → NO-OP. Sinon le unlink(dest) ci-dessous effacerait la source.
  const norm = (p) =>
    process.platform === "win32"
      ? path.resolve(p).toLowerCase()
      : path.resolve(p);
  if (norm(dest) === norm(srcPath)) {
    return srcPath;
  }
  // « Supprimer si présent, ignorer l'échec » : équivalent exact de l'ancien
  // existsSync + unlinkSync en try vide — on tentera l'écrasement par la copie.
  await fs.promises.unlink(dest).catch(() => {});
  await fs.promises.copyFile(srcPath, dest);
  // Copie réussie : on supprime la source. Si la source est verrouillée,
  // la copie existe déjà dans le dossier cible.
  await fs.promises.unlink(srcPath);
  return dest;
};

const traiterFichier = async (
  session,
  entreprise,
  base,
  currentDir,
  fileName,
  folderName,
) => {
  const filePath = path.join(currentDir, fileName);

  // ── LECTURE DU NOM DE FICHIER ────────────────────────────────────────────
  // Le collecteur dépose "stock.dat <zone>_<EMPLACEMENT>" à la racine.
  // Le code de zone est TOUT ce qui précède le DERNIER "_" (les codes en
  // contiennent eux-mêmes : A_1, B_5d) ; ce qui suit dit où est le rayon
  // (MAGASIN / DOCK).
  // Un fichier déjà rangé dans un sous-dossier a été renommé au passage
  // précédent : son nom ne porte plus que le code, et l'emplacement vient du
  // dossier qui le contient.
  //
  // ⚠️ Le dépôt remplace les "_" de l'EMPLACEMENT par des "-" dans le nom de
  // fichier ("_" est le séparateur code/emplacement, cf. nomFichierZone) : un
  // type personnalisé « DOCK_DQ » arrive donc en « DOCK-DQ ». Chaque "-" du
  // jeton doit matcher "-" OU "_" du type en base, sinon la découpe échoue,
  // la zone part en zone_non_trouvee et NI fiche NI LigneBipage ne sortent
  // (constaté le 25/11/2026 sur l'emplacement DOCK_DQ de DQ — la fiche de
  // contrôle n'apparaissait jamais).
  const regexEmplacement = (token) =>
    new RegExp(`^${escapeRegex(token).replace(/-/g, "[-_]")}$`, "i");

  const rawZoneToken = extraireCodeZone(fileName) || "";
  let zoneCode = rawZoneToken;
  let emplacement = folderName || "";

  if (!folderName) {
    const sep = rawZoneToken.lastIndexOf("_");
    if (sep > 0) {
      const codeCandidat = rawZoneToken.slice(0, sep);
      const empCandidat = rawZoneToken.slice(sep + 1);
      // ⚠️ On ne coupe QUE si ce qui suit le dernier "_" est bien un emplacement
      // utilisé par cette société (MAGASIN, DOCK…). Sinon un fichier sans
      // suffixe ("stock.dat A_1") serait charcuté en zone "A" / emplacement "1".
      const emplacementConnu = await Zone.exists({
        entreprise: entreprise._id,
        type: regexEmplacement(empCandidat),
      });
      if (emplacementConnu) {
        zoneCode = codeCandidat;
        emplacement = empCandidat;
      }
    }
  }

  // ── LA ZONE EXISTE-T-ELLE ? ──────────────────────────────────────────────
  // Résolue AVANT le rangement : le sous-dossier doit porter le type RÉEL de
  // la zone, pas le jeton du nom de fichier — « DOCK-DQ » doit être rangé dans
  // « DOCK_DQ », le dossier qu'utilisent la réimpression, le miroir FTP et
  // « Recommencer la zone » (tous passent par emplacementDir(zoneType)).
  let zone = await Zone.findOne(
    emplacement
      ? { entreprise: entreprise._id, code: zoneCode, type: emplacement }
      : { entreprise: entreprise._id, code: zoneCode },
  );
  if (!zone) {
    // Repli insensible à la casse (et aux "-"/"_" de l'emplacement) avant de
    // déclarer la zone introuvable.
    const rx = new RegExp(`^${escapeRegex(zoneCode)}$`, "i");
    zone = await Zone.findOne(
      emplacement
        ? {
            entreprise: entreprise._id,
            code: rx,
            type: regexEmplacement(emplacement),
          }
        : { entreprise: entreprise._id, code: rx },
    );
  }

  if (!zone) {
    const zoneInconnue = path.join(base, config.zoneInconnueDirName);
    try {
      await chrono("fsMs", () => deplacerVers(filePath, zoneInconnue));
      return {
        status: "zone_inconnue",
        message: `zone "${zoneCode || "?"}"${
          emplacement ? ` (${emplacement})` : ""
        } introuvable → déplacé dans ${config.zoneInconnueDirName}`,
      };
    } catch (err) {
      return {
        status: "erreur",
        message: `zone "${zoneCode || "?"}" introuvable, déplacement IMPOSSIBLE : ${err.message}`,
      };
    }
  }

  // Le type réel de la zone fait foi pour la suite (dossier, clé logique) :
  // le jeton du fichier peut en différer par la casse ou les "-"/"_".
  emplacement = String(zone.type || "").trim() || emplacement;

  // ── RANGEMENT : bon dossier d'emplacement + nom réduit au code de zone ────
  const dossierEmplacement = emplacement
    ? sanitizeName(emplacement)
    : config.sansEmplacementDirName;
  const targetDir = path.join(base, dossierEmplacement);
  const nomFinal = `stock.dat ${zoneCode}`;

  let workFilePath = filePath;
  if (
    path.resolve(currentDir) !== path.resolve(targetDir) ||
    fileName !== nomFinal
  ) {
    try {
      workFilePath = await chrono("fsMs", () =>
        deplacerVers(filePath, targetDir, nomFinal),
      );
    } catch (err) {
      return {
        status: "erreur",
        message: `Rangement dans "${dossierEmplacement}" impossible : ${err.message}`,
      };
    }
  }

  const dirs = { base: targetDir };

  // Le fichier a pu être déplacé/renommé juste au-dessus : on relit sa date et
  // sa taille SUR PLACE. Sans ça, la copie changeant la date, le contrôle
  // « déjà traité » plus bas échouerait à chaque passage et le fichier serait
  // retraité en boucle (il n'est plus archivé après impression).
  // (Phase 05 QUATER : fs.promises — le statSync traversait le SSHFS en
  // bloquant l'event loop à chaque fichier examiné, toutes les 5 s.)
  const statFinal = await chrono("fsMs", () => fs.promises.stat(workFilePath));

  // Clé LOGIQUE en BDD, préfixée par l'emplacement → 2 fiches distinctes pour un
  // même code présent à 2 emplacements, sans changer les index uniques.
  const logicalName = `${dossierEmplacement}/${nomFinal}`;

  // Déjà traité et inchangé ?
  const existing = await chrono("mongoMs", () =>
    FicheControle.findOne({
      session: session._id,
      datFileName: logicalName,
    }),
  );
  if (
    existing &&
    existing.datMtimeMs === statFinal.mtimeMs &&
    existing.datSize === statFinal.size
  ) {
    return { status: "inchange", message: "déjà traité" };
  }

  // VERROU ATOMIQUE anti double-impression : on "réserve" le fichier via
  // l'index unique (session + datFileName). Seul le passage/process qui réussit
  // la réservation imprimera ; les autres voient "déjà pris en charge".
  if (existing) {
    // Le fichier a changé (mtime/size) → re-réservation conditionnelle atomique.
    const res = await FicheControle.updateOne(
      {
        session: session._id,
        datFileName: logicalName,
        datMtimeMs: existing.datMtimeMs,
        datSize: existing.datSize,
      },
      {
        $set: {
          datMtimeMs: statFinal.mtimeMs,
          datSize: statFinal.size,
          printed: false,
          printedAt: null,
          printError: "",
          archived: false,
          zoneCode,
        },
      },
    );
    if (res.modifiedCount === 0) {
      return { status: "inchange", message: "pris en charge par un autre passage" };
    }
  } else {
    try {
      await FicheControle.create({
        entreprise: entreprise._id,
        session: session._id,
        inventaireNom: session.nom,
        inventaireSlug: session.dossierSlug || session.nom,
        datFileName: logicalName,
        datMtimeMs: statFinal.mtimeMs,
        datSize: statFinal.size,
        zoneCode,
        printed: false,
      });
    } catch (err) {
      if (err && err.code === 11000) {
        return { status: "inchange", message: "pris en charge par un autre passage" };
      }
      throw err;
    }
  }

  // À partir d'ici : nous sommes le SEUL à traiter ce fichier.

  // COLLECTE source du .DAT : elle porte l'agent ET les quantités EXACTES
  // (décimales des articles vendus au mètre). Le .DAT, lui, est arrondi à
  // l'entier (format Stock XL figé) : le relire faisait sortir « 2 » sur la
  // fiche de contrôle et dans le Détail des bipages quand l'agent avait
  // compté 1,5 (constaté le 29/10/2026).
  //
  // ⚠️ TOUTES les collectes déposées de la zone sont relues, pas seulement la
  // dernière : une zone peut être bipée en PLUSIEURS FOIS (l'agent a oublié des
  // références, un second agent vient « biper la suite » — demande client du
  // 10/11/2026). Les lignes sont fusionnées par article, exactement comme le
  // .DAT que vient d'écrire `effectuerDepot` : la fiche régénérée est la fiche
  // COMPLÈTE de la zone. Les collectes annulées par « Recommencer la zone »
  // sont exclues (leur comptage a été jeté).
  let collectes = [];
  try {
    collectes = await InventaireCollecte.find({
      entreprise: entreprise._id,
      session: session._id,
      zoneCode,
      zoneType: zone.type || "",
      status: "exporte",
      annulee: { $ne: true },
    })
      .sort({ exportedAt: 1, createdAt: 1 })
      .populate("user", "nom prenom email");
  } catch {
    collectes = [];
  }
  // Dernière collecte déposée : c'est elle qui porte l'horodatage le plus
  // récent (compat des traitements en aval qui attendaient « la » collecte).
  const collecte = collectes.length ? collectes[collectes.length - 1] : null;
  let agentNom = "";
  let agentUserId = null;
  if (collecte?.user) {
    const u = collecte.user;
    agentNom =
      `${(u.prenom || "").trim()} ${(u.nom || "").trim()}`.trim() ||
      (u.email || "");
    agentUserId = u._id;
  }
  const cumul = fusionnerLignesCollectes(collectes);

  // Lignes : depuis la COLLECTE quand elle existe (quantités exactes) ; le
  // .DAT ne sert de source que pour un fichier posé À LA MAIN sur le partage,
  // sans collecte.
  //
  // ⚠️ La colonne CODE de la fiche porte LE CODE RÉELLEMENT BIPÉ
  // (`codeScanne`), pas le NART résolu (demande client du 09/11/2026) : le
  // contrôleur relit l'étiquette en rayon et doit retrouver le même nombre.
  // Avant, cette ligne prenait le NART d'abord — « même précédence que le
  // .DAT » — et un article à code américain s'affichait avec sa référence
  // interne, impossible à rapprocher du code-barres du produit.
  // Le .DAT, lui, reste sur le NART : il est écrit par
  // `inventaireCollecteController.genererContenuFichier`, pas ici.
  // Repli NART puis GENCOD pour les collectes antérieures à ce champ et les
  // versions de l'app qui ne l'envoient pas encore.
  let lignesDat = [];
  // Lignes du cumul alignées sur `lignesDat` (même filtrage, même ordre) : elles
  // portent l'agent de chaque ligne. `construireLignes` conserve l'ordre
  // d'entrée et numérote `n = index + 1`, d'où le rapprochement plus bas.
  const lignesSource = [];
  if (cumul.lignes.length) {
    for (const l of cumul.lignes) {
      const code =
        (l.codeScanne && String(l.codeScanne).trim()) ||
        (l.nart && String(l.nart).trim()) ||
        String(l.gencod || "").trim();
      if (!code) continue;
      lignesSource.push(l);
      lignesDat.push({
        code,
        quantite: Number(l.quantite) || 0,
        // Bipage d'AJOUT (collecte estComplement) : « AJ » sur la fiche.
        estAjout: !!l.estAjout,
      });
    }
  } else {
    const content = await chrono("fsMs", () =>
      fs.promises.readFile(workFilePath, "utf8"),
    );
    lignesDat = parseDat(content);
  }
  const { rows, stats } = await construireLignes(entreprise, lignesDat);

  // Persistance des lignes pour l'écran "Détail des bipages"
  // (remplace les lignes éventuelles de ce même fichier).
  await LigneBipage.deleteMany({
    session: session._id,
    datFileName: logicalName,
  });
  if (rows.length) {
    await LigneBipage.insertMany(
      rows.map((r) => ({
        entreprise: entreprise._id,
        session: session._id,
        datFileName: logicalName,
        zoneCode,
        zoneType: zone.type || "",
        ordre: r.n,
        eanArticle: r.code,
        // Ce que l'agent a réellement bipé, avant toute résolution.
        codeScanne: r.codeScanne || r.code,
        qteScan: r.qte,
        nart: r.nart === "-" ? "" : r.nart,
        gencod: r.gencod || "",
        designation: r.designation,
        observation: "",
        stock: typeof r.stock === "number" ? r.stock : null,
        found: !r.nonTrouve,
        source: "dat",
        sourceRef: nomFinal,
        // Bipage d'AJOUT : même drapeau que la fiche (repère/filtre à l'écran
        // Détail des bipages, signalé sur la feuille d'écarts).
        estAjout: !!r.estAjout,
        // Agent PAR LIGNE : une zone complétée par un second agent ne doit pas
        // créditer tout le comptage au premier. `lignesSource` suit l'ordre de
        // `rows` (construireLignes conserve l'ordre d'entrée).
        agentNom: lignesSource[r.n - 1]?.agentNom || agentNom,
      })),
    );
  }

  const date = new Date();
  // « Bipé par » : TOUS les agents du cumul de la zone (une zone re-bipée par
  // un second agent porte les deux), repli sur l'agent de la dernière collecte.
  const bipePar = (cumul.agents || []).join(" / ") || agentNom;
  // RÉÉDITION (précision client du 27/11/2026, remplace la règle du matin) :
  // la marque ne sort QUE quand une fiche déjà générée est remplacée parce que
  // la zone a été re-bipée EN AJOUT (collecte `estComplement` dans le cumul).
  // ⚠️ Ne PAS la déduire de « une FicheControle existe déjà » : le document est
  // aussi créé par le verrou de réservation et le même .DAT peut être retraité
  // sans nouveau bipage (déplacement qui change le mtime, double passage,
  // re-dépôt de l'app sur timeout) — toutes les PREMIÈRES fiches sortaient
  // « RÉÉDITION (1) - AJOUT ». « Recommencer la zone » et un fichier reposé à
  // la main ne marquent pas non plus : table rase = nouvelle première édition.
  // Le numéro de version est le RANG de l'ajout — compté sur les collectes,
  // donc déterministe : le même cumul retraité redonne le même titre.
  // (1) = premier complément, (2) = deuxième…
  const complements = collectes.filter((c) => c.estComplement).length;
  const dejaEditee = Boolean(existing && existing.pdfFileName);
  const reeditionNum = dejaEditee && complements > 0 ? complements : 0;
  const reedition = reeditionNum ? `RÉÉDITION (${reeditionNum}) - AJOUT` : "";
  const header = {
    zoneCode,
    zoneLibelle: zone.libelle || "",
    zoneType: zone.type || "",
    date,
    bipePar,
    reedition,
  };

  // Le PDF prend le nom FINAL du .DAT (donc sans le suffixe d'emplacement) et
  // se pose à côté de lui, dans le dossier de l'emplacement.
  const pdfFileName = `${nomFinal.replace(/\.dat$/i, "")}.pdf`;
  const workPath = path.join(dirs.base, pdfFileName);
  await chrono("pdfMs", () => ecrirePDF({ header, rows, outPath: workPath }));

  let printed = false;
  let printError = "";
  // Le fichier n'est plus jamais déplacé : il reste à sa place dans le dossier
  // de l'inventaire (cf. commentaire plus bas). `archived` reste donc à false.
  const archived = false;
  const finalPath = workPath;

  // SEULE LA PREMIÈRE ÉDITION SORT AUTOMATIQUEMENT sur l'imprimante (demande
  // client du 02/12/2026) : une fiche déjà éditée qui est retraitée — ajout de
  // bipage, mise à 0 / suppression au Suivi bipage (recomposerZoneCollecteur
  // réécrit le .dat), fichier reposé à la main — n'est PLUS réimprimée
  // d'office. Elle repasse « À imprimer » sur l'écran Fiches de contrôle
  // (aperçu / téléchargement, bouton « Imprimer au magasin » → reprintRequested
  // → traiterReimpressions), où TOUTES les fiches d'ajout restent visibles.
  if (config.autoprint && !dejaEditee) {
    try {
      await chrono("impressionMs", () => imprimerPdf(workPath));
      printed = true;
    } catch (err) {
      printError = `Impression échouée : ${err.message}`;
    }
  }

  // PLUS D'ARCHIVAGE : le .DAT et le PDF restent dans le dossier de
  // l'inventaire. Un programme EXTERNE surveille ce dossier — les déplacer vers
  // archive_dat/archive_pdf les lui faisait disparaître, et c'est précisément le
  // symptôme « rien n'est posté dans le dossier ». Le retraitement en boucle est
  // évité par le contrôle mtime/taille plus haut (statut « inchangé »), pas par
  // le déplacement du fichier.

  await FicheControle.findOneAndUpdate(
    { session: session._id, datFileName: logicalName },
    {
      $set: {
        entreprise: entreprise._id,
        session: session._id,
        inventaireNom: session.nom,
        inventaireSlug: session.dossierSlug || session.nom,
        datFileName: logicalName,
        datMtimeMs: statFinal.mtimeMs,
        datSize: statFinal.size,
        zoneCode,
        zoneLibelle: header.zoneLibelle,
        zoneType: header.zoneType,
        bipePar,
        reedition,
        reeditionNum,
        pdfFileName,
        pdfPath: finalPath,
        date,
        printed,
        printedAt: printed ? new Date() : null,
        printError,
        // Réédition non imprimée d'office : l'écran Fiches de contrôle doit
        // la distinguer d'une fiche « en attente » de traitement.
        impressionAutoSautee: Boolean(dejaEditee && !printed),
        archived,
        stats,
      },
    },
    { upsert: true },
  );

  // Un .DAT traité VAUT la phase « bipage » faite pour la zone (parité avec le
  // dépôt mobile, qui coche déjà la phase) : couvre aussi les fichiers déposés
  // à la main sur le partage. « Recommencer la zone » remet `fait: false`.
  // BIPAGE ⇒ PAPILLONNAGE (16/11/2026) : une zone bipée est forcément
  // papillonnée, le papillonnage est coché avec le même crédit.
  const normCode = (s) => String(s || "").trim().toUpperCase();
  const zoneSession =
    session.zones.find(
      (z) =>
        normCode(z.code) === normCode(zone.code) &&
        normCode(z.type) === normCode(zone.type),
    ) || session.zones.find((z) => normCode(z.code) === normCode(zone.code));
  if (
    zoneSession &&
    (!zoneSession.bipage?.fait || !zoneSession.papillonnage?.fait)
  ) {
    // TOUS les agents du cumul de la zone (re-bipage, complément d'un second
    // agent) sont crédités ; `by` reste le dernier déposant (compat).
    const agentsIds = [
      ...new Set(
        collectes
          .map((c) => (c.user?._id ? String(c.user._id) : ""))
          .filter(Boolean),
      ),
    ];
    const credit = {
      fait: true,
      at: new Date(),
      by: agentUserId,
      agents: agentsIds,
      saisiPar: null,
    };
    if (!zoneSession.bipage?.fait) zoneSession.bipage = credit;
    if (!zoneSession.papillonnage?.fait) zoneSession.papillonnage = { ...credit };
    session.markModified("zones");
    await session.save();
    // Temps réel (no-op dans le process print-agent, qui n'a pas de socket :
    // là, le mur rattrape par son polling).
    emitInventaireMaj(entreprise._id, "phase");
  }

  // Miroir FTP de RÉFÉRENCE (inventaire/<TRIG>/<slug>/<EMPLACEMENT>/) :
  // le .DAT final + la fiche PDF générée. Mêmes chemins que le dépôt mobile
  // (écrasement idempotent, pas de doublon). Best-effort : un FTP injoignable
  // n'empêche ni le traitement ni l'impression.
  const slugFtp = session.dossierSlug || session.nom;
  if (slugFtp && entreprise.trigramme && miroirInventaireActif(entreprise)) {
    await deposerFichierInventaireFtp(
      entreprise.trigramme,
      slugFtp,
      dossierEmplacement,
      nomFinal,
      workFilePath,
    );
    await deposerFichierInventaireFtp(
      entreprise.trigramme,
      slugFtp,
      dossierEmplacement,
      pdfFileName,
      workPath,
    );
  }

  // Miroir FTP DOCUMENTS de la société (ex. DQ → SEDQ) : la fiche de contrôle
  // PDF + le .DAT final, en plus du miroir inventaire ci-dessus. Best-effort.
  deposerDocumentFtp(entreprise, "fiches_controle", pdfFileName, workPath)
    .catch(() => {});
  deposerDocumentFtp(entreprise, "fiches_controle", nomFinal, workFilePath)
    .catch(() => {});

  return {
    status: "traite",
    message: `zone ${zoneCode || "?"} · ${stats.total} ligne(s)${
      config.autoprint
        ? printed
          ? " · imprimée"
          : dejaEditee
            ? " · réédition non imprimée (à imprimer depuis l'écran Fiches de contrôle)"
            : ` · NON imprimée (${printError})`
        : ""
    }`,
  };
};

/**
 * Traite les demandes de réimpression posées depuis l'app web
 * (FicheControle.reprintRequested === true). Le VPS ne pouvant pas imprimer,
 * il pose le drapeau ; c'est ici (agent local, imprimante branchée) qu'on
 * réimprime réellement puis qu'on remet le drapeau à false.
 * N'agit que si l'impression auto est active sur cette machine.
 */
const traiterReimpressions = async (report) => {
  report.reimpressions = [];
  if (!config.autoprint) return; // machine sans imprimante (ex. VPS) : on ignore

  const fiches = await chrono("mongoMs", () =>
    FicheControle.find({ reprintRequested: true }),
  );
  const entreprises = new Map(); // cache par id, le temps du passage
  for (const fiche of fiches) {
    const rr = { fiche: fiche.datFileName, ok: false, message: "" };
    // Entreprise chargée d'emblée : elle porte le collect_xxx où le PDF peut
    // vivre quand l'inventaire n'a pas été initialisé sur le partage STOCK
    // (`racinesInventaire`), et elle sert à la régénération juste en dessous.
    const cle = String(fiche.entreprise);
    if (!entreprises.has(cle)) {
      // eslint-disable-next-line no-await-in-loop
      entreprises.set(cle, await Entreprise.findById(fiche.entreprise));
    }
    const entreprise = entreprises.get(cle);
    // AJOUTS SEULS (demande client du 02/12/2026) : le PDF du partage est la
    // fiche COMPLÈTE — on régénère toujours un PDF partiel (lignes des
    // bipages d'ajout, N° d'origine conservés).
    const ajoutsSeuls = !!fiche.reprintAjoutsSeuls;
    let pdfPath = ajoutsSeuls ? "" : resoudreCheminPdf(fiche, entreprise);
    let temporaire = false;

    // Fiche d'IMPORT (proforma / Excel) : aucun fichier n'existe sur le
    // partage — l'import pose le drapeau à la création et c'est ICI que la
    // fiche s'imprime, comme un .DAT (demande client du 30/10/2026). Le PDF
    // est régénéré depuis les LigneBipage (même chemin que l'aperçu web).
    // Couvre aussi la réimpression d'une fiche .DAT dont les fichiers ont
    // disparu du partage, et la variante « ajouts seuls ».
    if (!pdfPath) {
      if (entreprise) {
        try {
          // En-tête enrichi pour les imports de proforma (observation +
          // client) — même rendu que l'aperçu web.
          // eslint-disable-next-line no-await-in-loop
          const surcharge = await enteteFicheImport(entreprise, fiche).catch(
            () => null,
          );
          // eslint-disable-next-line no-await-in-loop
          const regen = await assurerPdfFiche(fiche, entreprise, surcharge, {
            seulementAjouts: ajoutsSeuls,
          });
          pdfPath = regen.chemin;
          temporaire = regen.temporaire;
          if (ajoutsSeuls && !pdfPath) {
            // Aucune ligne d'ajout : retenter en boucle ne donnerait jamais
            // rien — on lève la demande avec un message explicite.
            rr.message = "Aucune ligne d'ajout à imprimer sur cette fiche";
            fiche.reprintRequested = false;
            fiche.reprintRequestedAt = null;
            fiche.reprintAjoutsSeuls = false;
            // eslint-disable-next-line no-await-in-loop
            await fiche.save();
            report.reimpressions.push(rr);
            continue;
          }
        } catch (err) {
          rr.message = `Régénération échouée : ${err.message}`;
        }
      }
    }

    if (!pdfPath) {
      if (!rr.message) rr.message = "PDF introuvable sur le disque";
      // On laisse le drapeau : un prochain passage retentera (ex. partage revenu).
      report.reimpressions.push(rr);
      continue;
    }
    try {
      // eslint-disable-next-line no-await-in-loop
      await chrono("impressionMs", () => imprimerPdf(pdfPath));
      fiche.reprintRequested = false;
      fiche.reprintRequestedAt = null;
      fiche.reprintAjoutsSeuls = false;
      fiche.printed = true;
      fiche.printedAt = new Date();
      fiche.printError = "";
      // eslint-disable-next-line no-await-in-loop
      await fiche.save();
      rr.ok = true;
      rr.message = ajoutsSeuls ? "ajouts seuls imprimés" : "imprimée";
    } catch (err) {
      fiche.printError = `Réimpression échouée : ${err.message}`;
      // eslint-disable-next-line no-await-in-loop
      await fiche.save();
      rr.message = fiche.printError;
    } finally {
      if (temporaire && pdfPath) {
        // eslint-disable-next-line no-await-in-loop
        await fs.promises.rm(pdfPath, { force: true }).catch(() => {
          /* fichier temporaire : tant pis */
        });
      }
    }
    report.reimpressions.push(rr);
  }
};

/** Un passage : parcourt les inventaires actifs et traite les nouveaux .DAT,
 *  puis exécute les réimpressions demandées depuis le web.
 *  Renvoie un rapport de diagnostic. */
export const tickOnce = async () => {
  const debutCycle = Date.now();
  resetStatsCycle();
  const report = { sessions: [] };
  const sessions = await chrono("mongoMs", () =>
    InventaireZoneSession.find({ statut: "actif" }),
  );
  statsCycle.sessions = sessions.length;

  for (const session of sessions) {
    const sr = {
      nom: session.nom,
      dossierDat: session.dossierDat || "",
      ok: false,
      error: "",
      files: [],
    };

    // L'entreprise est chargée EN PREMIER : la racine du dossier surveillé
    // dépend d'elle quand l'inventaire a été initialisé sur son collect_xxx
    // (`session.destination`).
    const entreprise = await Entreprise.findById(session.entreprise);
    if (!entreprise) {
      sr.error = "Entreprise introuvable";
      report.sessions.push(sr);
      continue;
    }

    // Dossier surveillé, recalculé pour l'ENVIRONNEMENT COURANT (racine de la
    // destination + <nom>). On NE se fie PAS à session.dossierDat, qui peut
    // avoir été figé en chemin d'un autre OS (session créée sur le VPS Linux
    // → "/mnt/..." ; l'agent local Windows a besoin de
    // "\\192.168.0.250\Rcommun\STOCK\<nom>").
    // Dossier = slug UNIQUE (horodaté) si présent, sinon repli sur le nom pour
    // les anciennes sessions créées avant l'introduction du slug.
    const slug = session.dossierSlug || session.nom;
    const base = slug
      ? getInventaireDirs(
          slug,
          racineInventaire(session.destination, entreprise),
        ).base
      : session.dossierDat;
    sr.dossierDat = base;
    if (!base) {
      sr.error = "Aucun dossier (nom de session vide) — réinitialisez l'inventaire.";
      report.sessions.push(sr);
      continue;
    }

    // Sous-dossiers réservés (jamais interprétés comme un emplacement).
    const reserved = new Set([
      config.archiveDatDirName.toLowerCase(),
      config.archivePdfDirName.toLowerCase(),
      config.zoneInconnueDirName.toLowerCase(),
    ]);

    // Traite un .DAT : traiterFichier le range dans le sous-dossier de son
    // emplacement (via la zone résolue), génère le PDF, imprime et archive.
    // `currentDir` = où est le fichier ; `folderName` = sous-dossier d'emplacement
    // ("" si le fichier est à la racine).
    const traiterUn = async (currentDir, folderName, name) => {
      const label = folderName ? `${folderName}/${name}` : name;
      if (name.toLowerCase().endsWith(".pdf")) return;
      if (!estFichierDat(name)) {
        sr.files.push({
          name: label,
          status: "ignore",
          message: "nom ne correspond pas au motif stock.dat_<zone>",
        });
        return;
      }
      statsCycle.fichiersExamines += 1;
      try {
        const r = await traiterFichier(
          session,
          entreprise,
          base,
          currentDir,
          name,
          folderName,
        );
        if (r.status === "traite") statsCycle.fichiersTraites += 1;
        sr.files.push({ name: label, ...r });
      } catch (err) {
        sr.files.push({ name: label, status: "erreur", message: err.message });
      }
    };

    // On NE recrée PAS le dossier de base. S'il n'existe pas (rien encore
    // déposé, ou dossier supprimé à la main après une annulation), il n'y a rien
    // à traiter : il sera recréé À LA DEMANDE lors du prochain dépôt d'un .DAT.
    // → un dossier supprimé ne "revient" plus tout seul à chaque passage.
    // (Phase 05 QUATER : fs.promises — ce readdirSync traversait le SSHFS en
    // bloquant l'event loop à CHAQUE cycle de 5 s, même à vide. Les codes
    // d'erreur et leur traitement sont inchangés : ENOENT = dossier absent =
    // normal ; le reste = erreur de session.)
    let rootEntries = [];
    try {
      rootEntries = await chrono("fsMs", () =>
        fs.promises.readdir(base, { withFileTypes: true }),
      );
      statsCycle.dossiers += 1;
    } catch (err) {
      if (err.code === "ENOENT") {
        sr.ok = true; // dossier absent = normal (aucun dépôt) → rien à faire
        report.sessions.push(sr);
        continue;
      }
      sr.error = `Lecture du dossier impossible : ${err.message}`;
      report.sessions.push(sr);
      continue;
    }

    sr.ok = true;
    // 1) Fichiers déposés À LA RACINE → rangés dans leur sous-dossier d'emplacement.
    for (const d of rootEntries) {
      if (!d.isFile()) continue;
      // eslint-disable-next-line no-await-in-loop
      await traiterUn(base, "", d.name);
    }
    // 2) Fichiers déjà DANS un sous-dossier d'emplacement (dépôt direct).
    for (const d of rootEntries) {
      if (!d.isDirectory()) continue;
      if (reserved.has(d.name.toLowerCase())) continue;
      const scanDir = path.join(base, d.name);
      let subEntries = [];
      try {
        // eslint-disable-next-line no-await-in-loop
        subEntries = await chrono("fsMs", () =>
          fs.promises.readdir(scanDir, { withFileTypes: true }),
        );
        statsCycle.dossiers += 1;
      } catch (err) {
        sr.files.push({
          name: `${d.name}/`,
          status: "erreur",
          message: `Lecture impossible : ${err.message}`,
        });
        continue;
      }
      for (const f of subEntries) {
        if (!f.isFile()) continue;
        // eslint-disable-next-line no-await-in-loop
        await traiterUn(scanDir, d.name, f.name);
      }
    }

    report.sessions.push(sr);
  }

  // Réimpressions demandées depuis le web (indépendant des sessions actives).
  try {
    await traiterReimpressions(report);
  } catch (err) {
    report.reimpressionsError = err.message;
  }

  loguerCycle(Date.now() - debutCycle);
  return report;
};

const tick = async () => {
  if (isRunning) {
    // Le passage précédent déborde de l'intervalle : compté, jamais empilé.
    cyclesSautes += 1;
    return;
  }
  isRunning = true;
  try {
    await tickOnce();
  } catch (err) {
    console.error("[FicheControle] tick:", err.message);
  } finally {
    isRunning = false;
  }
};

/** Scan manuel sérialisé : attend la fin d'un tick en cours puis renvoie le rapport.
 *  Ne s'exécute QUE si cette instance porte réellement la surveillance
 *  (intervalHandle actif). Sinon (ex. VPS de prod, qui ne peut pas imprimer et
 *  ne doit pas « voler » les .DAT à l'agent local) on renvoie un rapport neutre
 *  sans traiter aucun fichier. */
export const scanManuel = async () => {
  if (!intervalHandle) {
    return {
      sessions: [],
      skipped:
        "Cette instance n'assure pas l'impression des fiches. L'agent local (poste imprimante) scanne automatiquement.",
    };
  }
  // attendre qu'un tick automatique en cours se termine (max ~10s)
  for (let i = 0; i < 50 && isRunning; i++) {
    await new Promise((r) => setTimeout(r, 200));
  }
  isRunning = true;
  try {
    return await tickOnce();
  } finally {
    isRunning = false;
  }
};

/** Indique si la surveillance périodique est active. */
export const isWatching = () => !!intervalHandle;

/** Démarre la surveillance périodique. */
export const startInventaireWatcher = () => {
  if (intervalHandle) return;
  // La racine affichée est celle du partage STOCK (destination par défaut) ;
  // un inventaire initialisé sur le collect_xxx de sa société est surveillé
  // là-bas — `tickOnce` recalcule la racine session par session.
  console.log(
    `📂 Surveillance .DAT démarrée (par défaut ${config.sharePath}, ${config.watchIntervalMs}ms)`,
  );
  intervalHandle = setInterval(tick, config.watchIntervalMs);
  // premier passage rapide
  setTimeout(tick, 2000);
};

export const stopInventaireWatcher = () => {
  if (intervalHandle) {
    clearInterval(intervalHandle);
    intervalHandle = null;
  }
};