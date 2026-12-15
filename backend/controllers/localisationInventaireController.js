// backend/controllers/localisationInventaireController.js
//
// Module LOCALISATION INVENTAIRE (Terrain) : retrouver un article en magasin
// grâce aux bipages d'un inventaire, actif ou archivé. La logique vit dans
// services/localisationInventaireService.js ; ici, validation et plomberie.

import asyncHandler from "../middleware/asyncHandler.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import {
  listerInventaires,
  listerEmplacements,
  rechercherArticle,
  suggererArticles,
  construirePlan,
  contenuRayon,
} from "../services/localisationInventaireService.js";
// Aides DBF (fiche ERP, suggestions catalogue/fournisseur, correction de
// frappe, vignettes photo) : extraites dans localisationAssisteeService le
// 15/12/2026 — module sans Mongo, partagé avec le poste Localisation hors
// ligne. Comportements inchangés.
import {
  ficheArticle,
  nartsParFournisseur,
  suggestionsCatalogue,
  corrigerSaisie,
  avecBudget,
  construireTesteurFoto,
  BUDGET_FOURNISSEUR_MS,
} from "../services/localisationAssisteeService.js";
import LocalisationRecherche from "../models/LocalisationRechercheModel.js";

// Charge une session en vérifiant qu'elle appartient bien à la société de la
// route — sans ce contrôle, un id de session d'une AUTRE société passerait.
// `select` (perf, 15/12/2026) : le document complet porte les 600+ zones du
// snapshot (centaines de Ko) et il était rechargé À CHAQUE frappe des
// suggestions — chaque appelant ne demande plus que ce qu'il lit.
const chargerSession = async (req, res, select) => {
  const session = await InventaireZoneSession.findOne(
    {
      _id: req.params.sessionId,
      entreprise: req.params.entrepriseId,
    },
    select,
  ).lean();
  if (!session) {
    res.status(404);
    throw new Error("Inventaire introuvable pour cette société.");
  }
  return session;
};

// Projections par usage. ⚠️ Chaque `zones.*` lu par le service doit figurer
// ici : un champ absent sortirait silencieusement vide (libellé, phase…).
// La recherche porte AUSSI les EAN de zone + neutralisee : la saisie peut être
// le QR d'une étiquette de rayon (recherche inverse, resoudreZoneAllee).
const SELECT_ZONES_LIBELLES =
  "nom statut zones.code zones.type zones.libelle zones.neutralisee " +
  "zones.eanPrincipal zones.eanPapillonnage zones.eanBipage zones.eanControle";
const SELECT_PLAN =
  "zones.code zones.type zones.libelle zones.neutralisee zones.bipage.fait zones.controle.fait";
const SELECT_EMPLACEMENTS = "zones.type zones.neutralisee";

// GET /api/localisation-inventaire/:entrepriseId/inventaires
export const getInventaires = asyncHandler(async (req, res) => {
  res.json(await listerInventaires(req.params.entrepriseId));
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/emplacements
export const getEmplacements = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res, SELECT_EMPLACEMENTS);
  res.json(listerEmplacements(session));
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/recherche
//   ?code=<NART ou gencod>&emplacement=<type|tous>
export const rechercher = asyncHandler(async (req, res) => {
  const code = String(req.query.code || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Saisissez un code article (NART ou code-barres).");
  }
  const session = await chargerSession(req, res, SELECT_ZONES_LIBELLES);
  const [resultat, fiche] = await Promise.all([
    rechercherArticle({
      session,
      code,
      emplacement: String(req.query.emplacement || "").trim(),
    }),
    ficheArticle(req.entreprise, code),
  ]);

  // ── RECHERCHE INVERSE (15/12/2026) : la saisie ne correspond à aucun
  // article — c'est peut-être le QR d'une ÉTIQUETTE DE RAYON. On renvoie
  // alors le contenu compté de la zone, dans l'ordre de bipage. Jamais tenté
  // quand un article répond : les codes articles et les codes de zone ne se
  // recouvrent pas, inutile de payer la résolution.
  let rayons = [];
  if (!resultat.occurrences.length && !fiche) {
    rayons = await contenuRayon({ session, saisie: code });
  }

  // Vignettes photo des VOISINS de séquence et des lignes de rayon
  // (15/12/2026) : le drapeau FOTO vient du cache articles — BEST-EFFORT,
  // sans lui les listes vivent sans vignette. Le cache est déjà chaud ici :
  // ficheArticle vient de le solliciter.
  try {
    const aFoto = await construireTesteurFoto(req.entreprise);
    for (const o of resultat.occurrences) {
      for (const v of o.voisins) v.foto = aFoto(v.nart);
    }
    for (const r of rayons) {
      for (const l of r.lignes) l.foto = aFoto(l.nart);
    }
  } catch {
    /* DBF inaccessible : pas de vignettes, rien d'autre ne change */
  }

  // ── Compteur d'usage (15/12/2026) : une ligne par recherche, en
  // fire-and-forget — jamais bloquant pour la réponse du comptoir. Les codes
  // INTROUVABLES comptent aussi : ce sont les candidats à une meilleure
  // signalétique. `req.estKiosque` est posé par le routeur kiosque.
  // ⚠️ Un bip d'ÉTIQUETTE DE RAYON n'est PAS compté : ce n'est pas une
  // recherche d'article, et il polluerait le « top introuvables ».
  const premier = resultat.occurrences?.[0] || null;
  if (!rayons.length) {
    LocalisationRecherche.create({
      entreprise: req.entreprise._id,
      session: session._id,
      code,
      nart: premier?.nart || fiche?.nart || "",
      designation: premier?.designation || fiche?.designation || "",
      trouve: !!resultat.occurrences?.length,
      ficheSeule: !resultat.occurrences?.length && !!fiche,
      nbZones: resultat.totalParZone?.length || 0,
      zones: (resultat.totalParZone || []).map((z) => z.zoneCode),
      source: req.estKiosque ? "kiosque" : "web",
    }).catch(() => {
      /* le compteur ne doit jamais faire échouer une recherche */
    });
  }

  res.json({
    session: { _id: session._id, nom: session.nom, statut: session.statut },
    code,
    fiche,
    // Recherche inverse : contenu du ou des rayons résolus depuis la saisie
    // (vide quand la saisie est un article — le cas de loin le plus courant).
    rayons,
    ...resultat,
  });
});

// GET /api/localisation-inventaire/:entrepriseId/stats?jours=30
// COMPTEUR D'USAGE (écran admin seulement — le kiosque ne l'expose pas) :
// volumes, articles les plus cherchés, zones les plus demandées et codes
// introuvables, sur une fenêtre glissante (30 jours par défaut, 365 max).
export const getStats = asyncHandler(async (req, res) => {
  const jours = Math.min(
    Math.max(parseInt(req.query.jours, 10) || 30, 1),
    365,
  );
  const depuis = new Date(Date.now() - jours * 24 * 60 * 60 * 1000);
  const filtre = {
    entreprise: req.entreprise._id,
    createdAt: { $gte: depuis },
  };

  const [volumes, topArticles, topZones, introuvables] = await Promise.all([
    LocalisationRecherche.aggregate([
      { $match: filtre },
      {
        $group: {
          _id: "$source",
          total: { $sum: 1 },
          trouves: { $sum: { $cond: ["$trouve", 1, 0] } },
          fichesSeules: { $sum: { $cond: ["$ficheSeule", 1, 0] } },
        },
      },
    ]),
    LocalisationRecherche.aggregate([
      { $match: { ...filtre, nart: { $ne: "" } } },
      {
        $group: {
          _id: "$nart",
          designation: { $max: "$designation" },
          nb: { $sum: 1 },
        },
      },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
    LocalisationRecherche.aggregate([
      { $match: filtre },
      { $unwind: "$zones" },
      { $group: { _id: "$zones", nb: { $sum: 1 } } },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
    // Codes qui n'ont rien donné (ni bipage ni fiche) : étiquette illisible,
    // code hors catalogue, douchette fatiguée… à regarder de près.
    LocalisationRecherche.aggregate([
      { $match: { ...filtre, trouve: false, ficheSeule: false } },
      { $group: { _id: "$code", nb: { $sum: 1 } } },
      { $sort: { nb: -1 } },
      { $limit: 10 },
    ]),
  ]);

  const parSource = { web: null, kiosque: null };
  let total = 0;
  let trouves = 0;
  let fichesSeules = 0;
  for (const v of volumes) {
    parSource[v._id] = { total: v.total, trouves: v.trouves };
    total += v.total;
    trouves += v.trouves;
    fichesSeules += v.fichesSeules;
  }

  res.json({
    jours,
    depuis,
    total,
    trouves,
    fichesSeules,
    introuvablesNb: total - trouves - fichesSeules,
    parSource,
    topArticles: topArticles.map((a) => ({
      nart: a._id,
      designation: a.designation || "",
      nb: a.nb,
    })),
    topZones: topZones.map((z) => ({ zoneCode: z._id, nb: z.nb })),
    topIntrouvables: introuvables.map((c) => ({ code: c._id, nb: c.nb })),
  });
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/suggestions
//   ?q=<début de code OU mots de la désignation>
// Recherche ASSISTÉE : on ne sait pas toujours le code de l'article qu'on a en
// main. Articles bipés dans CET inventaire (avec leurs zones), complétés par
// le CATALOGUE, la recherche par FOURNISSEUR et la CORRECTION de frappe —
// toutes trois dans localisationAssisteeService (best-effort, sous budget).

// Suggestions bipées + catalogue pour UNE saisie donnée (la stricte, puis la
// corrigée au besoin) : fusion sans doublon de NART, bipés d'abord — ils
// portent les zones. `pertinent` juge la passe : au moins un article BIPÉ, ou
// un article du catalogue dont la désignation contient les MOTS ENTIERS
// saisis — les simples accrochages de préfixe (« vizserie » qui matche un
// token « vi ») ne comptent pas, c'est eux qui masquaient la correction.
const assemblerSuggestions = async ({ session, entreprise, q }) => {
  const [nartsFournisseur, catalogue] = await Promise.all([
    avecBudget(nartsParFournisseur(entreprise, q), BUDGET_FOURNISSEUR_MS),
    avecBudget(suggestionsCatalogue(entreprise, q), BUDGET_FOURNISSEUR_MS),
  ]);
  const reponse = await suggererArticles({ session, q, nartsFournisseur });
  let pertinent = (reponse.suggestions || []).length > 0;
  if (catalogue?.length) {
    const dejaProposes = new Set(
      (reponse.suggestions || []).map((s) => String(s.nart).toUpperCase()),
    );
    for (const { motsEntiers, ...c } of catalogue) {
      if (motsEntiers) pertinent = true;
      if (dejaProposes.has(String(c.nart).toUpperCase())) continue;
      reponse.suggestions.push({
        ...c,
        nbLignes: 0,
        totalQte: 0,
        nbZones: 0,
        zones: [],
        viaFournisseur: "",
        catalogue: true,
      });
    }
  }
  return { reponse, pertinent };
};

export const getSuggestions = asyncHandler(async (req, res) => {
  const q = String(req.query.q || "").trim();
  if (!q) {
    res.json({ suggestions: [] });
    return;
  }
  // Session réduite à son _id : seul champ lu par suggererArticles — le
  // document complet (600+ zones du snapshot) partait à CHAQUE frappe.
  const session = await chargerSession(req, res, "_id");
  let { reponse, pertinent } = await assemblerSuggestions({
    session,
    entreprise: req.entreprise,
    q,
  });

  // Résultats FAIBLES (rien, ou que des accrochages de préfixe) ? On retente
  // avec la saisie CORRIGÉE — la réponse porte alors `corrige`, que l'écran
  // affiche (« Résultats pour "…" »). La passe stricte reste affichée telle
  // quelle si la correction ne fait pas mieux.
  if (!pertinent) {
    const corrige = await avecBudget(
      corrigerSaisie(req.entreprise, q),
      BUDGET_FOURNISSEUR_MS,
    );
    if (corrige && corrige !== q.toLowerCase()) {
      const seconde = await assemblerSuggestions({
        session,
        entreprise: req.entreprise,
        q: corrige,
      });
      if (seconde.pertinent) {
        seconde.reponse.corrige = corrige;
        reponse = seconde.reponse;
      }
    }
  }
  res.json(reponse);
});

// GET /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/plan
// Plan SCHÉMATIQUE de l'inventaire : emplacements → allées → zones, dans
// l'ordre de parcours, avec le nombre de lignes bipées par zone.
export const getPlan = asyncHandler(async (req, res) => {
  const session = await chargerSession(req, res, SELECT_PLAN);
  res.json(await construirePlan(session));
});

// PATCH /api/localisation-inventaire/:entrepriseId/inventaires/:sessionId/nom
// Renommer un inventaire (ex. « QC 2026 ») : le NOM d'affichage seulement —
// le slug du dossier (partage + FTP) ne bouge JAMAIS, c'est la clé de
// relecture des .dat et des fiches des inventaires passés.
export const renommerInventaire = asyncHandler(async (req, res) => {
  const nom = String(req.body?.nom || "").trim();
  if (!nom) {
    res.status(400);
    throw new Error("Le nom ne peut pas être vide.");
  }
  if (nom.length > 80) {
    res.status(400);
    throw new Error("Le nom est limité à 80 caractères.");
  }
  await chargerSession(req, res, "_id");
  await InventaireZoneSession.updateOne(
    { _id: req.params.sessionId, entreprise: req.params.entrepriseId },
    { $set: { nom } },
  );
  res.json({ message: "Inventaire renommé.", nom });
});
