// backend/controllers/verificationInventaireController.js
//
// VÉRIFICATION POINT ROUGE (module `verification_inventaire`, 24/11/2026).
// L'agent balaye une allée ENTIÈREMENT CONTRÔLÉE à la recherche des scotchs
// sans point rouge, et le système croise avec les bipages :
//   - trouvé à la bonne quantité → point rouge oublié, on TRACE (conforme) ;
//   - absent → ligne ajoutée au bipage (quantité du scotch) ;
//   - quantité différente → ligne de DELTA (le scotch fait foi).
//
// ⚠️ PARCOURS « À LA VOLÉE » depuis le 09/12/2026 (demande client — remplace
// le bip OBLIGATOIRE du QR de rayon du 26/11, impraticable : une zone compte
// plusieurs rayons physiques) : l'agent choisit l'allée puis bipe les scotchs
// directement. `/verifier` SANS zone renvoie le détail PAR RAYON (`parZone`) —
// un seul rayon → verdict direct contre lui ; plusieurs → l'agent désigne à
// l'écran le rayon devant lequel il se trouve ; aucun (oubli pur) → il choisit
// la zone de rattachement parmi `zonesAllee`. Le verdict reste donc TOUJOURS
// tranché contre UN rayon précis (jamais le total de l'allée, qui refaisait
// les faux écarts d'avant le 26/11) et `/confirmer` comme `/ajouter` exigent
// toujours la zone. `/verifier` AVEC zone garde la réponse historique : les
// apps collecteur déjà déployées (parcours QR de rayon) continuent de marcher.
//
// ⚠️ Décision client : ces ajouts NE TOUCHENT NI les fiches de contrôle NI
// les .dat de zones (aucune régénération, aucune impression). Ils n'existent
// que dans LigneBipage (source "verification") — comptés dans la feuille
// d'écarts, le récap/bilan et l'intégration Stock XL, et filtrables dans le
// Détail des bipages pour être contrôlés.

import asyncHandler from "../middleware/asyncHandler.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import LigneBipage from "../models/LigneBipageModel.js";
import VerificationInventaire from "../models/VerificationInventaireModel.js";
import { resoudreArticleActif } from "./bipageController.js";
import articleCacheService from "../services/articleService.js";
import {
  construireAllees,
  resoudreZoneAllee,
  rechercherDansZone,
  rechercherDansAllee,
  cleAllee,
} from "../services/verificationInventaireService.js";

const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;

const nomUtilisateur = (u) =>
  u ? `${u.prenom || ""} ${u.nom || ""}`.trim() || u.email || "" : "";

const sessionActive = async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }
  return session;
};

// Garde d'allée — GRAIN RAYON depuis le 15/12/2026 (demande client, remplace
// l'exigence « TOUTE l'allée contrôlée » du 24/11) : l'allée s'ouvre dès
// qu'AU MOINS UNE de ses zones est contrôlée — c'est la ZONE visée qui doit
// être contrôlée (voir zoneDeLAllee), plus l'allée entière.
const alleeVerifiable = (session, allee, res) => {
  const a = construireAllees(session).find((x) => x.lettre === allee);
  if (!a) {
    res.status(404);
    throw new Error(`Aucune zone dans l'allée « ${allee} ».`);
  }
  if (!a.nbControlees) {
    res.status(409);
    throw new Error(
      `Allée ${allee} : aucune zone contrôlée — une zone se vérifie dès que ` +
        "SA phase contrôle est faite.",
    );
  }
  return a;
};

// Garde de rayon : la zone désignée (à l'écran depuis le 09/12/2026, ou par
// le QR de rayon) doit appartenir à l'ALLÉE vérifiée, être dans l'inventaire,
// non neutralisée ET CONTRÔLÉE (grain rayon du 15/12/2026 : c'est elle, pas
// l'allée, qui conditionne la vérification). C'est elle qui porte le verdict
// ET la ligne éventuelle.
const zoneDeLAllee = (session, allee, zoneCode, zoneType, res) => {
  if (!zoneCode || !zoneType) {
    res.status(400);
    throw new Error(
      "Désignez le rayon : le verdict et la ligne de delta se rattachent " +
        "toujours à un rayon précis de l'allée.",
    );
  }
  const zone = (session.zones || []).find(
    (z) =>
      !z.neutralisee &&
      z.code === zoneCode &&
      String(z.type || "").trim() === zoneType,
  );
  if (!zone || cleAllee(zone.code) !== allee) {
    res.status(400);
    throw new Error(
      `Zone ${zoneCode} (${zoneType}) absente de l'allée ${allee}.`,
    );
  }
  if (!zone.controle?.fait) {
    res.status(409);
    throw new Error(
      `Zone ${zoneCode} (${zoneType}) : phase contrôle non faite — une zone ` +
        "se vérifie dès que SON contrôle est terminé.",
    );
  }
  return zone;
};

// GET /api/verification-inventaire/:entrepriseId/contexte
// Allées de l'inventaire actif (état de contrôle) + compteurs du journal.
export const getContexte = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.entreprise._id,
    statut: "actif",
  });
  if (!session) {
    return res.json({ active: false, allees: [], stats: null });
  }
  const allees = construireAllees(session);
  const brut = await VerificationInventaire.aggregate([
    { $match: { session: session._id } },
    { $group: { _id: "$verdict", nb: { $sum: 1 } } },
  ]);
  const stats = { conforme: 0, ajout: 0, ecart: 0, total: 0 };
  for (const r of brut) {
    stats[r._id] = r.nb;
    stats.total += r.nb;
  }
  res.json({
    active: true,
    session: { _id: session._id, nom: session.nom },
    allees,
    stats,
  });
});

// GET /api/verification-inventaire/:entrepriseId/rayon?code=[&allee=]
// Résolution du QR de rayon bipé vers une zone. AVEC allée : parcours
// « Modif bipage » historique, borné à l'allée. SANS allée (15/12/2026,
// nouveau « Point rouge ») : résolution sur TOUTE la session — l'agent bipe
// le QR du rayon directement, sans choisir d'allée. Plusieurs
// correspondances possibles sur un code brut (MAGASIN/DOCK) : le client fait
// alors choisir l'emplacement. Chaque zone renvoyée porte `controleFait` —
// seule une zone contrôlée est vérifiable (grain rayon).
export const resoudreRayon = asyncHandler(async (req, res) => {
  const allee = String(req.query.allee || "").trim().toUpperCase();
  const code = String(req.query.code || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Code de rayon requis.");
  }
  const session = await sessionActive(req, res);
  if (allee) alleeVerifiable(session, allee, res);

  const zones = resoudreZoneAllee({ session, allee: allee || null, code });
  if (!zones.length) {
    return res.json({
      found: false,
      zones: [],
      message: allee
        ? `Aucun rayon de l'allée ${allee} ne correspond à ce code.`
        : "Aucun rayon de l'inventaire ne correspond à ce code.",
    });
  }
  // État de contrôle de chaque zone résolue : le client bloque (ou avertit)
  // sur une zone pas encore contrôlée.
  const controleDe = new Map(
    (session.zones || []).map((z) => [
      `${z.code}||${String(z.type || "").trim()}`,
      !!z.controle?.fait,
    ]),
  );
  res.json({
    found: true,
    zones: zones.map((z) => ({
      ...z,
      controleFait:
        controleDe.get(`${z.code}||${String(z.type || "").trim()}`) || false,
    })),
  });
});

// GET /api/verification-inventaire/:entrepriseId/verifier?allee=&code=[&zoneCode=&zoneType=]
// Le croisement. DEUX MODES depuis le 09/12/2026 (évolution client — plus de
// bip du QR de rayon à l'écran, l'agent vérifie « à la volée ») :
//   - SANS zone : le serveur renvoie le détail PAR RAYON de l'allée
//     (`parZone`) — un seul rayon, le client tranche directement ; plusieurs,
//     l'agent désigne le rayon devant lequel il se trouve. `zonesAllee` sert
//     au choix de zone d'un oubli (article bipé nulle part).
//   - AVEC zone (apps collecteur déjà déployées, parcours QR de rayon) :
//     croisement strict sur CE rayon, réponse historique inchangée.
export const verifierCode = asyncHandler(async (req, res) => {
  const allee = String(req.query.allee || "").trim().toUpperCase();
  const zoneCode = String(req.query.zoneCode || "").trim();
  const zoneType = String(req.query.zoneType || "").trim();
  const code = String(req.query.code || "").trim();
  if (!allee || !code) {
    res.status(400);
    throw new Error("Allée et code article requis.");
  }
  const session = await sessionActive(req, res);
  alleeVerifiable(session, allee, res);

  const { record, renvoye } = await resoudreArticleActif(req.entreprise, code);
  const nartResolu = record ? String(record.NART || "").trim() : "";
  const article = (premiereDesignation) =>
    record
      ? {
          found: true,
          renvoye,
          nart: nartResolu,
          gencod: String(record.GENCOD || "").trim(),
          designation: String(record.DESIGN || "").trim(),
        }
      : {
          found: false,
          nart: "",
          gencod: "",
          // Une ligne bipée peut porter la désignation d'un code que le
          // catalogue ne connaît plus — mieux que rien à l'écran.
          designation: premiereDesignation || "",
        };

  // ── Mode « à la volée » : pas de zone — détail par rayon de l'allée. ──
  if (!zoneCode && !zoneType) {
    const { parZone, totalQte, zonesAllee } = await rechercherDansAllee({
      session,
      allee,
      code,
      nartResolu,
    });
    return res.json({
      allee,
      code,
      article: article(parZone[0]?.lignes?.[0]?.designation),
      parZone,
      totalQte,
      zonesAllee,
    });
  }

  // ── Mode historique (zone fournie) : croisement strict sur le rayon. ──
  const zone = zoneDeLAllee(session, allee, zoneCode, zoneType, res);
  const { lignes, totalQte } = await rechercherDansZone({
    session,
    zoneCode,
    zoneType,
    code,
    nartResolu,
  });

  res.json({
    allee,
    zone: { code: zone.code, libelle: zone.libelle || "", type: zoneType },
    code,
    article: article(lignes[0]?.designation),
    lignes: lignes.map((l) => ({
      zoneCode: l.zoneCode,
      zoneType: String(l.zoneType || "").trim(),
      qteScan: l.qteScan,
      source: l.source,
      agentNom: l.agentNom || "",
    })),
    totalQte,
  });
});

// POST /api/verification-inventaire/:entrepriseId/confirmer
// { allee, zoneCode, zoneType, code } — le scotch correspond au total bipé du
// rayon : point rouge oublié, on trace le « conforme » (décision client) et
// rien d'autre ne bouge.
export const confirmerCode = asyncHandler(async (req, res) => {
  const allee = String(req.body.allee || "").trim().toUpperCase();
  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  const code = String(req.body.code || "").trim();
  if (!allee || !code) {
    res.status(400);
    throw new Error("Allée et code article requis.");
  }
  const session = await sessionActive(req, res);
  alleeVerifiable(session, allee, res);
  zoneDeLAllee(session, allee, zoneCode, zoneType, res);

  const { record } = await resoudreArticleActif(req.entreprise, code);
  const nartResolu = record ? String(record.NART || "").trim() : "";
  const { totalQte } = await rechercherDansZone({
    session,
    zoneCode,
    zoneType,
    code,
    nartResolu,
  });

  await VerificationInventaire.create({
    entreprise: req.entreprise._id,
    session: session._id,
    allee,
    codeScanne: code,
    nart: nartResolu,
    designation: record ? String(record.DESIGN || "").trim() : "",
    verdict: "conforme",
    qteScotch: null,
    qteTrouvee: totalQte,
    delta: 0,
    zoneCode,
    zoneType,
    user: req.user._id,
    agentNom: nomUtilisateur(req.user),
  });

  res.status(201).json({ verdict: "conforme", qteTrouvee: totalQte });
});

// POST /api/verification-inventaire/:entrepriseId/ajouter
// { allee, zoneCode, zoneType, code, qteScotch, observation? }
// Le scotch ne correspond pas (absent, ou quantité différente) : LE SCOTCH
// FAIT FOI — on écrit dans LigneBipage la quantité manquante (delta, négatif
// accepté), rattachée au RAYON BIPÉ, source "verification".
export const ajouterAuBipage = asyncHandler(async (req, res) => {
  const allee = String(req.body.allee || "").trim().toUpperCase();
  const code = String(req.body.code || "").trim();
  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  const observation = String(req.body.observation || "").trim();
  const qteScotch = Number(req.body.qteScotch);

  if (!allee || !code) {
    res.status(400);
    throw new Error("Allée et code article requis.");
  }
  if (!Number.isFinite(qteScotch)) {
    res.status(400);
    throw new Error("Quantité du scotch obligatoire.");
  }

  const session = await sessionActive(req, res);
  alleeVerifiable(session, allee, res);
  zoneDeLAllee(session, allee, zoneCode, zoneType, res);

  const { record } = await resoudreArticleActif(req.entreprise, code);
  const nartResolu = record ? String(record.NART || "").trim() : "";

  // Total recalculé CÔTÉ SERVEUR au moment de la validation : le delta ne
  // doit jamais reposer sur un affichage périmé du client.
  const { totalQte } = await rechercherDansZone({
    session,
    zoneCode,
    zoneType,
    code,
    nartResolu,
  });
  const delta = round3(qteScotch - totalQte);

  if (delta === 0) {
    // Le total colle finalement au scotch (double bip, autre vérificateur
    // passé avant…) : c'est un conforme, rien à écrire au bipage.
    await VerificationInventaire.create({
      entreprise: req.entreprise._id,
      session: session._id,
      allee,
      codeScanne: code,
      nart: nartResolu,
      designation: record ? String(record.DESIGN || "").trim() : "",
      verdict: "conforme",
      qteScotch,
      qteTrouvee: totalQte,
      delta: 0,
      zoneCode,
      zoneType,
      user: req.user._id,
      agentNom: nomUtilisateur(req.user),
    });
    return res.status(201).json({ verdict: "conforme", qteTrouvee: totalQte });
  }

  // Même motif que l'Ajout contrôle : la ligne se range EN FIN de sa zone,
  // sans fichier derrière elle — ni fiche de contrôle ni .dat de zone ne
  // seront régénérés (décision client), seul le comptage de l'inventaire
  // (écarts, intégration Stock XL) la voit.
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();

  const ligne = await LigneBipage.create({
    entreprise: req.entreprise._id,
    session: session._id,
    datFileName: "",
    zoneCode,
    zoneType,
    ordre: (Number(derniere?.ordre) || 0) + 1,
    eanArticle: code,
    codeScanne: code,
    qteScan: delta,
    nart: nartResolu,
    observation,
    designation: record ? (record.DESIGN || "").trim() : "Article non trouvé",
    gencod: record ? (record.GENCOD || "").trim() : "",
    stock: record ? articleCacheService.calculateStockTotal(record) : null,
    found: !!record,
    source: "verification",
    sourceRef: `allee ${allee}`,
    agentNom: nomUtilisateur(req.user),
  });

  const verdict = totalQte === 0 ? "ajout" : "ecart";
  await VerificationInventaire.create({
    entreprise: req.entreprise._id,
    session: session._id,
    allee,
    codeScanne: code,
    nart: nartResolu,
    designation: ligne.designation,
    verdict,
    qteScotch,
    qteTrouvee: totalQte,
    delta,
    zoneCode,
    zoneType,
    ligneBipage: ligne._id,
    user: req.user._id,
    agentNom: nomUtilisateur(req.user),
  });

  res.status(201).json({ verdict, qteTrouvee: totalQte, delta, ligne });
});

// POST /api/verification-inventaire/:entrepriseId/point-rouge
// { zoneCode, zoneType, code, qteScotch, observation? }
// NOUVEAU « POINT ROUGE » (15/12/2026, demande client — l'historique devient
// « Modif bipage ») : l'agent bipe le QR du RAYON, puis l'article SANS point
// rouge et la quantité écrite sur le scotch. Règle voulue par le client :
//   - l'article a DÉJÀ été bipé dans ce rayon (quelle que soit la quantité,
//     même différente du scotch — possible doublon) → ON NE FAIT RIEN
//     (verdict « conforme », simplement tracé) ;
//   - l'article n'a JAMAIS été bipé dans ce rayon → nouvelle ligne de bipage
//     avec LA quantité du scotch (jamais un delta), source "pointrouge",
//     rangée en fin de rayon — ni fiche de contrôle ni .dat régénérés
//     (décision client), la ligne compte dans les écarts et Stock XL.
// La zone doit être CONTRÔLÉE (grain rayon) et non neutralisée.
export const pointRouge = asyncHandler(async (req, res) => {
  const zoneCode = String(req.body.zoneCode || "").trim();
  const zoneType = String(req.body.zoneType || "").trim();
  const code = String(req.body.code || "").trim();
  const observation = String(req.body.observation || "").trim();
  const qteScotch = Number(req.body.qteScotch);

  if (!zoneCode || !code) {
    res.status(400);
    throw new Error("Rayon et code article requis.");
  }
  if (!Number.isFinite(qteScotch) || qteScotch <= 0) {
    res.status(400);
    throw new Error("Quantité du scotch obligatoire (positive).");
  }

  const session = await sessionActive(req, res);
  const allee = cleAllee(zoneCode);
  const zone = zoneDeLAllee(session, allee, zoneCode, zoneType, res);

  const { record } = await resoudreArticleActif(req.entreprise, code);
  const nartResolu = record ? String(record.NART || "").trim() : "";

  // L'article a-t-il été bipé dans CE rayon ? (variantes de codes et renvois
  // gérés par rechercherDansZone — mêmes règles que Modif bipage.)
  const { lignes, totalQte } = await rechercherDansZone({
    session,
    zoneCode,
    zoneType,
    code,
    nartResolu,
  });

  if (lignes.length) {
    // Déjà bipé — quantité égale OU différente : on ne touche à rien (une
    // quantité différente peut être le doublon d'une autre ligne du rayon).
    await VerificationInventaire.create({
      entreprise: req.entreprise._id,
      session: session._id,
      allee,
      codeScanne: code,
      nart: nartResolu,
      designation: record
        ? String(record.DESIGN || "").trim()
        : lignes[0]?.designation || "",
      verdict: "conforme",
      mode: "pointrouge",
      qteScotch,
      qteTrouvee: totalQte,
      delta: 0,
      zoneCode,
      zoneType,
      user: req.user._id,
      agentNom: nomUtilisateur(req.user),
    });
    return res.status(201).json({
      verdict: "conforme",
      dejaBipe: true,
      qteTrouvee: totalQte,
      nbLignes: lignes.length,
    });
  }

  // Jamais bipé dans ce rayon → ligne avec LA quantité du scotch, en fin de
  // rayon (même motif que l'Ajout contrôle : pas de fichier derrière elle).
  const derniere = await LigneBipage.findOne({
    session: session._id,
    zoneCode,
    zoneType,
  })
    .sort({ ordre: -1 })
    .select("ordre")
    .lean();

  const ligne = await LigneBipage.create({
    entreprise: req.entreprise._id,
    session: session._id,
    datFileName: "",
    zoneCode,
    zoneType,
    ordre: (Number(derniere?.ordre) || 0) + 1,
    eanArticle: code,
    codeScanne: code,
    qteScan: round3(qteScotch),
    nart: nartResolu,
    observation,
    designation: record ? (record.DESIGN || "").trim() : "Article non trouvé",
    gencod: record ? (record.GENCOD || "").trim() : "",
    stock: record ? articleCacheService.calculateStockTotal(record) : null,
    found: !!record,
    source: "pointrouge",
    sourceRef: `point rouge ${zone.code}`,
    agentNom: nomUtilisateur(req.user),
  });

  await VerificationInventaire.create({
    entreprise: req.entreprise._id,
    session: session._id,
    allee,
    codeScanne: code,
    nart: nartResolu,
    designation: ligne.designation,
    verdict: "ajout",
    mode: "pointrouge",
    qteScotch,
    qteTrouvee: 0,
    delta: round3(qteScotch),
    zoneCode,
    zoneType,
    ligneBipage: ligne._id,
    user: req.user._id,
    agentNom: nomUtilisateur(req.user),
  });

  res.status(201).json({ verdict: "ajout", dejaBipe: false, ligne });
});
