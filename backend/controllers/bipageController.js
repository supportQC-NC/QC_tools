// backend/controllers/bipageController.js
import fs from "fs";
import path from "path";
import PDFDocument from "pdfkit";
import asyncHandler from "../middleware/asyncHandler.js";
import LigneBipage from "../models/LigneBipageModel.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import FicheControle from "../models/FicheControleModel.js";
import InventaireCollecte from "../models/InventaireCollecteModel.js";
import InventaireStockSnapshot, {
  TAILLE_BLOC_SNAPSHOT,
} from "../models/InventaireStockSnapshotModel.js";
import VerificationInventaire from "../models/VerificationInventaireModel.js";
import Zone from "../models/ZoneModel.js";
import articleCacheService from "../services/articleService.js";
import {
  config,
  getInventaireDirs,
  racineInventaire,
  emplacementDir,
  sanitizeName,
  construireLignes,
  ecrirePDF,
  referenceImportsZone,
} from "../services/ficheControleService.js";
import { fmtQteDat } from "../utils/qteDat.js";
import { variantesNart } from "../utils/codeBarres.js";
import { emitInventaireMaj } from "../socket/inventaireEvents.js";
import { ecrireFicheAjoutControleVierge } from "../services/ficheAjoutControleService.js";
import { ZipArchive } from "archiver";
import {
  deposerFichierInventaireFtp,
  miroirInventaireActif,
} from "../services/inventaireFtpService.js";
import os from "os";
import fournissCacheService from "../services/fournissCacheService.js";
import artplusService from "../services/artplusService.js";
import { libelleDos } from "../utils/texteDos.js";
import {
  readDictionnaire,
  buildIndexRayons,
  lookupRayon,
  normEmplacement,
} from "../services/dictionnaireRayonsService.js";
import { envoyerClasseur } from "../utils/envoyerClasseur.js";
import {
  fmtNum,
  grouperEcarts,
  dessinerSyntheseEcarts,
  dessinerDocInventaire,
  construireClasseurEcarts,
  construireClasseurEcartsBrut,
} from "../services/ecartsInventaireService.js";
import {
  getProformasEligibles,
  detailsProformas,
  importsProformaParSession,
  importsSession,
  supprimerImports,
  lignesImportProforma,
  importerProformas,
  previsualiserImportProformas,
  previsualiserImportExcel,
  genererModeleExcelBipage,
  importerExcelBipage,
  resoudreZoneImport,
} from "../services/bipageImportService.js";

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** « Prénom Nom » (repli e-mail) — même formatage que le suivi bipage. */
const nomUtilisateur = (u) =>
  u ? `${u.prenom || ""} ${u.nom || ""}`.trim() || u.email || "" : "";

/**
 * Construit le filtre Mongo des lignes bipées à partir des query params.
 *  - type   : emplacement (MAGASIN/DOCK/…) → filtre directement sur zoneType
 *  - zone   : un code zone précis (peut COEXISTER avec le type : deux zones de
 *             même code se distinguent alors par leur emplacement)
 *  - search : NART ou EAN article (insensible à la casse)
 */
const buildFilter = (session, query) => {
  const filter = { session: session._id };

  if (query.type) filter.zoneType = query.type;
  if (query.zone) filter.zoneCode = query.zone;

  // Les deux clauses ci-dessous sont chacune un $or : les cumuler dans
  // `filter.$or` ferait que la seconde ÉCRASE la première (une recherche
  // annulerait le filtre de provenance). On les compose donc dans un $and.
  const clauses = [];

  if (query.search) {
    const rx = new RegExp(escapeRegex(query.search.trim()), "i");
    // `gencod` et `codeScanne` sont dans la recherche parce qu'ils sont
    // AFFICHÉS : l'utilisateur qui lit un code à l'écran doit pouvoir le
    // retaper ici, qu'il s'agisse du code bipé ou du gencode du catalogue.
    // (Paramètre HISTORIQUE, conservé : l'écran envoie désormais `nart` et
    // `gencod` séparés — voir ci-dessous.)
    clauses.push({
      $or: [{ nart: rx }, { eanArticle: rx }, { gencod: rx }, { codeScanne: rx }],
    });
  }

  // Recherche SÉPARÉE NART / GENCODE (12/12/2026, demande client) : deux
  // champs distincts à l'écran. `nart` ne fouille QUE le NART résolu ;
  // `gencod` fouille les trois champs de code-barres affichés (gencode du
  // catalogue, EAN de la fiche, code réellement bipé — l'utilisateur retape
  // ce qu'il lit, quelle que soit la colonne). Les deux se cumulent (ET).
  if (query.nart) {
    const rx = new RegExp(escapeRegex(String(query.nart).trim()), "i");
    clauses.push({ nart: rx });
  }
  if (query.gencod) {
    const rx = new RegExp(escapeRegex(String(query.gencod).trim()), "i");
    clauses.push({
      $or: [{ gencod: rx }, { eanArticle: rx }, { codeScanne: rx }],
    });
  }

  // Provenance : ne garder que ce qui a été touché à la main.
  //   ajoutees     : lignes créées depuis un écran (source "manuel",
  //                  "controle" ou "verification" — des saisies à la main) ;
  //   controle     : seulement les ajouts de l'écran « Ajout contrôle
  //                  inventaire » (provenance distincte, demande client) ;
  //   verification : seulement les ajouts de la VÉRIFICATION POINT ROUGE
  //                  (24/11/2026) — à relire séparément pour les contrôler ;
  //   ajout        : lignes d'un bipage d'AJOUT au collecteur (collecte
  //                  estComplement — zone complétée après un premier dépôt,
  //                  02/12/2026). ⚠️ Elles restent « brutes de collecteur » :
  //                  ni « ajoutees » ni « touchees » ne les englobent ;
  //   modifiees    : lignes issues du terrain dont le NART ou la quantité a
  //                  été corrigé ;
  //   touchees     : le tout — « tout ce qui n'est pas brut de
  //                  collecteur », la question qu'on se pose en fin
  //                  d'inventaire.
  if (query.marque === "ajoutees")
    clauses.push({
      source: { $in: ["manuel", "controle", "verification", "pointrouge"] },
    });
  else if (query.marque === "ajout") clauses.push({ estAjout: true });
  else if (query.marque === "controle") clauses.push({ source: "controle" });
  else if (query.marque === "verification")
    // « Modif bipage » (ex-point rouge, renommé le 15/12/2026).
    clauses.push({ source: "verification" });
  else if (query.marque === "pointrouge_src")
    // NOUVEAU « Point rouge » (15/12/2026) : lignes créées quand l'article
    // n'avait jamais été bipé dans le rayon.
    clauses.push({ source: "pointrouge" });
  else if (query.marque === "modifiees") clauses.push({ modifie: true });
  else if (query.marque === "touchees") {
    clauses.push({
      $or: [
        {
          source: {
            $in: ["manuel", "controle", "verification", "pointrouge"],
          },
        },
        { modifie: true },
      ],
    });
  }

  // VÉRIFICATION CONTRÔLE (01/12/2026) : ?verif=non → masquer les lignes des
  // zones déjà marquées vérifiées (c'est la « purge » du tableau en fin de
  // relecture) ; ?verif=oui → ne garder qu'elles. Le marquage est par PAIRE
  // (code, type) dans la session. Un type vide doit matcher les lignes à
  // zoneType "" OU absent/null (anciennes lignes).
  if (query.verif === "non" || query.verif === "oui") {
    const paires = (session.verificationsControle || []).map((v) =>
      v.type
        ? { zoneCode: v.code, zoneType: v.type }
        : { zoneCode: v.code, zoneType: { $in: ["", null] } },
    );
    if (query.verif === "oui") {
      // Aucune zone vérifiée → aucune ligne (et pas « toutes »).
      clauses.push(paires.length ? { $or: paires } : { _id: null });
    } else if (paires.length) {
      clauses.push({ $nor: paires });
    }
  }

  if (clauses.length === 1) Object.assign(filter, clauses[0]);
  else if (clauses.length > 1) filter.$and = clauses;

  return filter;
};

/**
 * AUDIT POINT ROUGE (12/12/2026) : restreint un filtre de lignes bipées aux
 * bipages MAGASIN qui intéressent le diagnostic des deltas négatifs du module
 * vérification point rouge :
 *   (A) les lignes de vérification NÉGATIVES (le point rouge « scotch fait
 *       foi » qui retire des unités) ;
 *   (B) tout ce qui a été bipé AVANT pour les MÊMES NART, hors vérification
 *       (les comptages d'origine que le point rouge corrige).
 * MAGASIN est imposé (demande client). La correspondance NART suit les
 * écritures équivalentes (« 12345 » / « 012345 », variantesNart) pour ne pas
 * rater un bipage d'origine à cause du padding. Composé en $and avec le filtre
 * existant (recherche NART/GENCODE conservée).
 */
const appliquerFiltrePointRouge = async (filter, session) => {
  filter.zoneType = "MAGASIN";
  const vneg = await LigneBipage.find({
    session: session._id,
    zoneType: "MAGASIN",
    source: "verification",
    qteScan: { $lt: 0 },
  })
    .select("nart eanArticle")
    .lean();
  const variants = new Set();
  for (const l of vneg) {
    const base = String(l.nart || l.eanArticle || "").trim();
    if (base) for (const v of variantesNart(base)) variants.add(v);
  }
  const liste = [...variants];
  const prClause = {
    $or: [
      { source: "verification", qteScan: { $lt: 0 } },
      ...(liste.length
        ? [
            {
              source: { $ne: "verification" },
              $or: [{ nart: { $in: liste } }, { eanArticle: { $in: liste } }],
            },
          ]
        : []),
    ],
  };
  if (Array.isArray(filter.$and)) filter.$and.push(prClause);
  else filter.$and = [prClause];
  return filter;
};

/**
 * Joint le JOURNAL de la vérification point rouge aux lignes qui en viennent
 * (source "verification", 13/12/2026 — audit des points rouges négatifs).
 *
 * La ligne de bipage ne porte que le DELTA écrit (qteScan) : elle ne dit pas
 * ce que l'agent a RÉELLEMENT fait au collecteur. Le journal
 * (VerificationInventaire) garde le geste complet — quantité lue sur le
 * scotch, total déjà bipé trouvé dans le rayon AU MOMENT du bip, verdict,
 * allée, horodatage — rattaché à la ligne par `ligneBipage`. On l'expose en
 * `l.verif` pour la sous-ligne d'audit de l'écran et les colonnes VERIF_* du
 * CSV. Les lignes de vérification antérieures au lien (ou dont le journal a
 * été purgé) restent sans `verif` : l'écran n'affiche alors rien de plus.
 */
const joindreJournalVerification = async (lignes) => {
  const ids = lignes
    .filter((l) => l.source === "verification")
    .map((l) => l._id);
  if (!ids.length) return;
  const journaux = await VerificationInventaire.find({
    ligneBipage: { $in: ids },
  })
    .select(
      "ligneBipage verdict qteScotch qteTrouvee delta allee agentNom createdAt",
    )
    .lean();
  const parLigne = new Map(journaux.map((j) => [String(j.ligneBipage), j]));
  for (const l of lignes) {
    if (l.source !== "verification") continue;
    const j = parLigne.get(String(l._id));
    if (!j) continue;
    l.verif = {
      verdict: j.verdict,
      qteScotch: j.qteScotch,
      qteTrouvee: j.qteTrouvee,
      delta: j.delta,
      allee: j.allee || "",
      agentNom: j.agentNom || "",
      at: j.createdAt,
    };
  }
};

/**
 * Métadonnées des zones de l'inventaire : une entrée par PAIRE
 * (code, emplacement) réellement bipée → deux zones de même code à des
 * emplacements différents apparaissent bien SÉPARÉMENT. Repli sur le snapshot
 * de session pour les anciennes lignes sans zoneType. Les zones du snapshot
 * SANS ligne sont incluses aussi (24/11/2026) : leur type doit être filtrable
 * et « Ajouter une ligne » doit pouvoir les viser.
 */
const buildZonesMeta = async (session, entreprise = null) => {
  const typeByCode = {};
  (session.zones || []).forEach((z) => {
    if (typeByCode[z.code] === undefined) typeByCode[z.code] = z.type || "";
  });

  // `nbArticles` = articles DISTINCTS bipés dans la zone (13/12/2026, demande
  // client — même compteur que le dropdown de l'import « comptage sans
  // collecteur ») : clé article = NART trimé, repli eanArticle, comme la
  // feuille d'écarts. Deux étages de $group : (zone, type, article) puis
  // (zone, type).
  const pairs = await LigneBipage.aggregate([
    { $match: { session: session._id } },
    {
      $project: {
        zoneCode: 1,
        zoneType: 1,
        art: {
          $toUpper: {
            $let: {
              vars: {
                nartTrim: { $trim: { input: { $ifNull: ["$nart", ""] } } },
              },
              in: {
                $cond: [
                  { $gt: [{ $strLenCP: "$$nartTrim" }, 0] },
                  "$$nartTrim",
                  { $trim: { input: { $ifNull: ["$eanArticle", ""] } } },
                ],
              },
            },
          },
        },
      },
    },
    { $group: { _id: { code: "$zoneCode", type: "$zoneType", art: "$art" } } },
    {
      $group: {
        _id: { code: "$_id.code", type: "$_id.type" },
        nbArticles: { $sum: 1 },
      },
    },
  ]);

  const seen = new Set();
  const parCle = new Map();
  const zonesMeta = [];
  for (const p of pairs) {
    const code = p._id.code || "";
    if (!code) continue;
    const type = p._id.type || typeByCode[code] || "";
    const key = `${code} ${type}`;
    if (seen.has(key)) {
      // Deux paires brutes repliées sur la même (code, type) — anciennes
      // lignes sans type : les compteurs s'ADDITIONNENT (approché : des
      // articles communs aux deux paires compteraient double, cas marginal).
      const existante = parCle.get(key);
      if (existante) existante.nbArticles += p.nbArticles || 0;
      continue;
    }
    seen.add(key);
    const entree = { code, type, nbArticles: p.nbArticles || 0 };
    parCle.set(key, entree);
    zonesMeta.push(entree);
  }
  // + les zones du SNAPSHOT de la session, même SANS ligne bipée
  // (24/11/2026) : une zone ajoutée à la main avec un type inédit
  // (ex. DOCK_DQ chez QC) n'était ni au dictionnaire ni dans les lignes —
  // son type n'apparaissait nulle part et « Ajouter une ligne » ne pouvait
  // pas la viser. Les zones neutralisées restent exclues (hors inventaire).
  for (const z of session.zones || []) {
    if (z.neutralisee) continue;
    const code = String(z.code || "").trim();
    if (!code) continue;
    const type = z.type || "";
    const key = `${code} ${type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // Zone du snapshot sans aucune ligne : rien n'y a été bipé.
    zonesMeta.push({ code, type, nbArticles: 0 });
  }
  zonesMeta.sort(
    (a, b) =>
      a.code.localeCompare(b.code, "fr", { numeric: true }) ||
      a.type.localeCompare(b.type, "fr"),
  );
  // Types proposés au filtre : ceux du DICTIONNAIRE DES RAYONS, qui définit
  // les emplacements de la société (MAGASIN, DOCK, RESERVE, QUAI…) — et NON
  // les dépôts S1..S5 de la fiche article, qui sont une autre notion (le
  // stock, pas le rangement). On y ajoute les types réellement présents dans
  // les lignes : un import proforma peut viser un emplacement absent du
  // dictionnaire, il doit rester filtrable.
  const typesVus = new Set(zonesMeta.map((z) => z.type).filter(Boolean));
  if (entreprise) {
    for (const t of await typesDictionnaire(entreprise)) typesVus.add(t);
  }
  const types = [...typesVus].sort((a, b) => a.localeCompare(b, "fr"));

  return { zonesMeta, types };
};

// Types d'emplacement du dictionnaire des rayons, cachés 5 min par société :
// `readDictionnaire` lit un fichier Excel sur le PARTAGE RÉSEAU, et la liste
// des emplacements (MAGASIN, DOCK…) ne bouge quasiment jamais — la payer à
// chaque affichage de l'écran (et à chaque frappe de recherche) n'avait pas
// de sens. Un type tout juste ajouté apparaît en ≤ 5 min ; en attendant, les
// types réellement présents dans les lignes restent filtrables (logique
// ci-dessus, inchangée).
const TTL_TYPES_DICO = 5 * 60 * 1000;
const cacheTypesDico = new Map(); // entrepriseId -> { at, types: string[] }
const typesDictionnaire = async (entreprise) => {
  const cle = String(entreprise._id);
  const hit = cacheTypesDico.get(cle);
  if (hit && Date.now() - hit.at < TTL_TYPES_DICO) return hit.types;
  const types = [];
  try {
    const { rows } = await readDictionnaire(entreprise);
    for (const r of rows || []) {
      const t = String(r?.emplacement || "").trim();
      if (t && !types.includes(t)) types.push(t);
    }
  } catch {
    // Dictionnaire illisible (partage injoignable) : liste vide, cachée
    // aussi — sans ça chaque GET repaierait le timeout du partage.
  }
  cacheTypesDico.set(cle, { at: Date.now(), types });
  return types;
};

/**
 * Backfill de `zoneType` pour les anciennes lignes (créées avant ce champ) :
 * l'emplacement est déjà présent en préfixe du `datFileName` logique
 * ("<emplacement>/<nom>"). Idempotent : ne touche que les lignes à zoneType vide
 * dont le datFileName contient un "/". (Pipeline d'update, supporté par Atlas.)
 *
 * ⚠️ UNE SEULE passe par session et par processus (27/11/2026) : toute ligne
 * écrite aujourd'hui porte `zoneType`, des lignes héritées ne peuvent pas
 * réapparaître après le passage. Le relancer à chaque GET était une ÉCRITURE
 * (updateMany à regex non ancrée, inindexable) payée par chaque affichage de
 * l'écran — y compris chaque frappe de recherche. Le redémarrage du serveur
 * refait une passe : c'est le filet de sécurité, et il est gratuit.
 */
const sessionsBackfillees = new Set();
const backfillZoneType = async (session) => {
  const cle = String(session._id);
  if (sessionsBackfillees.has(cle)) return;
  try {
    await LigneBipage.updateMany(
      {
        session: session._id,
        datFileName: /\//,
        $or: [{ zoneType: "" }, { zoneType: { $exists: false } }],
      },
      [
        {
          $set: {
            zoneType: { $arrayElemAt: [{ $split: ["$datFileName", "/"] }, 0] },
          },
        },
      ],
    );
    // Marquée APRÈS le succès seulement : un échec retentera au prochain GET.
    sessionsBackfillees.add(cle);
  } catch {
    /* best-effort : si l'update pipeline échoue, on n'empêche pas la lecture */
  }
};

/**
 * @desc    Lignes bipées de l'inventaire actif (filtre zone + type + recherche)
 * @route   GET /api/bipages/:entrepriseId?zone=&type=&search=
 * @access  Private/Admin
 */
/**
 * Complète `gencod` en mémoire pour les lignes qui n'en ont pas (bipages
 * antérieurs à l'ajout du champ). Lecture seule, sur le cache articles déjà
 * chargé : coût négligeable, et l'écran affiche le bon code-barres dès la
 * première ouverture, sans migration.
 */
const completerGencod = async (entreprise, lignes) => {
  const aResoudre = lignes.filter((l) => !l.gencod && l.nart);
  if (!aResoudre.length) return;
  // Le cache est chargé UNE fois puis interrogé en synchrone (27/11/2026) :
  // `findByNart` repasse par `getArticles`, dont le contrôle de validité fait
  // un fs.statSync sur le DBF du partage réseau — un stat réseau PAR LIGNE à
  // résoudre, c'était l'essentiel du coût. `lookupNart` et non
  // `indexByNart.get` en direct : zéros de tête du NART tolérés (CLAUDE.md).
  let cache = null;
  try {
    cache = await articleCacheService.getArticles(entreprise);
  } catch {
    return; // cache indisponible : les gencods manquants restent vides
  }
  const dejaVu = new Map();
  for (const l of aResoudre) {
    const cle = String(l.nart).trim().toUpperCase();
    if (!dejaVu.has(cle)) {
      const idx = articleCacheService.lookupNart(cache, l.nart);
      dejaVu.set(
        cle,
        idx !== undefined
          ? String(cache.records[idx].GENCOD || "").trim()
          : "",
      );
    }
    l.gencod = dejaVu.get(cle);
  }
};

/**
 * ANOMALIES D'ORIGINE (13/12/2026, demande client) : le filtre « Anomalie »
 * du Détail des bipages doit GARDER les lignes corrigées — « je veux voir
 * les anomalies même corrigées ». Pour le repère A (article inconnu),
 * l'écran doit savoir si le NART D'ORIGINE résolvait dans le catalogue : on
 * le calcule ici (`foundOrigine`), en mémoire sur le cache articles, pour
 * les seules lignes corrigées dont le NART a changé. Lecture seule, rien
 * n'est réécrit en base.
 */
const completerFoundOrigine = async (entreprise, lignes) => {
  const aResoudre = lignes.filter(
    (l) =>
      l.nartOrigine !== null &&
      l.nartOrigine !== undefined &&
      String(l.nartOrigine) !== String(l.nart || ""),
  );
  if (!aResoudre.length) return;
  let cache = null;
  try {
    cache = await articleCacheService.getArticles(entreprise);
  } catch {
    return; // cache indisponible : l'écran retombe sur `found` courant
  }
  for (const l of aResoudre) {
    const nartO = String(l.nartOrigine || "").trim();
    l.foundOrigine = nartO
      ? articleCacheService.lookupNart(cache, nartO) !== undefined
      : false;
  }
};

/**
 * ANOMALIES PAR LIGNE sur TOUTE LA SESSION (13/12/2026, correctif client :
 * « le filtre est effectué que sur les 5 000 premières lignes » — exact, le
 * filtre vivait côté écran, sur les lignes chargées). Mêmes lettres que la
 * fiche de contrôle et que les badges de l'écran : A = article inconnu,
 * X = surplus (total zone+article > stock), D = doublon (≥ 2 lignes du même
 * article dans la zone) ; une lettre suffixée « * » est une anomalie
 * D'ORIGINE (valeurs avant correction — la ligne corrigée RESTE dans le
 * filtre). Renvoie Map(id de ligne → « A|X*|D »).
 * ⚠️ Mêmes règles que `anomaliesParId` de AdminBipagesScreen — ne pas les
 * faire diverger.
 */
const calculerAnomaliesSession = async (entreprise, session) => {
  const lignes = await LigneBipage.find({ session: session._id })
    .select(
      "zoneCode zoneType nart gencod codeScanne eanArticle qteScan stock " +
        "found nartOrigine qteScanOrigine",
    )
    .lean();
  await completerFoundOrigine(entreprise, lignes);

  const dupKeyDe = (l, origine) => {
    const nart = String(
      (origine && l.nartOrigine !== null && l.nartOrigine !== undefined
        ? l.nartOrigine
        : l.nart) || "",
    ).trim();
    if (nart) return `NART:${nart.toUpperCase()}`;
    const gencod = String(l.gencod || "").trim();
    if (gencod) return `GENCOD:${gencod}`;
    return `CODE:${String(l.codeScanne || l.eanArticle || "").trim()}`;
  };
  const qteDe = (l, origine) =>
    Number(
      origine && l.qteScanOrigine !== null && l.qteScanOrigine !== undefined
        ? l.qteScanOrigine
        : l.qteScan,
    ) || 0;
  const foundDe = (l, origine) =>
    origine && l.foundOrigine !== undefined ? l.foundOrigine : l.found;

  const compter = (origine) => {
    const counts = new Map();
    const sommes = new Map();
    for (const l of lignes) {
      const cle = `${l.zoneCode}|${String(l.zoneType || "").trim()}|${dupKeyDe(l, origine)}`;
      counts.set(cle, (counts.get(cle) || 0) + 1);
      sommes.set(cle, (sommes.get(cle) || 0) + qteDe(l, origine));
    }
    return { counts, sommes };
  };
  const courant = compter(false);
  const origine = compter(true);

  const lettresDe = (l, etat, surOrigine) => {
    const cle = `${l.zoneCode}|${String(l.zoneType || "").trim()}|${dupKeyDe(l, surOrigine)}`;
    const liste = [];
    if (!foundDe(l, surOrigine)) liste.push("A");
    else if (
      Number.isFinite(Number(l.stock)) &&
      (etat.sommes.get(cle) ?? 0) > Number(l.stock)
    )
      liste.push("X");
    if ((etat.counts.get(cle) || 0) > 1) liste.push("D");
    return liste;
  };

  const m = new Map();
  for (const l of lignes) {
    const actuelles = lettresDe(l, courant, false);
    const dOrigine = lettresDe(l, origine, true).filter(
      (a) => !actuelles.includes(a),
    );
    const liste = [...actuelles, ...dOrigine.map((a) => `${a}*`)];
    if (liste.length) m.set(String(l._id), liste.join("|"));
  }
  return m;
};

// Valeurs acceptées du filtre ?anomalie= du Détail des bipages et du CSV.
const ANOMALIES_LIGNE = ["toutes", "A", "X", "D"];
const ligneDansFiltreAnomalie = (map, l, lettre) => {
  const a = map.get(String(l._id)) || "";
  if (!a) return false;
  if (lettre === "toutes") return true;
  return a.split("|").some((x) => x.replace("*", "") === lettre);
};

/**
 * Ordonne les lignes COMME LES FICHES DE CONTRÔLE : zone par zone, et dans
 * chaque zone dans l'ORDRE DU BIPAGE.
 *
 * ⚠️ Le tri Mongo `{ zoneType, zoneCode, datFileName, ordre }` ne donnait pas
 * cet ordre : `datFileName` passait AVANT `ordre`, donc les blocs d'une même
 * zone se rangeaient par NOM DE FICHIER, en alphabétique. Une ligne ajoutée à
 * la main (datFileName vide) remontait en TÊTE de sa zone alors qu'elle a été
 * saisie en dernier, et un import proforma/Excel s'intercalait selon sa
 * référence. À l'écran, l'ordre ne correspondait donc plus à celui des fiches.
 *
 * On garde les blocs d'un même fichier CONTIGUS — une fiche PDF = un bloc — et
 * on les range par ANCIENNETÉ (première ligne créée), ce qui est l'ordre dans
 * lequel ils ont été bipés puis déposés. À l'intérieur d'un bloc, `ordre` est
 * le numéro de ligne de la fiche (colonne N° du PDF).
 */
const ordonnerCommeLesFiches = (lignes) => {
  const cleBloc = (l) =>
    `${l.zoneType || ""} ${l.zoneCode || ""} ${l.datFileName || ""}`;

  // Une ligne saisie depuis l'écran n'appartient à aucun fichier : elle a été
  // AJOUTÉE APRÈS le comptage, elle se range donc en FIN de zone.
  //
  // ⚠️ Ne pas s'en remettre à sa date de création pour le deviner : le bloc
  // d'un .DAT est SUPPRIMÉ puis RÉINSÉRÉ à chaque passage du watcher (zone
  // re-bipée, cumul recalculé), donc ses lignes peuvent être PLUS RÉCENTES
  // que la ligne manuelle — et celle-ci remontait alors en tête de zone.
  // La règle est explicite, elle ne dépend plus d'un horodatage.
  const estManuel = (l) =>
    l.source === "manuel" || l.source === "controle" || !l.datFileName;

  const anciennete = new Map();
  for (const l of lignes) {
    const cle = cleBloc(l);
    const t = new Date(l.createdAt || 0).getTime() || 0;
    const vu = anciennete.get(cle);
    if (vu === undefined || t < vu) anciennete.set(cle, t);
  }

  return [...lignes].sort((a, b) => {
    const t = String(a.zoneType || "").localeCompare(String(b.zoneType || ""));
    if (t) return t;
    const z = String(a.zoneCode || "").localeCompare(String(b.zoneCode || ""), "fr", {
      numeric: true,
      sensitivity: "variant",
    });
    if (z) return z;

    // Les ajouts manuels ferment la zone, quelles que soient les dates.
    const m = Number(estManuel(a)) - Number(estManuel(b));
    if (m) return m;

    // Entre blocs issus de fichiers : du plus ancien au plus récent, soit
    // l'ordre dans lequel ils ont été bipés puis déposés.
    const d = (anciennete.get(cleBloc(a)) || 0) - (anciennete.get(cleBloc(b)) || 0);
    if (d) return d;
    // Même ancienneté (lignes créées dans la même milliseconde) : le nom de
    // fichier départage, pour que deux blocs ne s'entrelacent jamais.
    const f = String(a.datFileName || "").localeCompare(String(b.datFileName || ""));
    if (f) return f;

    // Dans un bloc : le numéro de ligne de la fiche (colonne N° du PDF).
    // Entre plusieurs ajouts manuels : leur ordre de saisie — `ordre` est
    // attribué à la création comme « dernier de la zone + 1 ».
    return (Number(a.ordre) || 0) - (Number(b.ordre) || 0);
  });
};

const getBipages = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  // ⚠️ SELECT de session (perf 13/12/2026) : le snapshot complet (452 zones
  // chez QC, chacune avec libellé, 4 EAN et l'historique des phases) pèse
  // lourd et était rechargé À CHAQUE GET — y compris chaque frappe de
  // recherche — alors que ce handler n'utilise que les champs listés ici.
  // Si un nouveau besoin lit un autre champ de session dans CE handler,
  // L'AJOUTER AU SELECT, sinon il sortira undefined silencieusement.
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  }).select(
    "nom statut stockFige verificationsControle " +
      "zones.code zones.type zones.neutralisee",
  );
  if (!session) {
    return res.json({
      active: false,
      lignes: [],
      zones: [],
      zonesMeta: [],
      types: [],
    });
  }

  await backfillZoneType(session);

  const filter = buildFilter(session, req.query);

  // AUDIT POINT ROUGE (?pointrouge=1, 12/12/2026) : voir appliquerFiltrePointRouge.
  if (req.query.pointrouge === "1")
    await appliquerFiltrePointRouge(filter, session);

  // ── Travaux INDÉPENDANTS lancés EN PARALLÈLE de la requête principale
  // (perf 13/12/2026 — mesuré en prod : chaque GET payait ~0,6-1,1 s en
  // SÉRIE ; l'agrégation des zones et la photo de stock figé ne dépendent
  // pas des lignes). Le résultat est enveloppé pour que l'erreur éventuelle
  // ne devienne pas une « unhandled rejection » si le find principal jette
  // d'abord : elle est relancée au moment du await correspondant.
  const enveloppe = (p) =>
    p.then((valeur) => ({ valeur })).catch((err) => ({ err }));
  const promZonesMeta = enveloppe(buildZonesMeta(session, entreprise));
  const promStockFige =
    req.query.surstock === "1" ? enveloppe(chargerStockFige(session)) : null;
  // FILTRE ANOMALIE CÔTÉ SERVEUR (?anomalie=toutes|A|X|D, 13/12/2026) :
  // calculé sur TOUTE la session — le plafond de 5 000 lignes s'applique
  // APRÈS le filtre, plus avant (constaté client : « il m'en manque
  // énormément », le filtre écran ne voyait que les lignes chargées).
  const anomalieLigne = ANOMALIES_LIGNE.includes(req.query.anomalie)
    ? req.query.anomalie
    : "";
  const promAnomalies = anomalieLigne
    ? enveloppe(calculerAnomaliesSession(entreprise, session))
    : null;

  // Tri Mongo large (il borne le limit), puis remise dans l'ordre des fiches.
  // `.select()` : seuls les champs consommés par l'écran, le tri des fiches et
  // le résumé de correction — les ~30 champs complets doublaient la réponse.
  // `limit(PLAFOND + 1)` : la ligne excédentaire ne sert qu'à détecter la
  // troncature (`tronque`), pour que l'écran puisse la DIRE au lieu de
  // masquer silencieusement la fin de l'inventaire.
  const PLAFOND_LIGNES = 5000;
  let requete = LigneBipage.find(filter)
    .select(
      "zoneCode zoneType ordre codeScanne eanArticle gencod qteScan nart " +
        "designation found stock agentCode agentNom observation source " +
        "sourceRef modeImport estAjout modifie modifieAt modifieParNom " +
        "qteScanOrigine nartOrigine datFileName createdAt",
    )
    .sort({ zoneType: 1, zoneCode: 1, datFileName: 1, ordre: 1 });
  // Avec le filtre anomalie, PAS de limit ici : le plafond s'applique APRÈS
  // le filtre (sinon on filtrerait les 5 000 premières lignes seulement).
  if (!anomalieLigne) requete = requete.limit(PLAFOND_LIGNES + 1);
  let lignes = await requete.lean();
  let tronque = !anomalieLigne && lignes.length > PLAFOND_LIGNES;
  if (tronque) lignes = lignes.slice(0, PLAFOND_LIGNES);

  if (anomalieLigne) {
    const resAnom = await promAnomalies;
    if (resAnom.err) throw resAnom.err;
    const carte = resAnom.valeur;
    lignes = lignes.filter((l) =>
      ligneDansFiltreAnomalie(carte, l, anomalieLigne),
    );
    tronque = lignes.length > PLAFOND_LIGNES;
    if (tronque) lignes = lignes.slice(0, PLAFOND_LIGNES);
  }

  // Filtre SUR-COMPTAGE (?surstock=1) : ne garder que les lignes des articles
  // dont la somme bipée sur TOUTE la session (toutes zones confondues — un
  // article compté dans 3 rayons se cumule) dépasse le stock théorique.
  // Stock théorique = la photo du stock figé quand elle existe, sinon le
  // stock réel du cache — même référence que la feuille d'écarts.
  if (req.query.surstock === "1" && lignes.length) {
    // Les sommes par article sont agrégées PAR MONGO (27/11/2026) : relire
    // toutes les lignes de la session côté Node doublait la requête
    // principale. La clé reproduit exactement l'ancien
    // `String(l.nart || l.eanArticle || "").trim().toUpperCase()` — y compris
    // le repli sur eanArticle quand le NART TRIMÉ est vide (un `$ifNull` seul
    // ne replierait pas sur un nart "" ou "   ").
    const aggr = await LigneBipage.aggregate([
      { $match: { session: session._id } },
      {
        $project: {
          qteScan: 1,
          cle: {
            $toUpper: {
              $let: {
                vars: {
                  nartTrim: { $trim: { input: { $ifNull: ["$nart", ""] } } },
                },
                in: {
                  $cond: [
                    { $gt: [{ $strLenCP: "$$nartTrim" }, 0] },
                    "$$nartTrim",
                    { $trim: { input: { $ifNull: ["$eanArticle", ""] } } },
                  ],
                },
              },
            },
          },
        },
      },
      { $match: { cle: { $ne: "" } } },
      { $group: { _id: "$cle", somme: { $sum: { $ifNull: ["$qteScan", 0] } } } },
    ]);
    const sommes = new Map(aggr.map((r) => [r._id, r.somme]));

    // Photo de stock figé chargée EN PARALLÈLE depuis le début du GET (les
    // blocs du snapshot peuvent porter 90 000 articles) — voir plus haut.
    const resFige = await promStockFige;
    if (resFige.err) throw resFige.err;
    const fige = resFige.valeur;
    let acache = null;
    if (!fige) {
      await articleCacheService.preload(entreprise).catch(() => {});
      acache = await articleCacheService.getArticles(entreprise);
    }
    const stockDe = (cle) => {
      if (fige) return fige.get(cle) ?? 0;
      const idx = articleCacheService.lookupNart(acache, cle);
      return idx !== undefined
        ? articleCacheService.calculateStockTotal(acache.records[idx])
        : 0; // article inconnu : tout comptage est un sur-comptage
    };

    const enSurstock = new Set();
    for (const [cle, somme] of sommes) {
      if (somme > stockDe(cle)) enSurstock.add(cle);
    }
    lignes = lignes.filter((l) =>
      enSurstock.has(String(l.nart || l.eanArticle || "").trim().toUpperCase()),
    );
  }

  // Rattrapage des lignes bipées AVANT l'ajout du champ `gencod`, résolution
  // du NART D'ORIGINE des lignes corrigées (filtre Anomalie) et geste complet
  // de la vérification point rouge : trois enrichissements indépendants
  // (champs disjoints), menés DE FRONT, aucun n'écrit en base.
  await Promise.all([
    completerGencod(entreprise, lignes),
    completerFoundOrigine(entreprise, lignes),
    joindreJournalVerification(lignes),
  ]);

  // Zone par zone, dans l'ordre du bipage — le même que celui des fiches PDF.
  lignes = ordonnerCommeLesFiches(lignes);

  // Agrégation des zones lancée en parallèle au début du GET.
  const resZones = await promZonesMeta;
  if (resZones.err) throw resZones.err;
  const { zonesMeta, types } = resZones.valeur;

  res.json({
    active: true,
    session: {
      _id: session._id,
      nom: session.nom,
      // État du stock figé : pilote le bouton Figer/Défiger de l'écran.
      stockFige: session.stockFige || { actif: false },
    },
    // Noms des entrepôts S1..S5 (fiche société, onglet Entrepôts) : l'écran
    // affiche ces noms partout plutôt que les codes bruts.
    nomsEntrepots: entreprise.mappingEntrepots || {},
    zones: zonesMeta.map((z) => z.code), // rétro-compatibilité (liste de codes)
    zonesMeta, // [{ code, type }]
    types, // liste des types distincts présents
    // VÉRIFICATION CONTRÔLE : paires (code, type) marquées vérifiées, avec
    // date et auteur — l'écran affiche l'état et propose le marquage.
    verifications: session.verificationsControle || [],
    // L'inventaire dépasse le plafond de lignes renvoyées : l'écran l'affiche
    // (filtrer par zone/type fait retomber sous le plafond) au lieu de
    // laisser croire que tout est là.
    tronque,
    lignes,
  });
});

/**
 * Charge la PHOTO de stock d'une session (stock figé) sous forme de Map
 * NART (majuscules) -> stock photographié. Renvoie null si le stock n'est
 * pas figé. Un NART absent de la Map vaut stock 0 (seuls les stocks ≠ 0
 * sont photographiés).
 */
const chargerStockFige = async (session) => {
  if (!session?.stockFige?.actif) return null;
  const blocs = await InventaireStockSnapshot.find({ session: session._id })
    .sort({ ordre: 1 })
    .lean();
  const map = new Map();
  for (const bloc of blocs) {
    for (let i = 0; i < bloc.narts.length; i++) {
      map.set(bloc.narts[i], bloc.stocks[i]);
    }
  }
  return map;
};

/**
 * @desc    FIGER / DÉFIGER / REPRENDRE le stock de l'inventaire actif
 *          (demande client du 29/10/2026, étendue le 16/11/2026).
 *          · "figer"     — photographie le stock total (S1..S5) de tous les
 *            articles à stock ≠ 0 : la feuille d'écarts compare ensuite les
 *            comptages à cette photo, pas au stock réel qui bouge (ventes,
 *            réceptions). Remplace toute photo précédente.
 *          · "defiger"   — repasse les écarts sur le stock LIVE, mais CONSERVE
 *            la photo (demande client 16/11/2026 — avant, défiger supprimait).
 *          · "reprendre" — réactive la photo conservée, SANS en reprendre une
 *            nouvelle (la référence redevient le stock figé précédent).
 * @route   POST /api/bipages/:entrepriseId/stock-fige
 * @body    { mode: "figer" | "defiger" | "reprendre" }
 *          (rétro-compat : { actif: true | false } = figer / defiger — une
 *          version du front antérieure à « reprendre » garde son comportement)
 * @access  Private (module inventaire ou bipage, write)
 */
const setStockFige = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  let mode = String(req.body?.mode || "").trim();
  if (!mode) {
    mode =
      req.body?.actif === true || req.body?.actif === "true"
        ? "figer"
        : "defiger";
  }
  if (!["figer", "defiger", "reprendre"].includes(mode)) {
    res.status(400);
    throw new Error("Mode invalide. Attendu : figer, defiger ou reprendre.");
  }

  if (mode === "defiger") {
    // La photo est CONSERVÉE : seul `actif` change. `at`, `par` et les
    // compteurs restent les métadonnées de la photo gardée, que « reprendre »
    // réactivera telle quelle.
    session.stockFige.actif = false;
    await session.save();
    const photoDispo = !!session.stockFige.at;
    return res.json({
      message: photoDispo
        ? `Stock défigé : les écarts repartent du stock réel. La photo du ${new Date(
            session.stockFige.at,
          ).toLocaleString("fr-FR")} est conservée (« Reprendre le stock figé » la réactive).`
        : "Stock défigé : les écarts repartent du stock réel.",
      stockFige: session.stockFige,
    });
  }

  if (mode === "reprendre") {
    // Réactivation de la photo conservée — on vérifie qu'elle existe VRAIMENT
    // (blocs présents), pas seulement ses métadonnées : l'annulation ou une
    // réinitialisation a pu les purger entre-temps.
    const photoExiste = await InventaireStockSnapshot.exists({
      session: session._id,
    });
    if (!photoExiste || !session.stockFige?.at) {
      res.status(400);
      throw new Error(
        "Aucune photo de stock conservée pour cet inventaire : utilisez « Figer le stock » pour en prendre une nouvelle.",
      );
    }
    session.stockFige.actif = true;
    await session.save();
    return res.json({
      message: `Stock figé repris : les écarts comparent de nouveau à la photo du ${new Date(
        session.stockFige.at,
      ).toLocaleString("fr-FR")}.`,
      stockFige: session.stockFige,
    });
  }

  // mode === "figer" : photo NEUVE, qui remplace l'éventuelle précédente
  // (jamais deux photos pour une même session).
  await InventaireStockSnapshot.deleteMany({ session: session._id });

  await articleCacheService.preload(entreprise).catch(() => {});
  const acache = await articleCacheService.getArticles(entreprise);

  // Photo compacte : seulement les stocks ≠ 0 (négatifs compris — un stock
  // négatif est un écart réel à montrer). NART en MAJUSCULES, la clé de
  // recherche des écarts. Les articles à stock 0 sont couverts PAR
  // CONVENTION (absent de la photo = 0) : on compte quand même le catalogue
  // entier pour l'afficher à l'écran (périmètre réellement couvert).
  const narts = [];
  const stocks = [];
  let nbCatalogue = 0;
  for (const rec of acache.records) {
    const nart = String(rec.NART || "").trim().toUpperCase();
    if (!nart) continue;
    nbCatalogue += 1;
    const stock = articleCacheService.calculateStockTotal(rec);
    if (!stock) continue;
    narts.push(nart);
    stocks.push(stock);
  }
  const nbArticles = narts.length;

  const blocs = [];
  for (let i = 0; i < narts.length; i += TAILLE_BLOC_SNAPSHOT) {
    blocs.push({
      entreprise: entreprise._id,
      session: session._id,
      ordre: blocs.length,
      narts: narts.slice(i, i + TAILLE_BLOC_SNAPSHOT),
      stocks: stocks.slice(i, i + TAILLE_BLOC_SNAPSHOT),
    });
  }
  if (blocs.length) await InventaireStockSnapshot.insertMany(blocs);

  session.stockFige = {
    actif: true,
    at: new Date(),
    par: req.user._id,
    nbArticles,
    nbCatalogue,
  };
  await session.save();

  res.json({
    message: `Stock figé : ${nbArticles} articles photographiés.`,
    stockFige: session.stockFige,
  });
});

/**
 * @desc    FICHIERS .DAT D'INTÉGRATION Stock XL de l'inventaire : UN fichier
 *          par DÉPÔT (S1..S5), construit depuis TOUS les bipages de la session
 *          active. Un article compté dans plusieurs rayons d'un même
 *          emplacement est SOMMÉ : une seule ligne par article et par dépôt.
 *
 *          `mapping` associe chaque emplacement (zoneType : MAGASIN, DOCK…) au
 *          dépôt Stock XL où intégrer son comptage — "MAGASIN:S1,DOCK:S2"
 *          (défauts : MAGASIN→S1, DOCK→S2, autres→S1). Deux emplacements
 *          mappés sur le même dépôt sont fusionnés dans le même fichier.
 *
 *          Nom des fichiers : `stock.dat <DÉPÔT>_inventaire_<AAAA-MM-JJ>`.
 *          Réponse : un ZIP téléchargé par le navigateur (les fichiers ne sont
 *          PAS posés dans le dossier d'inventaire du partage, que le watcher
 *          prendrait pour des dépôts de zone) + copie miroir best-effort sur
 *          le FTP (inventaire/<TRIG>/<slug>/integration/).
 * @route   GET /api/bipages/:entrepriseId/integration-dat?mapping=MAGASIN:S1,DOCK:S2
 * @access  Private (module inventaire ou bipage, read)
 */
const DEPOTS_STOCK = ["S1", "S2", "S3", "S4", "S5"];

// Champ gisement de la fiche article correspondant à chaque emplacement.
const CHAMP_GISM_PAR_EMPLACEMENT = {
  MAGASIN: "GISM1",
  DOCK: "GISM2",
  S3: "GISM3",
  S4: "GISM4",
  S5: "GISM5",
};

/**
 * @desc    GISEMENTS D'UN EMPLACEMENT : les codes proposés à l'import d'un
 *          comptage sans collecteur.
 *
 *          ⚠️ LA LISTE NE VIENT PLUS DES FICHES ARTICLES (demande client du
 *          13/12/2026, qui pérennise l'ancien filtre « sans les gisements
 *          GISMx » en le rendant permanent) : la colonne GISMx de l'ERP est
 *          trop polluée pour servir de référentiel. Seuls font foi le
 *          DICTIONNAIRE DES RAYONS de la société et — côté écran — les fiches
 *          de zone de l'inventaire en cours. La fiche article ne sert plus
 *          qu'à ENRICHIR les codes retenus de leur nombre d'articles ERP
 *          (quand l'emplacement correspond à une colonne GISMx : GISM1 pour
 *          MAGASIN, GISM2 pour DOCK, GISM3/4/5 pour S3/S4/S5), et
 *          `bipesParZone` dit ce qui a DÉJÀ été compté sur l'inventaire actif.
 *
 *          Un emplacement sans colonne GISMx n'est pas une erreur : depuis que
 *          le type de zone est libre (12/11/2026), les emplacements déclarés
 *          (RESERVE, QUAI, SAV…) se comptent aussi.
 * @route   GET /api/bipages/:entrepriseId/gisements-emplacement?emplacement=MAGASIN
 * @access  Private (module inventaire ou bipage, read)
 */
const getGisementsEmplacement = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const empl = normEmplacement(req.query.emplacement);
  if (!String(req.query.emplacement || "").trim()) {
    res.status(400);
    throw new Error("Emplacement requis.");
  }
  const champ = CHAMP_GISM_PAR_EMPLACEMENT[empl] || null;

  const parCode = new Map();

  // 1 — dictionnaire des rayons (index caché : clé « CODE|EMPLACEMENT »).
  // C'est LA source de la liste. Best-effort : un partage injoignable ne doit
  // pas vider la liste (les fiches de zone de la session sont ajoutées côté
  // écran quoi qu'il arrive).
  try {
    const { index } = await buildIndexRayons(entreprise);
    for (const [cle, valeur] of index) {
      if (valeur?.emplacement !== empl) continue;
      // `valeur.code` porte l'écriture exacte du dictionnaire ; la clé, elle,
      // est majusculée — et une zone se résout sur son code EXACT.
      const code = valeur.code || cle.split("|")[0];
      const dedup = code.toUpperCase();
      const cur = parCode.get(dedup) || { code, nbArticles: 0, libelle: "" };
      if (!cur.libelle) cur.libelle = valeur.libelle || "";
      cur.depuisDictionnaire = true;
      parCode.set(dedup, cur);
    }
  } catch (e) {
    console.error("[bipage] gisements dictionnaire:", e.message);
  }

  // 2 — fiche article : SEULEMENT le compteur d'articles ERP des codes déjà
  // retenus — plus AUCUNE entrée créée depuis GISMx (voir le bloc de doc).
  if (champ && parCode.size) {
    await articleCacheService.preload(entreprise).catch(() => {});
    const acache = await articleCacheService.getArticles(entreprise);
    for (const rec of acache.records) {
      const brut = String(rec[champ] || "").trim();
      if (!/[A-Za-z0-9]/.test(brut)) continue;
      const cur = parCode.get(brut.toUpperCase());
      if (cur) cur.nbArticles += 1;
    }
  }

  const gisements = [...parCode.values()].sort((a, b) =>
    a.code.localeCompare(b.code, "fr", { numeric: true }),
  );

  // 3 — DÉJÀ BIPÉ sur l'INVENTAIRE ACTIF (demande client du 13/12/2026) :
  // le dropdown de l'import « comptage sans collecteur » affichait le nombre
  // d'articles de l'ERP, mais pas ce qui a DÉJÀ été compté — l'utilisateur
  // veut voir d'un coup d'œil les gisements encore vierges (« aucun bipage »).
  // `bipesParZone` = { CODE (majuscules) : nb d'ARTICLES DISTINCTS bipés dans
  // cette zone, toutes provenances confondues } pour l'emplacement demandé.
  // Clé article = NART résolu, repli code scanné — même convention que la
  // feuille d'écarts. Sans inventaire actif, l'objet reste vide (= aucun
  // bipage partout), ce qui est la vérité.
  const bipesParZone = {};
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  }).select("_id");
  if (session) {
    const brut = await LigneBipage.aggregate([
      { $match: { session: session._id } },
      {
        $project: {
          zoneCode: 1,
          zoneType: 1,
          art: {
            $toUpper: {
              $let: {
                vars: {
                  nartTrim: { $trim: { input: { $ifNull: ["$nart", ""] } } },
                },
                in: {
                  $cond: [
                    { $gt: [{ $strLenCP: "$$nartTrim" }, 0] },
                    "$$nartTrim",
                    { $trim: { input: { $ifNull: ["$eanArticle", ""] } } },
                  ],
                },
              },
            },
          },
        },
      },
      { $group: { _id: { z: "$zoneCode", t: "$zoneType", a: "$art" } } },
      { $group: { _id: { z: "$_id.z", t: "$_id.t" }, nb: { $sum: 1 } } },
    ]);
    for (const r of brut) {
      // Même normalisation d'emplacement que le reste de la route — mais une
      // ligne SANS type ne doit pas retomber sur le défaut MAGASIN de
      // normEmplacement : elle ne se rattache à aucun emplacement précis.
      const typeBrut = String(r._id.t || "").trim();
      if (!typeBrut || normEmplacement(typeBrut) !== empl) continue;
      const cle = String(r._id.z || "").trim().toUpperCase();
      if (!cle) continue;
      bipesParZone[cle] = (bipesParZone[cle] || 0) + r.nb;
    }
  }

  // Zones marquées EN DÉDUCTION pour cet emplacement (13/12/2026) : l'écran
  // d'import force et verrouille le mode « Déduction » dès qu'une de ces
  // zones est choisie — le serveur l'impose de toute façon à l'import.
  const zonesEnDeduction = [];
  try {
    const marquees = await Zone.find({
      entreprise: entreprise._id,
      deduction: true,
    })
      .select("code type")
      .lean();
    for (const z of marquees) {
      const typeBrut = String(z.type || "").trim();
      if (!typeBrut || normEmplacement(typeBrut) !== empl) continue;
      zonesEnDeduction.push(String(z.code || "").trim().toUpperCase());
    }
  } catch {
    /* liste vide : l'écran n'affiche rien, le serveur force quand même */
  }

  res.json({ emplacement: empl, champ, gisements, bipesParZone, zonesEnDeduction });
});

const genererDatIntegration = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  // Mapping emplacement -> dépôt, saisi à l'écran (défauts métier : le rayon
  // MAGASIN vit en S1, la réserve DOCK en S2 — GISM1/GISM2).
  const mapping = new Map();
  for (const part of String(req.query.mapping || "").split(",")) {
    const [empl, depot] = part.split(":").map((s) => String(s || "").trim());
    if (empl && DEPOTS_STOCK.includes(depot)) {
      mapping.set(empl.toUpperCase(), depot);
    }
  }
  const depotDe = (zoneType) => {
    // Type vide = « sans emplacement » : même clé que l'écran.
    const t = String(zoneType || "").trim().toUpperCase() || "SANS_EMPLACEMENT";
    if (mapping.has(t)) return mapping.get(t);
    if (t === "MAGASIN") return "S1";
    if (t === "DOCK") return "S2";
    // Emplacements spéciaux (zones importées par proforma sur S3/S4/S5) :
    // chacun part dans SON dépôt — un fichier .dat par emplacement.
    if (DEPOTS_STOCK.includes(t)) return t;
    return "S1";
  };

  const toutes = await LigneBipage.find({ session: session._id })
    .select("nart eanArticle codeScanne qteScan zoneType zoneCode found designation")
    .lean();
  if (!toutes.length) {
    res.status(400);
    throw new Error("Aucun bipage dans l'inventaire actif.");
  }

  // Cumul par dépôt puis par article (clé NART résolu, repli code scanné —
  // même convention que la feuille d'écarts).
  //
  // ⚠️ ARTICLES ÉCARTÉS DES .DAT (13/12/2026, demande client — remplace le
  // repli historique « gencod quand pas de NART ») : JAMAIS dans les
  // fichiers d'intégration —
  //   · un article INCONNU du catalogue (found=false) : son « code » est le
  //     gencode/la saisie brute du terrain — Stock XL relit le champ CODE
  //     comme une référence interne, ce code n'y résoudrait rien ;
  //   · tout code de PLUS DE 13 CARACTÈRES : il déborderait le champ fixe
  //     CODE(13) et désalignerait toutes les colonnes de la ligne.
  // Rien ne disparaît en silence : ces lignes sortent dans
  // `articles_ecartes_<date>.txt` du ZIP (cumulées par code), à corriger au
  // Détail des bipages (NART) puis à regénérer.
  const parDepot = new Map();
  const ecartes = new Map(); // cle -> { code, qte, motif, designation, zones:Set }
  for (const l of toutes) {
    const code = String(l.nart || l.eanArticle || "").trim();
    if (!code) continue;
    if (!l.found || code.length > 13) {
      const cle = code.toUpperCase();
      const cur = ecartes.get(cle) || {
        code,
        qte: 0,
        motif: !l.found ? "article inconnu du catalogue" : "code > 13 caractères",
        designation: "",
        zones: new Set(),
      };
      cur.qte = Math.round((cur.qte + (Number(l.qteScan) || 0)) * 1000) / 1000;
      if (!cur.designation && l.designation && l.designation !== "Article non trouvé")
        cur.designation = l.designation;
      cur.zones.add(
        `${String(l.zoneCode || "").trim()}${l.zoneType ? ` (${String(l.zoneType).trim()})` : ""}`,
      );
      ecartes.set(cle, cur);
      continue;
    }
    const depot = depotDe(l.zoneType);
    let articles = parDepot.get(depot);
    if (!articles) {
      articles = new Map();
      parDepot.set(depot, articles);
    }
    const cle = code.toUpperCase();
    const cur = articles.get(cle) || { code, qte: 0 };
    cur.qte = Math.round((cur.qte + (Number(l.qteScan) || 0)) * 1000) / 1000;
    articles.set(cle, cur);
  }

  const dateJour = new Date().toISOString().slice(0, 10); // AAAA-MM-JJ
  const fichiers = [...parDepot.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([depot, articles]) => {
      let contenu = "";
      for (const { code, qte } of [...articles.values()].sort((a, b) =>
        a.code.localeCompare(b.code),
      )) {
        // Total NÉGATIF (deltas « point rouge », corrections…) : écrit 0
        // quelle que soit sa valeur — Stock XL ne doit jamais intégrer un
        // comptage négatif (demande client du 13/12/2026). Seul le TOTAL de
        // l'article est plafonné : une ligne négative continue de se déduire
        // des lignes positives du même article.
        contenu += `${code.padEnd(13, " ")}|${fmtQteDat(Math.max(0, qte))}|000\r\n`;
      }
      return {
        nom: `stock.dat ${depot}_inventaire_${dateJour}`,
        contenu: Buffer.from(contenu, "utf8"),
        lignes: articles.size,
      };
    });

  // Récapitulatif des écartés : un .txt lisible (BOM UTF-8 pour Excel),
  // SÉPARÉ des .dat — Stock XL ne le relit pas, l'humain si.
  if (ecartes.size) {
    const lignesTxt = [
      `ARTICLES ECARTES DES FICHIERS D'INTEGRATION — ${ecartes.size} code(s)`,
      "Jamais ecrits dans les .dat : article inconnu du catalogue (le champ CODE",
      "porterait un gencode que Stock XL ne peut pas relire) ou code de plus de",
      "13 caracteres (il deborderait le champ fixe CODE(13)).",
      "A corriger au Detail des bipages (saisir le bon NART) puis regenerer.",
      "",
      "CODE;QTE_TOTALE;MOTIF;DESIGNATION;ZONES",
      ...[...ecartes.values()]
        .sort((a, b) => a.code.localeCompare(b.code))
        .map(
          (e) =>
            `${e.code};${e.qte};${e.motif};${e.designation};${[...e.zones].join(" · ")}`,
        ),
    ];
    // BOM UTF-8 explicite : Excel ouvre le .txt avec les accents.
    const BOM = String.fromCharCode(0xfeff);
    fichiers.push({
      nom: `articles_ecartes_${dateJour}.txt`,
      contenu: Buffer.from(BOM + lignesTxt.join("\r\n"), "utf8"),
      lignes: ecartes.size,
    });
  }

  // Copie miroir FTP (référence), SANS attendre — jamais bloquant.
  const slugFtp = session.dossierSlug || session.nom;
  if (slugFtp && miroirInventaireActif(entreprise)) {
    for (const f of fichiers) {
      void deposerFichierInventaireFtp(
        entreprise.trigramme,
        slugFtp,
        "integration",
        f.nom,
        f.contenu,
      );
    }
  }

  const nomZip = `${sanitizeName(`integration_inventaire_${entreprise.trigramme || ""}_${dateJour}`)}.zip`;
  res.setHeader("Content-Type", "application/zip");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename="${encodeURIComponent(nomZip)}"`,
  );
  const archive = new ZipArchive({ zlib: { level: 6 } });
  archive.on("error", (err) => {
    console.error(`[Bipage] ZIP intégration : ${err.message}`);
    res.destroy(err);
  });
  archive.pipe(res);
  for (const f of fichiers) archive.append(f.contenu, { name: f.nom });
  await archive.finalize();
});

/**
 * @desc    FEUILLE D'ÉCARTS du comptage en cours : pour chaque article, la
 *          quantité comptée face au stock théorique, l'écart et sa valeur en
 *          XPF, regroupés par famille (2 premiers caractères du NART) ou par
 *          fournisseur, au-dessus d'un seuil de valeur.
 *
 *          C'EST LE MÊME DOCUMENT que celui de l'inventaire proforma — même
 *          mise en page PDF, même classeur Excel (`ecartsInventaireService`).
 *          Seule la source du comptage change : les lignes bipées de la session
 *          au lieu des lignes de proformas.
 *
 *          `perimetre` :
 *            · "comptes" (défaut) — uniquement les articles effectivement
 *              comptés. C'est le seul périmètre lisible EN COURS d'inventaire :
 *              sinon les 90 000 articles du catalogue jamais bipés sortiraient
 *              tous en écart négatif.
 *            · "stock" — y ajoute tous les articles à stock > 0 non comptés, ce
 *              qui donne la photo complète en FIN d'inventaire (même univers
 *              que l'inventaire proforma).
 *
 *          Les filtres zone / emplacement / recherche de l'écran s'appliquent.
 * @route   GET /api/bipages/:entrepriseId/ecarts?groupBy=&seuil=&format=&perimetre=&zone=&type=
 *          `format` : pdf (défaut) | xlsx | xlsx-brut | json (écran) |
 *          valeurs (liste des groupes pour le sous-filtre) | pdf-synthese
 *          (une ligne de totaux par groupe). `valeurs=` (clés de groupe,
 *          séparées par des virgules) restreint la feuille aux groupes cochés.
 * @access  Private (module inventaire ou bipage, read)
 */
const exportEcartsBipage = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  // Regroupement : famille (2 1ers car. NART, historique), fournisseur, ou —
  // quand la société a un artplus.dbf — groupe / famille / sous-famille
  // artplus (demande client du 17/11/2026, mêmes rôles que l'API partenaire).
  // (Le GROUPE de la fiche article n'est PAS un regroupement : c'est un
  // FILTRE — voir `groupe=` / `gisement=` plus bas, 13/12/2026.)
  const GROUP_BY = [
    "famille",
    "fournisseur",
    "ap_groupe",
    "ap_famille",
    "ap_sousfamille",
    "narts",
  ];
  const groupBy = GROUP_BY.includes(req.query.groupBy)
    ? req.query.groupBy
    : "famille";
  // Mode « LISTE DE NART » (demande client du 04/12/2026) : l'utilisateur
  // saisit lui-même les NART à contrôler, et cette liste DEVIENT le périmètre
  // de la feuille — un NART saisi jamais bipé sort avec qté 0 et tout son
  // stock en écart négatif ; un article bipé hors liste n'apparaît pas. Le
  // sélecteur « Périmètre » est donc sans effet ici ; seuil, sens d'écart et
  // tri s'appliquent comme pour les autres regroupements.
  // ⚠️ Les zéros de tête ne sont JAMAIS retirés : la résolution passe par
  // lookupNart (l'ERP mélange « 12345 » et « 012345 »).
  const parListeNart = groupBy === "narts";
  const nartsSaisis = parListeNart
    ? [
        ...new Set(
          String(req.query.narts || "")
            .split(/[\s,;]+/)
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean),
        ),
      ].slice(0, 2000)
    : [];
  if (parListeNart && nartsSaisis.length === 0) {
    res.status(400);
    throw new Error(
      "Regroupement « Liste de NART » : saisissez au moins un NART.",
    );
  }
  const seuil = Math.max(0, Number(req.query.seuil) || 0);
  const toutLeStock = req.query.perimetre === "stock";
  // Périmètre « NON BIPÉS » (13/12/2026, demande client) : UNIQUEMENT les
  // articles à stock jamais comptés sur l'inventaire — le complément exact du
  // périmètre « comptés » dans l'univers « stock complet ». Chaque article
  // sort avec qté 0 et tout son stock en écart.
  const nonBipes = req.query.perimetre === "nonbipes";
  // FILTRES PAR FICHE ARTICLE Stock XL (13/12/2026, demande client — « les
  // écarts uniquement de ce groupe / de ce gisement ») : la feuille ne garde
  // que les articles dont la fiche ERP porte CE groupe (article.GROUPE) et/ou
  // CE gisement (GISM1 rayon OU GISM2 dock). S'applique à TOUS les
  // périmètres — « non bipés » + gisement = ce qui manque dans un rayon.
  // Un article inconnu du catalogue n'a ni groupe ni gisement : il sort de la
  // feuille dès qu'un de ces filtres est actif.
  const groupeFiltre = String(req.query.groupe || "").trim().toUpperCase();
  const gisementFiltre = String(req.query.gisement || "").trim().toUpperCase();
  // Tri DANS les groupes : DÉSIGNATION par défaut (demande client du
  // 17/11/2026 — remplace le NART historique), `?ordre=nart` pour l'ancien tri.
  const ordre = req.query.ordre === "nart" ? "nart" : "design";
  // Filtre par TYPE D'ANOMALIE (demande client 16/11/2026) : ne garder que les
  // manquants (diff < 0), les excédents (diff > 0), les articles comptés en
  // PLUSIEURS lignes (repère D) ou les articles INCONNUS du catalogue. Appliqué
  // AVANT le groupement : l'écran, les sous-totaux et le document imprimé
  // disent tous la même chose. Valeur inconnue = pas de filtre.
  const ANOMALIES = ["manquant", "excedent", "multizone", "inconnu"];
  const anomalie = ANOMALIES.includes(req.query.anomalie)
    ? req.query.anomalie
    : "";
  // `format=json` : le mode « Calcul des écarts » de l'écran Détail des
  // bipages — la MÊME feuille (mêmes filtres, même calcul, mêmes groupes),
  // rendue à l'écran pour relecture/correction avant impression.
  const enJson = req.query.format === "json";

  // Comptage : mêmes filtres que la liste de l'écran (zone, emplacement,
  // recherche), pour que le document reflète ce que l'utilisateur regarde.
  const lignes = await LigneBipage.find(buildFilter(session, req.query))
    .select(
      "nart eanArticle qteScan designation zoneCode zoneType ordre datFileName estAjout modifie modifieAt modifieParNom correctionPurgee source",
    )
    .lean();

  // Nombre de lignes de CHAQUE fiche de contrôle (datFileName) sur TOUTE la
  // session : sert au repère « ligne 12/125 » affiché à côté du gisement —
  // le contrôleur retrouve ainsi l'article sur la fiche papier sans la
  // parcourir. Compté hors filtres d'écran, le total est celui de la fiche.
  const taillesFiches = new Map();
  // Les lignes d'IMPORT (proforma/Excel) vivent sur LA fiche GROUPÉE de leur
  // zone (une par zone, numérotation continue depuis le 09/12/2026) : leur
  // « /Y » est le total d'import de la ZONE, pas celui de leur document.
  const taillesImportsZone = new Map();
  const estLigneImport = (l) =>
    l.source === "proforma" ||
    l.source === "excel" ||
    /^(?:deduction |excel |proforma )/.test(String(l.datFileName || ""));
  try {
    const comptes = await LigneBipage.aggregate([
      { $match: { session: session._id } },
      { $group: { _id: "$datFileName", n: { $sum: 1 } } },
    ]);
    for (const c of comptes) taillesFiches.set(String(c._id || ""), c.n);
    const comptesImports = await LigneBipage.aggregate([
      {
        $match: {
          session: session._id,
          $or: [
            { source: { $in: ["proforma", "excel"] } },
            {
              source: { $in: [null, ""] },
              datFileName: { $regex: /^(?:deduction |excel |proforma )/ },
            },
          ],
        },
      },
      { $group: { _id: { z: "$zoneCode", t: "$zoneType" }, n: { $sum: 1 } } },
    ]);
    for (const c of comptesImports)
      // ⚠️ MÊME format de clé que `cleZone` de la boucle (SIMPLE pipe).
      taillesImportsZone.set(
        `${String(c._id.z || "")}|${String(c._id.t || "").trim()}`,
        c.n,
      );
  } catch {
    /* repère absent, la feuille reste utilisable */
  }

  // ⚠️ Le cache articles doit être chargé AVANT le cumul : la clé d'agrégation
  // est le NART RÉSOLU (lookupNart), pas le NART brut de la ligne. Sans ça,
  // « 12345 » et « 012345 » (l'ERP mélange les deux écritures du même C(6),
  // cf. gencod-zeros-de-tete) formaient DEUX articles distincts sur la feuille,
  // et `univers.get(cle)` retombait sur `undefined` dès qu'une écriture non
  // canonique rencontrait sa fiche catalogue (clé réécrite en NART canonique).
  await articleCacheService.preload(entreprise).catch(() => {});
  const acache = await articleCacheService.getArticles(entreprise);

  // NART canonique : la forme exacte du catalogue quand l'article y est
  // (lookupNart tolère les zéros de tête), sinon le code brut majusculé —
  // ainsi un code bipé inconnu du catalogue reste raccroché à lui-même.
  const canonNart = (code) => {
    const brut = String(code || "").trim().toUpperCase();
    if (!brut) return "";
    const idx = articleCacheService.lookupNart(acache, brut);
    return idx !== undefined
      ? String(acache.records[idx].NART || "").trim().toUpperCase()
      : brut;
  };

  // Cumul par article. Clé = NART RÉSOLU, repli sur le code scanné : deux zones
  // (ou deux écritures « 12345 » / « 012345 ») qui comptent le même article
  // doivent s'additionner, pas se doubler.
  // ⚠️ PLUS AUCUNE FUSION dans le détail (demande client 12/12/2026, aligné
  // sur la fiche de contrôle) : `lignesBipees` garde UNE entrée PAR LigneBipage
  // — un article bipé deux fois dans le MÊME rayon sort en deux sous-lignes,
  // chacune avec sa quantité et son repère « ligne X/Y ». Seul le TOTAL de
  // l'article (`qte`) reste cumulé : l'écart se juge contre le stock.
  const compte = new Map();
  for (const l of lignes) {
    const brut = String(l.nart || l.eanArticle || "").trim().toUpperCase();
    if (!brut) continue;
    const cle = canonNart(brut);
    const cur = compte.get(cle) || {
      qte: 0,
      design: "",
      code: String(l.nart || l.eanArticle || "").trim(),
      zones: new Set(),
      lignesBipees: [],
    };
    cur.qte += Number(l.qteScan) || 0;
    if (!cur.design && l.designation) cur.design = l.designation;
    const typeZone = String(l.zoneType || "").trim();
    const cleZone = `${l.zoneCode}|${typeZone}`;
    cur.zones.add(cleZone);
    const ordreLigne = Number(l.ordre) || 0;
    cur.lignesBipees.push({
      // `ligneId` permet de corriger CETTE ligne précisément depuis l'écran
      // (le couple zone+article ne suffit plus : il peut porter N lignes).
      ligneId: String(l._id),
      code: String(l.zoneCode || "").trim(),
      type: typeZone,
      qte: Number(l.qteScan) || 0,
      // Repère « ligne X/Y » de la fiche de contrôle de CETTE ligne.
      ...(ordreLigne > 0 && {
        ligne: ordreLigne,
        lignesFiche: estLigneImport(l)
          ? taillesImportsZone.get(cleZone) || 0
          : taillesFiches.get(String(l.datFileName || "")) || 0,
      }),
      // Bipage d'AJOUT (zone complétée au collecteur) : mention « ajout ».
      ...(l.estAjout && { ajout: true }),
      // Ligne corrigée (non purgée) : mention « corrigée » + surlignage.
      ...(l.modifie && !l.correctionPurgee && { corrige: true }),
    });
    // Ligne CORRIGÉE (et pas encore purgée) : l'article restera affiché sur la
    // feuille même sous le seuil (demande client 17/11/2026). On retient la
    // correction la plus récente pour l'infobulle « corrigée par X ».
    if (l.estAjout) cur.ajout = true;
    if (l.modifie && !l.correctionPurgee) {
      cur.corrige = true;
      const at = l.modifieAt ? new Date(l.modifieAt) : null;
      if (!cur.corrigeAt || (at && at > cur.corrigeAt)) {
        cur.corrigeAt = at || cur.corrigeAt || null;
        if (l.modifieParNom) cur.corrigeParNom = l.modifieParNom;
      }
    }
    compte.set(cle, cur);
  }

  // STOCK FIGÉ : quand une photo existe, le stock théorique vient d'elle et
  // non du DBF réel (qui bouge pendant l'inventaire). Les métadonnées article
  // (désignation, fournisseur, prix de revient) restent lues en direct.
  const fige = await chargerStockFige(session);

  // EXCLUSIONS mémorisées (12/12/2026, demande client) : la liste de NART
  // enregistrée sur l'inventaire, quand son interrupteur est actif, retire ces
  // articles de la feuille QUELS QUE SOIENT les autres filtres — même corrigés
  // (l'exclusion prime sur l'affichage forcé), même en « Liste de NART ».
  // Résolution par lookupNart comme la liste de NART : saisie brute ET forme
  // canonique retenues (l'ERP mélange « 12345 » et « 012345 »).
  const exclusionsActives =
    !!session.ecartsExclusions?.actif &&
    Array.isArray(session.ecartsExclusions?.narts) &&
    session.ecartsExclusions.narts.length > 0;
  let exclus = null;
  if (exclusionsActives) {
    exclus = new Set();
    for (const code of session.ecartsExclusions.narts) {
      const brut = String(code || "").trim().toUpperCase();
      if (!brut) continue;
      exclus.add(brut);
      const idx = articleCacheService.lookupNart(acache, brut);
      if (idx !== undefined)
        exclus.add(
          String(acache.records[idx].NART || "").trim().toUpperCase(),
        );
    }
  }

  const num = (v) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  const univers = new Map();
  const ajouterArticle = (rec) => {
    const nart = String(rec.NART || "").trim();
    if (!nart) return;
    const fourn =
      rec.FOURNISS !== undefined && rec.FOURNISS !== null
        ? String(rec.FOURNISS).trim()
        : String(rec.FOURN || "").trim();
    univers.set(nart.toUpperCase(), {
      // `cle` = la clé d'agrégation (NART résolu, repli code scanné) : c'est
      // elle que l'écran renvoie pour corriger une quantité par gisement.
      cle: nart.toUpperCase(),
      nart,
      design: String(rec.DESIGN || "").trim(),
      refer: String(rec.REFER || "").trim(),
      gencod: String(rec.GENCOD || "").trim(),
      fourn,
      stock: fige
        ? fige.get(nart.toUpperCase()) ?? 0
        : articleCacheService.calculateStockTotal(rec),
      // Stock figé actif : le document porte AUSSI le stock LIVE (celui qui
      // continue de bouger avec les ventes), en colonne INDICATIVE — la
      // référence du calcul d'écart reste la photo (demande client
      // 16/11/2026). Sans photo, pas de colonne (stockLive absent).
      ...(fige && {
        stockLive: articleCacheService.calculateStockTotal(rec),
      }),
      prev: num(rec.PREV),
      qte: 0,
      nonTrouve: false,
    });
  };

  // Liste de NART : le périmètre est LA LISTE SAISIE. Chaque code entre dans
  // l'univers même sans bipage (résolu par lookupNart) ; `clesListe` retient
  // la saisie brute ET le NART canonique pour raccrocher les comptages — y
  // compris un code inconnu du catalogue mais bipé tel quel.
  let clesListe = null;
  if (parListeNart) {
    clesListe = new Set();
    for (const code of nartsSaisis) {
      clesListe.add(code);
      const idx = articleCacheService.lookupNart(acache, code);
      if (idx !== undefined) {
        ajouterArticle(acache.records[idx]);
        clesListe.add(
          String(acache.records[idx].NART || "").trim().toUpperCase(),
        );
      }
    }
  }

  if ((toutLeStock || nonBipes) && !parListeNart) {
    if (fige) {
      // Périmètre « stock » figé = les articles qui avaient du stock AU MOMENT
      // de la photo (pas la liste réelle du cache : un article vendu depuis en
      // sortirait, un arrivage y entrerait — exactement ce qu'on fige).
      for (const nartFige of fige.keys()) {
        const idx = articleCacheService.lookupNart(acache, nartFige);
        if (idx !== undefined) ajouterArticle(acache.records[idx]);
        else
          univers.set(nartFige, {
            cle: nartFige,
            nart: nartFige,
            design: "(article disparu du fichier)",
            refer: "",
            gencod: "",
            fourn: "",
            stock: fige.get(nartFige) ?? 0,
            stockLive: 0,
            prev: 0,
            qte: 0,
            nonTrouve: true,
          });
      }
    } else {
      for (const idx of acache.articlesEnStock)
        ajouterArticle(acache.records[idx]);
      // ⚠️ `articlesEnStock` = stock total STRICTEMENT > 0 : les articles à
      // stock NÉGATIF (ERP survendu, ex. −3) en sont absents et ne sortaient
      // donc JAMAIS sur la feuille, même « stock complet » — alors que c'est un
      // écart bien réel à contrôler (12/12/2026). On balaie le catalogue pour
      // les rattraper (une passe, ~100 k fiches, périmètre déjà lourd).
      for (let idx = 0; idx < acache.records.length; idx++) {
        const rec = acache.records[idx];
        const nartCle = String(rec.NART || "").trim().toUpperCase();
        if (!nartCle || univers.has(nartCle)) continue;
        if (articleCacheService.calculateStockTotal(rec) < 0)
          ajouterArticle(rec);
      }
    }
  }

  for (const [cle, info] of compte) {
    // Périmètre « non bipés » : un article COMPTÉ sort de l'univers — ne
    // restent que les articles à stock jamais bipés. Les comptages ne sont
    // pas fusionnés (qté 0 partout, pas de repères D/C/AJ : rien n'a été
    // compté sur ce qui reste).
    if (nonBipes) {
      univers.delete(cle);
      continue;
    }
    // Liste de NART : un article bipé hors liste n'entre pas sur la feuille.
    if (clesListe && !clesListe.has(cle)) continue;
    if (!univers.has(cle)) {
      // ⚠️ lookupNart, pas indexByNart : l'ERP mélange « 12345 » et « 012345 ».
      const idx = articleCacheService.lookupNart(acache, cle);
      if (idx !== undefined) ajouterArticle(acache.records[idx]);
      else
        univers.set(cle, {
          cle,
          nart: info.code,
          design: info.design,
          refer: "",
          gencod: "",
          fourn: "",
          stock: 0,
          ...(fige && { stockLive: 0 }),
          prev: 0,
          qte: 0,
          nonTrouve: true,
        });
    }
    const cible = univers.get(cle);
    cible.qte += info.qte;
    // « D » = article compté en PLUSIEURS LIGNES (demande client 12/12/2026,
    // même règle que la fiche de contrôle) : plusieurs zones OU plusieurs
    // séquences de bipage dans le même rayon — chaque ligne sort séparément,
    // le repère signale qu'il faut juger le TOTAL.
    cible.doublon = info.lignesBipees.length > 1;
    // Correction non purgée sur au moins une ligne : l'article reste AFFICHÉ
    // même sous le seuil — SAUF quand un filtre d'écarts (positifs/négatifs)
    // est actif, qui s'applique strictement (voir plus bas, 01/12/2026).
    if (info.corrige) {
      cible.corrige = true;
      cible.corrigeParNom = info.corrigeParNom || "";
      cible.corrigeAt = info.corrigeAt || null;
    }
    // Au moins une ligne de l'article vient d'un bipage d'AJOUT : repère AJ.
    if (info.ajout) cible.ajout = true;
    // Détail par LIGNE bipée, TOUJOURS renvoyé (même une seule) : le contrôleur
    // doit savoir où aller vérifier. Tri : gisement, emplacement, puis position
    // sur la fiche — deux lignes du même rayon restent côte à côte.
    cible.zonesBipees = [...info.lignesBipees].sort(
      (a, b) =>
        a.code.localeCompare(b.code, "fr", { numeric: true }) ||
        a.type.localeCompare(b.type, "fr") ||
        (a.ligne || 0) - (b.ligne || 0),
    );
  }

  const rows = [];
  for (const row of univers.values()) {
    // Article de la liste d'exclusion : JAMAIS sur la feuille (12/12/2026),
    // même corrigé, même au-dessus du seuil, même saisi en « Liste de NART ».
    if (exclus && exclus.has(row.cle)) continue;
    // Filtres par FICHE ARTICLE (groupe / gisement Stock XL) : voir plus haut.
    if (groupeFiltre || gisementFiltre) {
      const idx = articleCacheService.lookupNart(acache, row.nart);
      const rec = idx !== undefined ? acache.records[idx] : null;
      if (groupeFiltre) {
        const g = rec ? String(rec.GROUPE || "").trim().toUpperCase() : "";
        if (g !== groupeFiltre) continue;
      }
      if (gisementFiltre) {
        const g1 = rec ? String(rec.GISM1 || "").trim().toUpperCase() : "";
        const g2 = rec ? String(rec.GISM2 || "").trim().toUpperCase() : "";
        if (g1 !== gisementFiltre && g2 !== gisementFiltre) continue;
      }
    }
    // Écart arrondi à 3 décimales (articles au mètre) : sans l'arrondi, une
    // addition flottante (5,1 − 5,1 = 2e-16) faisait sortir des écarts
    // fantômes à seuil 0.
    const diff = Math.round((row.qte - row.stock) * 1000) / 1000;
    const diffval = Math.round(diff * row.prev);
    // Seuil = filtre sur la VALEUR de l'écart (XPF). ⚠️ Un article sans prix de
    // revient (PREV = 0) a toujours diffval = 0 : à seuil 0 (« tout »), on ne
    // doit pas l'écarter alors qu'il a un vrai écart de QUANTITÉ — sinon des
    // centaines d'articles bipés disparaissent de la feuille tout en figurant
    // au Détail des bipages (constaté client, 12/12/2026). À seuil 0 c'est donc
    // l'écart de quantité qui décide ; au-dessus, la valeur comme avant.
    const sousSeuil =
      seuil === 0 ? diff === 0 : Math.abs(diffval) <= seuil;
    // Un article CORRIGÉ (correction non purgée) reste affiché même quand son
    // écart repasse sous le seuil — c'est tout l'intérêt de la correction : on
    // doit voir que l'écart a été traité, pas le voir disparaître (demande
    // client 17/11/2026). Le bouton « Purger les corrections » lève ce forçage.
    // ⚠️ SAUF quand un filtre d'écarts est actif (demande client 01/12/2026) :
    // « Positifs avec seuil 10 000 » doit sortir UNIQUEMENT les positifs
    // au-dessus du seuil — les corrigées sous le seuil, à zéro ou du mauvais
    // signe sortaient quand même et noyaient la feuille.
    if (sousSeuil && !(row.corrige && !anomalie)) continue;
    const flags = [];
    if (row.doublon) flags.push("D");
    if (row.qte > row.stock) flags.push("XX");
    if (row.corrige) flags.push("C");
    // « AJ » en dernier : l'article comprend un bipage d'AJOUT (zone
    // complétée) — provenance, pas anomalie.
    if (row.ajout) flags.push("AJ");
    rows.push({ ...row, diff, diffval, att: flags.join(" ") });
  }

  // Filtre d'écarts (voir plus haut) — sur les lignes DÉJÀ calculées : le
  // seuil et le périmètre s'appliquent d'abord. STRICT depuis le 01/12/2026 :
  // les lignes corrigées ne passent plus au travers — un filtre « Positifs »
  // ne sort QUE des diff > 0, corrigées ou non.
  let rowsFiltres = rows;
  if (anomalie === "manquant") rowsFiltres = rows.filter((r) => r.diff < 0);
  else if (anomalie === "excedent")
    rowsFiltres = rows.filter((r) => r.diff > 0);
  else if (anomalie === "multizone")
    rowsFiltres = rows.filter((r) => r.doublon);
  else if (anomalie === "inconnu")
    rowsFiltres = rows.filter((r) => r.nonTrouve);

  // LIBELLÉ du rayon à côté de son code (demande client 12/12/2026) : « A_1 »
  // seul n'évoque rien au contrôleur qui part vérifier. Source : le snapshot de
  // l'inventaire d'abord (il couvre aussi les zones créées à la main), le
  // dictionnaire des rayons en repli (couple code + emplacement, comme la fiche
  // de préparation) — best-effort : un partage injoignable laisse les
  // sous-lignes sans libellé, il ne les retire pas.
  const libellesSnapshot = new Map();
  for (const z of session.zones || []) {
    const lib = String(z.libelle || "").trim();
    if (lib)
      libellesSnapshot.set(
        `${String(z.code || "").trim().toUpperCase()}|${String(z.type || "").trim()}`,
        lib,
      );
  }
  let indexRayons = null;
  try {
    ({ index: indexRayons } = await buildIndexRayons(entreprise));
  } catch {
    indexRayons = null;
  }
  const libelleRayon = (code, type) => {
    const exact = libellesSnapshot.get(
      `${String(code || "").trim().toUpperCase()}|${String(type || "").trim()}`,
    );
    if (exact) return exact;
    const rayon = indexRayons ? lookupRayon(indexRayons, code, type) : null;
    return rayon ? String(rayon.libelle || "").trim() : "";
  };

  // Sous-lignes « gisement » du DOCUMENT (PDF/Excel) : où l'article a été bipé
  // et pour combien — toujours, même un seul gisement (le contrôleur part de
  // cette feuille pour aller vérifier au rayon). Même mécanique `detail` que
  // les sous-lignes proforma de l'autre écran.
  // Ordre des sous-lignes de gisement (15/12/2026, demande client) : plus
  // l'ordre code/emplacement, mais MAGASIN d'abord, DOCK ensuite, puis les
  // autres emplacements — l'ordre dans lequel on va physiquement contrôler.
  // Tri STABLE : à emplacement égal, l'ordre de parcours (code) est conservé.
  const rangEmplacement = (type) => {
    const t = String(type || "").trim().toUpperCase();
    return t === "MAGASIN" ? 0 : t === "DOCK" ? 1 : 2;
  };
  for (const r of rowsFiltres) {
    if (Array.isArray(r.zonesBipees) && r.zonesBipees.length) {
      r.zonesBipees.sort(
        (a, b) => rangEmplacement(a.type) - rangEmplacement(b.type),
      );
      for (const z of r.zonesBipees) z.libelle = libelleRayon(z.code, z.type);
      r.detail = r.zonesBipees.map((z) => ({
        // « 12/125 » = position de l'article sur la fiche de contrôle bipage
        // de cette zone : le contrôleur va droit à la bonne ligne.
        // « ajout » = le gisement comprend un bipage d'AJOUT (zone complétée).
        // ⚠️ Pas de mot « Gisement » ni « ligne » (demande client du
        // 13/12/2026) : ils tronquaient le libellé du rayon sur le PDF.
        // EMPLACEMENT EN TÊTE (15/12/2026, correction client) :
        // « MAGASIN A_1 — Ventilateurs muraux · 4/3 » — l'agent lit d'abord
        // OÙ aller (magasin ou dock), puis le rayon.
        texte: `${z.type ? `${z.type} ` : ""}${z.code}${
          z.libelle ? ` — ${z.libelle}` : ""
        }${
          z.ligne ? ` · ${z.ligne}${z.lignesFiche ? `/${z.lignesFiche}` : ""}` : ""
        }${z.ajout ? " · ajout" : ""}`,
        numfact: "",
        qte: z.qte,
      }));
    }
  }

  if (rowsFiltres.length === 0) {
    if (enJson) {
      return res.json({
        titre: "",
        groupLabel:
          groupBy === "narts"
            ? "Liste de NART"
            : groupBy === "fournisseur"
              ? "Fournisseur"
              : groupBy === "ap_groupe"
                ? "Groupe"
                : "Famille",
        grandTotal: 0,
        groupes: [],
        stockFige: fige
          ? { actif: true, at: session.stockFige?.at || null }
          : { actif: false },
      });
    }
    res.status(404);
    throw new Error(
      anomalie
        ? "Aucun article ne correspond au filtre d'anomalie (avec ce seuil et ces filtres)."
        : "Aucun article au-dessus du seuil de valeur indiqué.",
    );
  }

  // Nom du fournisseur (fourniss.dbf) — nécessaire au groupement fournisseur
  // comme à la colonne du document. Seules les lignes RETENUES sont résolues.
  const nomFournByCode = new Map();
  for (const r of rowsFiltres) {
    const code = String(r.fourn || "").trim();
    if (!code) {
      r.fournNom = "";
      continue;
    }
    if (!nomFournByCode.has(code)) {
      let nom = "";
      try {
        // eslint-disable-next-line no-await-in-loop
        const f = await fournissCacheService.findByFourn(entreprise, code);
        if (f) nom = String(f.NOM || "").trim();
      } catch {
        nom = "";
      }
      nomFournByCode.set(code, nom);
    }
    r.fournNom = nomFournByCode.get(code);
  }

  // Regroupement ARTPLUS : la clé de groupe de chaque article est son attribut
  // groupe / famille / sous-famille (artplusService, mêmes rôles que l'API
  // partenaire). Société sans artplus ou sans l'attribut demandé → 400 clair
  // (l'écran n'affiche ces options que quand elles existent).
  if (groupBy.startsWith("ap_")) {
    const index = await artplusService.getIndex(entreprise);
    const role = {
      ap_groupe: index.roles?.groupe,
      ap_famille: index.roles?.famille,
      ap_sousfamille: index.roles?.sousFamille,
    }[groupBy];
    if (!index.present || !role) {
      res.status(400);
      throw new Error(
        "Ce regroupement nécessite un fichier artplus.dbf avec l'attribut correspondant — indisponible pour cette société.",
      );
    }
    for (const r of rowsFiltres) {
      const attrs = index.parNart.get(String(r.nart || "").trim().toUpperCase());
      // La clé ne sert QU'À l'affichage (bandeau de groupe) : on la DÉCODE
      // (« OUTILLAGE À MAIN » au lieu de « OUTILLAGE Aÿ MAIN ») — deux
      // écritures ERP qui décodent pareil fusionnent, c'est voulu.
      r.artplusKey = libelleDos(String((attrs && attrs[role]) || "").trim());
    }
  }

  let { groupes, grandTotal, groupLabel } = grouperEcarts(
    rowsFiltres,
    groupBy,
    ordre,
  );

  // ── `format=valeurs` (15/12/2026) : la LISTE des groupes présents dans la
  // feuille (clé, nom, nb d'articles, total) avec les réglages courants —
  // alimente le SOUS-FILTRE de l'écran (cocher les fournisseurs / familles à
  // exporter). Renvoyée AVANT application du sous-filtre, évidemment.
  if (req.query.format === "valeurs") {
    return res.json({
      groupLabel,
      valeurs: groupes.map((g) => ({
        cle: g.key,
        nom: g.nom || "",
        nbArticles: g.rows.length,
        total: g.subtotal,
      })),
    });
  }

  // ── SOUS-FILTRE DU REGROUPEMENT (15/12/2026, demande client) : `valeurs=`
  // porte les clés de groupe cochées à l'écran — la feuille (écran, PDF,
  // Excel, Excel brut, synthèse) ne garde que ces groupes. Sans objet en
  // « Liste de NART » (un seul groupe par construction).
  const valeursSelection = parListeNart
    ? []
    : String(req.query.valeurs || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
  const nbGroupesAvantFiltre = groupes.length;
  if (valeursSelection.length) {
    const retenues = new Set(valeursSelection);
    groupes = groupes.filter((g) => retenues.has(String(g.key)));
    if (!groupes.length) {
      res.status(404);
      throw new Error(
        "Aucun groupe coché ne correspond aux écarts calculés (avec ces filtres).",
      );
    }
    grandTotal = groupes.reduce((a, g) => a + g.subtotal, 0);
  }
  const sousFiltreLabel =
    valeursSelection.length && groupes.length < nbGroupesAvantFiltre
      ? `${groupes.length}/${nbGroupesAvantFiltre} ${groupLabel.toLowerCase()}(s) sélectionné(s)`
      : "";

  // En mode « Liste de NART » le périmètre affiché est la liste elle-même :
  // le sélecteur « Périmètre » est sans effet, le titre doit le dire.
  const perimetreLabel = parListeNart
    ? `liste saisie (${nartsSaisis.length} NART)`
    : nonBipes
      ? "articles NON bipés"
      : toutLeStock
        ? "stock complet"
        : "articles comptés";
  const ANOMALIE_LABELS = {
    manquant: "manquants seuls",
    excedent: "excédents seuls",
    multizone: "articles en doublon (D) seuls",
    inconnu: "articles inconnus seuls",
  };
  const filtreLabel = [
    req.query.type ? `emplacement ${req.query.type}` : "",
    req.query.zone ? `zone ${req.query.zone}` : "",
    groupeFiltre ? `groupe ${groupeFiltre}` : "",
    gisementFiltre ? `gisement ${gisementFiltre}` : "",
    anomalie ? ANOMALIE_LABELS[anomalie] : "",
    // Exclusions actives : le document doit le dire — le lecteur d'une feuille
    // imprimée ne voit pas la case cochée à l'écran.
    exclusionsActives
      ? `${session.ecartsExclusions.narts.length} NART exclu(s)`
      : "",
    // Sous-filtre du regroupement : même exigence de lisibilité.
    sousFiltreLabel,
  ]
    .filter(Boolean)
    .join(", ");
  // Stock figé actif : le titre date la photo de référence — le lecteur du
  // document doit savoir que la colonne STOCK FIGÉ n'est pas le stock du jour.
  const figeLabel =
    fige && session.stockFige?.at
      ? ` — stock figé du ${new Date(session.stockFige.at).toLocaleString(
          "fr-FR",
          { dateStyle: "short", timeStyle: "short" },
        )}`
      : "";
  const GROUP_BY_LABELS = {
    famille: "famille",
    fournisseur: "fournisseur",
    ap_groupe: "groupe (artplus)",
    ap_famille: "famille (artplus)",
    ap_sousfamille: "sous-famille (artplus)",
    narts: "liste de NART",
  };
  const titre = `Écarts d'inventaire — ${session.nom} — par ${
    GROUP_BY_LABELS[groupBy] || "famille"
  }${filtreLabel ? ` — ${filtreLabel}` : ""} — ${perimetreLabel}${
    seuil ? ` (|écart| > ${fmtNum(seuil)} XPF)` : ""
  }${figeLabel}`;

  const base = `ecarts_${session.nom.replace(/[^\w-]+/g, "_")}_${groupBy}`;

  // ── `format=pdf-synthese` (15/12/2026, demande client) : SYNTHÈSE des
  // écarts — une ligne par groupe (le bouton de l'écran l'appelle regroupé
  // par FOURNISSEUR, réglages standard : articles comptés, sans seuil), avec
  // nb d'articles, quantités ± cumulées et écart net en valeur. Pas de détail
  // article : c'est le document « totaux » voulu par le client.
  if (req.query.format === "pdf-synthese") {
    const titreSynthese = `Synthèse des écarts par ${
      GROUP_BY_LABELS[groupBy] || "famille"
    } — ${session.nom}${filtreLabel ? ` — ${filtreLabel}` : ""} — ${perimetreLabel}${
      seuil ? ` (|écart| > ${fmtNum(seuil)} XPF)` : ""
    }${figeLabel}`;
    const tmpSynthese = path.join(
      os.tmpdir(),
      `${base}_synthese_${Date.now()}.pdf`,
    );
    await dessinerSyntheseEcarts({
      titre: titreSynthese,
      groupes,
      groupLabel,
      grandTotal,
      outPath: tmpSynthese,
    });
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${base}_synthese.pdf"`,
    );
    const fluxSynthese = fs.createReadStream(tmpSynthese);
    const nettoyerSynthese = () => {
      try {
        fs.unlinkSync(tmpSynthese);
      } catch {
        /* ignore */
      }
    };
    fluxSynthese.on("close", nettoyerSynthese);
    fluxSynthese.on("error", nettoyerSynthese);
    res.on("close", nettoyerSynthese);
    fluxSynthese.pipe(res);
    return;
  }

  // Mode « Calcul des écarts » de l'écran : la feuille en JSON, pour relecture
  // et correction avant impression. Les rows portent `cle` (clé d'agrégation,
  // pour la correction par gisement) et `zonesBipees`.
  if (enJson) {
    return res.json({
      titre,
      groupLabel,
      grandTotal,
      groupes,
      stockFige: fige
        ? { actif: true, at: session.stockFige?.at || null }
        : { actif: false },
    });
  }

  if (req.query.format === "xlsx") {
    const wb = await construireClasseurEcarts({
      titre,
      groupes,
      grandTotal,
      groupLabel,
    });
    // Droits « champ par champ » appliqués avant l'envoi.
    await envoyerClasseur(req, res, wb, `${base}.xlsx`);
    return;
  }

  // Excel BRUT (09/12/2026, revu le 15/12/2026 à la demande du client) : les
  // mêmes articles et les mêmes filtres que la feuille, mais à plat — UNE
  // LIGNE PAR ARTICLE, la QTÉ = le TOTAL de tous ses bipages (plus de ligne
  // par gisement ni de colonnes GISEMENT/RAYON/EMPLACEMENT/QTÉ CONTRÔLÉE —
  // le classeur BRUT seulement, la feuille groupée est inchangée). Sans
  // fusion ni groupe, triable par autofiltre. Le regroupement choisi à
  // l'écran est sans effet ici (sauf « Liste de NART », qui reste le
  // périmètre).
  if (req.query.format === "xlsx-brut") {
    const titreBrut = `Écarts d'inventaire (brut, une ligne par article) — ${
      session.nom
    }${filtreLabel ? ` — ${filtreLabel}` : ""} — ${perimetreLabel}${
      seuil ? ` (|écart| > ${fmtNum(seuil)} XPF)` : ""
    }${figeLabel}`;
    const wb = await construireClasseurEcartsBrut({
      titre: titreBrut,
      // Le sous-filtre du regroupement s'applique aussi au brut : les lignes
      // sont reprises des groupes retenus.
      rows: valeursSelection.length
        ? groupes.flatMap((g) => g.rows)
        : rowsFiltres,
      ordre,
    });
    await envoyerClasseur(req, res, wb, `${base}_brut.xlsx`);
    return;
  }

  const tmp = path.join(os.tmpdir(), `${base}_${Date.now()}.pdf`);
  await dessinerDocInventaire({
    titre,
    groupes,
    grandTotal,
    groupLabel,
    outPath: tmp,
    // Mise en page « contrôle par emplacement » (15/12/2026) : CTRL MAGASIN /
    // CTRL DOCK, ligne article grisée, sous-lignes de gisement blanches en
    // gras — propre aux écarts bipage, le document proforma reste inchangé.
    ctrlParEmplacement: true,
    // Légende propre aux écarts BIPAGE : D y signifie « plusieurs zones »
    // (pas la ligne répétée d'une proforma) et le repère AJ existe ici.
    legende:
      "ATT : D = compté en plusieurs lignes (plusieurs zones, ou plusieurs fois dans le même rayon) | XX = quantité excédentaire (qté > stock) | C = quantité corrigée après bipage | AJ = bipage d'ajout (zone complétée)",
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${base}.pdf"`);
  const stream = fs.createReadStream(tmp);
  const nettoyer = () => {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  };
  stream.on("close", nettoyer);
  stream.on("error", nettoyer);
  res.on("close", nettoyer);
  stream.pipe(res);
});

/**
 * @desc    Modifier une ligne (qteScan, nart, observation).
 *          Si nart change → re-résolution designation + stock depuis article.DBF.
 * @route   PUT /api/bipages/:entrepriseId/:id
 * @access  Private/Admin
 */
const updateBipage = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  // Bornée à la session ACTIVE (audit 24/11/2026) : les lignes des inventaires
  // archivés restent en base — sans cette borne, un onglet resté ouvert sur
  // l'inventaire précédent pourrait corriger une ligne HISTORIQUE et fausser
  // la régénération des fiches archivées. Même garde que chargerLigneControle.
  // `.select("_id")` (perf 13/12/2026) : seule la borne compte ici — recharger
  // le snapshot complet (600+ zones) à CHAQUE correction pèse pour rien quand
  // plusieurs utilisateurs corrigent en rafale.
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  }).select("_id");
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }
  const ligne = await LigneBipage.findOne({
    _id: req.params.id,
    entreprise: entreprise._id,
    session: session._id,
  });
  if (!ligne) {
    res.status(404);
    throw new Error("Ligne non trouvée");
  }

  const { qteScan, nart, observation } = req.body;

  // Valeurs AVANT saisie : servent à décider si la ligne a réellement changé.
  // ⚠️ Comparer aux valeurs déjà écrites plus bas donnerait toujours « égal ».
  const qteAvant = Number(ligne.qteScan) || 0;
  const nartAvant = String(ligne.nart || "");

  if (qteScan !== undefined) {
    ligne.qteScan = Number.isFinite(Number(qteScan)) ? Number(qteScan) : 0;
  }
  if (observation !== undefined) {
    ligne.observation = String(observation);
  }

  if (nart !== undefined && String(nart).trim() !== ligne.nart) {
    ligne.nart = String(nart).trim();
    if (ligne.nart) {
      let record = null;
      try {
        record = await articleCacheService.findByNart(entreprise, ligne.nart);
      } catch {
        record = null;
      }
      if (record) {
        // Le NART fait foi : désignation, code-barres et stock du NOUVEL
        // article remplacent ceux de l'ancien. Sans le gencod, la colonne
        // GENCODE de l'écran resterait sur celui de l'article précédent.
        ligne.designation = (record.DESIGN || "").trim();
        ligne.gencod = (record.GENCOD || "").trim();
        ligne.stock = articleCacheService.calculateStockTotal(record);
        ligne.found = true;
      } else {
        ligne.designation = "Article non trouvé";
        ligne.gencod = "";
        ligne.stock = null;
        ligne.found = false;
      }
    } else {
      ligne.designation = "";
      ligne.gencod = "";
      ligne.stock = null;
      ligne.found = false;
    }
  }

  // ── Rattrapage du GENCOD (lignes antérieures à ce champ) ────────────────
  // Ces lignes n'ont PAS de gencod en base : la lecture le résout en mémoire
  // (`completerGencod`) sans l'écrire, parce qu'une lecture ne doit pas écrire.
  // Conséquence côté écran : modifier une quantité renvoyait un document au
  // gencod vide et la colonne se VIDAIT, alors qu'elle était remplie juste
  // avant — elle ne revenait qu'au rechargement.
  // Ici on est dans une écriture : on peut le fixer pour de bon, et la ligne
  // cesse définitivement de dépendre du rattrapage de lecture.
  if (!ligne.gencod && ligne.nart) {
    try {
      const rec = await articleCacheService.findByNart(entreprise, ligne.nart);
      if (rec) ligne.gencod = String(rec.GENCOD || "").trim();
    } catch {
      /* article introuvable dans le catalogue : le gencod reste vide */
    }
  }

  // ── Marquage de la correction ───────────────────────────────────────────
  // Seuls la QUANTITÉ et le NART comptent : une observation ajoutée n'altère
  // pas le comptage et ne doit pas faire passer la ligne pour corrigée.
  // Les valeurs d'origine sont figées à la PREMIÈRE correction — une deuxième
  // passe les écraserait et on perdrait ce que l'agent avait compté.
  const qteChangee = (Number(ligne.qteScan) || 0) !== qteAvant;
  const nartChange = String(ligne.nart || "") !== nartAvant;

  if (qteChangee || nartChange) {
    if (!ligne.modifie) {
      ligne.qteScanOrigine = qteAvant;
      ligne.nartOrigine = nartAvant;
      ligne.modifie = true;
    }
    ligne.modifieAt = new Date();
    ligne.modifiePar = req.user._id;
    ligne.modifieParNom = nomUtilisateur(req.user);
  }

  await ligne.save();
  res.json(ligne);
});

/**
 * @desc    CORRIGER LA QUANTITÉ BIPÉE d'un article dans UN gisement, depuis le
 *          mode « Calcul des écarts » (16/11/2026). Depuis le 12/12/2026 la
 *          feuille ne fusionne plus les lignes d'un même couple : l'écran
 *          envoie `ligneId` et la valeur saisie devient la quantité de CETTE
 *          ligne de bipage. Sans `ligneId` (ancien écran encore ouvert), repli
 *          sur l'ancienne règle : le TOTAL du couple (article, gisement)
 *          devient la valeur saisie, la différence appliquée à la ligne la
 *          plus récente. Même traçabilité que la correction unitaire
 *          (`modifie`, valeurs d'origine figées à la première passe).
 * @route   PUT /api/bipages/:entrepriseId/ecarts/qte
 * @body    { cle, zoneCode, zoneType, qte, ligneId? }
 *          `cle` = clé d'agrégation de la feuille (NART résolu, repli code
 *          scanné, MAJUSCULES) — renvoyée par le format=json.
 * @access  Private (module bipage, write)
 */
const setEcartQteZone = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const cle = String(req.body.cle || "").trim().toUpperCase();
  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType ?? "").trim();
  const ligneId = String(req.body.ligneId || "").trim();
  const qte = Number(req.body.qte);
  if (!cle || !zoneCode) {
    res.status(400);
    throw new Error("Article et gisement requis.");
  }
  if (!Number.isFinite(qte)) {
    res.status(400);
    throw new Error("Quantité invalide.");
  }

  // Correction D'UNE LIGNE précise (12/12/2026, feuille sans fusion) : la
  // sous-ligne de l'écran EST une LigneBipage — la valeur saisie remplace sa
  // quantité, les autres lignes du couple ne bougent pas. Bornée à la session
  // active, comme toutes les corrections.
  if (ligneId) {
    const ligne = await LigneBipage.findOne({
      _id: ligneId,
      session: session._id,
    });
    if (!ligne) {
      res.status(404);
      throw new Error("Ligne bipée introuvable sur l'inventaire en cours.");
    }
    const qteAvant = Number(ligne.qteScan) || 0;
    // Quantités à 3 décimales (articles au mètre) — jamais d'arrondi à l'unité.
    const qteApres = Math.round(qte * 1000) / 1000;
    if (qteApres === qteAvant) {
      return res.json({ cle, zoneCode, zoneType, qte: qteAvant, modifie: false });
    }
    ligne.qteScan = qteApres;
    if (!ligne.modifie) {
      ligne.qteScanOrigine = qteAvant;
      ligne.nartOrigine = String(ligne.nart || "");
      ligne.modifie = true;
    }
    ligne.modifieAt = new Date();
    ligne.modifiePar = req.user._id;
    ligne.modifieParNom = nomUtilisateur(req.user);
    await ligne.save();
    return res.json({
      cle,
      zoneCode,
      zoneType,
      qte: qteApres,
      ligneAjustee: ligne._id,
      modifie: true,
    });
  }

  // Lignes du couple (article, gisement). `zoneType` vide doit retrouver les
  // lignes sans emplacement (champ "" ou absent sur les anciennes lignes).
  const lignesZone = await LigneBipage.find({
    session: session._id,
    zoneCode,
    zoneType: zoneType || { $in: [null, ""] },
  });
  const concernees = lignesZone.filter(
    (l) => String(l.nart || l.eanArticle || "").trim().toUpperCase() === cle,
  );
  if (!concernees.length) {
    res.status(404);
    throw new Error(
      `Aucune ligne bipée pour cet article dans la zone ${zoneCode}${
        zoneType ? ` (${zoneType})` : ""
      }.`,
    );
  }

  const somme = concernees.reduce((s, l) => s + (Number(l.qteScan) || 0), 0);
  // Quantités à 3 décimales (articles au mètre) — jamais d'arrondi à l'unité.
  const delta = Math.round((qte - somme) * 1000) / 1000;
  if (!delta) {
    return res.json({ cle, zoneCode, zoneType, qte: somme, modifie: false });
  }

  const ligne = concernees.sort(
    (a, b) => new Date(a.createdAt) - new Date(b.createdAt),
  )[concernees.length - 1];
  const qteAvant = Number(ligne.qteScan) || 0;
  ligne.qteScan = Math.round((qteAvant + delta) * 1000) / 1000;
  if (!ligne.modifie) {
    ligne.qteScanOrigine = qteAvant;
    ligne.nartOrigine = String(ligne.nart || "");
    ligne.modifie = true;
  }
  ligne.modifieAt = new Date();
  ligne.modifiePar = req.user._id;
  ligne.modifieParNom = nomUtilisateur(req.user);
  await ligne.save();

  res.json({
    cle,
    zoneCode,
    zoneType,
    qte,
    nbLignes: concernees.length,
    ligneAjustee: ligne._id,
    modifie: true,
  });
});

/**
 * @desc    LISTE D'EXCLUSION de la feuille d'écarts (12/12/2026) : les NART
 *          mémorisés sur l'inventaire actif + l'interrupteur. Lecture seule —
 *          l'écran s'hydrate avec au chargement.
 * @route   GET /api/bipages/:entrepriseId/ecarts/exclusions
 * @access  Private (module inventaire ou bipage, read)
 */
const getEcartsExclusions = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("ecartsExclusions");
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }
  res.json({
    narts: session.ecartsExclusions?.narts || [],
    actif: !!session.ecartsExclusions?.actif,
    majAt: session.ecartsExclusions?.majAt || null,
    majParNom: session.ecartsExclusions?.majParNom || "",
  });
});

/**
 * @desc    Enregistrer la liste d'exclusion de la feuille d'écarts : NART
 *          (dédoublonnés, plafond 2000 comme la liste de NART) +
 *          interrupteur. Décocher CONSERVE la liste — l'interrupteur sert à
 *          comparer la feuille avec/sans exclusions sans ressaisir.
 *          Écrit par updateOne ciblé : le document de session porte aussi le
 *          snapshot des zones, un save() complet écraserait une phase validée
 *          entre-temps.
 * @route   PUT /api/bipages/:entrepriseId/ecarts/exclusions
 * @body    { narts, actif } — `narts` accepte une chaîne (séparateurs espace,
 *          virgule, point-virgule, retour ligne) ou un tableau.
 * @access  Private (module bipage, write)
 */
const setEcartsExclusions = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("_id");
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const brut = Array.isArray(req.body.narts)
    ? req.body.narts.join(",")
    : String(req.body.narts ?? "");
  // ⚠️ Zéros de tête CONSERVÉS (l'ERP mélange « 12345 » et « 012345 ») : la
  // résolution tolérante se fait à la lecture de la feuille, pas ici.
  const narts = [
    ...new Set(
      brut
        .split(/[\s,;]+/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean),
    ),
  ].slice(0, 2000);

  const exclusions = {
    narts,
    actif: !!req.body.actif,
    majAt: new Date(),
    majParNom: nomUtilisateur(req.user),
  };
  await InventaireZoneSession.updateOne(
    { _id: session._id },
    { $set: { ecartsExclusions: exclusions } },
  );
  res.json(exclusions);
});

/**
 * @desc    Attributs ARTPLUS disponibles pour la société (groupe / famille /
 *          sous-famille) : conditionne les options « Regrouper par » de la
 *          feuille d'écarts. Tout à false quand la société n'a pas
 *          d'artplus.dbf — l'écran n'affiche alors que famille/fournisseur.
 * @route   GET /api/bipages/:entrepriseId/artplus-groupes
 * @access  Private (module inventaire ou bipage, read)
 */
const getArtplusGroupes = asyncHandler(async (req, res) => {
  let dispo = { groupe: false, famille: false, sousFamille: false };
  try {
    const index = await artplusService.getIndex(req.entreprise);
    if (index.present) {
      dispo = {
        groupe: !!index.roles?.groupe,
        famille: !!index.roles?.famille,
        sousFamille: !!index.roles?.sousFamille,
      };
    }
  } catch {
    /* artplus illisible = indisponible, sans erreur à l'écran */
  }
  res.json(dispo);
});

/**
 * @desc    VALEURS DISPONIBLES des filtres « par fiche article » de la
 *          feuille d'écarts (13/12/2026, demande client) : les GROUPES
 *          (article.GROUPE) et les GISEMENTS (GISM1 rayon + GISM2 dock)
 *          réellement présents dans le fichier articles, avec leur nombre
 *          d'articles — pour les deux dropdowns des réglages. Lecture pure
 *          du cache articles (en mémoire).
 * @route   GET /api/bipages/:entrepriseId/filtres-articles
 * @access  Private (module inventaire ou bipage, read)
 */
const getFiltresArticles = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  await articleCacheService.preload(entreprise).catch(() => {});
  const acache = await articleCacheService.getArticles(entreprise);

  // Une valeur « réelle » contient au moins un alphanumérique ASCII (écarte
  // les remplissages DOS « ÄÄÄÄÄÄ » — même règle que les gisements d'import).
  const reel = (v) => /[A-Za-z0-9]/.test(v);
  const groupes = new Map();
  const gisements = new Map();
  for (const rec of acache.records) {
    const g = String(rec.GROUPE || "").trim();
    if (g && reel(g)) {
      const cle = g.toUpperCase();
      groupes.set(cle, (groupes.get(cle) || 0) + 1);
    }
    for (const champ of ["GISM1", "GISM2"]) {
      const v = String(rec[champ] || "").trim();
      if (!v || !reel(v)) continue;
      const cle = v.toUpperCase();
      gisements.set(cle, (gisements.get(cle) || 0) + 1);
    }
  }
  const trier = (m) =>
    [...m.entries()]
      .map(([code, nb]) => ({ code, nb }))
      .sort((a, b) => a.code.localeCompare(b.code, "fr", { numeric: true }));

  res.json({ groupes: trier(groupes), gisements: trier(gisements) });
});

/**
 * @desc    PURGER L'AFFICHAGE « CORRIGÉ » de la feuille d'écarts (17/11/2026).
 *          Les lignes corrigées restent affichées sur la feuille même sous le
 *          seuil ; ce bouton lève ce forçage pour les lignes qui correspondent
 *          aux filtres COURANTS de l'écran (zone, emplacement, recherche) —
 *          elles redeviennent soumises au seuil et aux filtres normaux.
 *          ⚠️ La purge NE TOUCHE PAS la trace de correction : `modifie`, les
 *          valeurs d'origine et le repère « corrigée » du mode lignes restent
 *          intacts — seul l'affichage forcé sur la feuille d'écarts cesse.
 * @route   POST /api/bipages/:entrepriseId/ecarts/purger-corrections?zone=&type=&search=&marque=
 * @access  Private (module bipage, write)
 */
const purgerCorrectionsEcarts = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  // Mêmes filtres que la feuille affichée : on purge ce que l'utilisateur voit.
  const filtre = buildFilter(session, req.query);
  const resultat = await LigneBipage.updateMany(
    { ...filtre, modifie: true, correctionPurgee: { $ne: true } },
    {
      $set: {
        correctionPurgee: true,
        correctionPurgeeAt: new Date(),
        correctionPurgeeParNom: nomUtilisateur(req.user),
      },
    },
  );

  res.json({ purgees: resultat.modifiedCount || 0 });
});

/**
 * @desc    Ajoute une ligne de bipage À LA MAIN dans la zone actuellement
 *          filtrée. La zone et l'emplacement NE SONT PAS saisis : ils viennent
 *          du filtre de l'écran et sont vérifiés contre le snapshot de la
 *          session. Sans cette règle, une faute de frappe créerait une ligne
 *          rattachée à une zone inexistante, invisible dans tous les filtres et
 *          pourtant comptée dans les écarts.
 * @route   POST /api/bipages/:entrepriseId/ligne
 * @access  Private (module bipage, write)
 */
const ajouterLigneBipage = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  const nart = String(req.body.nart || "").trim();
  const observation = String(req.body.observation || "").trim();
  const qteScan = Number(req.body.qteScan);

  if (!zoneCode || !zoneType) {
    res.status(400);
    throw new Error(
      "Zone et emplacement obligatoires : filtrez d'abord l'écran sur une zone.",
    );
  }
  if (!nart) {
    res.status(400);
    throw new Error("NART obligatoire.");
  }
  if (!Number.isFinite(qteScan) || qteScan === 0) {
    // 0 est refusé (une ligne à zéro n'apporte rien) ; le négatif reste permis,
    // c'est la convention des lignes de déduction.
    res.status(400);
    throw new Error("Quantité obligatoire, et différente de 0.");
  }

  // La paire (code, emplacement) doit exister dans l'inventaire EN COURS.
  const zone = (session.zones || []).find(
    (z) => z.code === zoneCode && String(z.type || "").trim() === zoneType,
  );
  if (!zone) {
    res.status(400);
    throw new Error(
      `Zone ${zoneCode} (${zoneType}) absente de cet inventaire.`,
    );
  }

  // Résolution article : même règle que la correction d'un NART.
  let record = null;
  try {
    record = await articleCacheService.findByNart(entreprise, nart);
  } catch {
    record = null;
  }

  // La ligne se range à la suite de celles de sa zone.
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();

  const ligne = await LigneBipage.create({
    entreprise: entreprise._id,
    session: session._id,
    // Aucun fichier derrière cette ligne : `datFileName` reste vide, ce qui la
    // regroupe en tête de sa zone au tri (zoneType, zoneCode, datFileName…).
    datFileName: "",
    zoneCode,
    zoneType,
    ordre: (Number(derniere?.ordre) || 0) + 1,
    // Le code brut « scanné » n'existe pas : on inscrit le NART saisi, comme le
    // fait le collecteur pour un article sans code-barres.
    eanArticle: nart,
    // Rien n'a été bipé ici : la saisie EST le NART, et l'écran l'affiche tel
    // quel dans la colonne « Code bipé » — marqué « ajoutée à la main ».
    codeScanne: nart,
    qteScan,
    nart,
    observation,
    designation: record ? (record.DESIGN || "").trim() : "Article non trouvé",
    gencod: record ? (record.GENCOD || "").trim() : "",
    stock: record ? articleCacheService.calculateStockTotal(record) : null,
    found: !!record,
    source: "manuel",
    sourceRef: "",
    // L'« agent » d'une ligne ajoutée est celui qui l'a saisie.
    agentNom: nomUtilisateur(req.user),
  });

  res.status(201).json(ligne);
});

/**
 * @desc    Ajout de PLUSIEURS lignes à la main dans la zone filtrée
 *          (08/12/2026) : « NART1 / qté, NART2 / qté… » saisis d'un bloc —
 *          ajouter ligne à ligne prenait trop de temps. Mêmes règles que
 *          l'ajout unitaire (zone du filtre, résolution NART, source
 *          « manuel », NART inconnu accepté) ; les lignes invalides sont
 *          RENVOYÉES en erreurs, les valides sont créées quand même.
 * @route   POST /api/bipages/:entrepriseId/lignes
 * @body    { zoneCode, zoneType, observation?, lignes: [{ nart, qte }] }
 * @access  Private (module bipage, write)
 */
const LIGNES_MANUELLES_MAX = 200;
const ajouterLignesBipage = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  // Observation COMMUNE au lot (facultative) : la saisie par ligne n'aurait
  // pas de sens dans un collage en masse.
  const observation = String(req.body.observation || "").trim();
  if (!zoneCode || !zoneType) {
    res.status(400);
    throw new Error(
      "Zone et emplacement obligatoires : filtrez d'abord l'écran sur une zone.",
    );
  }
  const zone = (session.zones || []).find(
    (z) => z.code === zoneCode && String(z.type || "").trim() === zoneType,
  );
  if (!zone) {
    res.status(400);
    throw new Error(
      `Zone ${zoneCode} (${zoneType}) absente de cet inventaire.`,
    );
  }

  const brut = Array.isArray(req.body.lignes) ? req.body.lignes : [];
  if (!brut.length) {
    res.status(400);
    throw new Error("Aucune ligne à ajouter.");
  }
  if (brut.length > LIGNES_MANUELLES_MAX) {
    res.status(400);
    throw new Error(
      `${brut.length} lignes : maximum ${LIGNES_MANUELLES_MAX} par ajout — découpez en plusieurs lots.`,
    );
  }

  // Validation ligne à ligne : les invalides sortent en erreurs (numérotées
  // comme la saisie), les valides sont créées — on ne jette pas un lot entier
  // pour une faute de frappe.
  const valides = [];
  const erreurs = [];
  brut.forEach((l, i) => {
    const nart = String(l?.nart || "").trim();
    const qte = Number(l?.qte);
    if (!nart) {
      erreurs.push({ ligne: i + 1, nart: "", message: "NART manquant" });
    } else if (!Number.isFinite(qte) || qte === 0) {
      // 0 refusé ; le négatif reste permis (convention des déductions).
      erreurs.push({ ligne: i + 1, nart, message: "quantité invalide" });
    } else {
      valides.push({ nart, qte });
    }
  });
  if (!valides.length) {
    res.status(400);
    throw new Error(
      `Aucune ligne valide (${erreurs.length} en erreur : ${erreurs
        .slice(0, 5)
        .map((e) => `l.${e.ligne} ${e.message}`)
        .join(", ")}${erreurs.length > 5 ? "…" : ""}).`,
    );
  }

  // Les lignes se rangent à la suite de celles de la zone, dans l'ordre saisi.
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();
  let ordre = Number(derniere?.ordre) || 0;

  const agentNom = nomUtilisateur(req.user);
  const docs = [];
  let nonTrouves = 0;
  for (const l of valides) {
    // Même résolution que l'ajout unitaire et la correction de NART.
    let record = null;
    try {
      record = await articleCacheService.findByNart(entreprise, l.nart);
    } catch {
      record = null;
    }
    if (!record) nonTrouves += 1;
    ordre += 1;
    docs.push({
      entreprise: entreprise._id,
      session: session._id,
      datFileName: "",
      zoneCode,
      zoneType,
      ordre,
      eanArticle: l.nart,
      codeScanne: l.nart,
      qteScan: l.qte,
      nart: l.nart,
      observation,
      designation: record
        ? (record.DESIGN || "").trim()
        : "Article non trouvé",
      gencod: record ? (record.GENCOD || "").trim() : "",
      stock: record ? articleCacheService.calculateStockTotal(record) : null,
      found: !!record,
      source: "manuel",
      sourceRef: "",
      agentNom,
    });
  }
  await LigneBipage.insertMany(docs);

  emitInventaireMaj(entreprise._id, "scan");
  res.status(201).json({
    message:
      `${docs.length} ligne(s) ajoutée(s) dans ${zoneCode} (${zoneType})` +
      `${nonTrouves ? `, dont ${nonTrouves} article(s) non trouvé(s)` : ""}` +
      `${erreurs.length ? ` — ${erreurs.length} ligne(s) ignorée(s)` : ""}.`,
    creees: docs.length,
    nonTrouves,
    erreurs,
  });
});

// ─── Ajout contrôle inventaire ──────────────────────────────────────────────
// Écran dédié (18/11/2026) : au CONTRÔLE d'une zone, on découvre des bipages
// oubliés — on les saisit ici (NART ou GENCOD, quantité, emplacement, zone
// FACULTATIVE) et ils rejoignent le Détail des bipages et le calcul des écarts
// comme n'importe quelle ligne de la session.

// Zone de repli quand l'utilisateur ne précise pas où l'article a été trouvé :
// une pseudo-zone visible et filtrable partout, plutôt qu'une zone vide.
const ZONE_CONTROLE = "CONTROLE";

// `resoudreArticleActif` vit depuis le 15/12/2026 dans
// services/resolutionArticleService.js (module PUR DBF, sans Mongo —
// embarquable dans le poste Localisation hors ligne) ; importée ici et
// toujours RÉEXPORTÉE en bas de fichier pour les importeurs historiques
// (fiches de contrôle, localisation, vérification point rouge).
import { resoudreArticleActif } from "../services/resolutionArticleService.js";

/**
 * @desc    Contexte du formulaire « Ajout contrôle inventaire » : session
 *          active, zones de l'inventaire (code, libellé, emplacement) et
 *          liste des emplacements — les MÊMES types que le filtre du Détail
 *          des bipages (dictionnaire des rayons + types présents dans les
 *          lignes, jamais les dépôts S1..S5).
 * @route   GET /api/bipages/:entrepriseId/controle-contexte
 * @access  Private (module bipage, read)
 */
const getContexteControle = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    return res.json({ active: false, zones: [], types: [], zoneControle: ZONE_CONTROLE });
  }

  await backfillZoneType(session);
  const { types } = await buildZonesMeta(session, entreprise);

  // Zones proposées : celles de l'inventaire en cours, hors zones neutralisées
  // (elles sont sorties du périmètre, y rattacher un bipage n'a pas de sens).
  const zones = (session.zones || [])
    .filter((z) => !z.neutralisee)
    .map((z) => ({
      code: z.code,
      libelle: z.libelle || "",
      type: String(z.type || "").trim(),
    }))
    .sort(
      (a, b) =>
        a.type.localeCompare(b.type, "fr") ||
        a.code.localeCompare(b.code, "fr", { numeric: true }),
    );

  res.json({ active: true, zones, types, zoneControle: ZONE_CONTROLE });
});

/**
 * @desc    Résolution dynamique du code saisi dans le formulaire : désignation,
 *          NART, gencode et stock de la fiche ACTIVE (renvois GENDOUBL suivis).
 *          `found: false` = aucun article du catalogue ne porte ce code.
 * @route   GET /api/bipages/:entrepriseId/resoudre-article?code=
 * @access  Private (module bipage, read)
 */
const resoudreArticleControle = asyncHandler(async (req, res) => {
  const code = String(req.query.code || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Code (NART ou gencode) requis.");
  }
  const { record, renvoye } = await resoudreArticleActif(req.entreprise, code);
  if (!record) {
    return res.json({ found: false, code });
  }
  res.json({
    found: true,
    code,
    renvoye,
    nart: String(record.NART || "").trim(),
    gencod: String(record.GENCOD || "").trim(),
    designation: String(record.DESIGN || "").trim(),
    refer: String(record.REFER || "").trim(),
    stock: articleCacheService.calculateStockTotal(record),
  });
});

/**
 * @desc    Ajout d'une ligne de bipage depuis l'écran « Ajout contrôle
 *          inventaire ». Code = NART ou GENCOD (résolu vers la fiche active,
 *          renvois GENDOUBL suivis) ; zone FACULTATIVE — sans elle, la ligne
 *          porte la pseudo-zone CONTROLE à l'emplacement choisi. Un code
 *          inconnu du catalogue est ACCEPTÉ (comme un bipage terrain) : il
 *          sort en « Article non trouvé » dans le détail et les écarts.
 * @route   POST /api/bipages/:entrepriseId/ligne-controle
 * @access  Private (module bipage, write)
 */
const ajouterLigneControle = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const code = String(req.body.code || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  let zoneCode = String(req.body.zoneCode || "").trim();
  const observation = String(req.body.observation || "").trim();
  const qteScan = Number(req.body.qteScan);

  if (!code) {
    res.status(400);
    throw new Error("Code (NART ou gencode) obligatoire.");
  }
  if (!zoneType) {
    res.status(400);
    throw new Error("Emplacement obligatoire.");
  }
  if (!Number.isFinite(qteScan) || qteScan === 0) {
    // Même règle que l'ajout manuel : 0 n'apporte rien, le négatif reste
    // permis (convention des déductions).
    res.status(400);
    throw new Error("Quantité obligatoire, et différente de 0.");
  }

  if (!zoneCode) {
    zoneCode = ZONE_CONTROLE;
  } else if (zoneCode !== ZONE_CONTROLE) {
    // Une zone désignée doit exister dans l'inventaire EN COURS (même règle
    // que l'ajout manuel) ; seule la pseudo-zone CONTROLE y échappe.
    const zone = (session.zones || []).find(
      (z) => z.code === zoneCode && String(z.type || "").trim() === zoneType,
    );
    if (!zone) {
      res.status(400);
      throw new Error(`Zone ${zoneCode} (${zoneType}) absente de cet inventaire.`);
    }
  }

  const { record } = await resoudreArticleActif(entreprise, code);

  // La ligne se range à la suite de celles de sa zone (pseudo-zone comprise).
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();

  const ligne = await LigneBipage.create({
    entreprise: entreprise._id,
    session: session._id,
    // Aucun fichier derrière cette ligne : comme un ajout manuel, elle se
    // range en fin de zone au tri des fiches.
    datFileName: "",
    zoneCode,
    zoneType,
    ordre: (Number(derniere?.ordre) || 0) + 1,
    // La saisie brute tient lieu de « code bipé » — c'est la seule trace de ce
    // que le contrôleur a réellement lu sur l'étiquette.
    eanArticle: code,
    codeScanne: code,
    qteScan,
    nart: record ? String(record.NART || "").trim() : "",
    observation,
    designation: record ? (record.DESIGN || "").trim() : "Article non trouvé",
    gencod: record ? (record.GENCOD || "").trim() : "",
    stock: record ? articleCacheService.calculateStockTotal(record) : null,
    found: !!record,
    source: "controle",
    sourceRef: "",
    // L'« agent » d'un ajout de contrôle est celui qui l'a saisi.
    agentNom: nomUtilisateur(req.user),
  });

  res.status(201).json(ligne);
});

/**
 * @desc    Ajout de PLUSIEURS bipages de contrôle d'un coup (13/12/2026,
 *          demande client — « plus rapide pour les saisies ») : une ligne de
 *          texte par article « CODE / qté » côté écran, validées EN UN LOT.
 *          Mêmes règles que l'ajout unitaire : code NART OU gencode (résolu
 *          par resoudreArticleActif, renvois GENDOUBL suivis), emplacement
 *          obligatoire, zone FACULTATIVE (sans zone → pseudo-zone CONTROLE),
 *          quantité ≠ 0 (négatif permis), observation COMMUNE au lot. Les
 *          lignes invalides sortent en `erreurs` sans jeter le lot — même
 *          convention que l'ajout multi du Détail des bipages.
 * @route   POST /api/bipages/:entrepriseId/lignes-controle
 * @body    { zoneType, zoneCode?, observation?, lignes: [{code, qte}] }
 * @access  Private (module bipage, write)
 */
const ajouterLignesControle = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const zoneType = String(req.body.zoneType || "").trim();
  let zoneCode = String(req.body.zoneCode || "").trim();
  const observation = String(req.body.observation || "").trim();
  if (!zoneType) {
    res.status(400);
    throw new Error("Emplacement obligatoire.");
  }
  if (!zoneCode) {
    zoneCode = ZONE_CONTROLE;
  } else if (zoneCode !== ZONE_CONTROLE) {
    const zone = (session.zones || []).find(
      (z) => z.code === zoneCode && String(z.type || "").trim() === zoneType,
    );
    if (!zone) {
      res.status(400);
      throw new Error(
        `Zone ${zoneCode} (${zoneType}) absente de cet inventaire.`,
      );
    }
  }

  const brut = Array.isArray(req.body.lignes) ? req.body.lignes : [];
  if (!brut.length) {
    res.status(400);
    throw new Error("Aucune ligne à ajouter.");
  }
  if (brut.length > LIGNES_MANUELLES_MAX) {
    res.status(400);
    throw new Error(
      `${brut.length} lignes : maximum ${LIGNES_MANUELLES_MAX} par ajout — découpez en plusieurs lots.`,
    );
  }

  // Validation ligne à ligne : les invalides sortent en erreurs (numérotées
  // comme la saisie), les valides sont créées.
  const valides = [];
  const erreurs = [];
  brut.forEach((l, i) => {
    const code = String(l?.code || "").trim();
    const qte = Number(l?.qte);
    if (!code) {
      erreurs.push({ ligne: i + 1, code: "", message: "code manquant" });
    } else if (!Number.isFinite(qte) || qte === 0) {
      // 0 refusé ; le négatif reste permis (convention des déductions).
      erreurs.push({ ligne: i + 1, code, message: "quantité invalide" });
    } else {
      valides.push({ code, qte });
    }
  });
  if (!valides.length) {
    res.status(400);
    throw new Error(
      `Aucune ligne valide (${erreurs.length} en erreur : ${erreurs
        .slice(0, 5)
        .map((e) => `l.${e.ligne} ${e.message}`)
        .join(", ")}${erreurs.length > 5 ? "…" : ""}).`,
    );
  }

  // Les lignes se rangent à la suite de celles de la zone (pseudo-zone
  // comprise), dans l'ordre saisi.
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();
  let ordre = Number(derniere?.ordre) || 0;

  const agentNom = nomUtilisateur(req.user);
  const docs = [];
  let nonTrouves = 0;
  for (const l of valides) {
    // Même résolution que l'ajout unitaire : NART ou gencode, zéros de tête
    // tolérés, renvois GENDOUBL suivis vers la fiche active.
    // eslint-disable-next-line no-await-in-loop
    const { record } = await resoudreArticleActif(entreprise, l.code);
    if (!record) nonTrouves += 1;
    ordre += 1;
    docs.push({
      entreprise: entreprise._id,
      session: session._id,
      datFileName: "",
      zoneCode,
      zoneType,
      ordre,
      // La saisie brute tient lieu de « code bipé », comme l'ajout unitaire.
      eanArticle: l.code,
      codeScanne: l.code,
      qteScan: l.qte,
      nart: record ? String(record.NART || "").trim() : "",
      observation,
      designation: record
        ? (record.DESIGN || "").trim()
        : "Article non trouvé",
      gencod: record ? (record.GENCOD || "").trim() : "",
      stock: record ? articleCacheService.calculateStockTotal(record) : null,
      found: !!record,
      source: "controle",
      sourceRef: "",
      agentNom,
    });
  }
  await LigneBipage.insertMany(docs);

  emitInventaireMaj(entreprise._id, "scan");
  res.status(201).json({
    message:
      `${docs.length} bipage(s) de contrôle ajouté(s) dans ${zoneCode} (${zoneType})` +
      `${nonTrouves ? `, dont ${nonTrouves} article(s) non trouvé(s)` : ""}` +
      `${erreurs.length ? ` — ${erreurs.length} ligne(s) ignorée(s)` : ""}.`,
    creees: docs.length,
    nonTrouves,
    erreurs,
  });
});

/**
 * Charge une ligne d'AJOUT CONTRÔLE de la session active, ou lève l'erreur
 * adaptée. Les lignes des autres provenances (terrain, imports, ajout manuel
 * par zone) ne passent pas par ici : l'écran dédié ne corrige que les siennes.
 */
const chargerLigneControle = async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }
  const ligne = await LigneBipage.findOne({
    _id: req.params.id,
    entreprise: entreprise._id,
    session: session._id,
  });
  if (!ligne) {
    res.status(404);
    throw new Error("Ligne non trouvée sur l'inventaire actif.");
  }
  if (ligne.source !== "controle") {
    res.status(400);
    throw new Error(
      "Seuls les ajouts de l'écran « Ajout contrôle inventaire » se modifient ici — les autres lignes passent par le Détail des bipages.",
    );
  }
  return { session, ligne };
};

/**
 * @desc    Modification d'un ajout de contrôle (erreur de saisie) : code,
 *          quantité, emplacement, zone, observation — l'article est re-résolu
 *          depuis le code. ⚠️ PAS de marquage « corrigée » (`modifie`) : la
 *          ligne n'a jamais porté un comptage terrain, corriger sa propre
 *          saisie n'a pas à la faire ressortir sur la feuille d'écarts.
 * @route   PUT /api/bipages/:entrepriseId/ligne-controle/:id
 * @access  Private (module bipage, write)
 */
const modifierLigneControle = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const { session, ligne } = await chargerLigneControle(req, res);

  const code = String(req.body.code || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  let zoneCode = String(req.body.zoneCode || "").trim();
  const observation = String(req.body.observation || "").trim();
  const qteScan = Number(req.body.qteScan);

  // Mêmes règles qu'à la création.
  if (!code) {
    res.status(400);
    throw new Error("Code (NART ou gencode) obligatoire.");
  }
  if (!zoneType) {
    res.status(400);
    throw new Error("Emplacement obligatoire.");
  }
  if (!Number.isFinite(qteScan) || qteScan === 0) {
    res.status(400);
    throw new Error("Quantité obligatoire, et différente de 0.");
  }
  if (!zoneCode) {
    zoneCode = ZONE_CONTROLE;
  } else if (zoneCode !== ZONE_CONTROLE) {
    const zone = (session.zones || []).find(
      (z) => z.code === zoneCode && String(z.type || "").trim() === zoneType,
    );
    if (!zone) {
      res.status(400);
      throw new Error(`Zone ${zoneCode} (${zoneType}) absente de cet inventaire.`);
    }
  }

  // Changement de zone : la ligne se range en fin de SA NOUVELLE zone.
  if (zoneCode !== ligne.zoneCode || zoneType !== ligne.zoneType) {
    const derniere = await LigneBipage.findOne({
      session: session._id,
      zoneCode,
      zoneType,
    })
      .sort({ ordre: -1 })
      .select("ordre")
      .lean();
    ligne.ordre = (Number(derniere?.ordre) || 0) + 1;
    ligne.zoneCode = zoneCode;
    ligne.zoneType = zoneType;
  }

  // L'article est TOUJOURS re-résolu depuis le code saisi : c'est lui qui
  // fait foi, comme à la création.
  const { record } = await resoudreArticleActif(entreprise, code);
  ligne.eanArticle = code;
  ligne.codeScanne = code;
  ligne.nart = record ? String(record.NART || "").trim() : "";
  ligne.designation = record
    ? (record.DESIGN || "").trim()
    : "Article non trouvé";
  ligne.gencod = record ? (record.GENCOD || "").trim() : "";
  ligne.stock = record ? articleCacheService.calculateStockTotal(record) : null;
  ligne.found = !!record;
  ligne.qteScan = qteScan;
  ligne.observation = observation;
  // Trace : le dernier à avoir touché la ligne en devient l'« agent ».
  ligne.agentNom = nomUtilisateur(req.user);

  await ligne.save();
  res.json(ligne);
});

/**
 * @desc    Suppression d'un ajout de contrôle saisi par erreur. Réservée aux
 *          lignes « source: controle » de la session active.
 * @route   DELETE /api/bipages/:entrepriseId/ligne-controle/:id
 * @access  Private (module bipage, write)
 */
const supprimerLigneControle = asyncHandler(async (req, res) => {
  const { ligne } = await chargerLigneControle(req, res);
  await ligne.deleteOne();
  res.json({ message: "Ajout de contrôle supprimé." });
});

/**
 * @desc    Fiche de saisie VIERGE du module « Ajout contrôle inventaire » :
 *          A4 paysage téléchargé, lignes vides reprenant les champs du
 *          formulaire (code, désignation, qté, emplacement, zone, observation)
 *          — le contrôleur la remplit au stylo en rayon, la saisie se fait
 *          ensuite dans l'écran. `?pages=` feuilles identiques (1 à 10).
 * @route   GET /api/bipages/:entrepriseId/fiche-controle-vierge?pages=1
 * @access  Private (module bipage, read)
 */
const ficheViergeControle = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  })
    .select("nom")
    .lean();

  const tmp = path.join(
    os.tmpdir(),
    `fiche_controle_vierge_${Date.now()}_${Math.random().toString(36).slice(2)}.pdf`,
  );
  await ecrireFicheAjoutControleVierge({
    entreprise,
    sessionNom: session?.nom || "",
    pages: req.query.pages,
    outPath: tmp,
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="fiche_ajout_controle_inventaire.pdf"',
  );
  const stream = fs.createReadStream(tmp);
  const nettoyer = () => {
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* ignore */
    }
  };
  stream.on("close", nettoyer);
  stream.on("error", nettoyer);
  stream.pipe(res);
});

/**
 * @desc    Export CSV (séparateur ;) des lignes bipées (mêmes filtres que la liste)
 * @route   GET /api/bipages/:entrepriseId/export?zone=&type=&search=
 * @access  Private/Admin
 */
const exportCsv = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(404);
    throw new Error("Aucun inventaire actif");
  }

  await backfillZoneType(session);

  const filter = buildFilter(session, req.query);
  // Le CSV suit le même filtre « audit point rouge » que la liste.
  if (req.query.pointrouge === "1")
    await appliquerFiltrePointRouge(filter, session);
  let lignes = await LigneBipage.find(filter)
    .sort({ zoneType: 1, zoneCode: 1, datFileName: 1, ordre: 1 })
    .lean();

  // Même rattrapage que la liste : le CSV doit porter le code-barres, y
  // compris pour les bipages antérieurs au champ `gencod`.
  await completerGencod(entreprise, lignes);

  // Même ordre qu'à l'écran et que les fiches : zone par zone, ordre du bipage.
  lignes = ordonnerCommeLesFiches(lignes);

  // Colonnes VERIF_* : le geste complet de la vérification point rouge
  // (13/12/2026) — vides sur toutes les autres lignes.
  await joindreJournalVerification(lignes);

  const sep = ";";
  const esc = (v) => {
    const s = v === null || v === undefined ? "" : String(v);
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = [
    "ZONE",
    "EMPLACEMENT",
    "CODE_SCANNE",
    "GENCODE",
    "QTE_SCAN",
    "NART",
    "DESIGNATION",
    "OBSERVATION",
    "STOCK",
    "AGENT",
    "DATE",
    "SOURCE",
    "VERIF_VERDICT",
    "VERIF_QTE_SCOTCH",
    "VERIF_QTE_TROUVEE",
    "VERIF_ALLEE",
  ];
  const fmtDate = (d) =>
    d ? new Date(d).toLocaleString("fr-FR", { timeZone: "Pacific/Noumea" }) : "";
  const lines = lignes.map((l) =>
    [
      l.zoneCode,
      l.zoneType || "",
      // CODE_SCANNE = ce que l'agent a bipé. Les lignes antérieures au champ
      // n'ont que `eanArticle` (le code de la fiche) : repli, faute de mieux.
      l.codeScanne || l.eanArticle || "",
      l.gencod || "",
      l.qteScan,
      l.nart,
      l.designation,
      l.observation,
      l.stock === null || l.stock === undefined ? "" : l.stock,
      l.agentNom || l.agentCode || "",
      fmtDate(l.verif?.at || l.createdAt),
      l.source || "dat",
      l.verif?.verdict || "",
      l.verif?.qteScotch ?? "",
      l.verif?.qteTrouvee ?? "",
      l.verif?.allee || "",
    ]
      .map(esc)
      .join(sep),
  );

  // BOM UTF-8 pour Excel FR (accents)
  const csv = "\uFEFF" + [header.join(sep), ...lines].join("\r\n");
  const fname = `bipages_${(session.nom || "inventaire").replace(/[^\w-]+/g, "_")}.csv`;

  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${fname}"`);
  res.send(csv);
});

/**
 * @desc    « Recommencer » une zone : efface entièrement son bipage.
 *          - supprime les LigneBipage de la zone (session active)
 *          - supprime les FicheControle de la zone (lève le verrou printed)
 *          - supprime les fichiers .DAT/PDF déjà imprimés/archivés sur le partage
 *          - remet la phase "bipage" de la zone à zéro (re-bipage de nouveau autorisé)
 * @route   POST /api/bipages/:entrepriseId/recommencer
 * @access  Private/Admin
 * @body    { zoneCode }
 */
const recommencerZone = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const code = String(req.body.zoneCode || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Code zone requis");
  }

  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(404);
    throw new Error("Aucun inventaire actif");
  }

  // Correspondance TOLÉRANTE du code zone (casse et espaces ignorés) : les
  // lignes IMPORTÉES (proforma / Excel, ajout comme déduction) portent le code
  // de la FICHE DE ZONE, les lignes du collecteur celui du nom du .dat — une
  // différence d'écriture entre les deux laissait survivre les imports au
  // « Recommencer » (constaté client 01/12/2026 : l'historique d'import et le
  // calcul des écarts gardaient la zone). En rattrapage, le MOTIF DE RÉFÉRENCE
  // des imports est visé aussi (« [deduction ]proforma <n> <zone>[_EMPL] »,
  // « [deduction ]excel <fichier> <zone>[_EMPL] », « imports <zone>[_EMPL] ») :
  // la zone y est EN FIN de référence, suivie au plus de son emplacement —
  // borné pour ne jamais toucher A_10 en recommençant A_1, ni un fichier Excel
  // dont le NOM contiendrait le code d'une autre zone.
  const rxZone = new RegExp(`^\\s*${escapeRegex(code)}\\s*$`, "i");
  const rxRefImport = new RegExp(
    `^(?:deduction |excel |proforma |imports )(?:.* )?${escapeRegex(code)}(?:_[^ ]*)?$`,
    "i",
  );
  const filtreZone = {
    $or: [{ zoneCode: rxZone }, { datFileName: rxRefImport }],
  };

  // 1) Fiches de contrôle de la zone (fiches .DAT du collecteur ET fiche
  //    groupée des imports) → fichiers à supprimer sur le partage.
  const fiches = await FicheControle.find({
    session: session._id,
    ...filtreZone,
  });

  // Base recalculée pour l'environnement courant (slug unique), comme le watcher
  // — plus fiable que session.dossierDat (figé, potentiellement cross-OS).
  const slug = session.dossierSlug || session.nom;
  // Racine de la DESTINATION de la session (partage STOCK ou collect_xxx).
  const base = slug
    ? getInventaireDirs(slug, racineInventaire(session.destination, entreprise))
        .base
    : session.dossierDat || "";

  const fichiersSupprimes = [];
  const avertissements = [];
  const tryUnlink = (p) => {
    if (!p) return;
    try {
      if (fs.existsSync(p)) {
        fs.unlinkSync(p);
        fichiersSupprimes.push(p);
      }
    } catch (err) {
      avertissements.push(`${p} : ${err.message}`);
    }
  };

  for (const f of fiches) {
    // Le fichier vit dans le SOUS-DOSSIER de son emplacement (même source de
    // vérité que le dépôt/watcher : emplacementDir). On prend le basename car
    // datFileName/pdfFileName peuvent être préfixés par l'emplacement (clé BDD).
    const scanDir = base ? path.join(base, emplacementDir(f.zoneType)) : base;
    const pdfBase = f.pdfFileName ? path.basename(f.pdfFileName) : "";
    const datBase = f.datFileName ? path.basename(f.datFileName) : "";

    tryUnlink(f.pdfPath);
    if (pdfBase && scanDir) {
      tryUnlink(path.join(scanDir, config.archivePdfDirName, pdfBase));
      tryUnlink(path.join(scanDir, pdfBase));
    }
    if (datBase && scanDir) {
      tryUnlink(path.join(scanDir, config.archiveDatDirName, datBase));
      tryUnlink(path.join(scanDir, datBase));
    }
    // Repli LEGACY : anciens fichiers à plat, directement sous la base.
    if (base && base !== scanDir) {
      if (pdfBase) {
        tryUnlink(path.join(base, config.archivePdfDirName, pdfBase));
        tryUnlink(path.join(base, pdfBase));
      }
      if (datBase) {
        tryUnlink(path.join(base, config.archiveDatDirName, datBase));
        tryUnlink(path.join(base, datBase));
      }
    }
  }

  // 2) Purge BDD : fiches (lève le verrou printed) + lignes bipées — TOUTES
  //    les sources (collecteur, ajouts manuels, contrôle, ET les imports
  //    proforma / Excel, déductions comprises) : « Recommencer » remet la zone
  //    entière à zéro, le calcul des écarts et l'historique d'import suivent.
  const fichesSupprimees = await FicheControle.deleteMany({
    session: session._id,
    ...filtreZone,
  });
  const lignesSupprimees = await LigneBipage.deleteMany({
    session: session._id,
    ...filtreZone,
  });

  // La VÉRIFICATION CONTRÔLE de la zone tombe avec son comptage (tous
  // emplacements confondus, comme la purge des lignes) : une zone
  // recommencée est à re-relire. Atomique : ne touche pas au doc chargé.
  await InventaireZoneSession.updateOne(
    { _id: session._id },
    { $pull: { verificationsControle: { code: rxZone } } },
  );

  // 2 bis) Collectes du collecteur : marquées ANNULÉES, pas supprimées — le
  // suivi bipage et les statistiques gardent la trace du travail fait, mais ce
  // comptage ne doit plus rien alimenter. Indispensable depuis que le dépôt
  // CUMULE les collectes d'une zone (re-bipage, cf. inventaireCumulService) :
  // sans ce drapeau, le prochain bipage de la zone ferait ressusciter les
  // lignes que « Recommencer » vient de jeter.
  const collectesAnnulees = await InventaireCollecte.updateMany(
    {
      entreprise: entreprise._id,
      session: session._id,
      zoneCode: rxZone,
      annulee: { $ne: true },
    },
    {
      $set: { annulee: true, annuleeAt: new Date(), annuleePar: req.user._id },
    },
  );

  // 3) Réinitialiser la phase bipage de la zone (papillonnage/contrôle
  //    inchangés). TOUTES les zones du code (un même code peut exister en
  //    MAGASIN et au DOCK — la purge ci-dessus les vide toutes les deux, leur
  //    phase doit suivre).
  const zonesTouchees = session.zones.filter((z) => rxZone.test(z.code || ""));
  if (zonesTouchees.length) {
    for (const zone of zonesTouchees) {
      zone.bipage = { fait: false, at: null, by: null, agents: [] };
    }
    session.markModified("zones");
    await session.save();
  }

  // Temps réel : la zone recule dans la progression et ses collectes sortent
  // des compteurs — le mur se met à jour sans attendre son polling.
  emitInventaireMaj(entreprise._id, "phase");

  res.json({
    message: `Zone ${code} réinitialisée — elle peut être re-bipée.`,
    zoneCode: code,
    lignesSupprimees: lignesSupprimees.deletedCount || 0,
    fichesSupprimees: fichesSupprimees.deletedCount || 0,
    collectesAnnulees: collectesAnnulees.modifiedCount || 0,
    fichiersSupprimes,
    avertissements,
  });
});

/**
 * @desc    VÉRIFICATION CONTRÔLE (01/12/2026) : marquer / démarquer une zone
 *          « vérifiée » — l'étape qui suit le contrôle, SANS code-barres. La
 *          validation se fait ici, depuis le Détail des bipages (zone
 *          filtrée) ; le filtre ?verif= de la liste permet ensuite de purger
 *          le tableau des zones déjà relues. La paire (code, type) est la clé,
 *          comme partout sur cet écran. Ne touche NI aux phases, NI aux
 *          lignes, NI aux fiches : c'est un drapeau de relecture.
 * @route   POST /api/bipages/:entrepriseId/zone-verification
 * @access  Private (module inventaire OU bipage, write)
 */
const setVerificationZone = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const code = String(req.body.zoneCode || "").trim();
  const type = String(req.body.zoneType || "").trim();
  const verifie = !!req.body.verifie;
  if (!code) {
    res.status(400);
    throw new Error("Code zone requis");
  }

  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  }).select("_id");
  if (!session) {
    res.status(404);
    throw new Error("Aucun inventaire actif");
  }

  // Écritures ATOMIQUES ($pull puis $push) : le doc de session est aussi
  // écrit par les validations de phases — pas de save() plein doc ici.
  // Le $pull préalable rend le marquage idempotent (jamais de doublon).
  await InventaireZoneSession.updateOne(
    { _id: session._id },
    { $pull: { verificationsControle: { code, type } } },
  );
  if (verifie) {
    await InventaireZoneSession.updateOne(
      { _id: session._id },
      {
        $push: {
          verificationsControle: {
            code,
            type,
            at: new Date(),
            par: req.user._id,
            parNom: nomUtilisateur(req.user),
          },
        },
      },
    );
  }

  // Temps réel : la Progression affiche l'état de vérification.
  emitInventaireMaj(entreprise._id, "phase");

  res.json({
    message: verifie
      ? `Zone ${code} marquée vérifiée.`
      : `Vérification de la zone ${code} retirée.`,
    zoneCode: code,
    zoneType: type,
    verifie,
  });
});

// ===========================================
// IMPORTS DE BIPAGES (proforma ERP / fichier Excel)
// ===========================================

/** Session d'inventaire ACTIVE — cible obligatoire de tout import. */
const sessionActiveOuErreur = async (entreprise, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error(
      "Aucun inventaire actif : initialisez-en un avant d'importer des bipages.",
    );
  }
  return session;
};

/**
 * @desc    Proformas candidates à l'intégration (plage de dates + clients).
 * @route   GET /api/bipages/:entrepriseId/proformas?dateDebut=&dateFin=&clients=9900,9901
 * @access  Private (module bipage, read)
 */
const listProformasBipage = asyncHandler(async (req, res) => {
  const { dateDebut, dateFin, clients } = req.query;
  const listeClients = clients
    ? String(clients)
        .split(/[;,]/)
        .map((c) => c.trim())
        .filter(Boolean)
    : [];
  const data = await getProformasEligibles(req.entreprise, {
    dateDebut,
    dateFin,
    clients: listeClients,
  });

  // Marquage « déjà importée » (demande client du 30/10/2026) : dérivé des
  // lignes de bipage de l'inventaire ACTIF — sans rien stocker de plus.
  // « Recommencer » une zone ou réinitialiser l'inventaire les supprime, et la
  // proforma redevient naturellement importable. ⚠️ Tolérant aux lignes
  // HISTORIQUES sans champ source (imports d'avant le 09/09/2026) : voir
  // `importsProformaParSession`.
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("_id");
  const importees = new Map(); // numfact -> { zones: [...], at }
  if (session) {
    for (const imp of await importsProformaParSession(session._id)) {
      let m = importees.get(imp.numfact);
      if (!m) {
        m = { zones: [], at: null };
        importees.set(imp.numfact, m);
      }
      if (
        !m.zones.some(
          (z) =>
            z.code === imp.zoneCode &&
            z.type === imp.zoneType &&
            z.mode === imp.mode,
        )
      ) {
        m.zones.push({ code: imp.zoneCode, type: imp.zoneType, mode: imp.mode });
      }
      if (imp.at && (!m.at || imp.at > m.at)) m.at = imp.at;
    }
  }
  const proformas = data.proformas.map((p) => ({
    ...p,
    dejaImportee: importees.get(p.numfact) || null,
  }));

  // Onglet « Déjà importées » : TOUT ce qui a été intégré sur l'inventaire,
  // même hors du filtre dates/clients courant (filtre modifié après coup) —
  // sinon une proforma intégrée peut devenir invisible partout.
  const parNumfact = new Map(proformas.map((p) => [p.numfact, p]));
  const horsFiltre = [...importees.keys()].filter((n) => !parNumfact.has(n));
  const complements = await detailsProformas(req.entreprise, horsFiltre);
  const proformasImportees = [...importees.entries()]
    .map(([numfact, marque]) => ({
      ...(parNumfact.get(numfact) ||
        complements.get(numfact) || { numfact, eligible: false }),
      dejaImportee: marque,
    }))
    .sort((a, b) => new Date(b.dejaImportee.at || 0) - new Date(a.dejaImportee.at || 0));

  res.json({
    ...data,
    proformas,
    proformasImportees,
    nbImportees: proformasImportees.length,
  });
});

/**
 * @desc    APERÇU d'un import de proformas sur une zone : ce qui va changer,
 *          article par article, sans rien écrire. Sert d'écran de confirmation.
 *          Répond en particulier à deux questions qu'on ne pouvait pas se poser
 *          avant : la zone a-t-elle déjà été contrôlée, et que restera-t-il sur
 *          chaque article une fois la déduction appliquée.
 * @route   POST /api/bipages/:entrepriseId/proformas/apercu
 * @body    { zoneCode, emplacement, items|numfacts, mode? }
 * @access  Private (module inventaire ou bipage, read)
 */
const apercuImportProformas = asyncHandler(async (req, res) => {
  const { items, numfacts = [], zoneCode, emplacement } = req.body;
  const selection = Array.isArray(items) && items.length ? items : numfacts;
  if (!Array.isArray(selection) || selection.length === 0) {
    res.status(400);
    throw new Error("Aucune proforma sélectionnée.");
  }
  let mode = req.body.mode === "deduction" ? "deduction" : "inventaire";

  const session = await sessionActiveOuErreur(req.entreprise, res);

  let zone;
  try {
    zone = await resoudreZoneImport(req.entreprise._id, zoneCode, emplacement);
  } catch (e) {
    res.status(400);
    throw e;
  }
  // ZONE EN DÉDUCTION (13/12/2026) : le serveur FORCE le mode — l'aperçu
  // montre donc déjà les quantités en négatif, quel que soit le mode choisi.
  if (zone.deduction) mode = "deduction";

  const apercu = await previsualiserImportProformas(
    req.entreprise,
    session,
    zone,
    selection,
    mode,
  );
  res.json(apercu);
});

/**
 * @desc    Intègre les proformas choisies SUR UNE ZONE CHOISIE dans l'écran.
 * @route   POST /api/bipages/:entrepriseId/import-proformas
 * @body    { zoneCode, emplacement, items|numfacts, mode? }
 *          `zoneCode` (+ `emplacement` si la société en utilise plusieurs) dit
 *          où atterrit le comptage : il n'est plus lu dans l'observation.
 *          `mode` : "inventaire" (défaut) ou "deduction" (quantités négatives).
 * @access  Private (module inventaire ou bipage, write)
 */
const importProformasBipage = asyncHandler(async (req, res) => {
  // `items` = forme complète (agent surchargé) ; `numfacts` = forme simple.
  const { items, numfacts = [], zoneCode, emplacement } = req.body;
  const selection = Array.isArray(items) && items.length ? items : numfacts;
  if (!Array.isArray(selection) || selection.length === 0) {
    res.status(400);
    throw new Error("Aucune proforma sélectionnée.");
  }
  let mode = req.body.mode === "deduction" ? "deduction" : "inventaire";

  const session = await sessionActiveOuErreur(req.entreprise, res);

  let zone;
  try {
    zone = await resoudreZoneImport(req.entreprise._id, zoneCode, emplacement);
  } catch (e) {
    res.status(400);
    throw e;
  }
  // ZONE EN DÉDUCTION (13/12/2026) : le mode est FORCÉ côté serveur — rien
  // ne peut écrire du positif sur une zone marquée en déduction.
  if (zone.deduction) mode = "deduction";

  // `imprimer: false` (08/12/2026) : l'écran importe SANS impression
  // automatique puis demande à l'utilisateur — la fiche est archivée et les
  // lignes écrites exactement pareil dans les deux cas. Défaut true (compat
  // appelants historiques : impression auto à l'intégration).
  const result = await importerProformas(
    req.entreprise,
    session,
    zone,
    selection,
    mode,
    req.user._id,
    { imprimer: req.body.imprimer !== false },
  );
  const echecs = result.resultats.filter((r) => r.statut === "erreur").length;
  res.json({
    message:
      `${mode === "deduction" ? "DÉDUCTION" : "Comptage"} — zone ${result.zoneCode}` +
      `${result.emplacement ? ` (${result.emplacement})` : ""} : ` +
      `${result.importees} proforma(s) intégrée(s), ${result.lignes} ligne(s), ` +
      `${result.unites} unité(s)` +
      `${echecs ? `, ${echecs} en échec` : ""}` +
      `${
        result.phasesMarquees.length
          ? `. Phases ${result.phasesMarquees.join(" et ")} cochées automatiquement.`
          : "."
      }`,
    ...result,
  });
});

/**
 * @desc    ENVOYER À L'IMPRIMANTE la fiche de contrôle des IMPORTS d'une zone
 *          (08/12/2026) : le choix « Imprimer / Ne pas imprimer » de l'écran
 *          d'import appelle cette route quand l'utilisateur dit OUI — l'import
 *          lui-même n'imprime plus quand l'écran passe `imprimer: false`.
 *          Même mécanique que l'impression historique : `reprintRequested`
 *          posé, l'agent local régénère le PDF depuis les lignes et imprime au
 *          passage suivant.
 * @route   POST /api/bipages/:entrepriseId/fiche-zone-imports/imprimer
 * @body    { zoneCode, emplacement }
 * @access  Private (module inventaire ou bipage, write)
 */
const imprimerFicheImportsZone = asyncHandler(async (req, res) => {
  const zoneCode = String(req.body?.zoneCode || "").trim();
  const emplacement = String(req.body?.emplacement || "").trim();
  if (!zoneCode) {
    res.status(400);
    throw new Error("Code de zone requis.");
  }

  const session = await sessionActiveOuErreur(req.entreprise, res);
  const fiche = await FicheControle.findOneAndUpdate(
    {
      session: session._id,
      datFileName: referenceImportsZone(zoneCode, emplacement),
    },
    {
      $set: {
        printed: false,
        reprintRequested: true,
        reprintRequestedAt: new Date(),
        impressionAutoSautee: false,
      },
    },
    { new: true },
  );
  if (!fiche) {
    res.status(404);
    throw new Error(
      `Aucune fiche d'imports pour la zone ${zoneCode}${
        emplacement ? ` (${emplacement})` : ""
      } sur cet inventaire.`,
    );
  }

  res.json({
    message: `Fiche de contrôle de la zone ${zoneCode}${
      emplacement ? ` (${emplacement})` : ""
    } envoyée à l'imprimante (sortie au prochain passage de l'agent d'impression).`,
  });
});

/**
 * @desc    Modèle Excel d'import de bipages.
 * @route   GET /api/bipages/:entrepriseId/modele-excel
 * @access  Private (module bipage, read)
 */
const modeleExcelBipage = asyncHandler(async (req, res) => {
  const buffer = await genererModeleExcelBipage();
  res.setHeader(
    "Content-Type",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  // Le nom du fichier n'a plus aucun rôle : la zone est choisie dans l'écran.
  res.setHeader(
    "Content-Disposition",
    'attachment; filename="modele_comptage.xlsx"',
  );
  res.send(Buffer.from(buffer));
});

/**
 * @desc    APERÇU d'un import Excel sur une zone (13/12/2026) : ce qui va
 *          changer, article par article, SANS RIEN ÉCRIRE — même écran de
 *          confirmation que l'import de proformas. Le fichier est renvoyé une
 *          seconde fois à l'import réel après confirmation.
 * @route   POST /api/bipages/:entrepriseId/import-excel/apercu?mode=&zoneCode=&emplacement=
 * @access  Private (module inventaire ou bipage, read)
 */
const apercuImportExcel = asyncHandler(async (req, res) => {
  if (!req.file || !req.file.buffer) {
    res.status(400);
    throw new Error("Aucun fichier reçu.");
  }
  let mode = req.query.mode === "deduction" ? "deduction" : "inventaire";
  const { zoneCode, emplacement } = req.query;

  const session = await sessionActiveOuErreur(req.entreprise, res);

  let zone;
  try {
    zone = await resoudreZoneImport(req.entreprise._id, zoneCode, emplacement);
  } catch (e) {
    res.status(400);
    throw e;
  }
  // ZONE EN DÉDUCTION (13/12/2026) : mode forcé — l'aperçu montre le négatif.
  if (zone.deduction) mode = "deduction";

  const apercu = await previsualiserImportExcel(
    req.entreprise,
    session,
    zone,
    req.file.originalname,
    req.file.buffer,
    mode,
  );
  res.json(apercu);
});

/**
 * @desc    Import d'un comptage Excel (multipart, champ "file") SUR UNE ZONE
 *          CHOISIE dans l'écran. Le nom du fichier ne sert qu'à tracer la
 *          provenance et à ne pas réimporter deux fois le même.
 * @route   POST /api/bipages/:entrepriseId/import-excel?mode=&zoneCode=&emplacement=[&imprimer=0]
 * @access  Private (module inventaire ou bipage, write)
 */
const importExcelBipage = asyncHandler(async (req, res) => {
  if (!req.file || !req.file.buffer) {
    res.status(400);
    throw new Error("Aucun fichier reçu.");
  }
  // Paramètres passés en query (et non en champs de formulaire) : ils restent
  // lisibles quel que soit l'ordre des parties du multipart.
  let mode = req.query.mode === "deduction" ? "deduction" : "inventaire";
  const { zoneCode, emplacement } = req.query;

  const session = await sessionActiveOuErreur(req.entreprise, res);

  let zone;
  try {
    zone = await resoudreZoneImport(req.entreprise._id, zoneCode, emplacement);
  } catch (e) {
    res.status(400);
    throw e;
  }
  // ZONE EN DÉDUCTION (13/12/2026) : le mode est FORCÉ côté serveur — rien
  // ne peut écrire du positif sur une zone marquée en déduction.
  if (zone.deduction) mode = "deduction";

  const result = await importerExcelBipage(
    req.entreprise,
    session,
    zone,
    req.file.originalname,
    req.file.buffer,
    mode,
    // Le nom du fichier ne porte plus de code agent : on trace qui a importé.
    {
      userId: req.user._id,
      nom: `${req.user.prenom || ""} ${req.user.nom || ""}`.trim() || req.user.email,
    },
    // `imprimer=0` (13/12/2026) : l'écran demande APRÈS l'import si la fiche
    // part à l'imprimante — défaut true = impression auto historique.
    { imprimer: req.query.imprimer !== "0" },
  );
  res.json({
    message:
      `${mode === "deduction" ? "DÉDUCTION" : "Comptage"} — zone ${result.zoneCode}` +
      `${result.emplacement ? ` (${result.emplacement})` : ""} : ` +
      `${result.lignes} ligne(s), ${result.unites} unité(s)` +
      `${result.nonTrouves ? `, dont ${result.nonTrouves} article(s) non trouvé(s)` : ""}` +
      `${
        result.phasesMarquees.length
          ? `. Phases ${result.phasesMarquees.join(" et ")} cochées automatiquement.`
          : "."
      }`,
    ...result,
  });
});


/**
 * @desc    Classement des zones par nombre de lignes RETOUCHÉES À LA MAIN
 *          (ajoutées depuis l'écran ou dont le NART / la quantité a été
 *          corrigé), groupées par emplacement. Sert à repérer les zones et les
 *          emplacements qui posent problème : beaucoup de reprises manuelles
 *          sur une zone, c'est un comptage à refaire ou un rayon mal tenu.
 * @route   GET /api/bipages/:entrepriseId/stats-zones
 * @access  Private (module bipage, read)
 */
const getStatsZonesRetouchees = asyncHandler(async (req, res) => {
  const entreprise = req.entreprise;
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    return res.json({ active: false, emplacements: [], totaux: null });
  }

  // Les anciennes lignes n'ont pas de `zoneType` : sans ce rattrapage elles
  // tomberaient toutes dans un emplacement vide et fausseraient le classement.
  await backfillZoneType(session);

  const lignes = await LigneBipage.aggregate([
    { $match: { session: session._id } },
    {
      $group: {
        _id: { type: "$zoneType", code: "$zoneCode" },
        lignes: { $sum: 1 },
        ajoutees: {
          $sum: {
            $cond: [{ $in: ["$source", ["manuel", "controle"]] }, 1, 0],
          },
        },
        modifiees: {
          $sum: { $cond: [{ $eq: ["$modifie", true] }, 1, 0] },
        },
        // ⚠️ Compté à part, et NON comme ajoutees + modifiees : une ligne
        // ajoutée puis corrigée serait sinon comptée deux fois et la zone
        // remonterait artificiellement dans le classement.
        touchees: {
          $sum: {
            $cond: [
              {
                $or: [
                  { $in: ["$source", ["manuel", "controle"]] },
                  { $eq: ["$modifie", true] },
                ],
              },
              1,
              0,
            ],
          },
        },
      },
    },
  ]);

  // `tout=1` : le LISTING complet, toutes zones comprises, y compris celles
  // qui n'ont aucune reprise et celles qui n'ont même pas de ligne bipée.
  // Par défaut on ne renvoie que les zones à problème — c'est ce dont la carte
  // du tableau de bord a besoin, et lui envoyer les 622 zones à chaque
  // chargement serait du gâchis.
  const tout = req.query.tout === "1";

  // Ossature : TOUTES les zones du snapshot de session. On part de là plutôt
  // que du seul résultat d'agrégation, sinon une zone sans aucune ligne bipée
  // n'existerait pas dans le listing — or c'est justement une information.
  const parEmplacement = new Map();
  const zoneParCle = new Map();

  const bloc = (type) => {
    if (!parEmplacement.has(type)) {
      parEmplacement.set(type, {
        emplacement: type,
        zones: [],
        lignes: 0,
        ajoutees: 0,
        modifiees: 0,
        touchees: 0,
      });
    }
    return parEmplacement.get(type);
  };

  for (const z of session.zones || []) {
    const code = z.code || "";
    if (!code) continue;
    const brut = String(z.type || "").trim();
    const type = brut || "Sans emplacement";
    const entree = {
      code,
      libelle: z.libelle || "",
      emplacement: type,
      lignes: 0,
      ajoutees: 0,
      modifiees: 0,
      touchees: 0,
      pct: 0,
    };
    bloc(type).zones.push(entree);
    // Clé sur le couple code + emplacement : un même code existe en MAGASIN
    // ET en DOCK, les confondre mélangerait deux comptages.
    zoneParCle.set(`${code}|${brut}`, entree);
  }

  for (const l of lignes) {
    const code = l._id.code || "";
    if (!code) continue;
    const brut = String(l._id.type || "").trim();
    const type = brut || "Sans emplacement";
    // Une ligne peut porter une zone absente du snapshot (zone supprimée des
    // fiches après coup) : on la rattache quand même, elle compte.
    let entree = zoneParCle.get(`${code}|${brut}`);
    if (!entree) {
      entree = {
        code,
        libelle: "",
        emplacement: type,
        lignes: 0,
        ajoutees: 0,
        modifiees: 0,
        touchees: 0,
        pct: 0,
      };
      bloc(type).zones.push(entree);
      zoneParCle.set(`${code}|${brut}`, entree);
    }
    entree.lignes = l.lignes;
    entree.ajoutees = l.ajoutees;
    entree.modifiees = l.modifiees;
    entree.touchees = l.touchees;
    // La PART compte autant que le nombre : 3 reprises sur 5 lignes est plus
    // inquiétant que 3 sur 500.
    entree.pct = l.lignes ? Math.round((l.touchees / l.lignes) * 100) : 0;

    const b2 = bloc(type);
    b2.lignes += l.lignes;
    b2.ajoutees += l.ajoutees;
    b2.modifiees += l.modifiees;
    b2.touchees += l.touchees;
  }

  // Tri : la plus retouchée d'abord, puis la part, puis le code — sans ce
  // dernier critère l'ordre des zones à égalité (toutes celles à zéro) serait
  // arbitraire et changerait d'un appel à l'autre.
  const parRetouches = (a, c) =>
    c.touchees - a.touchees ||
    c.pct - a.pct ||
    c.lignes - a.lignes ||
    a.code.localeCompare(c.code, "fr", { numeric: true });

  const emplacements = [...parEmplacement.values()]
    .map((b) => ({
      ...b,
      nbZones: b.zones.length,
      nbZonesComptees: b.zones.filter((z) => z.lignes > 0).length,
      nbZonesTouchees: b.zones.filter((z) => z.touchees > 0).length,
      zones: (tout ? b.zones : b.zones.filter((z) => z.touchees > 0)).sort(
        parRetouches,
      ),
    }))
    .sort((a, b) => b.touchees - a.touchees);

  res.json({
    active: true,
    session: { _id: session._id, nom: session.nom },
    emplacements,
    totaux: {
      lignes: emplacements.reduce((t, e) => t + e.lignes, 0),
      ajoutees: emplacements.reduce((t, e) => t + e.ajoutees, 0),
      modifiees: emplacements.reduce((t, e) => t + e.modifiees, 0),
      touchees: emplacements.reduce((t, e) => t + e.touchees, 0),
    },
  });
});

/**
 * @desc    Proformas intégrées PAR ZONE sur l'inventaire actif : combien de
 *          documents, de lignes et d'unités chaque zone a reçus par import de
 *          proforma. Alimente la carte dédiée du tableau de bord inventaire.
 *          Dérivé des LigneBipage (source="proforma"), rien de stocké en plus —
 *          mêmes conséquences qu'ailleurs : « recommencer » une zone ou
 *          réinitialiser l'inventaire vide ce classement.
 * @route   GET /api/bipages/:entrepriseId/stats-proformas-zones
 * @access  Private (module inventaire ou bipage, read)
 */
// ─── Détection doublons : helpers d'analyse de séquences (08/12/2026) ───────

// LCS (plus longue sous-suite commune, ORDRE conservé) entre deux listes de
// jetons « NART|qté » — c'est la mesure du « ce bipage répète le précédent » :
// un re-bipage reproduit le même parcours physique, donc les mêmes lignes dans
// le même ordre, même si quelques articles diffèrent. Renvoie la longueur et
// les indices appariés CÔTÉ B (pour sommer les unités en double).
const lcsJetons = (A, B) => {
  const n = A.length;
  const m = B.length;
  const dp = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] =
        A[i] === B[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const idxB = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) {
      idxB.push(j);
      i += 1;
      j += 1;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) i += 1;
    else j += 1;
  }
  return { longueur: dp[0][0], idxB };
};

// Seuils de la détection : un verdict « bipage en double » exige au moins
// MIN_LIGNES_VERDICT lignes communes ET un taux de reprise ≥ SEUIL_SIMILARITE
// du plus petit des deux bipages ; une séquence répétée exige MIN_BLOC lignes
// consécutives identiques (article + quantité, même ordre).
const MIN_LIGNES_VERDICT = 5;
const SEUIL_SIMILARITE = 0.7;
const MIN_BLOC = 3;
// Garde-fou : au-delà, la comparaison LCS (O(n×m)) coûterait trop cher.
const MAX_LIGNES_COMPARAISON = 1500;

/**
 * @desc    DÉTECTION DOUBLONS (01/12/2026, refonte du 08/12/2026) — trois
 *          lectures complémentaires de l'inventaire actif :
 *          1. VERDICTS « bipage en double » : comparaison bipage contre bipage
 *             d'une même zone (LCS sur les lignes ordonnées NART+qté) — un
 *             bipage qui reprend ≥ 70 % d'un bipage antérieur dans le même
 *             ordre est très probablement une zone re-bipée par erreur. La
 *             mise à 0 (réversible) se déclenche depuis l'écran.
 *          2. SÉQUENCES RÉPÉTÉES : blocs d'au moins 3 lignes consécutives
 *             identiques (article + quantité, même ordre) répétés dans le
 *             comptage d'une zone — le re-scan partiel d'une étagère.
 *          3. DOUBLONS ISOLÉS (historique) : même article + même quantité au
 *             moins deux fois dans la zone.
 *          Chaque occurrence porte SES agents (l'agent est tracé par ligne).
 *          Les lignes à quantité nulle sont ignorées (bipages mis à 0 : toutes
 *          leurs lignes sortiraient en faux doublons de 0).
 * @route   GET /api/bipages/:entrepriseId/doublons
 * @access  Private (module inventaire ou bipage, read)
 */
/**
 * ANALYSE complète des doublons d'un inventaire (zones isolées + verdicts +
 * séquences) — partagée entre la route JSON de l'écran et l'export PDF.
 * `session` doit porter au moins nom + zones.code/type/libelle.
 */
const analyserDoublonsInventaire = async (entreprise, session) => {
  const lignes = await LigneBipage.find({ session: session._id })
    .select(
      "zoneCode zoneType nart codeScanne eanArticle gencod designation qteScan ordre agentNom source datFileName",
    )
    .lean();

  const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
  // Libellés des zones depuis le snapshot de session.
  const libelles = new Map(
    (session.zones || []).map((z) => [
      `${String(z.code || "").trim()}|${String(z.type || "").trim()}`,
      z.libelle || "",
    ]),
  );

  // ── SURSTOCK par article (08/12/2026, demande client) : le juge de paix
  //    d'un doublon. Total bipé TOUTES ZONES de la session > stock théorique
  //    → le comptage en trop est quasi certain ; total ≤ stock → le
  //    « doublon » peut être légitime (l'article existe réellement en
  //    plusieurs exemplaires). Même référence de stock que la feuille
  //    d'écarts et le filtre « Qté bipée > stock » du Détail des bipages :
  //    photo FIGÉE si active, sinon stock réel du cache ; article inconnu du
  //    catalogue → stock 0 (tout comptage est un sur-comptage). ─────────────
  const cleArticle = (l) =>
    String(l.nart || l.codeScanne || l.eanArticle || "")
      .trim()
      .toUpperCase();
  const totalParArticle = new Map();
  for (const l of lignes) {
    const art = cleArticle(l);
    if (!art) continue;
    totalParArticle.set(
      art,
      round3((totalParArticle.get(art) || 0) + (Number(l.qteScan) || 0)),
    );
  }
  const fige = await chargerStockFige(session);
  let acache = null;
  if (!fige) {
    await articleCacheService.preload(entreprise).catch(() => {});
    acache = await articleCacheService.getArticles(entreprise).catch(() => null);
  }
  const stockMemo = new Map();
  const stockDe = (art) => {
    if (stockMemo.has(art)) return stockMemo.get(art);
    let s = 0;
    if (fige) s = fige.get(art) ?? 0;
    else if (acache) {
      const idx = articleCacheService.lookupNart(acache, art);
      s =
        idx !== undefined
          ? articleCacheService.calculateStockTotal(acache.records[idx])
          : 0;
    }
    s = round3(s);
    stockMemo.set(art, s);
    return s;
  };
  const infoSurstock = (art) => {
    const stock = stockDe(art);
    const totalBipe = totalParArticle.get(art) || 0;
    return {
      stock,
      totalBipe,
      surstock: totalBipe > stock,
      excedent: round3(totalBipe - stock),
    };
  };

  // Nombre TOTAL de lignes par zone (toutes lignes confondues, comme le
  // Détail des bipages) : affiché « X lignes en doublon / Y lignes » sur le
  // bandeau de zone.
  const lignesParZone = new Map();
  for (const l of lignes) {
    const cleZone = `${String(l.zoneCode || "").trim()}|${String(l.zoneType || "").trim()}`;
    lignesParZone.set(cleZone, (lignesParZone.get(cleZone) || 0) + 1);
  }

  // Groupes (zone, article, quantité) : un doublon = le MÊME article avec la
  // MÊME quantité, au moins deux fois dans la même zone.
  const groupes = new Map();
  for (const l of lignes) {
    const qte = round3(l.qteScan);
    if (!qte) continue;
    const art = String(l.nart || l.codeScanne || l.eanArticle || "")
      .trim()
      .toUpperCase();
    if (!art) continue;
    const zoneCode = String(l.zoneCode || "").trim();
    const zoneType = String(l.zoneType || "").trim();
    const cle = `${zoneCode}|${zoneType}|${art}|${qte}`;
    let g = groupes.get(cle);
    if (!g) {
      g = {
        zoneCode,
        zoneType,
        art,
        nart: String(l.nart || "").trim(),
        code: String(l.nart || l.codeScanne || l.eanArticle || "").trim(),
        gencod: String(l.gencod || "").trim(),
        designation: l.designation || "",
        qte,
        occurrences: 0,
        ordres: [],
        agents: new Set(),
        sources: new Set(),
      };
      groupes.set(cle, g);
    }
    g.occurrences += 1;
    if (Number(l.ordre) > 0) g.ordres.push(Number(l.ordre));
    if (l.agentNom) g.agents.add(l.agentNom);
    g.sources.add(l.source || "dat");
    if (!g.designation && l.designation) g.designation = l.designation;
  }

  // Agrégation par zone : seules les zones portant au moins un doublon sortent.
  const parZone = new Map();
  for (const g of groupes.values()) {
    if (g.occurrences < 2) continue;
    const cleZone = `${g.zoneCode}|${g.zoneType}`;
    let z = parZone.get(cleZone);
    if (!z) {
      z = {
        zoneCode: g.zoneCode,
        zoneType: g.zoneType,
        zoneLibelle: libelles.get(cleZone) || "",
        nbDoublons: 0,
        lignesEnTrop: 0,
        unitesEnTrop: 0,
        // Ratio du bandeau : lignes CONCERNÉES par un doublon / total de la
        // zone (toutes lignes).
        lignesDoublon: 0,
        lignesZone: lignesParZone.get(cleZone) || 0,
        groupes: [],
      };
      parZone.set(cleZone, z);
    }
    z.nbDoublons += 1;
    z.lignesEnTrop += g.occurrences - 1;
    z.lignesDoublon += g.occurrences;
    z.unitesEnTrop = round3(z.unitesEnTrop + (g.occurrences - 1) * g.qte);
    z.groupes.push({
      nart: g.nart,
      code: g.code,
      gencod: g.gencod,
      designation: g.designation,
      qte: g.qte,
      occurrences: g.occurrences,
      ordres: g.ordres.sort((a, b) => a - b),
      agents: [...g.agents],
      sources: [...g.sources],
      // Bipé DANS CETTE ZONE par ce groupe (occurrences × quantité).
      bipeZone: round3(g.occurrences * g.qte),
      // Surstock : stock théorique, total bipé toutes zones, verdict.
      ...infoSurstock(g.art),
    });
  }

  const zones = [...parZone.values()]
    .map((z) => ({
      ...z,
      groupes: z.groupes.sort(
        (a, b) =>
          b.occurrences - a.occurrences ||
          b.qte * (b.occurrences - 1) - a.qte * (a.occurrences - 1),
      ),
    }))
    .sort(
      (a, b) =>
        b.nbDoublons - a.nbDoublons ||
        b.lignesEnTrop - a.lignesEnTrop ||
        a.zoneCode.localeCompare(b.zoneCode, "fr", { numeric: true }),
    );

  // ── 1) VERDICTS « bipage en double » : bipage contre bipage d'une même
  //       zone, dans l'ordre de dépôt. Les quantités comparées sont celles
  //       D'ORIGINE des collectes (une mise à 0 ne les touche pas) : un bipage
  //       déjà mis à 0 reste listé, marqué « traité ». ───────────────────────
  const collectes = await InventaireCollecte.find({
    session: session._id,
    status: "exporte",
    annulee: { $ne: true },
  })
    .select(
      "zoneCode zoneType user estComplement miseAZero exportedAt " +
        "totalArticles totalQuantite lignes.nart lignes.quantite",
    )
    .populate("user", "nom prenom email")
    .sort({ exportedAt: 1, createdAt: 1 })
    .lean();

  const collectesParZone = new Map();
  for (const c of collectes) {
    const cle = `${String(c.zoneCode || "").trim()}|${String(c.zoneType || "").trim()}`;
    if (!collectesParZone.has(cle)) collectesParZone.set(cle, []);
    collectesParZone.get(cle).push(c);
  }

  // Jetons ordonnés d'une collecte (+ quantités parallèles, lignes à 0 exclues).
  const jetonsDe = (c) => {
    const jetons = [];
    const qtes = [];
    for (const l of c.lignes || []) {
      const q = round3(l.quantite);
      if (!q) continue;
      const art = String(l.nart || "").trim().toUpperCase();
      if (!art) continue;
      jetons.push(`${art}|${q}`);
      qtes.push(q);
    }
    return { jetons, qtes };
  };
  const resumeCollecte = (c, nbLignes) => ({
    id: c._id,
    agent: nomUtilisateur(c.user),
    deposeAt: c.exportedAt || null,
    articles: nbLignes,
    quantite: round3(c.totalQuantite || 0),
    estComplement: !!c.estComplement,
    miseAZero: !!c.miseAZero,
  });

  const verdicts = [];
  for (const [cleZone, liste] of collectesParZone) {
    if (liste.length < 2) continue;
    const flux = liste.map(jetonsDe);
    for (let j = 1; j < liste.length; j++) {
      for (let i = 0; i < j; i++) {
        const A = flux[i].jetons;
        const B = flux[j].jetons;
        if (A.length < MIN_LIGNES_VERDICT || B.length < MIN_LIGNES_VERDICT)
          continue;
        if (A.length > MAX_LIGNES_COMPARAISON || B.length > MAX_LIGNES_COMPARAISON)
          continue;
        const { longueur, idxB } = lcsJetons(A, B);
        const ratio = longueur / Math.min(A.length, B.length);
        if (longueur < MIN_LIGNES_VERDICT || ratio < SEUIL_SIMILARITE) continue;
        const [zoneCode, zoneType] = cleZone.split("|");
        // Surstock parmi les articles DUPLIQUÉS : combien dépassent leur
        // stock théorique au total de la session — la confirmation chiffrée
        // que le double bipage a gonflé le stock.
        const artsDoubles = [
          ...new Set(idxB.map((k) => B[k].split("|")[0])),
        ];
        const artsSurstock = artsDoubles.filter(
          (a) => infoSurstock(a).surstock,
        ).length;
        verdicts.push({
          zoneCode,
          zoneType,
          zoneLibelle: libelles.get(cleZone) || "",
          similarite: Math.round(ratio * 100),
          lignesCommunes: longueur,
          // Unités en double = la somme des quantités des lignes du bipage le
          // plus RÉCENT qui répètent le précédent (c'est lui le suspect).
          unitesEnTrop: round3(
            idxB.reduce((s, k) => s + (flux[j].qtes[k] || 0), 0),
          ),
          articlesCompares: artsDoubles.length,
          articlesSurstock: artsSurstock,
          base: resumeCollecte(liste[i], A.length),
          doublon: resumeCollecte(liste[j], B.length),
        });
      }
    }
  }
  verdicts.sort((a, b) => b.unitesEnTrop - a.unitesEnTrop);

  // ── 2) SÉQUENCES RÉPÉTÉES à l'intérieur du comptage d'une zone : blocs de
  //       MIN_BLOC lignes consécutives identiques (article + quantité, même
  //       ordre) répétés — le re-scan partiel d'une étagère. Analysé par flux
  //       (zone × référence de fichier) : c'est l'ordre réel de la fiche. ────
  const parFlux = new Map();
  for (const l of lignes) {
    const q = round3(l.qteScan);
    if (!q) continue;
    const art = String(l.nart || l.codeScanne || l.eanArticle || "")
      .trim()
      .toUpperCase();
    if (!art) continue;
    const cle = `${String(l.zoneCode || "").trim()}|${String(l.zoneType || "").trim()}|${l.datFileName || ""}`;
    if (!parFlux.has(cle)) parFlux.set(cle, []);
    parFlux.get(cle).push({
      jeton: `${art}|${q}`,
      qte: q,
      ordre: Number(l.ordre) || 0,
      nart: String(l.nart || "").trim(),
      designation: l.designation || "",
      agent: l.agentNom || "",
    });
  }

  const sequences = [];
  for (const [cleFlux, brut] of parFlux) {
    const flux = brut.sort((a, b) => a.ordre - b.ordre);
    const n = flux.length;
    if (n < MIN_BLOC * 2 || n > MAX_LIGNES_COMPARAISON) continue;

    // Blocs répétés : chaque paire de départs (i, j) partageant le même jeton
    // est étendue au maximum ; `vus` consomme les diagonales déjà couvertes
    // pour ne pas re-sortir tous les sous-blocs d'un même bloc.
    const vus = new Set();
    const parSignature = new Map();
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (flux[i].jeton !== flux[j].jeton || vus.has(`${i}|${j}`)) continue;
        let l = 0;
        while (i + l < j && j + l < n && flux[i + l].jeton === flux[j + l].jeton) {
          vus.add(`${i + l}|${j + l}`);
          l += 1;
        }
        if (l < MIN_BLOC) continue;
        const signature = flux
          .slice(i, i + l)
          .map((t) => t.jeton)
          .join("→");
        let g = parSignature.get(signature);
        if (!g) {
          g = { depart: i, longueur: l, debuts: new Set() };
          parSignature.set(signature, g);
        }
        g.debuts.add(i);
        g.debuts.add(j);
        if (l > g.longueur) {
          g.longueur = l;
          g.depart = i;
        }
      }
    }

    if (!parSignature.size) continue;
    const [zoneCode, zoneType] = cleFlux.split("|");
    for (const g of parSignature.values()) {
      const bloc = flux.slice(g.depart, g.depart + g.longueur);
      const qteBloc = round3(bloc.reduce((s, t) => s + t.qte, 0));
      const debuts = [...g.debuts].sort((a, b) => a - b);
      const artsBloc = [...new Set(bloc.map((t) => t.jeton.split("|")[0]))];
      sequences.push({
        zoneCode,
        zoneType,
        zoneLibelle: libelles.get(`${zoneCode}|${zoneType}`) || "",
        longueur: g.longueur,
        repetitions: debuts.length,
        unitesEnTrop: round3(qteBloc * (debuts.length - 1)),
        articlesSurstock: artsBloc.filter((a) => infoSurstock(a).surstock)
          .length,
        articlesCompares: artsBloc.length,
        lignes: bloc.map((t) => ({
          nart: t.nart,
          designation: t.designation,
          qte: t.qte,
          ...infoSurstock(t.jeton.split("|")[0]),
        })),
        occurrences: debuts.map((d) => {
          const tranche = flux.slice(d, d + g.longueur);
          return {
            nlDebut: tranche[0]?.ordre || 0,
            nlFin: tranche[tranche.length - 1]?.ordre || 0,
            agents: [...new Set(tranche.map((t) => t.agent).filter(Boolean))],
          };
        }),
      });
    }
  }
  sequences.sort(
    (a, b) =>
      b.unitesEnTrop - a.unitesEnTrop ||
      b.longueur * b.repetitions - a.longueur * a.repetitions,
  );
  // Plafond de réponse : au-delà, la liste n'est plus lisible de toute façon.
  const sequencesLimitees = sequences.slice(0, 200);

  return {
    totaux: {
      nbZones: zones.length,
      nbDoublons: zones.reduce((s, z) => s + z.nbDoublons, 0),
      lignesEnTrop: zones.reduce((s, z) => s + z.lignesEnTrop, 0),
      unitesEnTrop: round3(zones.reduce((s, z) => s + z.unitesEnTrop, 0)),
      // Refonte 08/12/2026 : compteurs des deux nouvelles détections.
      nbVerdicts: verdicts.length,
      unitesEnTropVerdicts: round3(
        verdicts.reduce((s, v) => s + v.unitesEnTrop, 0),
      ),
      nbSequences: sequences.length,
      unitesEnTropSequences: round3(
        sequences.reduce((s, v) => s + v.unitesEnTrop, 0),
      ),
    },
    zones,
    verdicts,
    sequences: sequencesLimitees,
    sequencesTronquees: sequences.length > sequencesLimitees.length,
  };
};

const getDoublonsBipage = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("nom zones.code zones.type zones.libelle");
  if (!session) {
    return res.json({ active: false, session: null, zones: [], totaux: null });
  }
  const resultat = await analyserDoublonsInventaire(req.entreprise, session);
  res.json({
    active: true,
    session: { _id: session._id, nom: session.nom },
    ...resultat,
  });
});

/**
 * @desc    EXPORT PDF des doublons isolés (08/12/2026, demande client) : la
 *          liste de contrôle à emporter en rayon — par zone, chaque article en
 *          doublon avec ses quantités, ses NL, ses agents, son stock théorique
 *          et son total bipé toutes zones (surstock signalé). A4 paysage,
 *          même esprit que la feuille d'écarts. `?type=MAGASIN` restreint à un
 *          emplacement (le filtre de l'écran est repris).
 * @route   GET /api/bipages/:entrepriseId/doublons/pdf
 * @access  Private (module inventaire ou bipage, read)
 */
const getDoublonsPdf = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("nom zones.code zones.type zones.libelle");
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const { zones: toutesZones } = await analyserDoublonsInventaire(
    req.entreprise,
    session,
  );
  const typeFiltre = String(req.query.type || "").trim();
  const zones = typeFiltre
    ? toutesZones.filter((z) => z.zoneType === typeFiltre)
    : toutesZones;

  const fmtQteDoc = (n) =>
    Number(n || 0)
      .toFixed(3)
      .replace(/\.?0+$/, "") || "0";

  // ── Dessin A4 paysage — MÊME FACTURE que la feuille d'écarts
  // (dessinerDocInventaire) : curseur `y` explicite (jamais doc.y, qui dérive
  // après chaque text()), cellules bordées, bandeau d'en-tête sombre répété à
  // chaque page, bandeaux de zone gris, sous-totaux, ellipse propre. Réécrit
  // le 08/12/2026 : la première version (texte flottant sans grille) était
  // illisible en production.
  const margin = 24;
  const doc = new PDFDocument({
    size: "A4",
    layout: "landscape",
    margin,
    bufferPages: true,
  });
  const base = sanitizeName(
    `doublons_${req.entreprise.trigramme || ""}_${session.nom || "inventaire"}`,
  );
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${base}.pdf"`);
  doc.pipe(res);

  const left = margin;
  const pageBottom = doc.page.height - margin - 14; // réserve du pied de page

  // Colonnes : la dernière (« VU ») est une CASE VIDE à cocher en rayon —
  // c'est une liste de contrôle, pas un simple listing.
  const COLS = [
    { key: "nart", label: "NART", w: 48, align: "left" },
    { key: "design", label: "DÉSIGNATION", w: 196, align: "left" },
    { key: "qte", label: "QTÉ", w: 40, align: "right" },
    { key: "fois", label: "FOIS", w: 32, align: "center" },
    { key: "trop", label: "EN TROP", w: 48, align: "right" },
    { key: "bipeZone", label: "BIPÉ ZONE", w: 52, align: "right" },
    { key: "stock", label: "STOCK THÉO.", w: 56, align: "right" },
    { key: "totalBipe", label: "BIPÉ TOTAL", w: 52, align: "right" },
    { key: "surstock", label: "SURSTOCK", w: 54, align: "right" },
    { key: "nl", label: "NL (FICHE)", w: 92, align: "left" },
    { key: "agents", label: "AGENTS", w: 78, align: "left" },
    { key: "vu", label: "VU", w: 34, align: "center" },
  ];
  const tableW = COLS.reduce((a, c) => a + c.w, 0);

  const fit = (text, w) => {
    const s = text == null ? "" : String(text);
    if (doc.widthOfString(s) <= w - 4) return s;
    let t = s;
    while (t.length > 1 && doc.widthOfString(t + "…") > w - 4)
      t = t.slice(0, -1);
    return t + "…";
  };

  let y = margin;

  const drawHeaderRow = () => {
    const h = 16;
    let x = left;
    doc.rect(left, y, tableW, h).fillAndStroke("#333", "#333");
    doc.fillColor("#fff").font("Helvetica-Bold").fontSize(8);
    COLS.forEach((c) => {
      doc.text(c.label, x + 2, y + 4, { width: c.w - 4, align: c.align });
      x += c.w;
    });
    doc.fillColor("#000");
    y += h;
  };

  const ensureSpace = (need) => {
    if (y + need > pageBottom) {
      doc.addPage();
      y = margin;
      drawHeaderRow();
    }
  };

  // ── Titre + métadonnées + légende ─────────────────────────────────────────
  doc
    .font("Helvetica-Bold")
    .fontSize(13)
    .fillColor("#000")
    .text(
      `Doublons de bipage — ${req.entreprise.trigramme || req.entreprise.nom || ""} · ${session.nom || ""}`,
      left,
      y,
    );
  y += 18;
  doc
    .font("Helvetica")
    .fontSize(8)
    .fillColor("#444")
    .text(
      `Édité le ${new Date().toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}` +
        `${typeFiltre ? ` · emplacement ${typeFiltre}` : " · tous emplacements"}` +
        ` · ${zones.length} zone(s) · ${zones.reduce((s, z) => s + z.nbDoublons, 0)} doublon(s)` +
        ` · ${fmtQteDoc(zones.reduce((s, z) => s + z.unitesEnTrop, 0))} unité(s) en trop potentielles`,
      left,
      y,
    );
  y += 12;
  doc
    .font("Helvetica")
    .fontSize(7.5)
    .fillColor("#555")
    .text(
      "Doublon = même article + même quantité, plusieurs fois dans la zone (EN TROP = (fois − 1) × qté, si une seule occurrence est le vrai comptage). " +
        "SURSTOCK = le total bipé toutes zones dépasse le stock théorique : à contrôler en priorité. NL = numéros de ligne sur la fiche de contrôle de la zone. Cochez VU après vérification en rayon.",
      left,
      y,
      { width: tableW },
    );
  y = doc.y + 8;
  doc.fillColor("#000");

  if (!zones.length) {
    doc
      .font("Helvetica")
      .fontSize(10)
      .text("Aucun doublon détecté. 👍", left, y);
  } else {
    drawHeaderRow();
  }

  for (const z of zones) {
    // Bandeau de zone (comme l'en-tête de groupe de la feuille d'écarts) :
    // identité à gauche, ratio « lignes en doublon / total » à droite.
    ensureSpace(16 + 13);
    doc.rect(left, y, tableW, 16).fillAndStroke("#d9d9d9", "#999");
    doc.fillColor("#000").font("Helvetica-Bold").fontSize(9);
    doc.text(
      fit(
        `${z.zoneCode}${z.zoneType ? ` (${z.zoneType})` : ""}${z.zoneLibelle ? ` — ${z.zoneLibelle}` : ""}`,
        tableW * 0.55,
      ),
      left + 4,
      y + 4,
      { width: tableW * 0.55, align: "left" },
    );
    doc.font("Helvetica").fontSize(8).fillColor("#222");
    doc.text(
      `${z.nbDoublons} doublon(s) · ${z.lignesDoublon}/${z.lignesZone} lignes en doublon · +${fmtQteDoc(z.unitesEnTrop)} u en trop`,
      left + tableW * 0.55,
      y + 4.5,
      { width: tableW * 0.45 - 6, align: "right" },
    );
    doc.fillColor("#000");
    y += 16;

    for (const g of z.groupes) {
      const h = 13;
      ensureSpace(h);
      const vals = {
        nart: g.nart || g.code,
        design: g.designation || "",
        qte: fmtQteDoc(g.qte),
        fois: `× ${g.occurrences}`,
        trop: `+${fmtQteDoc((g.occurrences - 1) * g.qte)}`,
        bipeZone: fmtQteDoc(g.bipeZone ?? g.occurrences * g.qte),
        stock: fmtQteDoc(g.stock),
        totalBipe: fmtQteDoc(g.totalBipe),
        surstock: g.surstock ? `+${fmtQteDoc(g.excedent)}` : "—",
        nl: (g.ordres || []).map((o) => `${o}`).join(" · "),
        agents: (g.agents || []).join(", "),
        vu: "",
      };
      let x = left;
      doc.strokeColor("#ccc");
      COLS.forEach((c) => {
        doc.rect(x, y, c.w, h).stroke();
        if (c.key === "vu") {
          // Case à cocher au stylo, centrée dans la cellule.
          doc
            .rect(x + c.w / 2 - 4, y + 2.5, 8, 8)
            .strokeColor("#666")
            .stroke();
          doc.strokeColor("#ccc");
        } else {
          if (c.key === "surstock" && g.surstock) {
            doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#c00");
          } else if (c.key === "trop") {
            doc.font("Helvetica").fontSize(7.5).fillColor("#c00");
          } else if (c.key === "nart") {
            doc.font("Helvetica-Bold").fontSize(7.5).fillColor("#000");
          } else {
            doc.font("Helvetica").fontSize(7.5).fillColor("#000");
          }
          doc.text(fit(vals[c.key], c.w), x + 2, y + 3, {
            width: c.w - 4,
            align: c.align,
          });
        }
        x += c.w;
      });
      doc.fillColor("#000");
      y += h;
    }

    // Sous-total de zone (même bande grise claire que la feuille d'écarts).
    ensureSpace(14);
    doc.rect(left, y, tableW, 14).fillAndStroke("#eee", "#999");
    doc
      .font("Helvetica-Bold")
      .fontSize(8)
      .fillColor("#000")
      .text(`Sous-total zone ${z.zoneCode}`, left + 4, y + 4, {
        width: tableW - 140,
      });
    doc
      .fillColor("#c00")
      .text(`+${fmtQteDoc(z.unitesEnTrop)} u en trop`, left + tableW - 136, y + 4, {
        width: 130,
        align: "right",
      });
    doc.fillColor("#000");
    y += 14;
  }

  // Total général (bande sombre, comme la feuille d'écarts).
  if (zones.length) {
    ensureSpace(18);
    doc.rect(left, y, tableW, 18).fillAndStroke("#333", "#333");
    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor("#fff")
      .text(
        `TOTAL — ${zones.reduce((s, z) => s + z.nbDoublons, 0)} doublon(s) sur ${zones.length} zone(s)`,
        left + 4,
        y + 5,
        { width: tableW - 150 },
      );
    doc.text(
      `+${fmtQteDoc(zones.reduce((s, z) => s + z.unitesEnTrop, 0))} u en trop`,
      left + tableW - 146,
      y + 5,
      { width: 140, align: "right" },
    );
    y += 18;
  }

  // Pied de page « Page i / n » (⚠️ bufferPages + bufferedPageRange — pas
  // bufferedPages, piège déjà rencontré sur les fiches de contrôle).
  const plage = doc.bufferedPageRange();
  for (let i = plage.start; i < plage.start + plage.count; i++) {
    doc.switchToPage(i);
    doc.font("Helvetica").fontSize(7).fillColor("#888");
    doc.text(
      `Doublons de bipage · ${session.nom || ""} · Page ${i - plage.start + 1} / ${plage.count}`,
      left,
      doc.page.height - margin + 2,
      { width: tableW, align: "right", lineBreak: false },
    );
  }
  doc.end();
});

const getStatsProformasZones = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("_id");
  if (!session) {
    return res.json({ active: false, zones: [], totaux: null });
  }

  // ⚠️ Tolérant aux lignes HISTORIQUES sans champ source (imports d'avant le
  // 09/09/2026) : voir `importsProformaParSession`.
  const imports = await importsProformaParSession(session._id);

  const parZone = new Map();
  for (const imp of imports) {
    const cle = `${imp.zoneCode}|${imp.zoneType}`;
    let z = parZone.get(cle);
    if (!z) {
      z = {
        zoneCode: imp.zoneCode,
        zoneType: imp.zoneType,
        numfacts: new Set(),
        lignes: 0,
        unites: 0,
        dernierAt: null,
      };
      parZone.set(cle, z);
    }
    z.numfacts.add(imp.numfact);
    z.lignes += imp.lignes;
    z.unites += imp.unites;
    if (imp.at && (!z.dernierAt || imp.at > z.dernierAt)) z.dernierAt = imp.at;
  }

  const zones = [...parZone.values()]
    .map((z) => ({
      zoneCode: z.zoneCode,
      zoneType: z.zoneType,
      nbProformas: z.numfacts.size,
      numfacts: [...z.numfacts].sort(),
      lignes: z.lignes,
      // Les déductions sont en négatif : la somme est le NET intégré.
      unites: Math.round(z.unites * 1000) / 1000,
      dernierAt: z.dernierAt,
    }))
    .sort((x, y) => y.nbProformas - x.nbProformas || y.lignes - x.lignes);

  // Total de DOCUMENTS distincts : une proforma répartie sur deux zones ne
  // compte qu'une fois ici (elle compte dans chacune des deux zones).
  const documents = new Set(imports.map((i) => i.numfact));

  res.json({
    active: true,
    totaux: {
      nbProformas: documents.size,
      nbZones: zones.length,
      lignes: zones.reduce((s, z) => s + z.lignes, 0),
      unites: zones.reduce((s, z) => s + z.unites, 0),
    },
    zones,
  });
});

/**
 * @desc    TOUS les imports (proformas / Excel) de l'inventaire actif, une
 *          entrée par document × zone × mode, avec le client des proformas.
 *          Alimente la section « Imports » de l'écran Danger — et répond à
 *          « quelles proformas ont été intégrées dans cette zone ? ».
 * @route   GET /api/bipages/:entrepriseId/imports
 * @access  Private (module inventaire ou bipage, read)
 */
const listImportsBipage = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  }).select("_id nom");
  if (!session) {
    return res.json({ active: false, imports: [] });
  }

  const imports = await importsSession(session._id);

  // Client (n° + nom) des proformas : lisible dans la liste sans ouvrir l'ERP.
  const numfacts = [
    ...new Set(
      imports
        .filter((i) => i.source === "proforma" && i.sourceRef)
        .map((i) => i.sourceRef),
    ),
  ];
  const details = await detailsProformas(req.entreprise, numfacts);
  for (const imp of imports) {
    const d = imp.source === "proforma" ? details.get(imp.sourceRef) : null;
    imp.tiers = d?.tiers ?? null;
    imp.nomClient = d?.nomClient || "";
  }

  res.json({
    active: true,
    session: { _id: session._id, nom: session.nom },
    imports,
  });
});

/**
 * @desc    SUPPRESSION d'imports (proforma / Excel) — écran Danger.
 *          Body : { references: ["proforma 1234567 A_1_MAGASIN", …] } pour des
 *          imports précis, OU { zoneCode, zoneType } pour TOUS les imports de
 *          la zone. Les lignes sont retirées du Détail des bipages et du
 *          calcul des écarts ; la fiche groupée de chaque zone touchée est
 *          régénérée (supprimée s'il ne reste plus d'import) et repasse « À
 *          imprimer » sans impression automatique. Les bipages collecteur de
 *          la zone ne sont jamais touchés.
 * @route   DELETE /api/bipages/:entrepriseId/imports
 * @access  Private (SUPER-admin)
 */
const supprimerImportsBipage = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif : rien à supprimer.");
  }

  let references = Array.isArray(req.body?.references)
    ? req.body.references.map((r) => String(r || "").trim()).filter(Boolean)
    : [];

  // Mode « toute la zone » : les références sont retrouvées depuis la liste
  // des imports — jamais par regex sur un code saisi.
  const zoneCode = String(req.body?.zoneCode || "").trim();
  if (!references.length && zoneCode) {
    const zoneType = String(req.body?.zoneType || "").trim();
    const imports = await importsSession(session._id);
    references = imports
      .filter((i) => i.zoneCode === zoneCode && i.zoneType === zoneType)
      .map((i) => i.reference);
  }
  if (!references.length) {
    res.status(400);
    throw new Error(
      "Aucun import à supprimer : précisez des références ou une zone qui en porte.",
    );
  }

  const { supprimees, zones } = await supprimerImports({
    entreprise: req.entreprise,
    session,
    references,
  });

  const nomsZones = zones
    .map((z) => `${z.zoneCode}${z.zoneType ? ` (${z.zoneType})` : ""}`)
    .join(", ");
  res.json({
    message:
      `${references.length} import(s) supprimé(s) — ${supprimees} ligne(s) retirée(s) du comptage` +
      `${nomsZones ? ` sur ${nomsZones}` : ""}. ` +
      "Les fiches de contrôle des zones touchées ont été régénérées (à réimprimer depuis l'écran Fiches de contrôle).",
    supprimees,
    zones,
  });
});

/**
 * @desc    Fiche de contrôle PDF d'UNE proforma importée sur l'inventaire
 *          actif : mêmes colonnes et même rendu que les fiches de contrôle du
 *          watcher (construireLignes + ecrirePDF), mais les lignes viennent des
 *          LigneBipage de la proforma (déductions en négatif). Imprimable
 *          depuis l'onglet « Déjà importées » de la fenêtre d'import.
 * @route   GET /api/bipages/:entrepriseId/proformas/:numfact/fiche-pdf
 * @access  Private (module inventaire ou bipage, read)
 */
const ficheProformaImportee = asyncHandler(async (req, res) => {
  const numfact = String(req.params.numfact || "").trim();
  if (!numfact) {
    res.status(400);
    throw new Error("Numéro de proforma requis.");
  }

  const session = await sessionActiveOuErreur(req.entreprise, res);
  const lignes = await lignesImportProforma(session._id, numfact);
  if (!lignes.length) {
    res.status(404);
    throw new Error(
      `Aucune ligne importée pour la proforma ${numfact} sur cet inventaire.`,
    );
  }

  await articleCacheService.preload(req.entreprise).catch(() => {});

  // Même format d'entrée que les .DAT : code (gencod sinon NART) + quantité.
  const lignesDat = lignes.map((l) => ({
    code: (l.gencod || l.nart || l.eanArticle || "").trim(),
    quantite: parseFloat(l.qteScan) || 0,
  }));
  const { rows } = await construireLignes(req.entreprise, lignesDat);

  // En-tête : la ou les zones servies, puis l'OBSERVATION du document ; le
  // CLIENT après le libellé (demande client du 30/10/2026).
  const zones = [
    ...new Set(
      lignes.map(
        (l) => `${l.zoneCode || "?"}${l.zoneType ? ` (${l.zoneType})` : ""}`,
      ),
    ),
  ];
  const d = (await detailsProformas(req.entreprise, [numfact])).get(numfact);
  const observation = d?.observation || "";
  const client = `${d?.tiers ?? ""} ${d?.nomClient || ""}`.trim();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "fiche-proforma-"));
  const outPath = path.join(tmpDir, `fiche_proforma_${sanitizeName(numfact)}.pdf`);
  await ecrirePDF({
    header: {
      zoneCode: `${zones.join(", ")}${observation ? ` — ${observation}` : ""}`,
      zoneType: "",
      zoneLibelle: `Proforma ${numfact}${client ? ` — ${client}` : ""}`,
      date: new Date(),
      // « Bipé par » = le VENDEUR qui a créé la proforma (REPRES).
      bipePar: d?.agentNom || "",
    },
    rows,
    outPath,
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="fiche_proforma_${sanitizeName(numfact)}.pdf"`,
  );
  const stream = fs.createReadStream(outPath);
  stream.pipe(res);
  stream.on("close", () => {
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  });
});

export {
  getBipages,
  getStatsZonesRetouchees,
  getStatsProformasZones,
  getDoublonsPdf,
  listImportsBipage,
  supprimerImportsBipage,
  imprimerFicheImportsZone,
  ajouterLignesBipage,
  ficheProformaImportee,
  exportEcartsBipage,
  getContexteControle,
  resoudreArticleControle,
  ajouterLigneControle,
  ajouterLignesControle,
  getFiltresArticles,
  modifierLigneControle,
  supprimerLigneControle,
  ficheViergeControle,
  setEcartQteZone,
  purgerCorrectionsEcarts,
  getEcartsExclusions,
  setEcartsExclusions,
  getArtplusGroupes,
  updateBipage,
  ajouterLigneBipage,
  exportCsv,
  recommencerZone,
  getDoublonsBipage,
  setVerificationZone,
  setStockFige,
  genererDatIntegration,
  getGisementsEmplacement,
  listProformasBipage,
  apercuImportProformas,
  importProformasBipage,
  modeleExcelBipage,
  apercuImportExcel,
  importExcelBipage,
  // Réutilisée par la Vérification point rouge (verificationInventaire…) :
  // même résolution de code que partout (zéros de tête, renvois GENDOUBL).
  resoudreArticleActif,
};
