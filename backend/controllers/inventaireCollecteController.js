// // backend/controllers/inventaireCollecteController.js
// import asyncHandler from "../middleware/asyncHandler.js";
// import InventaireCollecte from "../models/InventaireCollecteModel.js";
// import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
// import Entreprise from "../models/EntrepriseModel.js";
// import Zone from "../models/ZoneModel.js";
// import articleCacheService from "../services/articleService.js";
// import {
//   construireLignes,
//   ecrirePDF,
// } from "../services/ficheControleService.js";
// import path from "path";
// import fs from "fs";
// import os from "os";

// const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// // ===========================================
// // GÉNÉRATION DU FICHIER .DAT
// // ===========================================
// // Format IDENTIQUE à celui des réappros / inventaires :
// //   CODE(13, justifié à gauche, complété par des espaces) | QTE(8, zéros à gauche) | 000
// //   fin de ligne CRLF (\r\n)
// // Le CODE écrit est le GENCOD (code-barres) si l'article en a un, sinon le NART.
// // Un NART de 6 caractères (ex. "550460") est donc bien suivi de 7 espaces.
// const genererContenuFichier = (lignes) => {
//   let contenu = "";
//   lignes.forEach((ligne) => {
//     let code = "";
//     if (ligne.gencod && ligne.gencod.trim()) {
//       code = ligne.gencod.trim().padEnd(13, " ");
//     } else {
//       code = ligne.nart.trim().padEnd(13, " ");
//     }
//     const quantiteFormatee = ligne.quantite.toString().padStart(8, "0");
//     const suffixe = "000";
//     contenu += `${code}|${quantiteFormatee}|${suffixe}\r\n`;
//   });
//   return contenu;
// };

// // Nom de fichier déposé : "stock.dat <codeZone>" (reconnu par le watcher).
// const nomFichierZone = (zoneCode) =>
//   `stock.dat ${String(zoneCode).trim().replace(/[\\/:*?"<>|]/g, "_")}`;

// /**
//  * Détermine le dossier de dépôt du .DAT :
//  *  - en prod (RCOMMON_STOCK_ROOT défini) : on dépose dans le dossier d'export
//  *    PROPRE À L'ENTREPRISE (cheminExportInventaire, déjà traduit par le getter
//  *    du modèle vers le montage Linux : collect_sec, collect_sec_aw, ...). On
//  *    ignore alors un dossierDat de session stocké en chemin Windows (\\...),
//  *    car les "\" cassent l'écriture sous Linux.
//  *  - en dev (env non défini) : si une session est active → son dossierDat,
//  *    sinon repli sur le cheminExportInventaire de l'entreprise.
//  * Crée le dossier si nécessaire.
//  */
// const resoudreDossierDepot = async (entreprise) => {
//   const session = await InventaireZoneSession.findOne({
//     entreprise: entreprise._id,
//     statut: "actif",
//   });

//   const enProd = !!process.env.RCOMMON_STOCK_ROOT;

//   // En dev uniquement : le dossier de session (chemin Windows) reste prioritaire.
//   if (
//     !enProd &&
//     session &&
//     session.dossierDat &&
//     session.dossierDat.trim()
//   ) {
//     return {
//       dossier: session.dossierDat.trim(),
//       mode: "session",
//       session,
//     };
//   }

//   // Réappro ET inventaire déposent dans le MÊME dossier collect_xxx de l'entité.
//   const dossier =
//     entreprise.cheminExportInventaire || "/mnt/rcommun/STOCK/collect_sec";

//   return { dossier, mode: enProd ? "entite" : "annee", session: session || null };
// };

// /**
//  * Suit la chaîne de renvois GENDOUBL via le cache (recherches O(1)).
//  * Identique à la logique réappro / inventaire.
//  */
// const suivreChaineRenvois = async (entreprise, article) => {
//   const MAX_ITERATIONS = 10;
//   let currentArticle = article;
//   let iterations = 0;
//   const chaineRenvois = [];

//   const articleOriginal = {
//     nart: article.NART ? article.NART.trim() : "",
//     gencod: article.GENCOD ? article.GENCOD.trim() : "",
//     designation: article.DESIGN ? article.DESIGN.trim() : "",
//   };

//   while (currentArticle && iterations < MAX_ITERATIONS) {
//     const gendoubl = currentArticle.GENDOUBL
//       ? currentArticle.GENDOUBL.trim()
//       : "";

//     if (!gendoubl) break;

//     chaineRenvois.push({
//       nart: currentArticle.NART ? currentArticle.NART.trim() : "",
//       gencod: currentArticle.GENCOD ? currentArticle.GENCOD.trim() : "",
//       designation: currentArticle.DESIGN ? currentArticle.DESIGN.trim() : "",
//       renvoisVers: gendoubl,
//     });

//     const nextArticle = await articleCacheService.findByNart(
//       entreprise,
//       gendoubl,
//     );
//     if (!nextArticle) {
//       console.warn(`Renvoi vers article inexistant (NART): ${gendoubl}`);
//       break;
//     }

//     currentArticle = nextArticle;
//     iterations++;
//   }

//   const isRenvoi = chaineRenvois.length > 0;
//   return {
//     articleFinal: currentArticle,
//     isRenvoi,
//     articleOriginal: isRenvoi ? articleOriginal : null,
//     chaineRenvois: isRenvoi ? chaineRenvois : null,
//     nombreRenvois: chaineRenvois.length,
//   };
// };

// // Résumé léger d'une collecte (pour les listes de reprise)
// const collecteResume = (c) => ({
//   _id: c._id,
//   zoneCode: c.zoneCode,
//   zoneLibelle: c.zoneLibelle,
//   zoneType: c.zoneType,
//   status: c.status,
//   totalArticles: c.totalArticles,
//   totalQuantite: c.totalQuantite,
//   updatedAt: c.updatedAt,
// });

// // ===========================================
// // RÉSOLUTION D'UNE ZONE PAR EAN PRINCIPAL
// // ===========================================
// /**
//  * @desc    Identifier une zone à partir d'un code-barres bipé (EAN principal)
//  * @route   POST /api/inventaires-collecte/resoudre-zone
//  * @access  Private
//  * @body    { entrepriseId, code }
//  */
// const resoudreZone = asyncHandler(async (req, res) => {
//   const { entrepriseId, code } = req.body;

//   const c = String(code || "").trim();
//   if (!c) {
//     res.status(400);
//     throw new Error("Code-barres requis");
//   }

//   const entreprise = await Entreprise.findById(entrepriseId);
//   if (!entreprise) {
//     res.status(404);
//     throw new Error("Entreprise non trouvée");
//   }

//   // Recherche prioritaire par EAN principal, puis repli sur les autres EAN
//   // (bipage / papillonnage / contrôle) pour rester tolérant à un mauvais bip.
//   const rx = new RegExp(`^${escapeRegex(c)}$`);
//   let zone = await Zone.findOne({
//     entreprise: entreprise._id,
//     eanPrincipal: rx,
//   });

//   let viaEan = "principal";
//   if (!zone) {
//     zone = await Zone.findOne({
//       entreprise: entreprise._id,
//       $or: [
//         { eanBipage: rx },
//         { eanPapillonnage: rx },
//         { eanControle: rx },
//       ],
//     });
//     if (zone) {
//       viaEan =
//         zone.eanBipage?.trim() === c
//           ? "bipage"
//           : zone.eanPapillonnage?.trim() === c
//             ? "papillonnage"
//             : "controle";
//     }
//   }

//   if (!zone) {
//     return res.json({
//       found: false,
//       message: "Aucune zone ne correspond à ce code",
//     });
//   }

//   // Une collecte est-elle déjà en cours pour cette zone et cet agent ?
//   const enCours = await InventaireCollecte.findOne({
//     entreprise: entreprise._id,
//     user: req.user._id,
//     zoneCode: zone.code,
//     status: "en_cours",
//   });

//   res.json({
//     found: true,
//     viaEan,
//     zone: {
//       code: zone.code,
//       libelle: zone.libelle,
//       type: zone.type,
//       eanPrincipal: zone.eanPrincipal,
//     },
//     enCours: enCours ? collecteResume(enCours) : null,
//   });
// });

// // ===========================================
// // CRÉER / REPRENDRE UNE COLLECTE
// // ===========================================
// /**
//  * @desc    Démarrer (ou reprendre) la collecte d'une zone
//  * @route   POST /api/inventaires-collecte
//  * @access  Private
//  * @body    { entrepriseId, zoneCode }
//  */
// const createCollecte = asyncHandler(async (req, res) => {
//   const { entrepriseId, zoneCode } = req.body;

//   if (!zoneCode || !String(zoneCode).trim()) {
//     res.status(400);
//     throw new Error("Code zone requis");
//   }

//   const entreprise = await Entreprise.findById(entrepriseId);
//   if (!entreprise) {
//     res.status(404);
//     throw new Error("Entreprise non trouvée");
//   }

//   const zone = await Zone.findOne({
//     entreprise: entreprise._id,
//     code: String(zoneCode).trim(),
//   });
//   if (!zone) {
//     res.status(404);
//     throw new Error("Zone non trouvée");
//   }

//   // Reprise si une collecte est déjà en cours pour cette zone
//   const enCours = await InventaireCollecte.findOne({
//     entreprise: entreprise._id,
//     user: req.user._id,
//     zoneCode: zone.code,
//     status: "en_cours",
//   });
//   if (enCours) {
//     articleCacheService.preload(entreprise).catch(() => {});
//     return res.json(enCours);
//   }

//   // Session active éventuelle (pour mémoriser le dossier de dépôt)
//   const session = await InventaireZoneSession.findOne({
//     entreprise: entreprise._id,
//     statut: "actif",
//   });

//   const collecte = await InventaireCollecte.create({
//     entreprise: entreprise._id,
//     nomDossierDBF: entreprise.nomDossierDBF,
//     user: req.user._id,
//     session: session ? session._id : null,
//     sessionNom: session ? session.nom : "",
//     zoneCode: zone.code,
//     zoneLibelle: zone.libelle,
//     zoneType: zone.type,
//     eanPrincipal: zone.eanPrincipal,
//     lignes: [],
//   });

//   // Préchargement du cache article en arrière-plan
//   articleCacheService.preload(entreprise).catch((err) => {
//     console.error("Erreur préchargement cache:", err);
//   });

//   res.status(201).json(collecte);
// });

// // ===========================================
// // LISTE DES COLLECTES EN COURS (reprise)
// // ===========================================
// /**
//  * @desc    Zones en cours de collecte pour l'agent (pour reprise)
//  * @route   GET /api/inventaires-collecte/en-cours/:entrepriseId
//  * @access  Private
//  */
// const getCollectesEnCours = asyncHandler(async (req, res) => {
//   const { entrepriseId } = req.params;

//   const collectes = await InventaireCollecte.find({
//     entreprise: entrepriseId,
//     user: req.user._id,
//     status: "en_cours",
//   }).sort({ updatedAt: -1 });

//   res.json(collectes.map(collecteResume));
// });

// /**
//  * @desc    Obtenir une collecte par ID
//  * @route   GET /api/inventaires-collecte/:id
//  * @access  Private
//  */
// const getCollecteById = asyncHandler(async (req, res) => {
//   const collecte = await InventaireCollecte.findById(req.params.id).populate(
//     "entreprise",
//     "nomDossierDBF trigramme nomComplet cheminExportInventaire cheminBase miroirFtpInventaire",
//   );

//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (
//     collecte.user.toString() !== req.user._id.toString() &&
//     req.user.role !== "admin"
//   ) {
//     res.status(403);
//     throw new Error("Non autorisé");
//   }

//   res.json(collecte);
// });

// // ===========================================
// // SCAN D'UN ARTICLE
// // ===========================================
// /**
//  * @desc    Scanner un article (résout l'article + chaîne de renvois)
//  * @route   POST /api/inventaires-collecte/:id/scan
//  * @access  Private
//  * @body    { code }
//  */
// const scanArticleCollecte = asyncHandler(async (req, res) => {
//   const { code } = req.body;
//   const startTime = Date.now();

//   const collecte = await InventaireCollecte.findById(req.params.id);
//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.status !== "en_cours") {
//     res.status(400);
//     throw new Error("Cette zone est déjà déposée");
//   }

//   const entreprise = await Entreprise.findById(collecte.entreprise);
//   const dbfPath = path.join(
//     entreprise.cheminBase,
//     entreprise.nomDossierDBF,
//     "article.dbf",
//   );

//   let articleInfo = {
//     nart: code,
//     gencod: "",
//     designation: "Article inconnu",
//     isUnknown: true,
//     isRenvoi: false,
//     articleOriginal: null,
//     chaineRenvois: null,
//     nombreRenvois: 0,
//   };

//   if (fs.existsSync(dbfPath)) {
//     try {
//       const article = await articleCacheService.findByCode(
//         entreprise,
//         code.trim(),
//       );

//       if (article) {
//         const resultatRenvoi = await suivreChaineRenvois(entreprise, article);
//         const articleFinal = resultatRenvoi.articleFinal;

//         articleInfo = {
//           nart: articleFinal.NART ? articleFinal.NART.trim() : code,
//           gencod: articleFinal.GENCOD ? articleFinal.GENCOD.trim() : "",
//           designation: articleFinal.DESIGN ? articleFinal.DESIGN.trim() : "",
//           isUnknown: false,
//           isRenvoi: resultatRenvoi.isRenvoi,
//           articleOriginal: resultatRenvoi.articleOriginal,
//           chaineRenvois: resultatRenvoi.chaineRenvois,
//           nombreRenvois: resultatRenvoi.nombreRenvois,
//         };
//       }
//     } catch (error) {
//       console.error("Erreur recherche article:", error);
//     }
//   }

//   res.json({
//     collecteId: collecte._id,
//     articleInfo,
//     _queryTime: `${Date.now() - startTime}ms`,
//   });
// });

// // ===========================================
// // LIGNES
// // ===========================================
// /**
//  * @desc    Ajouter une ligne (après saisie de la quantité)
//  * @route   POST /api/inventaires-collecte/:id/lignes
//  * @access  Private
//  */
// const addLigneCollecte = asyncHandler(async (req, res) => {
//   const {
//     nart,
//     gencod,
//     designation,
//     quantite,
//     isUnknown,
//     isRenvoi,
//     articleOriginal,
//   } = req.body;

//   const collecte = await InventaireCollecte.findById(req.params.id);
//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.status !== "en_cours") {
//     res.status(400);
//     throw new Error("Cette zone est déjà déposée");
//   }

//   // Cumul si l'article est déjà présent dans la zone
//   const ligneExistante = collecte.lignes.find(
//     (l) => l.nart === nart || (gencod && l.gencod === gencod),
//   );

//   if (ligneExistante) {
//     ligneExistante.quantite += parseInt(quantite, 10);
//     ligneExistante.scannedAt = new Date();
//   } else {
//     collecte.lignes.push({
//       nart,
//       gencod: gencod || "",
//       designation: designation || "",
//       quantite: parseInt(quantite, 10),
//       isUnknown: isUnknown || false,
//       isRenvoi: isRenvoi || false,
//       articleOriginal: articleOriginal || null,
//     });
//   }

//   collecte.calculerTotaux();
//   await collecte.save();

//   res.json(collecte);
// });

// /**
//  * @desc    Modifier la quantité d'une ligne
//  * @route   PUT /api/inventaires-collecte/:id/lignes/:ligneId
//  * @access  Private
//  */
// const updateLigneCollecte = asyncHandler(async (req, res) => {
//   const { quantite } = req.body;
//   const { id, ligneId } = req.params;

//   const collecte = await InventaireCollecte.findById(id);
//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.status !== "en_cours") {
//     res.status(400);
//     throw new Error("Cette zone est déjà déposée");
//   }

//   const ligne = collecte.lignes.id(ligneId);
//   if (!ligne) {
//     res.status(404);
//     throw new Error("Ligne non trouvée");
//   }

//   ligne.quantite = parseInt(quantite, 10);
//   collecte.calculerTotaux();
//   await collecte.save();

//   res.json(collecte);
// });

// /**
//  * @desc    Supprimer une ligne
//  * @route   DELETE /api/inventaires-collecte/:id/lignes/:ligneId
//  * @access  Private
//  */
// const deleteLigneCollecte = asyncHandler(async (req, res) => {
//   const { id, ligneId } = req.params;

//   const collecte = await InventaireCollecte.findById(id);
//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.status !== "en_cours") {
//     res.status(400);
//     throw new Error("Cette zone est déjà déposée");
//   }

//   collecte.lignes.pull(ligneId);
//   collecte.calculerTotaux();
//   await collecte.save();

//   res.json(collecte);
// });

// // ===========================================
// // DÉPÔT DU FICHIER .DAT
// // ===========================================
// /**
//  * @desc    Valider la zone : écrire "stock.dat <codeZone>" dans le dossier de dépôt
//  * @route   POST /api/inventaires-collecte/:id/export
//  * @access  Private
//  */
// const exportCollecte = asyncHandler(async (req, res) => {
//   const collecte = await InventaireCollecte.findById(req.params.id).populate(
//     "entreprise",
//     "nomDossierDBF trigramme nomComplet cheminExportInventaire miroirFtpInventaire",
//   );

//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.status !== "en_cours") {
//     res.status(400);
//     throw new Error("Cette zone est déjà déposée");
//   }
//   if (collecte.lignes.length === 0) {
//     res.status(400);
//     throw new Error("La zone est vide");
//   }

//   const contenu = genererContenuFichier(collecte.lignes);
//   const nomFichier = nomFichierZone(collecte.zoneCode);

//   // Dossier de dépôt (en prod : montage ; en dev : session active sinon repli)
//   const { dossier, mode, session } = await resoudreDossierDepot(
//     collecte.entreprise,
//   );

//   try {
//     if (!fs.existsSync(dossier)) {
//       fs.mkdirSync(dossier, { recursive: true });
//     }
//   } catch (error) {
//     res.status(400);
//     throw new Error(
//       `Impossible d'accéder au dossier de dépôt : ${dossier}. Vérifiez les droits d'accès. (${error.message})`,
//     );
//   }

//   const cheminFichier = path.join(dossier, nomFichier);

//   try {
//     fs.writeFileSync(cheminFichier, contenu, "utf8");
//   } catch (error) {
//     res.status(400);
//     throw new Error(`Impossible d'écrire le fichier : ${error.message}`);
//   }

//   collecte.status = "exporte";
//   collecte.fichierExport = nomFichier;
//   collecte.cheminExport = cheminFichier;
//   collecte.modeExport = mode;
//   collecte.exportedAt = new Date();
//   if (session) {
//     collecte.session = session._id;
//     collecte.sessionNom = session.nom;
//   }
//   await collecte.save();

//   res.json({
//     message: "Zone déposée avec succès",
//     collecte: collecteResume(collecte),
//     fichier: {
//       nom: nomFichier,
//       chemin: cheminFichier,
//       dossier,
//       mode, // "session" (impression auto) ou "annee" (repli)
//       sessionNom: session ? session.nom : "",
//       lignes: collecte.lignes.length,
//       totalQuantite: collecte.totalQuantite,
//     },
//   });
// });

// // ===========================================
// // RÉCAP PAR ZONE (session active) + ÉCARTS
// // ===========================================
// /**
//  * @desc    Récapitulatif de la session d'inventaire ACTIVE, regroupé par zone.
//  *          Pour chaque article bipé : écart = quantité bipée − stock théorique
//  *          (stock théorique = S1+S2+S3+S4+S5 lu dans le DBF via le cache).
//  *          Un même article bipé dans plusieurs zones est compté par zone.
//  * @route   GET /api/inventaires-collecte/recap-zones/:entrepriseId
//  * @access  Private/Admin
//  */
// const getRecapZones = asyncHandler(async (req, res) => {
//   const { entrepriseId } = req.params;

//   const entreprise = await Entreprise.findById(entrepriseId);
//   if (!entreprise) {
//     res.status(404);
//     throw new Error("Entreprise non trouvée");
//   }

//   // Session d'inventaire active (peut ne pas exister : on renvoie alors une
//   // structure vide mais valide).
//   const session = await InventaireZoneSession.findOne({
//     entreprise: entreprise._id,
//     statut: "actif",
//   });

//   // Collectes de la session active. Si aucune session, on prend les collectes
//   // non rattachées à une session archivée (sécurité : on borne par session si
//   // elle existe).
//   const filtreCollecte = { entreprise: entreprise._id };
//   if (session) {
//     filtreCollecte.session = session._id;
//   } else {
//     filtreCollecte.session = null;
//   }

//   const collectes = await InventaireCollecte.find(filtreCollecte).sort({
//     zoneCode: 1,
//     updatedAt: 1,
//   });

//   // Pré-charge le cache article (lecture O(1) ensuite). Tolérant aux erreurs.
//   try {
//     await articleCacheService.preload(entreprise);
//   } catch (e) {
//     // on continue : findByNart rechargera au besoin
//   }

//   // Infos article (stock S1..S5, prix d'achat PACHAT, fournisseur FOURN)
//   // via NART puis repli GENCOD.
//   const getInfosArticle = async (nart, gencod) => {
//     let record = null;
//     if (nart && String(nart).trim()) {
//       record = await articleCacheService.findByNart(
//         entreprise,
//         String(nart).trim(),
//       );
//     }
//     if (!record && gencod && String(gencod).trim()) {
//       record = await articleCacheService.findByCode(
//         entreprise,
//         String(gencod).trim(),
//       );
//     }
//     if (!record) {
//       return { stock: 0, prixAchat: 0, fourn: "", trouve: false };
//     }
//     return {
//       stock: articleCacheService.calculateStockTotal(record),
//       prixAchat: parseFloat(record.PACHAT) || 0,
//       fourn: (record.FOURN ? String(record.FOURN) : "").trim(),
//       trouve: true,
//     };
//   };

//   // Regroupement par zone
//   const zonesMap = new Map();

//   for (const collecte of collectes) {
//     const code = collecte.zoneCode || "(sans zone)";
//     if (!zonesMap.has(code)) {
//       zonesMap.set(code, {
//         zoneCode: code,
//         zoneLibelle: collecte.zoneLibelle || "",
//         zoneType: collecte.zoneType || "",
//         lignes: [],
//       });
//     }
//     const zoneEntry = zonesMap.get(code);

//     for (const ligne of collecte.lignes) {
//       const { stock, prixAchat, fourn, trouve } = await getInfosArticle(
//         ligne.nart,
//         ligne.gencod,
//       );
//       const qteBipee = parseFloat(ligne.quantite) || 0;
//       const ecart = qteBipee - stock;
//       const ecartXpf = ecart * prixAchat;

//       // Cumul si le même article (nart) revient dans la même zone
//       const existante = zoneEntry.lignes.find(
//         (l) => l.nart === ligne.nart && l.gencod === (ligne.gencod || ""),
//       );
//       if (existante) {
//         existante.qteBipee += qteBipee;
//         existante.ecart = existante.qteBipee - existante.stockTheorique;
//         existante.ecartXpf = existante.ecart * existante.prixAchat;
//       } else {
//         zoneEntry.lignes.push({
//           nart: ligne.nart,
//           gencod: ligne.gencod || "",
//           designation: ligne.designation || "",
//           qteBipee,
//           stockTheorique: stock,
//           ecart,
//           prixAchat,
//           ecartXpf,
//           fourn,
//           articleTrouve: trouve,
//           isRenvoi: !!ligne.isRenvoi,
//           isUnknown: !!ligne.isUnknown,
//         });
//       }
//     }
//   }

//   // Mise en forme + totaux par zone
//   const zones = Array.from(zonesMap.values()).map((z) => {
//     const totalQteBipee = z.lignes.reduce((s, l) => s + l.qteBipee, 0);
//     const totalStockTheorique = z.lignes.reduce(
//       (s, l) => s + l.stockTheorique,
//       0,
//     );
//     const totalEcart = z.lignes.reduce((s, l) => s + l.ecart, 0);
//     const totalEcartXpf = z.lignes.reduce((s, l) => s + l.ecartXpf, 0);
//     const nbEcarts = z.lignes.filter((l) => l.ecart !== 0).length;
//     return {
//       ...z,
//       totalArticles: z.lignes.length,
//       totalQteBipee,
//       totalStockTheorique,
//       totalEcart,
//       totalEcartXpf,
//       nbEcarts,
//     };
//   });

//   // Regroupement alternatif PAR FOURNISSEUR (toutes zones confondues).
//   // Chaque ligne garde une référence à sa zone d'origine.
//   const fournMap = new Map();
//   zones.forEach((z) => {
//     z.lignes.forEach((l) => {
//       const code = l.fourn || "(sans fournisseur)";
//       if (!fournMap.has(code)) {
//         fournMap.set(code, { fourn: code, lignes: [] });
//       }
//       fournMap.get(code).lignes.push({ ...l, zoneCode: z.zoneCode });
//     });
//   });
//   const fournisseurs = Array.from(fournMap.values())
//     .map((f) => {
//       const totalQteBipee = f.lignes.reduce((s, l) => s + l.qteBipee, 0);
//       const totalStockTheorique = f.lignes.reduce(
//         (s, l) => s + l.stockTheorique,
//         0,
//       );
//       const totalEcart = f.lignes.reduce((s, l) => s + l.ecart, 0);
//       const totalEcartXpf = f.lignes.reduce((s, l) => s + l.ecartXpf, 0);
//       const nbEcarts = f.lignes.filter((l) => l.ecart !== 0).length;
//       return {
//         ...f,
//         totalArticles: f.lignes.length,
//         totalQteBipee,
//         totalStockTheorique,
//         totalEcart,
//         totalEcartXpf,
//         nbEcarts,
//       };
//     })
//     .sort((a, b) => a.fourn.localeCompare(b.fourn));

//   // Totaux globaux
//   const totaux = zones.reduce(
//     (acc, z) => {
//       acc.totalArticles += z.totalArticles;
//       acc.totalQteBipee += z.totalQteBipee;
//       acc.totalStockTheorique += z.totalStockTheorique;
//       acc.totalEcart += z.totalEcart;
//       acc.totalEcartXpf += z.totalEcartXpf;
//       acc.nbEcarts += z.nbEcarts;
//       return acc;
//     },
//     {
//       totalZones: zones.length,
//       totalFournisseurs: fournisseurs.length,
//       totalArticles: 0,
//       totalQteBipee: 0,
//       totalStockTheorique: 0,
//       totalEcart: 0,
//       totalEcartXpf: 0,
//       nbEcarts: 0,
//     },
//   );

//   res.json({
//     entreprise: {
//       _id: entreprise._id,
//       trigramme: entreprise.trigramme,
//       nomComplet: entreprise.nomComplet,
//       nomDossierDBF: entreprise.nomDossierDBF,
//     },
//     session: session
//       ? { _id: session._id, nom: session.nom, statut: session.statut }
//       : null,
//     zones,
//     fournisseurs,
//     totaux,
//   });
// });

// // Nettoie un code zone pour en faire un nom de fichier valide.
// const sanitizeFileName = (s) =>
//   String(s || "zone").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);

// // ===========================================
// // PDF RÉCAP D'UNE ZONE (même moteur que la feuille de contrôle)
// // ===========================================
// /**
//  * @desc    Génère le PDF "fiche de contrôle" d'UNE zone de la session active.
//  *          Réutilise ficheControleService (construireLignes + ecrirePDF) pour
//  *          un rendu IDENTIQUE aux fiches de contrôle. Une zone à la fois.
//  * @route   GET /api/inventaires-collecte/recap-zones/:entrepriseId/pdf
//  * @query   zoneCode (obligatoire)
//  * @access  Private/Admin
//  */
// const getRecapZonePdf = asyncHandler(async (req, res) => {
//   const { entrepriseId } = req.params;
//   const { zoneCode } = req.query;

//   if (!zoneCode) {
//     res.status(400);
//     throw new Error("Paramètre zoneCode obligatoire.");
//   }

//   const entreprise = await Entreprise.findById(entrepriseId);
//   if (!entreprise) {
//     res.status(404);
//     throw new Error("Entreprise non trouvée");
//   }

//   const session = await InventaireZoneSession.findOne({
//     entreprise: entreprise._id,
//     statut: "actif",
//   });

//   const filtreCollecte = {
//     entreprise: entreprise._id,
//     session: session ? session._id : null,
//     zoneCode,
//   };

//   const collectes = await InventaireCollecte.find(filtreCollecte).sort({
//     updatedAt: 1,
//   });

//   if (!collectes.length) {
//     res.status(404);
//     throw new Error("Aucune collecte pour cette zone.");
//   }

//   try {
//     await articleCacheService.preload(entreprise);
//   } catch (e) {
//     // tolérant
//   }

//   // Lignes au format attendu par construireLignes ({ code, quantite }).
//   const lignesDat = [];
//   let zoneLibelle = "";
//   let zoneType = "";
//   for (const collecte of collectes) {
//     zoneLibelle = zoneLibelle || collecte.zoneLibelle || "";
//     zoneType = zoneType || collecte.zoneType || "";
//     for (const ligne of collecte.lignes) {
//       lignesDat.push({
//         code: ligne.gencod || ligne.nart || "",
//         quantite: parseFloat(ligne.quantite) || 0,
//       });
//     }
//   }

//   const { rows } = await construireLignes(entreprise, lignesDat);

//   const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "recap-zone-"));
//   const outPath = path.join(
//     tmpDir,
//     `fiche_${sanitizeFileName(zoneCode)}.pdf`,
//   );

//   await ecrirePDF({
//     header: {
//       zoneCode,
//       zoneType,
//       zoneLibelle,
//       date: new Date(),
//     },
//     rows,
//     outPath,
//   });

//   res.setHeader("Content-Type", "application/pdf");
//   res.setHeader(
//     "Content-Disposition",
//     `inline; filename="fiche_zone_${sanitizeFileName(zoneCode)}.pdf"`,
//   );
//   const stream = fs.createReadStream(outPath);
//   stream.pipe(res);
//   stream.on("close", () => {
//     fs.rm(tmpDir, { recursive: true, force: true }, () => {});
//   });
// });

// // ===========================================
// // ANNULER UNE COLLECTE
// // ===========================================
// /**
//  * @desc    Annuler/Supprimer une collecte en cours
//  * @route   DELETE /api/inventaires-collecte/:id
//  * @access  Private
//  */
// const deleteCollecte = asyncHandler(async (req, res) => {
//   const collecte = await InventaireCollecte.findById(req.params.id);
//   if (!collecte) {
//     res.status(404);
//     throw new Error("Collecte non trouvée");
//   }
//   if (collecte.user.toString() !== req.user._id.toString()) {
//     res.status(403);
//     throw new Error("Non autorisé");
//   }

//   await InventaireCollecte.deleteOne({ _id: collecte._id });
//   res.json({ message: "Collecte supprimée" });
// });

// export {
//   resoudreZone,
//   createCollecte,
//   getCollectesEnCours,
//   getCollecteById,
//   scanArticleCollecte,
//   addLigneCollecte,
//   updateLigneCollecte,
//   deleteLigneCollecte,
//   exportCollecte,
//   getRecapZones,
//   getRecapZonePdf,
//   deleteCollecte,
// };

// backend/controllers/inventaireCollecteController.js
import asyncHandler from "../middleware/asyncHandler.js";
import InventaireCollecte from "../models/InventaireCollecteModel.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import Zone from "../models/ZoneModel.js";
import LigneBipage from "../models/LigneBipageModel.js";
import FicheControle from "../models/FicheControleModel.js";
import articleCacheService from "../services/articleService.js";
import {
  construireLignes,
  ecrirePDF,
  getInventaireDirs,
  emplacementDir,
  racineInventaire,
} from "../services/ficheControleService.js";
import {
  deposerFichierInventaireFtp,
  miroirInventaireActif,
} from "../services/inventaireFtpService.js";
import {
  chargerCumulZone,
  etatZoneDejaBipee,
  fusionnerLignesCollectes,
} from "../services/inventaireCumulService.js";
import path from "path";
import fs from "fs";
import os from "os";
import { memeNart, memeCodeBarres } from "../utils/codeBarres.js";
import { fmtQteDat } from "../utils/qteDat.js";
import { emitInventaireMaj } from "../socket/inventaireEvents.js";
import { getEntrepriseCachee } from "../services/permissionCacheService.js";
import {
  PAUSE_BIPAGE_MS,
  calculerTempsBipage,
} from "../services/inventaireTempsService.js";
import { calculerEcartsZones } from "../services/ecartsZonesService.js";
// Déplacement du comptage d'une zone (écran Danger, 08/12/2026) : les imports
// suivent le déménagement, les fiches groupées sont régénérées et la cible
// voit ses phases cochées si c'était son premier comptage.
import {
  deplacerImportsZone,
  enregistrerFicheZoneImports,
  zoneJamaisComptee,
  marquerPhasesImport,
} from "../services/bipageImportService.js";

// Quantités à 3 décimales (articles vendus au mètre), jamais arrondies à
// l'unité. Le .dat, lui, reste en entiers (format Stock XL figé, arrondi au
// moment de l'écriture).
const round3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;
import User from "../models/UserModel.js";

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ===========================================
// GÉNÉRATION DU FICHIER .DAT
// ===========================================
// Format IDENTIQUE à celui des réappros / inventaires :
//   CODE(13, justifié à gauche, complété par des espaces) | QTE(8, zéros à gauche) | 000
//   fin de ligne CRLF (\r\n)
// Le CODE écrit est le NART en PRIORITÉ, et seulement à défaut le GENCOD.
// Un NART de 6 caractères (ex. "550460") est donc bien suivi de 7 espaces.
const genererContenuFichier = (lignes) => {
  let contenu = "";
  lignes.forEach((ligne) => {
    // Le CODE écrit est le NART de l'article en priorité (référence interne ERP),
    // et uniquement à défaut le GENCOD (code-barres) en repli — cas d'un article
    // sans NART (scan inconnu). Complété par des espaces à droite jusqu'à 13
    // caractères (NART de 6 -> 6 + 7 espaces).
    // La résolution article aval (findByCode) reste GENCOD-d'abord puis NART :
    // un NART de 13 chiffres ne collisionne pas avec un GENCOD en pratique.
    const brut =
      ligne.nart && ligne.nart.trim()
        ? ligne.nart.trim()
        : (ligne.gencod || "").trim();
    const code = brut.padEnd(13, " ");
    // QTE(8) Stock XL : décimales et négatifs acceptés, « - » et « . »
    // comptent dans les 8 caractères (précision client 29/10/2026) — format
    // partagé utils/qteDat.js.
    const quantiteFormatee = fmtQteDat(ligne.quantite);
    const suffixe = "000";
    contenu += `${code}|${quantiteFormatee}|${suffixe}\r\n`;
  });
  return contenu;
};

// Nom de fichier déposé : "stock.dat <codeZone>" (reconnu par le watcher).
// On N'AJOUTE PLUS de suffixe d'emplacement : le fichier ne doit porter QUE le
// code de zone, sinon il n'est pas reconnu et part dans zone_non_trouvee.
// Le code de zone est censé être unique (il encode déjà l'emplacement au besoin,
// ex. "B_5d") ; deux collectes du même code dans une session écriraient le même
// fichier (la dernière prime).
// Nom du .DAT déposé : "stock.dat <code de zone>_<EMPLACEMENT>".
//
// CONVENTION (elle est lue à l'envers par le watcher) : le code de zone est tout
// ce qui précède le DERNIER "_" — les codes en contiennent eux-mêmes (A_1, B_5d)
// — et ce qui suit dit où est le rayon (MAGASIN / DOCK). Le watcher range
// ensuite le fichier dans le dossier de son emplacement et le renomme avec le
// seul code de zone.
const nomFichierZone = (zoneCode, zoneType = "") => {
  const nettoyer = (v) => String(v || "").trim().replace(/[\\/:*?"<>|]/g, "_");
  const code = nettoyer(zoneCode);
  // Le "_" est le séparateur : il ne doit pas apparaître dans l'emplacement,
  // sinon la découpe sur le dernier "_" amputerait le code de zone.
  const emplacement = nettoyer(zoneType).replace(/_/g, "-");
  return emplacement ? `stock.dat ${code}_${emplacement}` : `stock.dat ${code}`;
};

/**
 * Détermine le dossier de dépôt du .DAT.
 *
 * RÈGLE CLÉ : le .DAT doit atterrir dans le dossier que SURVEILLE le watcher,
 * sinon il n'est jamais imprimé. Le watcher surveille le dossier de la session
 * = `getInventaireDirs(slug, racine).base`, où `racine` dépend de la
 * DESTINATION choisie à l'initialisation (partage STOCK par défaut, ou le
 * dossier d'export collect_xxx de la société).
 *
 * On recalcule ce dossier pour l'ENVIRONNEMENT COURANT à chaque dépôt :
 *  - en dev : partage Windows UNC (\\...\STOCK), ou le collect_xxx en base ;
 *  - en prod : STOCK_SHARE_PATH, ou le chemin traduit par RCOMMON_STOCK_ROOT.
 * Ainsi dépôt et surveillance pointent TOUJOURS le même dossier, quel que soit
 * l'OS — même si `session.dossierDat` avait été figé en chemin Windows lors
 * d'une création depuis un poste dev (Mongo partagé).
 *
 * Repli (aucune session active) : dossier d'export de l'entité (collect_xxx).
 * ⚠ Ce repli n'est PAS surveillé → pas d'impression auto (cas anormal, la porte
 * d'entrée mobile exige une session active).
 * Crée le dossier si nécessaire (fait par l'appelant).
 */
const resoudreDossierDepot = async (entreprise) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  const slug = session && (session.dossierSlug || session.nom);
  if (slug) {
    // Dossier surveillé, recalculé pour l'environnement courant (slug unique
    // horodaté si présent, sinon nom pour les anciennes sessions) sous la
    // racine de la DESTINATION retenue à l'initialisation.
    const dossier = getInventaireDirs(
      slug,
      racineInventaire(session.destination, entreprise),
    ).base;
    return { dossier, mode: "session", session };
  }

  // Aucune session active : repli sur le dossier d'export de l'entité.
  const dossier =
    entreprise.cheminExportInventaire || "/mnt/rcommun/STOCK/collect_sec";
  return {
    dossier,
    mode: process.env.RCOMMON_STOCK_ROOT ? "entite" : "annee",
    session: null,
  };
};

/**
 * Suit la chaîne de renvois GENDOUBL via le cache (recherches O(1)).
 * Identique à la logique réappro / inventaire.
 */
const suivreChaineRenvois = async (entreprise, article) => {
  const MAX_ITERATIONS = 10;
  let currentArticle = article;
  let iterations = 0;
  const chaineRenvois = [];

  const articleOriginal = {
    nart: article.NART ? article.NART.trim() : "",
    gencod: article.GENCOD ? article.GENCOD.trim() : "",
    designation: article.DESIGN ? article.DESIGN.trim() : "",
  };

  while (currentArticle && iterations < MAX_ITERATIONS) {
    const gendoubl = currentArticle.GENDOUBL
      ? currentArticle.GENDOUBL.trim()
      : "";

    if (!gendoubl) break;

    chaineRenvois.push({
      nart: currentArticle.NART ? currentArticle.NART.trim() : "",
      gencod: currentArticle.GENCOD ? currentArticle.GENCOD.trim() : "",
      designation: currentArticle.DESIGN ? currentArticle.DESIGN.trim() : "",
      renvoisVers: gendoubl,
    });

    const nextArticle = await articleCacheService.findByNart(
      entreprise,
      gendoubl,
    );
    if (!nextArticle) {
      console.warn(`Renvoi vers article inexistant (NART): ${gendoubl}`);
      break;
    }

    currentArticle = nextArticle;
    iterations++;
  }

  const isRenvoi = chaineRenvois.length > 0;
  return {
    articleFinal: currentArticle,
    isRenvoi,
    articleOriginal: isRenvoi ? articleOriginal : null,
    chaineRenvois: isRenvoi ? chaineRenvois : null,
    nombreRenvois: chaineRenvois.length,
  };
};

// Résumé léger d'une collecte (pour les listes de reprise)
const collecteResume = (c) => ({
  _id: c._id,
  zoneCode: c.zoneCode,
  zoneLibelle: c.zoneLibelle,
  zoneType: c.zoneType,
  status: c.status,
  // Reprise d'une zone déjà déposée : l'app l'affiche, et le .DAT déposé sera
  // le cumul de la zone (voir inventaireCumulService).
  estComplement: !!c.estComplement,
  totalArticles: c.totalArticles,
  totalQuantite: c.totalQuantite,
  updatedAt: c.updatedAt,
});

// ===========================================
// RÉSOLUTION D'UNE ZONE PAR EAN PRINCIPAL
// ===========================================
/**
 * @desc    Identifier une zone à partir d'un code-barres bipé (EAN principal)
 * @route   POST /api/inventaires-collecte/resoudre-zone
 * @access  Private
 * @body    { entrepriseId, code }
 */
const resoudreZone = asyncHandler(async (req, res) => {
  const { entrepriseId, code } = req.body;

  const c = String(code || "").trim();
  if (!c) {
    res.status(400);
    throw new Error("Code-barres requis");
  }

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  // Recherche prioritaire par EAN principal, puis repli sur les autres EAN
  // (bipage / papillonnage / contrôle) pour rester tolérant à un mauvais bip.
  const rx = new RegExp(`^${escapeRegex(c)}$`);
  // 1) EAN principal (le QR du rayon encode « code|emplacement ») — match exact.
  let zonesFound = await Zone.find({ entreprise: entreprise._id, eanPrincipal: rx });
  let viaEan = "principal";
  // 2) Repli sur les EAN de phase (tolérance à un mauvais bip).
  if (zonesFound.length === 0) {
    const z2 = await Zone.find({
      entreprise: entreprise._id,
      $or: [{ eanBipage: rx }, { eanPapillonnage: rx }, { eanControle: rx }],
    });
    if (z2.length) { zonesFound = z2; viaEan = "phase"; }
  }
  // 3) Code brut : renvoie TOUS les emplacements du code (ambigu MAGASIN/DOCK).
  if (zonesFound.length === 0) {
    zonesFound = await Zone.find({ entreprise: entreprise._id, code: c });
    if (zonesFound.length) viaEan = "code";
  }

  if (zonesFound.length === 0) {
    return res.json({ found: false, message: "Aucune zone ne correspond à ce code" });
  }

  // Session active : elle borne le « déjà bipée » ci-dessous (même convention
  // que le récap par zone — session active, ou collectes hors session).
  const sessionActive = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  // Pour chaque zone (emplacement) : collecte en cours éventuelle de l'agent,
  // clé par (code + type) pour ne pas confondre MAGASIN et DOCK.
  const zones = [];
  for (const z of zonesFound) {
    // ⚠️ Bornée par SESSION (audit 24/11/2026) : les collectes des inventaires
    // archivés restent en base — sans cette borne, une collecte « en cours »
    // oubliée l'an dernier serait proposée en reprise cette année.
    // ⚠️ `annulee` exclue : un bipage en cours supprimé depuis le suivi ne
    // doit pas être proposé en reprise — ses lignes seraient exclues du cumul
    // au dépôt et le travail de l'agent perdu en silence.
    // eslint-disable-next-line no-await-in-loop
    const enCours = await InventaireCollecte.findOne({
      entreprise: entreprise._id,
      user: req.user._id,
      zoneCode: z.code,
      zoneType: z.type,
      status: "en_cours",
      annulee: { $ne: true },
      session: sessionActive ? sessionActive._id : null,
    });
    // La zone a-t-elle DÉJÀ été déposée (par n'importe quel agent) ? L'app
    // avertit alors « zone déjà bipée, voulez-vous continuer ? » : si l'agent
    // accepte, ses bipages S'AJOUTENT à l'existant (demande client 10/11/2026).
    // ⚠️ Distinct de `enCours`, qui est la reprise d'une collecte NON déposée
    // de l'agent lui-même.
    // eslint-disable-next-line no-await-in-loop
    const dejaBipee = await etatZoneDejaBipee({
      entrepriseId: entreprise._id,
      sessionId: sessionActive ? sessionActive._id : null,
      zoneCode: z.code,
      zoneType: z.type,
    });
    zones.push({
      code: z.code,
      libelle: z.libelle,
      type: z.type,
      eanPrincipal: z.eanPrincipal,
      enCours: enCours ? collecteResume(enCours) : null,
      dejaBipee,
    });
  }

  // `zones` = toutes les correspondances (l'app demande MAGASIN/DOCK si > 1).
  // `zone`/`enCours` = 1re correspondance (compat rétro).
  res.json({
    found: true,
    viaEan,
    zones,
    zone: zones[0],
    enCours: zones[0].enCours,
    dejaBipee: zones[0].dejaBipee,
  });
});

// ===========================================
// CRÉER / REPRENDRE UNE COLLECTE
// ===========================================
/**
 * @desc    Démarrer (ou reprendre) la collecte d'une zone
 * @route   POST /api/inventaires-collecte
 * @access  Private
 * @body    { entrepriseId, zoneCode, type? }
 *          `type` (MAGASIN/DOCK) désambiguïse un même code présent aux deux
 *          emplacements → on ouvre la BONNE zone.
 */
const createCollecte = asyncHandler(async (req, res) => {
  const { entrepriseId, zoneCode, type } = req.body;

  if (!zoneCode || !String(zoneCode).trim()) {
    res.status(400);
    throw new Error("Code zone requis");
  }

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  const emplacement = type && String(type).trim() ? String(type).trim() : null;
  const zoneQuery = { entreprise: entreprise._id, code: String(zoneCode).trim() };
  if (emplacement) zoneQuery.type = emplacement; // MAGASIN ou DOCK
  const zone = await Zone.findOne(zoneQuery);
  if (!zone) {
    res.status(404);
    throw new Error("Zone non trouvée");
  }

  // Session active éventuelle — chargée AVANT la reprise : elle borne la
  // recherche de collecte en cours (audit 24/11/2026). Sans cette borne, une
  // collecte « en_cours » oubliée d'un inventaire ARCHIVÉ serait reprise, puis
  // réétiquetée sur la session active au dépôt : des quantités de l'an dernier
  // partiraient dans le .dat de cette année.
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  // Reprise si une collecte est déjà en cours pour cette zone (code + emplacement).
  // ⚠️ `annulee` exclue : reprendre un bipage supprimé depuis le suivi ferait
  // biper l'agent dans une collecte dont les lignes sont exclues du cumul au
  // dépôt (chargerCumulZone) — on rouvre une collecte NEUVE à la place.
  const enCoursQuery = {
    entreprise: entreprise._id,
    user: req.user._id,
    zoneCode: zone.code,
    status: "en_cours",
    annulee: { $ne: true },
    session: session ? session._id : null,
  };
  if (emplacement) enCoursQuery.zoneType = zone.type;
  const enCours = await InventaireCollecte.findOne(enCoursQuery);
  if (enCours) {
    articleCacheService.preload(entreprise).catch(() => {});
    return res.json(enCours);
  }

  // RE-BIPAGE : la zone a-t-elle déjà été déposée ? On ne refuse PAS (l'app a
  // déjà demandé confirmation à l'agent au scan du QR) : on ouvre une collecte
  // de PLUS, marquée « complément ». Le travail déjà déposé reste intact et
  // crédité à son agent ; au dépôt, le .DAT portera le CUMUL de la zone.
  const deja = await etatZoneDejaBipee({
    entrepriseId: entreprise._id,
    sessionId: session ? session._id : null,
    zoneCode: zone.code,
    zoneType: zone.type,
  });

  const collecte = await InventaireCollecte.create({
    entreprise: entreprise._id,
    estComplement: !!deja,
    complementDe: deja ? deja.premiereId : null,
    nomDossierDBF: entreprise.nomDossierDBF,
    user: req.user._id,
    session: session ? session._id : null,
    sessionNom: session ? session.nom : "",
    zoneCode: zone.code,
    zoneLibelle: zone.libelle,
    zoneType: zone.type,
    eanPrincipal: zone.eanPrincipal,
    lignes: [],
  });

  // Préchargement du cache article en arrière-plan
  articleCacheService.preload(entreprise).catch((err) => {
    console.error("Erreur préchargement cache:", err);
  });

  // Temps réel : la zone apparaît dans « Zones en cours de bipage » du mur
  // sans attendre le polling. Un bipage d'AJOUT (zone déjà déposée) part en
  // type « complement » AVEC zone + agent : les écrans web affichent une
  // notification (demande client du 08/12/2026) — un client qui ne connaît
  // pas ce type le traite comme un « collecte » ordinaire (refetch).
  if (collecte.estComplement) {
    emitInventaireMaj(entreprise._id, "complement", {
      zoneCode: zone.code,
      zoneType: zone.type || "",
      zoneLibelle: zone.libelle || "",
      agent: nomUtilisateur(req.user),
    });
  } else {
    emitInventaireMaj(entreprise._id, "collecte");
  }

  // `dejaBipee` est renvoyé à l'app pour qu'elle rappelle le contexte pendant
  // le comptage (« complète un bipage existant »).
  res.status(201).json({ ...collecte.toObject(), dejaBipee: deja });
});

// ===========================================
// LISTE DES COLLECTES EN COURS (reprise)
// ===========================================
/**
 * @desc    Zones en cours de collecte pour l'agent (pour reprise)
 * @route   GET /api/inventaires-collecte/en-cours/:entrepriseId
 * @access  Private
 */
const getCollectesEnCours = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;

  // Bornée par la session ACTIVE (audit 24/11/2026) : sans elle, la liste de
  // reprise de l'agent se remplirait de zones fantômes des inventaires
  // archivés, année après année.
  const session = await InventaireZoneSession.findOne({
    entreprise: entrepriseId,
    statut: "actif",
  });

  // ⚠️ `annulee` exclue : un bipage en cours supprimé depuis le suivi ne doit
  // plus apparaître dans la liste de reprise de l'agent.
  const collectes = await InventaireCollecte.find({
    entreprise: entrepriseId,
    user: req.user._id,
    status: "en_cours",
    annulee: { $ne: true },
    session: session ? session._id : null,
  }).sort({ updatedAt: -1 });

  res.json(collectes.map(collecteResume));
});

/**
 * @desc    Obtenir une collecte par ID
 * @route   GET /api/inventaires-collecte/:id
 * @access  Private
 */
const getCollecteById = asyncHandler(async (req, res) => {
  const collecte = await InventaireCollecte.findById(req.params.id).populate(
    "entreprise",
    "nomDossierDBF trigramme nomComplet cheminExportInventaire cheminBase miroirFtpInventaire",
  );

  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (
    collecte.user.toString() !== req.user._id.toString() &&
    req.user.role !== "admin"
  ) {
    res.status(403);
    throw new Error("Non autorisé");
  }

  res.json(collecte);
});

// ===========================================
// SCAN D'UN ARTICLE
// ===========================================
/**
 * @desc    Scanner un article (résout l'article + chaîne de renvois)
 * @route   POST /api/inventaires-collecte/:id/scan
 * @access  Private
 * @body    { code }
 */
const scanArticleCollecte = asyncHandler(async (req, res) => {
  const { code } = req.body;
  const startTime = Date.now();

  // Chemin CHAUD (un appel par bip) : projection — le document complet porte
  // toutes les lignes déjà bipées et grossit avec la zone, alors que seul le
  // statut compte ici. Lean : rien n'est réécrit.
  const collecte = await InventaireCollecte.findById(req.params.id)
    .select("status annulee entreprise")
    .lean();
  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (collecte.annulee) {
    res.status(400);
    throw new Error(
      "Ce bipage a été supprimé depuis le suivi — rescannez la zone pour recommencer",
    );
  }
  if (collecte.status !== "en_cours") {
    res.status(400);
    throw new Error("Cette zone est déjà déposée");
  }

  // Entreprise via le cache 60 s (document hydraté partagé, lecture seule) :
  // Mongo est un Atlas distant, ce findById coûtait un RTT à chaque bip.
  const entreprise = await getEntrepriseCachee({ id: collecte.entreprise });
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  // ⚠️ `codeScanne` est renvoyé à l'app pour qu'elle le REPOSTE au moment
  // d'ajouter la ligne : c'est la seule façon de conserver ce qui a été
  // réellement bipé jusqu'à la fiche de contrôle. Le code brut n'existe que
  // le temps de cette requête — ni `nart` ni `gencod` ne le portent, l'un
  // étant la référence interne et l'autre l'écriture du catalogue.
  const codeScanne = String(code || "").trim();

  let articleInfo = {
    nart: code,
    gencod: "",
    codeScanne,
    designation: "Article inconnu",
    isUnknown: true,
    isRenvoi: false,
    articleOriginal: null,
    chaineRenvois: null,
    nombreRenvois: 0,
  };

  // Plus de fs.existsSync préalable (synchrone sur le partage réseau, il
  // bloquait l'event loop à chaque bip) : un DBF introuvable fait échouer
  // findByCode, attrapé ici — même résultat, « article inconnu ».
  try {
    const article = await articleCacheService.findByCode(
      entreprise,
      code.trim(),
    );

    if (article) {
      const resultatRenvoi = await suivreChaineRenvois(entreprise, article);
      const articleFinal = resultatRenvoi.articleFinal;

      articleInfo = {
        nart: articleFinal.NART ? articleFinal.NART.trim() : code,
        gencod: articleFinal.GENCOD ? articleFinal.GENCOD.trim() : "",
        codeScanne,
        designation: articleFinal.DESIGN ? articleFinal.DESIGN.trim() : "",
        isUnknown: false,
        isRenvoi: resultatRenvoi.isRenvoi,
        articleOriginal: resultatRenvoi.articleOriginal,
        chaineRenvois: resultatRenvoi.chaineRenvois,
        nombreRenvois: resultatRenvoi.nombreRenvois,
      };
    }
  } catch (error) {
    console.error("Erreur recherche article:", error);
  }

  res.json({
    collecteId: collecte._id,
    articleInfo,
    _queryTime: `${Date.now() - startTime}ms`,
  });
});

// ===========================================
// LIGNES
// ===========================================
/**
 * @desc    Ajouter une ligne (après saisie de la quantité)
 * @route   POST /api/inventaires-collecte/:id/lignes
 * @access  Private
 */
const addLigneCollecte = asyncHandler(async (req, res) => {
  const {
    nart,
    gencod,
    codeScanne,
    designation,
    quantite,
    isUnknown,
    isRenvoi,
    articleOriginal,
    bipId,
    reponse,
  } = req.body;

  // RÉPONSE COMPACTE OPT-IN (phase 06, 07/12/2026). Sans `reponse:"compacte"`
  // dans le corps, la route renvoie EXACTEMENT le document complet historique
  // — les collecteurs déployés ne changent rien (le champ était déjà ignoré
  // par les versions antérieures du backend : une nouvelle app face à un
  // ancien backend reçoit la réponse complète et la traite comme avant).
  // En mode compact, la réponse se limite à { _id, status, totalArticles,
  // totalQuantite, ligne, cumulee, rejoue, rev } : la taille ne dépend plus
  // du nombre de lignes de la zone. `rev` expose le compteur `revision`
  // (phase 06 BIS) : incrémenté par TOUTE écriture des lignes (bip ici,
  // correction/suppression dans leurs routes), c'est LE détecteur de
  // divergence de l'app — les totaux seuls laissent passer deux écritures qui
  // se COMPENSENT (démontré au banc). ⚠️ Ne pas le remplacer par __v, qui
  // n'est pas monotone (une correction de quantité par save() ne le bumpe
  // pas — audit phase 06 §7). L'app garde les totaux en contrôle secondaire
  // et se resynchronise par GET /:id à la moindre divergence.
  const modeCompact = reponse === "compacte";

  // CHEMIN CHAUD (phase 03, 07/12/2026). L'ancien code relisait le document
  // COMPLET (toutes les lignes de la zone, hydratées en sous-documents
  // Mongoose) puis le réécrivait via save() : au 300ᵉ bip d'une zone, chaque
  // bip payait ~75 Ko de lecture Atlas + l'hydratation + la sérialisation —
  // un coût en O(n²) sur la zone, ET des pertes de mises à jour en cas
  // d'écritures concurrentes (deux save() parallèles, correction web pendant
  // un bip : totaux faux constatés au banc d'essai). Désormais : une lecture
  // PROJETÉE (statut, idempotence, DERNIÈRE ligne seule) puis une mise à jour
  // ATOMIQUE ($push/$inc/arrayFilters) qui renvoie le document à jour — la
  // RÉPONSE reste le document complet, à l'identique, pour les apps
  // déployées. Les règles métier sont inchangées, seules les opérations
  // Mongo le sont.
  const etat = await InventaireCollecte.findById(req.params.id)
    .select({
      status: 1,
      entreprise: 1,
      derniersBipIds: 1,
      lignes: { $slice: -1 },
    })
    .lean();
  if (!etat) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (etat.status !== "en_cours") {
    res.status(400);
    throw new Error("Cette zone est déjà déposée");
  }

  // IDEMPOTENCE PAR bipId (03/12/2026) : sur un wifi faible, la requête
  // aboutit mais la RÉPONSE se perd — l'app voyait « délai dépassé », l'agent
  // rebipait, et les deux quantités s'ADDITIONNAIENT en silence (le cumul des
  // bips consécutifs faisait une seule ligne, sans D). L'app envoie désormais
  // un identifiant unique par bip et le REJOUE tel quel à ses re-essais : un
  // bipId déjà traité renvoie l'état courant SANS rien compter. Les versions
  // d'app sans bipId gardent le comportement historique.
  const idBip = String(bipId || "").trim();
  // Réponse d'un REJEU : état courant, sans rien compter. En compact : forme
  // légère sans ligne (l'app n'ajoute rien et vérifie ses totaux).
  const repondreRejeu = async () => {
    if (modeCompact) {
      const cur = await InventaireCollecte.findById(req.params.id)
        .select("status totalArticles totalQuantite revision")
        .lean();
      return res.json({
        _id: cur._id,
        status: cur.status,
        totalArticles: cur.totalArticles,
        totalQuantite: cur.totalQuantite,
        rejoue: true,
        rev: cur.revision,
      });
    }
    return res.json(await InventaireCollecte.findById(req.params.id).lean());
  };
  if (idBip && (etat.derniersBipIds || []).includes(idBip)) {
    return repondreRejeu();
  }

  // Code réellement bipé, repli sur le gencod puis le NART pour les versions
  // de l'app déployées qui ne l'envoient pas encore (le champ reste vide
  // plutôt que de mentir, la fiche retombe alors sur l'ancien comportement).
  const brutScanne = String(codeScanne || "").trim();

  // Cumul UNIQUEMENT sur des bips CONSÉCUTIFS du même article (demande client
  // du 18/11/2026) : si un AUTRE produit a été bipé entre deux, le re-bip crée
  // une NOUVELLE ligne — la fiche de contrôle doit montrer chaque séquence de
  // comptage avec sa quantité, marquée D (l'ancien comportement fusionnait
  // tout l'historique de la zone en une ligne et le second comptage devenait
  // invisible). Le cumul consécutif reste : enchaîner deux bips du même
  // article, c'est compléter la saisie en cours, pas recompter.
  // (`$slice: -1` ne ramène que la dernière ligne : c'est la seule qui compte.)
  const derniereLigne = etat.lignes && etat.lignes.length ? etat.lignes[0] : null;
  const ligneExistante =
    derniereLigne &&
    // Écritures d'ERP tolérées (« 12345 »/« 012345 », UPC-A/EAN-13) :
    // sans ça un même article scanné deux fois crée deux lignes.
    (memeNart(derniereLigne.nart, nart) ||
      (gencod && memeCodeBarres(derniereLigne.gencod, gencod)))
      ? derniereLigne
      : null;

  const maj = { $set: {}, $inc: {}, $push: {} };
  const options = { new: true, runValidators: true };
  let nouvelleLigne = false;
  // _id de la ligne CIBLE (cumulée ou créée) : pour une création, il est
  // généré ICI afin que la projection compacte puisse récupérer EXACTEMENT la
  // ligne écrite par $elemMatch — jamais « la dernière du tableau », qui
  // n'est pas garantie sous écritures concurrentes (exigence phase 06 §6).
  let cibleLigneId = ligneExistante ? ligneExistante._id : null;

  if (ligneExistante) {
    // Cumul par $inc (et non $set de la valeur absolue) : deux bips
    // concurrents du même article s'additionnent au lieu que le second
    // écrase le premier. Le delta reproduit l'arrondi séquentiel historique.
    const nouvelleQte = round3(ligneExistante.quantite + round3(quantite));
    const delta = nouvelleQte - ligneExistante.quantite;
    maj.$inc["lignes.$[l].quantite"] = delta;
    maj.$inc.totalQuantite = delta;
    maj.$set["lignes.$[l].scannedAt"] = new Date();
    // On garde le PREMIER code bipé de la ligne : les écritures équivalentes
    // désignent le même article, et le réécrire ferait varier la fiche selon
    // l'ordre des bips. On ne le renseigne que s'il manquait.
    if (!ligneExistante.codeScanne && brutScanne) {
      maj.$set["lignes.$[l].codeScanne"] = brutScanne;
    }
    // Ciblage par _id de la ligne (et non par position) : insensible à un
    // $push concurrent entre la lecture et l'écriture.
    options.arrayFilters = [{ "l._id": ligneExistante._id }];
  } else {
    nouvelleLigne = true;
    cibleLigneId = new InventaireCollecte.base.Types.ObjectId();
    maj.$push.lignes = {
      _id: cibleLigneId,
      nart,
      gencod: gencod || "",
      codeScanne: brutScanne,
      designation: designation || "",
      quantite: round3(quantite),
      isUnknown: isUnknown || false,
      isRenvoi: isRenvoi || false,
      articleOriginal: articleOriginal || null,
      scannedAt: new Date(),
    };
    maj.$inc.totalQuantite = round3(quantite);
    maj.$inc.totalArticles = 1;
  }

  // Mémorise le bipId traité (fenêtre glissante : les 100 derniers),
  // atomiquement — l'ancien slice(-100) réécrivait le tableau entier.
  if (idBip) {
    maj.$push.derniersBipIds = { $each: [idBip], $slice: -100 };
  }
  // save() ne bumpait __v que sur une modification de TABLEAU ($push) :
  // même règle, pour que les écritures par save() d'autres chemins gardent
  // leur détection de version.
  if (nouvelleLigne || idBip) {
    maj.$inc.__v = 1;
  }
  // Compteur de révision (phase 06 BIS) : TOUTE écriture des lignes compte —
  // cumul inclus. Voir le modèle pour le pourquoi (détection de divergence de
  // l'app, __v inapte).
  maj.$inc.revision = 1;
  if (!Object.keys(maj.$push).length) delete maj.$push;
  if (!Object.keys(maj.$set).length) delete maj.$set;

  // Mise à jour conditionnée au statut ET, depuis la phase 06, à l'ABSENCE du
  // bipId : deux requêtes SIMULTANÉES portant le même bipId passaient toutes
  // deux le contrôle de pré-lecture (fenêtre de quelques ms) et comptaient
  // DEUX fois — le filtre `derniersBipIds: { $ne: idBip }` rend l'idempotence
  // atomique : une seule écriture gagne, l'autre reçoit l'état courant,
  // exactement comme un rejeu séquentiel (aucune règle métier changée).
  // `annulee` exclue : un bipage supprimé depuis le suivi ne doit plus
  // recevoir de lignes (elles seraient exclues du cumul au dépôt).
  const filtre = {
    _id: req.params.id,
    status: "en_cours",
    annulee: { $ne: true },
  };
  if (idBip) filtre.derniersBipIds = { $ne: idBip };

  // Projection du MODE COMPACT : seuls le statut, les totaux, __v et LA ligne
  // écrite (ciblée par son _id via $elemMatch) remontent de Mongo — le volume
  // récupéré ne dépend plus de la taille de la zone. En mode complet : aucune
  // projection, document entier comme toujours.
  if (modeCompact) {
    options.projection = {
      status: 1,
      entreprise: 1,
      totalArticles: 1,
      totalQuantite: 1,
      revision: 1,
      lignes: { $elemMatch: { _id: cibleLigneId } },
    };
  }

  const collecte = await InventaireCollecte.findOneAndUpdate(
    filtre,
    maj,
    options,
  ).lean();
  if (!collecte) {
    // Trois causes possibles de non-correspondance : zone déposée (règle
    // historique, 400), bipage supprimé depuis le suivi (annulee), ou bipId
    // déjà inscrit par une requête concurrente (filtre d'idempotence) — on
    // tranche par relecture et on répond comme un rejeu.
    const verif = await InventaireCollecte.findById(req.params.id)
      .select("status annulee derniersBipIds")
      .lean();
    if (verif && !verif.annulee && verif.status === "en_cours" && idBip &&
        (verif.derniersBipIds || []).includes(idBip)) {
      return repondreRejeu();
    }
    res.status(400);
    throw new Error(
      verif?.annulee
        ? "Ce bipage a été supprimé depuis le suivi — rescannez la zone pour recommencer"
        : "Cette zone est déjà déposée",
    );
  }

  if (modeCompact) {
    // Type "scan" : fréquent — débouncé côté client (identique au complet).
    emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "scan");
    // La ligne écrite, exacte (cf. $elemMatch ci-dessus). Les totaux viennent
    // des $inc — ils restent la source de vérité renvoyée à chaque bip, et le
    // client compare SES totaux aux nôtres pour détecter toute modification
    // concurrente (correction web…) et resynchroniser par GET /:id.
    // (Le « filet » de réalignement du mode complet nécessite toutes les
    // lignes : il ne s'applique qu'en mode complet — tout bip en mode complet
    // ou toute correction/suppression (calculerTotaux) répare un document
    // dont les compteurs auraient divergé par héritage.)
    return res.json({
      _id: collecte._id,
      status: collecte.status,
      totalArticles: collecte.totalArticles,
      totalQuantite: collecte.totalQuantite,
      ligne: (collecte.lignes && collecte.lignes[0]) || null,
      cumulee: !nouvelleLigne,
      rejoue: false,
      rev: collecte.revision,
    });
  }

  // Filet totaux : save() recalculait TOUT à chaque bip (calculerTotaux), ce
  // qui réparait au passage un total dérivé. On garde cette garantie : si les
  // compteurs stockés divergent de la somme des lignes (document hérité d'une
  // ancienne course d'écritures), on les réaligne — même définition que
  // calculerTotaux, et la réponse part déjà corrigée.
  const totalArticles = collecte.lignes.length;
  const totalQuantite = collecte.lignes.reduce((s, l) => s + l.quantite, 0);
  if (
    collecte.totalArticles !== totalArticles ||
    Math.abs(collecte.totalQuantite - totalQuantite) > 1e-9
  ) {
    collecte.totalArticles = totalArticles;
    collecte.totalQuantite = totalQuantite;
    await InventaireCollecte.updateOne(
      { _id: collecte._id },
      { $set: { totalArticles, totalQuantite } },
    );
  }

  // Type "scan" : fréquent (un bip par article) — le client le DÉBOUNCE avant
  // de relancer sa requête suivi-bipage.
  emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "scan");

  res.json(collecte);
});

/**
 * @desc    Modifier la quantité d'une ligne
 * @route   PUT /api/inventaires-collecte/:id/lignes/:ligneId
 * @access  Private
 */
const updateLigneCollecte = asyncHandler(async (req, res) => {
  const { quantite } = req.body;
  const { id, ligneId } = req.params;

  const collecte = await InventaireCollecte.findById(id);
  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (collecte.annulee) {
    res.status(400);
    throw new Error(
      "Ce bipage a été supprimé depuis le suivi — rescannez la zone pour recommencer",
    );
  }
  if (collecte.status !== "en_cours") {
    res.status(400);
    throw new Error("Cette zone est déjà déposée");
  }

  const ligne = collecte.lignes.id(ligneId);
  if (!ligne) {
    res.status(404);
    throw new Error("Ligne non trouvée");
  }

  ligne.quantite = round3(quantite);
  collecte.calculerTotaux();
  // Compteur de révision (phase 06 BIS) : sans lui, une correction qui en
  // COMPENSE une autre est invisible de l'app en mode compact (les totaux ne
  // bougent pas). Voir le modèle. ⚠️ Incrément ATOMIQUE ($inc envoyé par le
  // save) et non `revision = lu + 1` : l'affectation écrase la valeur d'une
  // écriture concurrente — démontré au banc (livraison 06, M1/M2 : jusqu'à
  // 9 réutilisations sur 10 courses PUT∥PUT). Repli `= 1` quand le champ
  // n'existe pas encore ($inc et $set du même chemin seraient en conflit ;
  // l'app est alors de toute façon en repli totaux).
  if (Number.isFinite(collecte.revision)) collecte.$inc("revision", 1);
  else collecte.revision = 1;
  await collecte.save();
  emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "scan");

  res.json(collecte);
});

/**
 * @desc    Supprimer une ligne
 * @route   DELETE /api/inventaires-collecte/:id/lignes/:ligneId
 * @access  Private
 */
const deleteLigneCollecte = asyncHandler(async (req, res) => {
  const { id, ligneId } = req.params;

  const collecte = await InventaireCollecte.findById(id);
  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (collecte.annulee) {
    res.status(400);
    throw new Error(
      "Ce bipage a été supprimé depuis le suivi — rescannez la zone pour recommencer",
    );
  }
  if (collecte.status !== "en_cours") {
    res.status(400);
    throw new Error("Cette zone est déjà déposée");
  }

  collecte.lignes.pull(ligneId);
  collecte.calculerTotaux();
  // Compteur de révision (phase 06 BIS) — même raison que la correction :
  // une suppression suivie d'un ajout de même quantité laisse les totaux
  // intacts, seule la révision la rend visible de l'app. Incrément ATOMIQUE
  // ($inc au save) : l'affectation `lu + 1` écrasait la valeur d'une écriture
  // concurrente (banc livraison 06, M2/M3). Repli `= 1` si le champ manque.
  if (Number.isFinite(collecte.revision)) collecte.$inc("revision", 1);
  else collecte.revision = 1;
  await collecte.save();
  emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "scan");

  res.json(collecte);
});

// ===========================================
// DÉPÔT DU FICHIER .DAT
// ===========================================
/**
 * @desc    Valider la zone : écrire "stock.dat <codeZone>" dans le dossier de dépôt
 * @route   POST /api/inventaires-collecte/:id/export
 * @access  Private
 */
const exportCollecte = asyncHandler(async (req, res) => {
  const collecte = await InventaireCollecte.findById(req.params.id).populate(
    "entreprise",
    "nomDossierDBF trigramme nomComplet cheminExportInventaire miroirFtpInventaire",
  );

  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  // Bipage SUPPRIMÉ depuis le suivi (annulee) : le déposer serait un succès
  // mensonger — ses lignes sont exclues du cumul (chargerCumulZone) et ne
  // sortiraient ni dans le .dat ni sur la fiche.
  if (collecte.annulee) {
    res.status(400);
    throw new Error(
      "Ce bipage a été supprimé depuis le suivi — rescannez la zone pour recommencer",
    );
  }
  // RE-DÉPÔT d'une zone déjà exportée : cas typique du « délai d'attente
  // dépassé » côté collecteur alors que le serveur avait fini (constaté le
  // 29/10/2026). Réécrire le même .DAT est idempotent (mêmes lignes, même
  // nom de fichier) : on refait l'export et on répond SUCCÈS au lieu d'un 400
  // qui laissait l'agent coincé devant « zone déjà déposée ».
  const redepot = collecte.status === "exporte";
  if (collecte.lignes.length === 0) {
    res.status(400);
    throw new Error("La zone est vide");
  }

  const resultat = await effectuerDepot(collecte, collecte.entreprise, res, {
    observation: req.body?.observation,
    redepot,
  });

  // Message : un complément (zone déjà bipée) doit être annoncé comme tel —
  // l'agent doit voir que son comptage s'est AJOUTÉ et non substitué.
  const ajoute = !redepot && (resultat.cumul?.anterieures || 0) > 0;
  res.json({
    message: redepot
      ? "Zone déjà déposée — fichier réécrit"
      : ajoute
        ? `Bipages ajoutés à la zone (${resultat.cumul.lignes} article(s) au total)`
        : "Zone déposée avec succès",
    ajoute,
    collecte: collecteResume(collecte),
    fichier: resultat,
  });
});

/**
 * CŒUR DU DÉPÔT d'une collecte — partagé par le dépôt EN LIGNE
 * (`exportCollecte`) et le dépôt HORS LIGNE (`depotHorsLigne`) : écrit le
 * .DAT sur le partage, pousse le miroir FTP (sans attendre), passe la
 * collecte en « exporte » et coche la phase bipage de la zone sur la session.
 * `entreprise` = doc (ou sous-doc peuplé) portant trigramme +
 * cheminExportInventaire. Lève avec `res.status(400)` posé en cas d'échec
 * d'écriture (même contrat qu'avant l'extraction).
 * @returns le bloc `fichier` de la réponse (nom, chemin, dossier, mode…).
 */
const effectuerDepot = async (
  collecte,
  entreprise,
  res,
  { observation, redepot = false } = {},
) => {
  // Dossier de dépôt (en prod : montage ; en dev : session active sinon repli)
  const { dossier: dossierBase, mode, session } = await resoudreDossierDepot(
    entreprise,
  );

  // CUMUL DE LA ZONE : le .DAT déposé porte TOUT ce qui a été bipé dans cette
  // zone — les collectes déjà déposées (re-bipage par un second agent, cf.
  // demande client du 10/11/2026) PLUS celle-ci. Sans ce cumul, le fichier
  // écrase le précédent (même nom « stock.dat <zone> ») et la fiche de contrôle
  // régénérée ne porterait plus que les derniers bipages.
  // `collecteCourante` est placée en dernier et n'est jamais comptée deux fois,
  // y compris au RE-DÉPÔT (elle est alors déjà « exporte »).
  const cumul = await chargerCumulZone({
    entrepriseId: collecte.entreprise?._id || collecte.entreprise,
    sessionId: session ? session._id : collecte.session || null,
    zoneCode: collecte.zoneCode,
    zoneType: collecte.zoneType,
    collecteCourante: collecte,
  });
  const contenu = genererContenuFichier(cumul.lignes);

  // Dépôt À LA RACINE du dossier de l'inventaire : c'est là que l'équipe ouvre
  // le dossier et s'attend à voir ses .DAT. (Le dépôt dans un sous-dossier par
  // emplacement, en place du 03/08 au 21/08/2026, rendait les fichiers
  // invisibles pour qui regardait la racine.)
  const dossier = dossierBase;
  const nomFichier = nomFichierZone(collecte.zoneCode, collecte.zoneType);

  try {
    if (!fs.existsSync(dossier)) {
      fs.mkdirSync(dossier, { recursive: true });
    }
  } catch (error) {
    res.status(400);
    throw new Error(
      `Impossible d'accéder au dossier de dépôt : ${dossier}. Vérifiez les droits d'accès. (${error.message})`,
    );
  }

  const cheminFichier = path.join(dossier, nomFichier);

  try {
    fs.writeFileSync(cheminFichier, contenu, "utf8");
  } catch (error) {
    res.status(400);
    throw new Error(`Impossible d'écrire le fichier : ${error.message}`);
  }

  // Copie MIROIR sur le FTPS robot-documents (inventaire/<TRIG>/<slug>/
  // <EMPLACEMENT>/stock.dat <code>), le dossier de référence de l'inventaire.
  // Nom FINAL directement (sans le suffixe d'emplacement que le watcher
  // retirera côté partage) → le retraitement par l'agent écrase le même
  // fichier, pas de doublon.
  // ⚠️ SANS await : la réponse au collecteur ne doit JAMAIS dépendre du FTP
  // (connexion TLS + ensureDir, et jusqu'à 2 × 15 s si le serveur ne répond
  // pas → « délai d'attente dépassé » sur l'app alors que le dépôt avait
  // réussi). Le service logge lui-même les échecs et ne rejette jamais.
  if (
    session &&
    (session.dossierSlug || session.nom) &&
    miroirInventaireActif(entreprise)
  ) {
    void deposerFichierInventaireFtp(
      entreprise.trigramme,
      session.dossierSlug || session.nom,
      emplacementDir(collecte.zoneType),
      `stock.dat ${String(collecte.zoneCode || "").trim().replace(/[\\/:*?"<>|]/g, "_")}`,
      Buffer.from(contenu, "utf8"),
    );
  }

  // RÉALIGNEMENT AU DÉPÔT (phase 06 BIS §2) : les compteurs stockés
  // n'alimentent ni le .dat ni les écarts (toujours recalculés des lignes),
  // mais le suivi bipage et le récap les AFFICHENT. Le mode compact du bip ne
  // porte plus le filet de réalignement du mode complet : un document hérité
  // de compteurs faux (ancienne course d'écritures) est donc réaligné ICI,
  // une fois pour toutes — le doc complet est déjà en mémoire, même règle
  // que calculerTotaux, aucune collecte ne se dépose avec des totaux faux.
  collecte.calculerTotaux();
  collecte.status = "exporte";
  collecte.fichierExport = nomFichier;
  collecte.cheminExport = cheminFichier;
  collecte.modeExport = mode;
  // Au re-dépôt, l'horodatage d'origine est conservé : c'est lui que le suivi
  // bipage utilise pour le temps de collecte (un retry des minutes plus tard
  // fausserait la durée).
  if (!redepot || !collecte.exportedAt) collecte.exportedAt = new Date();
  // Observation facultative saisie par l'agent dans la modale de dépôt du
  // collecteur ; elle remonte telle quelle dans l'écran « Suivi bipage ».
  if (observation !== undefined) {
    collecte.observationAgent = String(observation || "").trim();
  }
  if (session) {
    collecte.session = session._id;
    collecte.sessionNom = session.nom;
  }
  await collecte.save();

  // Le dépôt VAUT la phase « bipage » de la zone (demande client 29/10/2026) :
  // elle est cochée sur la session d'inventaire, créditée à l'agent de la
  // collecte — plus besoin de scanner le coupon pour cette phase. L'inverse
  // (« Recommencer la zone ») remet déjà `bipage.fait = false`. Match
  // code + emplacement d'abord (un même code peut exister aux deux), repli
  // code seul (collectes/zones sans type).
  // BIPAGE ⇒ PAPILLONNAGE (16/11/2026) : une zone bipée est forcément
  // papillonnée, le papillonnage est coché avec le même crédit.
  if (session) {
    const norm = (s) => String(s || "").trim().toUpperCase();
    const zone =
      session.zones.find(
        (z) =>
          norm(z.code) === norm(collecte.zoneCode) &&
          norm(z.type) === norm(collecte.zoneType),
      ) || session.zones.find((z) => norm(z.code) === norm(collecte.zoneCode));
    if (zone && (!zone.bipage?.fait || !zone.papillonnage?.fait)) {
      const credit = {
        fait: true,
        at: new Date(),
        by: collecte.user || null,
        agents: collecte.user ? [collecte.user] : [],
        saisiPar: collecte.user || null,
      };
      if (!zone.bipage?.fait) zone.bipage = credit;
      if (!zone.papillonnage?.fait) zone.papillonnage = { ...credit };
      session.markModified("zones");
      await session.save();
    }
  }

  // Temps réel : dépôt = la zone sort des « en cours », la phase bipage vient
  // d'être cochée — le mur se met à jour immédiatement.
  emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "depot");

  return {
    nom: nomFichier,
    chemin: cheminFichier,
    dossier,
    mode, // "session" (impression auto) ou "annee" (repli)
    sessionNom: session ? session.nom : "",
    // Ce que CET agent a compté…
    lignes: collecte.lignes.length,
    totalQuantite: collecte.totalQuantite,
    // …et ce que porte réellement le fichier / la fiche de contrôle (cumul de
    // la zone quand elle a été bipée en plusieurs fois).
    cumul: {
      collectes: cumul.collectes,
      anterieures: cumul.anterieures,
      lignes: cumul.lignes.length,
      quantite: cumul.totalQuantite,
      agents: cumul.agents,
    },
  };
};

// ===========================================
// MODE HORS LIGNE (collecteur sans réseau)
// ===========================================

/**
 * @desc    CATALOGUE ARTICLES COMPACT pour le mode hors ligne du collecteur :
 *          une ligne texte par article `NART|GENCOD|GENDOUBL|DESIGN`, importée
 *          dans la base SQLite locale de l'app (l'image de la base articles
 *          que l'agent télécharge AVANT de passer hors ligne). ~90 000 lignes
 *          chez QC ≈ 5 Mo — lu depuis le cache articles, jamais du DBF direct.
 * @route   GET /api/inventaires-collecte/catalogue-offline/:entrepriseId
 * @access  Private (collecteur, protect seul comme le reste du routeur mobile)
 */
const getCatalogueOffline = asyncHandler(async (req, res) => {
  const entreprise = await Entreprise.findById(req.params.entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  await articleCacheService.preload(entreprise).catch(() => {});
  const acache = await articleCacheService.getArticles(entreprise);

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  const morceaux = [];
  for (const rec of acache.records) {
    const nart = String(rec.NART || "").trim();
    if (!nart) continue;
    // Le « | » est le séparateur : il n'apparaît pas dans ces champs DBF,
    // mais on nettoie par sécurité (une désignation corrompue ne doit pas
    // décaler les colonnes de toute la base locale).
    const champ = (v) => String(v || "").trim().replace(/\|/g, "/");
    morceaux.push(
      `${champ(nart)}|${champ(rec.GENCOD)}|${champ(rec.GENDOUBL)}|${champ(rec.DESIGN)}`,
    );
  }
  res.send(morceaux.join("\n"));
});

/**
 * @desc    DÉPÔT HORS LIGNE : une zone bipée sans réseau, enregistrée sur le
 *          collecteur puis renvoyée ici à la reconnexion. Crée la collecte
 *          (déjà terminée) et effectue le MÊME dépôt que le flux en ligne
 *          (.DAT partage + miroir FTP + phase bipage cochée). Idempotent par
 *          `offlineId` (généré par l'app) : un retry réseau du même fichier
 *          ne crée pas de doublon.
 * @route   POST /api/inventaires-collecte/depot-horsligne
 * @body    { entrepriseId, offlineId, zoneCode, zoneType?, observation?,
 *            lignes: [{ nart, gencod, codeScanne?, designation, quantite,
 *            isUnknown, isRenvoi, scannedAt? }], termineAt? }
 * @access  Private (collecteur)
 */
const depotHorsLigne = asyncHandler(async (req, res) => {
  const {
    entrepriseId,
    offlineId,
    zoneCode,
    zoneType = "",
    observation,
    lignes,
  } = req.body || {};

  const entreprise = await Entreprise.findById(entrepriseId).select(
    "nomDossierDBF trigramme nomComplet cheminExportInventaire miroirFtpInventaire",
  );
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }
  const code = String(zoneCode || "").trim();
  if (!code) {
    res.status(400);
    throw new Error("Code de zone requis");
  }
  if (!Array.isArray(lignes) || lignes.length === 0) {
    res.status(400);
    throw new Error("La zone est vide");
  }

  // Session active — chargée tôt : elle borne AUSSI le dédoublonnage
  // `offlineId` ci-dessous (audit 24/11/2026). Les collectes archivées restant
  // en base, un offlineId réutilisé par l'app d'une année sur l'autre
  // (compteur local réinitialisé, restauration…) avalerait sinon un dépôt
  // légitime en silence — « Zone déjà reçue » alors que rien n'a été compté.
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  // Déjà reçu (retry réseau) : on répond succès sans recréer quoi que ce soit.
  const idOffline = String(offlineId || "").trim();
  if (idOffline) {
    const existante = await InventaireCollecte.findOne({
      entreprise: entreprise._id,
      offlineId: idOffline,
      session: session ? session._id : null,
    });
    if (existante) {
      return res.json({
        message: "Zone déjà reçue",
        dejaRecue: true,
        collecte: collecteResume(existante),
      });
    }
  }

  // Zone du référentiel (libellé + type exact) — recherche tolérante à la
  // casse, comme le watcher. Une zone inconnue n'est PAS bloquante : le .DAT
  // partira quand même, le watcher la classera en zone_non_trouvee.
  const rxCode = new RegExp(`^${escapeRegex(code)}$`, "i");
  const type = String(zoneType || "").trim();
  const zone =
    (type &&
      (await Zone.findOne({
        entreprise: entreprise._id,
        code: rxCode,
        type: new RegExp(`^${escapeRegex(type)}$`, "i"),
      }))) ||
    (await Zone.findOne({ entreprise: entreprise._id, code: rxCode }));

  // Même règle qu'en ligne : une zone déjà déposée n'est pas un refus, la
  // collecte hors ligne devient un COMPLÉMENT et le .DAT portera le cumul.
  const dejaOffline = await etatZoneDejaBipee({
    entrepriseId: entreprise._id,
    sessionId: session ? session._id : null,
    zoneCode: zone ? zone.code : code,
    zoneType: zone ? zone.type || "" : type,
  });

  const collecte = new InventaireCollecte({
    entreprise: entreprise._id,
    nomDossierDBF: entreprise.nomDossierDBF,
    user: req.user._id,
    session: session ? session._id : null,
    sessionNom: session ? session.nom : "",
    zoneCode: zone ? zone.code : code,
    zoneType: zone ? zone.type || "" : type,
    zoneLibelle: zone ? zone.libelle || "" : "",
    estComplement: !!dejaOffline,
    complementDe: dejaOffline ? dejaOffline.premiereId : null,
    offlineId: idOffline,
    lignes: lignes.map((l) => ({
      // Le schéma exige un nart : pour un article inconnu du catalogue local,
      // on retombe sur le code scanné (même convention que le flux en ligne).
      nart: String(l.nart || l.gencod || "").trim(),
      gencod: String(l.gencod || "").trim(),
      // Code réellement bipé, résolu en local par l'app hors ligne. Vide pour
      // les versions déployées qui ne l'envoient pas encore.
      codeScanne: String(l.codeScanne || "").trim(),
      designation: String(l.designation || "").trim(),
      quantite: Math.max(0, round3(l.quantite)),
      isUnknown: !!l.isUnknown,
      isRenvoi: !!l.isRenvoi,
      scannedAt: l.scannedAt ? new Date(l.scannedAt) : new Date(),
    })),
  });
  collecte.calculerTotaux();
  await collecte.save();

  const fichier = await effectuerDepot(collecte, entreprise, res, {
    observation,
  });

  // `ajoute` : la zone était déjà bipée, ce comptage s'y est AJOUTÉ. Hors ligne
  // l'app ne pouvait pas le savoir au moment du bipage (aucun réseau) : elle
  // l'annonce à la synchronisation.
  const ajouteOffline = (fichier.cumul?.anterieures || 0) > 0;
  res.json({
    message: ajouteOffline
      ? `Bipages ajoutés à la zone ${collecte.zoneCode} (${fichier.cumul.lignes} article(s) au total)`
      : "Zone hors ligne déposée avec succès",
    ajoute: ajouteOffline,
    zoneConnue: !!zone,
    collecte: collecteResume(collecte),
    fichier,
  });
});

// ===========================================
// RÉCAP PAR ZONE (session active) + ÉCARTS
// ===========================================
/**
 * @desc    Récapitulatif de la session d'inventaire ACTIVE, regroupé par zone.
 *          Pour chaque article bipé : écart = quantité bipée − stock théorique
 *          (stock théorique = S1+S2+S3+S4+S5 lu dans le DBF via le cache).
 *          Un même article bipé dans plusieurs zones est compté par zone.
 * @route   GET /api/inventaires-collecte/recap-zones/:entrepriseId
 * @access  Private/Admin
 */
const getRecapZones = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  // Session d'inventaire active (peut ne pas exister : on renvoie alors une
  // structure vide mais valide).
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  // Calcul des écarts par zone — EXTRAIT dans `services/ecartsZonesService.js`
  // (`calculerEcartsZones`), partagé avec le BILAN DE CLÔTURE : le récap à
  // l'écran et le bilan archivé doivent raconter exactement les mêmes chiffres.
  const { zones } = await calculerEcartsZones(entreprise, session);

  // `resume=1` : le tableau de bord ne veut que les totaux par zone. Le calcul
  // est le MÊME (une seule vérité sur les écarts), on n'allège que la réponse —
  // les lignes détaillées et le regroupement par fournisseur pèsent lourd et ne
  // servent qu'à l'écran Récap par zone.
  if (req.query.resume === "1") {
    const totauxResume = zones.reduce(
      (acc, z) => {
        acc.totalArticles += z.totalArticles;
        acc.totalQteBipee += z.totalQteBipee;
        acc.totalStockTheorique += z.totalStockTheorique;
        acc.totalEcart += z.totalEcart;
        acc.totalEcartXpf += z.totalEcartXpf;
        acc.nbEcarts += z.nbEcarts;
        return acc;
      },
      {
        totalZones: zones.length,
        totalArticles: 0,
        totalQteBipee: 0,
        totalStockTheorique: 0,
        totalEcart: 0,
        totalEcartXpf: 0,
        nbEcarts: 0,
      },
    );

    return res.json({
      session: session
        ? { _id: session._id, nom: session.nom, statut: session.statut }
        : null,
      // Classées sur l'AMPLEUR du désordre (Σ|écart| par ligne), pas sur le
      // net : une zone à −100 000 F et +100 000 F a un net nul et serait
      // classée dernière alors que c'est l'une des plus problématiques.
      zones: zones
        .map(({ lignes, ...z }) => z)
        .sort((a, b) => b.ecartAbsXpf - a.ecartAbsXpf),
      totaux: totauxResume,
    });
  }

  // Regroupement alternatif PAR FOURNISSEUR (toutes zones confondues).
  // Chaque ligne garde une référence à sa zone d'origine.
  const fournMap = new Map();
  zones.forEach((z) => {
    z.lignes.forEach((l) => {
      const code = l.fourn || "(sans fournisseur)";
      if (!fournMap.has(code)) {
        fournMap.set(code, { fourn: code, lignes: [] });
      }
      fournMap.get(code).lignes.push({ ...l, zoneCode: z.zoneCode });
    });
  });
  const fournisseurs = Array.from(fournMap.values())
    .map((f) => {
      const totalQteBipee = f.lignes.reduce((s, l) => s + l.qteBipee, 0);
      const totalStockTheorique = f.lignes.reduce(
        (s, l) => s + l.stockTheorique,
        0,
      );
      const totalEcart = f.lignes.reduce((s, l) => s + l.ecart, 0);
      const totalEcartXpf = f.lignes.reduce((s, l) => s + l.ecartXpf, 0);
      const nbEcarts = f.lignes.filter((l) => l.ecart !== 0).length;
      return {
        ...f,
        totalArticles: f.lignes.length,
        totalQteBipee,
        totalStockTheorique,
        totalEcart,
        totalEcartXpf,
        nbEcarts,
      };
    })
    .sort((a, b) => a.fourn.localeCompare(b.fourn));

  // Totaux globaux
  const totaux = zones.reduce(
    (acc, z) => {
      acc.totalArticles += z.totalArticles;
      acc.totalQteBipee += z.totalQteBipee;
      acc.totalStockTheorique += z.totalStockTheorique;
      acc.totalEcart += z.totalEcart;
      acc.totalEcartXpf += z.totalEcartXpf;
      acc.nbEcarts += z.nbEcarts;
      return acc;
    },
    {
      totalZones: zones.length,
      totalFournisseurs: fournisseurs.length,
      totalArticles: 0,
      totalQteBipee: 0,
      totalStockTheorique: 0,
      totalEcart: 0,
      totalEcartXpf: 0,
      nbEcarts: 0,
    },
  );

  res.json({
    entreprise: {
      _id: entreprise._id,
      trigramme: entreprise.trigramme,
      nomComplet: entreprise.nomComplet,
      nomDossierDBF: entreprise.nomDossierDBF,
    },
    session: session
      ? { _id: session._id, nom: session.nom, statut: session.statut }
      : null,
    zones,
    fournisseurs,
    totaux,
  });
});

// Nettoie un code zone pour en faire un nom de fichier valide.
const sanitizeFileName = (s) =>
  String(s || "zone").replace(/[\\/:*?"<>|]/g, "_").slice(0, 60);

// ===========================================
// PDF RÉCAP D'UNE ZONE (même moteur que la feuille de contrôle)
// ===========================================
/**
 * @desc    Génère le PDF "fiche de contrôle" d'UNE zone de la session active.
 *          Réutilise ficheControleService (construireLignes + ecrirePDF) pour
 *          un rendu IDENTIQUE aux fiches de contrôle. Une zone à la fois.
 * @route   GET /api/inventaires-collecte/recap-zones/:entrepriseId/pdf
 * @query   zoneCode (obligatoire)
 * @access  Private/Admin
 */
const getRecapZonePdf = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;
  const { zoneCode } = req.query;

  if (!zoneCode) {
    res.status(400);
    throw new Error("Paramètre zoneCode obligatoire.");
  }

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });

  const filtreCollecte = {
    entreprise: entreprise._id,
    session: session ? session._id : null,
    zoneCode,
    annulee: { $ne: true },
  };

  const collectes = await InventaireCollecte.find(filtreCollecte)
    .sort({
      updatedAt: 1,
    })
    // L'en-tête « BIPÉ PAR » de la fiche a besoin de l'identité des agents.
    .populate("user", "nom prenom email");

  if (!collectes.length) {
    res.status(404);
    throw new Error("Aucune collecte pour cette zone.");
  }

  try {
    await articleCacheService.preload(entreprise);
  } catch (e) {
    // tolérant
  }

  // Lignes au format attendu par construireLignes ({ code, quantite }).
  // Depuis le 18/11/2026 la fusion CONSERVE chaque séquence de comptage
  // (inventaireCumulService) : un article recompté sort en plusieurs lignes,
  // marquées D sur la fiche — même rendu que la fiche du watcher.
  let zoneLibelle = "";
  let zoneType = "";
  for (const collecte of collectes) {
    zoneLibelle = zoneLibelle || collecte.zoneLibelle || "";
    zoneType = zoneType || collecte.zoneType || "";
  }
  const { lignes: lignesCumulees, agents } =
    fusionnerLignesCollectes(collectes);
  const lignesDat = lignesCumulees.map((ligne) => ({
    code: ligne.gencod || ligne.nart || "",
    quantite: parseFloat(ligne.quantite) || 0,
    // Bipage d'AJOUT : même annotation « AJ » que la fiche du watcher.
    estAjout: !!ligne.estAjout,
  }));

  const { rows } = await construireLignes(entreprise, lignesDat);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "recap-zone-"));
  const outPath = path.join(
    tmpDir,
    `fiche_${sanitizeFileName(zoneCode)}.pdf`,
  );

  await ecrirePDF({
    header: {
      zoneCode,
      zoneType,
      zoneLibelle,
      date: new Date(),
      // Tous les agents du cumul de la zone (re-bipage : les deux noms).
      bipePar: (agents || []).join(" / "),
    },
    rows,
    outPath,
  });

  res.setHeader("Content-Type", "application/pdf");
  res.setHeader(
    "Content-Disposition",
    `inline; filename="fiche_zone_${sanitizeFileName(zoneCode)}.pdf"`,
  );
  const stream = fs.createReadStream(outPath);
  stream.pipe(res);
  stream.on("close", () => {
    fs.rm(tmpDir, { recursive: true, force: true }, () => {});
  });
});

// ===========================================
// ANNULER UNE COLLECTE
// ===========================================
/**
 * @desc    Annuler/Supprimer une collecte en cours
 * @route   DELETE /api/inventaires-collecte/:id
 * @access  Private
 */
const deleteCollecte = asyncHandler(async (req, res) => {
  const collecte = await InventaireCollecte.findById(req.params.id);
  if (!collecte) {
    res.status(404);
    throw new Error("Collecte non trouvée");
  }
  if (collecte.user.toString() !== req.user._id.toString()) {
    res.status(403);
    throw new Error("Non autorisé");
  }

  await InventaireCollecte.deleteOne({ _id: collecte._id });
  emitInventaireMaj(collecte.entreprise?._id || collecte.entreprise, "collecte");
  res.json({ message: "Collecte supprimée" });
});

// ===========================================
// ACTIONS SUR UN BIPAGE DEPUIS LE SUIVI (01/12/2026)
// ===========================================
// Les LigneBipage d'une zone ne sont PAS rattachées à une collecte : elles
// sont régénérées depuis le CUMUL des collectes déposées de la zone (dépôt →
// .dat → watcher). Toute action « par bipage » (suppression, mise à 0) passe
// donc par une RECOMPOSITION de la zone : réécrire le .dat avec le cumul
// restant (l'agent d'impression le retraitera et régénérera la fiche — SANS
// l'imprimer, demande client du 02/12/2026 : elle repasse « À imprimer » sur
// l'écran Fiches de contrôle) ET régénérer immédiatement les LigneBipage en
// base — le Détail des bipages et la feuille d'écarts n'attendent pas le
// passage de l'agent.

/**
 * Recompose une zone après qu'une collecte a été annulée ou (dé)mise à 0 :
 *  - cumul restant NON VIDE → réécrit le .dat (même nom que le dépôt),
 *    régénère les LigneBipage (même construction que le watcher) et repasse la
 *    fiche « À imprimer » (sans impression automatique) ;
 *  - cumul VIDE (plus aucune collecte, ou que des annulées) → supprime les
 *    LigneBipage et la fiche du collecteur, efface les fichiers .dat/PDF et
 *    remet la phase bipage de la zone à zéro.
 * ⚠️ Ne touche JAMAIS aux comptages importés (proforma / Excel) de la zone :
 * ils ne vivent pas dans les collectes et gardent leur propre fiche.
 */
const recomposerZoneCollecteur = async (entreprise, session, zoneCode, zoneType) => {
  const code = String(zoneCode || "").trim();
  const type = String(zoneType || "").trim();
  // Clé logique des lignes/fiche du collecteur — celle que pose le watcher
  // (`<EMPLACEMENT>/stock.dat <code>`). Match insensible à la casse : le
  // watcher écrit le code RÉSOLU de la fiche de zone, la collecte porte celui
  // du scan.
  const rxLogical = new RegExp(
    `^${escapeRegex(emplacementDir(type))}/stock\\.dat ${escapeRegex(code)}$`,
    "i",
  );
  const logicalName = `${emplacementDir(type)}/stock.dat ${code}`;

  const slug = session.dossierSlug || session.nom;
  const base = slug
    ? getInventaireDirs(slug, racineInventaire(session.destination, entreprise))
        .base
    : "";

  const cumul = await chargerCumulZone({
    entrepriseId: entreprise._id,
    sessionId: session._id,
    zoneCode: code,
    zoneType: type,
  });

  const avertissements = [];
  const tryUnlink = (p) => {
    try {
      if (p && fs.existsSync(p)) fs.unlinkSync(p);
    } catch (err) {
      avertissements.push(`${p} : ${err.message}`);
    }
  };

  if (cumul.lignes.length) {
    const contenu = genererContenuFichier(cumul.lignes);
    // a) .dat réécrit comme un dépôt (nom de dépôt à la racine) : le watcher le
    //    retraite (mtime changé), range et régénère la fiche PDF — sans
    //    l'imprimer (réédition, cf. watcher).
    if (base) {
      try {
        if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });
        fs.writeFileSync(
          path.join(base, nomFichierZone(code, type)),
          contenu,
          "utf8",
        );
        // Le .dat déjà RANGÉ par le watcher est réécrit aussi : sans ça, deux
        // contenus différents coexisteraient le temps du retraitement.
        const range = path.join(base, emplacementDir(type), `stock.dat ${code}`);
        if (fs.existsSync(range)) fs.writeFileSync(range, contenu, "utf8");
      } catch (err) {
        avertissements.push(`Écriture .dat impossible : ${err.message}`);
      }
    }
    // Miroir FTP best-effort, même convention que le dépôt (jamais bloquant).
    if (slug && miroirInventaireActif(entreprise)) {
      void deposerFichierInventaireFtp(
        entreprise.trigramme,
        slug,
        emplacementDir(type),
        `stock.dat ${code.replace(/[\\/:*?"<>|]/g, "_")}`,
        Buffer.from(contenu, "utf8"),
      );
    }

    // b) LigneBipage régénérées IMMÉDIATEMENT (même construction que le
    //    watcher : codeScanne d'abord, agent par ligne).
    const lignesDat = [];
    const lignesSource = [];
    for (const l of cumul.lignes) {
      const codeLigne =
        (l.codeScanne && String(l.codeScanne).trim()) ||
        (l.nart && String(l.nart).trim()) ||
        String(l.gencod || "").trim();
      if (!codeLigne) continue;
      lignesSource.push(l);
      lignesDat.push({
        code: codeLigne,
        quantite: Number(l.quantite) || 0,
        // Bipage d'AJOUT (collecte estComplement) : « AJ » sur la fiche.
        estAjout: !!l.estAjout,
      });
    }
    const { rows, stats } = await construireLignes(entreprise, lignesDat);
    await LigneBipage.deleteMany({
      session: session._id,
      datFileName: rxLogical,
    });
    if (rows.length) {
      await LigneBipage.insertMany(
        rows.map((r) => ({
          entreprise: entreprise._id,
          session: session._id,
          datFileName: logicalName,
          zoneCode: code,
          zoneType: type,
          ordre: r.n,
          eanArticle: r.code,
          codeScanne: r.codeScanne || r.code,
          qteScan: r.qte,
          nart: r.nart === "-" ? "" : r.nart,
          gencod: r.gencod || "",
          designation: r.designation,
          observation: "",
          stock: typeof r.stock === "number" ? r.stock : null,
          found: !r.nonTrouve,
          source: "dat",
          sourceRef: `stock.dat ${code}`,
          estAjout: !!r.estAjout,
          agentNom: lignesSource[r.n - 1]?.agentNom || "",
        })),
      );
    }
    // c) Fiche : stats recalées, et la fiche REPASSE « À imprimer » sur
    //    l'écran Fiches de contrôle — SANS réimpression automatique (demande
    //    client du 02/12/2026 : mise à 0 / suppression ne déclenchent plus
    //    l'imprimante ; le retraitement du .dat régénère le PDF sans
    //    l'imprimer, cf. watcher, et l'utilisateur imprime à la demande).
    await FicheControle.updateMany(
      { session: session._id, datFileName: rxLogical },
      {
        $set: {
          stats: stats || {},
          bipePar: (cumul.agents || []).join(" / "),
          printed: false,
          printedAt: null,
          impressionAutoSautee: true,
        },
      },
    );
    return { lignes: rows.length, zoneVidee: false, avertissements };
  }

  // Cumul VIDE : plus aucun comptage collecteur sur la zone.
  await LigneBipage.deleteMany({ session: session._id, datFileName: rxLogical });
  const fiches = await FicheControle.find({
    session: session._id,
    datFileName: rxLogical,
  });
  if (base) {
    tryUnlink(path.join(base, nomFichierZone(code, type)));
    tryUnlink(path.join(base, emplacementDir(type), `stock.dat ${code}`));
    for (const f of fiches) {
      if (f.pdfPath) tryUnlink(f.pdfPath);
      if (f.pdfFileName)
        tryUnlink(path.join(base, emplacementDir(type), path.basename(f.pdfFileName)));
    }
  }
  await FicheControle.deleteMany({
    session: session._id,
    datFileName: rxLogical,
  });
  // La phase bipage retombe (le dépôt l'avait cochée) — papillonnage conservé,
  // même règle que « Recommencer la zone ».
  const norm = (s) => String(s || "").trim().toUpperCase();
  const zone =
    session.zones.find(
      (z) => norm(z.code) === norm(code) && norm(z.type) === norm(type),
    ) || session.zones.find((z) => norm(z.code) === norm(code));
  if (zone?.bipage?.fait) {
    zone.bipage = { fait: false, at: null, by: null, agents: [] };
    session.markModified("zones");
    await session.save();
  }
  return { lignes: 0, zoneVidee: true, avertissements };
};

/** Collecte + session active validées pour une action du Suivi bipage. */
const chargerCollectePourAction = async (req, res) => {
  const entreprise = await Entreprise.findById(req.params.entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }
  const collecte = await InventaireCollecte.findById(req.params.id);
  if (
    !collecte ||
    String(collecte.entreprise) !== String(entreprise._id)
  ) {
    res.status(404);
    throw new Error("Bipage introuvable");
  }
  // Borné à l'inventaire ACTIF : retoucher le comptage d'une session archivée
  // fausserait un historique déjà clos (bilans, localisation inventaire).
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session || String(collecte.session || "") !== String(session._id)) {
    res.status(400);
    throw new Error(
      "Seuls les bipages de l'inventaire actif peuvent être modifiés.",
    );
  }
  return { entreprise, collecte, session };
};

/**
 * @desc    SUPPRIMER un bipage : la collecte est marquée annulée (le suivi
 *          garde la trace, comme « Recommencer la zone ») et la zone est
 *          recomposée sans elle — ses lignes disparaissent du Détail des
 *          bipages et du calcul des écarts. Supprimer un COMPLÉMENT (bipage
 *          d'ajout) ne retire que ses propres lignes ; supprimer la dernière
 *          collecte vide la zone (fiche et fichiers retirés, phase bipage
 *          remise à zéro). Les imports (proforma / Excel) ne sont pas touchés.
 * @route   DELETE /api/inventaires-collecte/suivi-bipage/:entrepriseId/:id
 * @access  Private (module inventaire, write)
 */
const supprimerBipageCollecte = asyncHandler(async (req, res) => {
  const { entreprise, collecte, session } = await chargerCollectePourAction(
    req,
    res,
  );
  if (collecte.annulee) {
    res.status(400);
    throw new Error("Ce bipage est déjà supprimé.");
  }

  // OUVERTURE VIDE (zone ouverte par erreur, aucun article bipé, jamais
  // déposée) : suppression RÉELLE plutôt que marquage `annulee` — la trace
  // « annulé » ne vaut que pour du travail fait, et une ouverture fantôme
  // resterait sinon visible à jamais dans le suivi bipage. Rien à recomposer :
  // elle n'a alimenté ni .dat, ni lignes, ni écarts. Si le collecteur la
  // tient encore ouverte, son prochain bip recevra « Collecte non trouvée ».
  if (collecte.status === "en_cours" && collecte.lignes.length === 0) {
    await InventaireCollecte.deleteOne({ _id: collecte._id });
    emitInventaireMaj(entreprise._id, "depot");
    return res.json({
      message: `Ouverture supprimée — la zone ${collecte.zoneCode} est libérée (aucun article n'avait été bipé, aucune trace conservée).`,
      zoneCode: collecte.zoneCode,
      zoneType: collecte.zoneType,
      lignes: 0,
      zoneVidee: false,
      avertissements: [],
    });
  }

  const etaitDeposee = collecte.status === "exporte";
  collecte.annulee = true;
  collecte.annuleeAt = new Date();
  collecte.annuleePar = req.user._id;
  await collecte.save();

  // Une collecte encore EN COURS n'a jamais alimenté le .dat ni les lignes :
  // l'annuler suffit (elle sort du suivi des zones ouvertes).
  const recomposition = etaitDeposee
    ? await recomposerZoneCollecteur(
        entreprise,
        session,
        collecte.zoneCode,
        collecte.zoneType,
      )
    : { lignes: 0, zoneVidee: false, avertissements: [] };

  emitInventaireMaj(entreprise._id, "depot");
  res.json({
    message: !etaitDeposee
      ? `Bipage en cours supprimé — la zone ${collecte.zoneCode} est libérée.`
      : recomposition.zoneVidee
        ? `Bipage supprimé — la zone ${collecte.zoneCode} n'a plus de comptage collecteur (fiche retirée, bipage à refaire).`
        : `Bipage${collecte.estComplement ? " d'ajout" : ""} supprimé — la zone ${collecte.zoneCode} a été recomposée (${recomposition.lignes} ligne${recomposition.lignes > 1 ? "s" : ""}, fiche régénérée — imprimable depuis l'écran Fiches de contrôle).`,
    zoneCode: collecte.zoneCode,
    zoneType: collecte.zoneType,
    ...recomposition,
  });
});

/**
 * @desc    METTRE À 0 un bipage (ou le rétablir) : ses lignes RESTENT dans le
 *          Détail des bipages et la feuille d'écarts, mais comptent pour une
 *          quantité nulle. Réversible — les quantités d'origine de la collecte
 *          ne sont jamais touchées, seul le drapeau joue.
 * @route   PATCH /api/inventaires-collecte/suivi-bipage/:entrepriseId/:id/mise-a-zero
 * @body    { actif: true|false }
 * @access  Private (module inventaire, write)
 */
const setMiseAZeroCollecte = asyncHandler(async (req, res) => {
  const { entreprise, collecte, session } = await chargerCollectePourAction(
    req,
    res,
  );
  if (collecte.annulee) {
    res.status(400);
    throw new Error("Ce bipage est supprimé : il n'y a plus rien à mettre à 0.");
  }
  if (collecte.status !== "exporte") {
    res.status(400);
    throw new Error(
      "Ce bipage est encore en cours sur le collecteur : il n'a pas encore de lignes déposées.",
    );
  }

  const actif = req.body.actif !== false;
  if (!!collecte.miseAZero === actif) {
    res.status(400);
    throw new Error(
      actif ? "Ce bipage est déjà mis à 0." : "Ce bipage n'est pas mis à 0.",
    );
  }

  collecte.miseAZero = actif;
  collecte.miseAZeroAt = actif ? new Date() : null;
  collecte.miseAZeroPar = actif ? req.user._id : null;
  await collecte.save();

  const recomposition = await recomposerZoneCollecteur(
    entreprise,
    session,
    collecte.zoneCode,
    collecte.zoneType,
  );

  emitInventaireMaj(entreprise._id, "depot");
  res.json({
    message: actif
      ? `Bipage mis à 0 — ses lignes restent visibles sur la zone ${collecte.zoneCode} avec une quantité nulle (fiche régénérée — imprimable depuis l'écran Fiches de contrôle).`
      : `Mise à 0 annulée — les quantités d'origine du bipage sont rétablies sur la zone ${collecte.zoneCode}.`,
    zoneCode: collecte.zoneCode,
    zoneType: collecte.zoneType,
    miseAZero: actif,
    ...recomposition,
  });
});

/**
 * @desc    LIGNES d'un bipage du suivi (écran Danger : « dérouler » un bipage
 *          avant d'en supprimer ou d'en mettre à 0 une partie). Lecture seule,
 *          sans contrainte de session : consulter le contenu d'un bipage ne
 *          modifie rien.
 * @route   GET /api/inventaires-collecte/suivi-bipage/:entrepriseId/:id/lignes
 * @access  Private (module inventaire, read)
 */
const getLignesBipageCollecte = asyncHandler(async (req, res) => {
  const collecte = await InventaireCollecte.findById(req.params.id)
    .select(
      "entreprise zoneCode zoneType zoneLibelle status annulee miseAZero " +
        "estComplement totalArticles totalQuantite lignes",
    )
    .lean();
  if (
    !collecte ||
    String(collecte.entreprise) !== String(req.params.entrepriseId)
  ) {
    res.status(404);
    throw new Error("Bipage introuvable");
  }

  res.json({
    _id: collecte._id,
    zoneCode: collecte.zoneCode,
    zoneType: collecte.zoneType,
    zoneLibelle: collecte.zoneLibelle,
    status: collecte.status,
    annulee: !!collecte.annulee,
    miseAZero: !!collecte.miseAZero,
    estComplement: !!collecte.estComplement,
    totalArticles: collecte.totalArticles || 0,
    totalQuantite: collecte.totalQuantite || 0,
    lignes: (collecte.lignes || []).map((l, idx) => ({
      _id: l._id,
      n: idx + 1,
      codeScanne: l.codeScanne || "",
      nart: l.nart || "",
      gencod: l.gencod || "",
      designation: l.designation || "",
      quantite: l.quantite,
      // null = jamais mise à 0 ; sinon la quantité d'origine (réversible).
      quantiteOrigine: l.quantiteOrigine ?? null,
      isUnknown: !!l.isUnknown,
      scannedAt: l.scannedAt || null,
    })),
  });
});

/**
 * @desc    ACTION SUR UNE PARTIE des lignes d'un bipage (écran Danger,
 *          08/12/2026) : `supprimer` (les lignes disparaissent du comptage),
 *          `zero` (quantité ramenée à 0, valeur d'origine conservée —
 *          réversible) ou `retablir` (annule la mise à 0 de lignes). La zone
 *          est ensuite RECOMPOSÉE comme pour une suppression de bipage entier
 *          (.dat réécrit, LigneBipage régénérées, fiche repassée « À
 *          imprimer » sans impression automatique).
 * @route   POST /api/inventaires-collecte/suivi-bipage/:entrepriseId/:id/lignes-action
 * @body    { ligneIds: [...], action: "supprimer"|"zero"|"retablir" }
 * @access  Private (SUPER-admin) — même verrou que la suppression de bipage.
 */
const lignesActionCollecte = asyncHandler(async (req, res) => {
  const { entreprise, collecte, session } = await chargerCollectePourAction(
    req,
    res,
  );
  if (collecte.annulee) {
    res.status(400);
    throw new Error("Ce bipage est supprimé : ses lignes ne sont plus comptées.");
  }
  if (collecte.status !== "exporte") {
    res.status(400);
    throw new Error(
      "Ce bipage est encore en cours sur le collecteur : attendez son dépôt avant de retoucher ses lignes.",
    );
  }

  const action = String(req.body?.action || "").trim();
  if (!["supprimer", "zero", "retablir"].includes(action)) {
    res.status(400);
    throw new Error("Action inconnue (attendu : supprimer, zero ou retablir).");
  }
  const ids = [
    ...new Set(
      (Array.isArray(req.body?.ligneIds) ? req.body.ligneIds : [])
        .map((v) => String(v || "").trim())
        .filter(Boolean),
    ),
  ];
  if (!ids.length) {
    res.status(400);
    throw new Error("Aucune ligne sélectionnée.");
  }

  const voulues = new Set(ids);
  const cibles = collecte.lignes.filter((l) => voulues.has(String(l._id)));
  if (!cibles.length) {
    res.status(404);
    throw new Error(
      "Lignes introuvables sur ce bipage (il a peut-être été recomposé entre-temps) : rouvrez le détail.",
    );
  }

  let touchees = 0;
  if (action === "supprimer") {
    collecte.lignes = collecte.lignes.filter((l) => !voulues.has(String(l._id)));
    touchees = cibles.length;
  } else if (action === "zero") {
    for (const l of cibles) {
      if (!l.quantite && l.quantiteOrigine === null) continue; // déjà à 0 de naissance
      if (l.quantiteOrigine === null) l.quantiteOrigine = l.quantite;
      l.quantite = 0;
      touchees += 1;
    }
  } else {
    // retablir
    for (const l of cibles) {
      if (l.quantiteOrigine === null) continue; // jamais mise à 0
      l.quantite = l.quantiteOrigine;
      l.quantiteOrigine = null;
      touchees += 1;
    }
  }
  if (!touchees) {
    res.status(400);
    throw new Error(
      action === "retablir"
        ? "Aucune des lignes sélectionnées n'était mise à 0."
        : "Les lignes sélectionnées sont déjà à 0.",
    );
  }

  collecte.calculerTotaux();
  // Compteur de révision : toute écriture des lignes le bumpe (phase 06 BIS).
  if (Number.isFinite(collecte.revision)) collecte.$inc("revision", 1);
  else collecte.revision = 1;
  await collecte.save();

  const recomposition = await recomposerZoneCollecteur(
    entreprise,
    session,
    collecte.zoneCode,
    collecte.zoneType,
  );

  emitInventaireMaj(entreprise._id, "depot");
  const verbe =
    action === "supprimer"
      ? "supprimée(s)"
      : action === "zero"
        ? "mise(s) à 0"
        : "rétablie(s)";
  res.json({
    message: recomposition.zoneVidee
      ? `${touchees} ligne(s) ${verbe} — la zone ${collecte.zoneCode} n'a plus de comptage collecteur (fiche retirée, bipage à refaire).`
      : `${touchees} ligne(s) ${verbe} — la zone ${collecte.zoneCode} a été recomposée (${recomposition.lignes} ligne(s), fiche régénérée — imprimable depuis l'écran Fiches de contrôle).`,
    action,
    touchees,
    zoneCode: collecte.zoneCode,
    zoneType: collecte.zoneType,
    totalArticles: collecte.totalArticles,
    totalQuantite: collecte.totalQuantite,
    ...recomposition,
  });
});

/**
 * @desc    DÉPLACER tout le COMPTAGE d'une zone vers une autre (écran Danger,
 *          08/12/2026) — le cas du rayon rangé au mauvais EMPLACEMENT
 *          (dictionnaire disait MAGASIN, c'est un DOCK) ou bipé sous le
 *          mauvais code. Les bipages collecteur, les imports proforma/Excel
 *          et les ajouts manuels/contrôle de la SOURCE sont réétiquetés vers
 *          la CIBLE, puis les deux zones sont recomposées :
 *            · la SOURCE se vide — lignes, fiche et fichiers .dat/PDF
 *              retirés, phase bipage remise à zéro (papillonnage conservé,
 *              même règle que « Recommencer ») ;
 *            · la CIBLE conserve son comptage existant, le comptage déplacé
 *              S'AJOUTE à la suite : collectes marquées « ajout »
 *              (estComplement, lignes en fin de fiche), doublons d'articles
 *              marqués D sur la fiche comme pour un re-bipage. Premier
 *              comptage de la cible → phases papillonnage/bipage cochées.
 *          La provenance et l'agent de chaque ligne sont CONSERVÉS.
 * @route   POST /api/inventaires-collecte/suivi-bipage/:entrepriseId/deplacer-zone
 * @body    { source: {code, type}, cible: {code, type} }
 * @access  Private (SUPER-admin)
 */
const deplacerComptageZone = asyncHandler(async (req, res) => {
  const entreprise = await Entreprise.findById(req.params.entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    res.status(400);
    throw new Error("Aucun inventaire actif.");
  }

  const source = {
    code: String(req.body?.source?.code || "").trim(),
    type: String(req.body?.source?.type || "").trim(),
  };
  const cible = {
    code: String(req.body?.cible?.code || "").trim(),
    type: String(req.body?.cible?.type || "").trim(),
  };
  if (!source.code || !cible.code) {
    res.status(400);
    throw new Error("Zones source et cible requises.");
  }
  if (source.code === cible.code && source.type === cible.type) {
    res.status(400);
    throw new Error("La zone cible est identique à la zone source.");
  }

  // La CIBLE doit exister dans l'inventaire (snapshot) : phases, coupons et
  // avancement vivent là. La SOURCE, elle, peut en être absente — c'est
  // justement le cas d'un comptage ORPHELIN après correction de la fiche de
  // zone (l'emplacement du snapshot a déjà changé, les lignes non).
  const zoneCible = (session.zones || []).find(
    (z) => z.code === cible.code && String(z.type || "").trim() === cible.type,
  );
  if (!zoneCible) {
    res.status(400);
    throw new Error(
      `Zone cible ${cible.code}${cible.type ? ` (${cible.type})` : ""} absente de cet inventaire.`,
    );
  }

  // Un bipage encore EN COURS sur la source : l'app tient sa collecte ouverte,
  // la déplacer sous ses pieds produirait un dépôt incohérent.
  const enCours = await InventaireCollecte.exists({
    entreprise: entreprise._id,
    session: session._id,
    zoneCode: source.code,
    zoneType: source.type,
    status: "en_cours",
    annulee: { $ne: true },
  });
  if (enCours) {
    res.status(400);
    throw new Error(
      `Un bipage est encore en cours sur ${source.code} : attendez son dépôt (ou supprimez-le) avant de déplacer le comptage.`,
    );
  }

  // Photographié AVANT le déménagement : la cible était-elle vierge (phases à
  // cocher ensuite) et portait-elle déjà des collectes (le comptage déplacé
  // devient alors un AJOUT, rangé à la suite) ?
  const cibleVierge = await zoneJamaisComptee(session, {
    code: cible.code,
    type: cible.type,
  });
  const premiereCible = await InventaireCollecte.findOne({
    entreprise: entreprise._id,
    session: session._id,
    zoneCode: cible.code,
    zoneType: cible.type,
    status: "exporte",
    annulee: { $ne: true },
  })
    .sort({ exportedAt: 1, createdAt: 1 })
    .select("_id")
    .lean();

  // 1) Collectes collecteur (déposées, non annulées — les annulées restent sur
  //    la source : c'est la trace d'un « Recommencer », pas du comptage).
  const resCollectes = await InventaireCollecte.updateMany(
    {
      entreprise: entreprise._id,
      session: session._id,
      zoneCode: source.code,
      zoneType: source.type,
      annulee: { $ne: true },
    },
    {
      $set: {
        zoneCode: cible.code,
        zoneType: cible.type,
        zoneLibelle: zoneCible.libelle || "",
        eanPrincipal: zoneCible.eanPrincipal || "",
        // Cible déjà comptée : le comptage déplacé est un AJOUT — ses lignes
        // sortent EN FIN de cumul (fiche, .dat, Détail des bipages), comme un
        // second passage d'agent.
        ...(premiereCible && {
          estComplement: true,
          complementDe: premiereCible._id,
        }),
      },
    },
  );
  const nbCollectes = resCollectes.modifiedCount || 0;

  // 2) Imports proforma / Excel (références réécrites pour la cible).
  const nbImports = await deplacerImportsZone({ session, source, cible });

  // 3) Ajouts manuels, ajouts contrôle et lignes de vérif point rouge : le
  //    couple zone suffit (pas de fichier ni de référence derrière).
  const resManuels = await LigneBipage.updateMany(
    {
      session: session._id,
      zoneCode: source.code,
      zoneType: source.type,
      source: { $in: ["manuel", "controle", "verification"] },
    },
    { $set: { zoneCode: cible.code, zoneType: cible.type } },
  );
  const nbManuels = resManuels.modifiedCount || 0;

  if (!nbCollectes && !nbImports && !nbManuels) {
    res.status(400);
    throw new Error(
      `Aucun comptage à déplacer sur ${source.code}${source.type ? ` (${source.type})` : ""}.`,
    );
  }

  // 4) Recomposition des DEUX zones — même mécanique que la suppression d'un
  //    bipage : la source se vide (lignes .dat, fiche, fichiers, phase bipage
  //    remise à zéro — papillonnage conservé), la cible est reconstruite
  //    depuis son cumul (existant + déplacé), fiche repassée « À imprimer ».
  const recompoSource = await recomposerZoneCollecteur(
    entreprise,
    session,
    source.code,
    source.type,
  );
  // ⚠️ La cible n'est recomposée QUE si elle porte des collectes collecteur :
  // sur un déménagement d'imports seuls, le chemin « cumul vide » de la
  // recomposition remettrait à zéro sa phase bipage (cochée par un import)
  // alors qu'elle vient justement de GAGNER du comptage.
  const cibleACollectes = nbCollectes > 0 || !!premiereCible;
  const recompoCible = cibleACollectes
    ? await recomposerZoneCollecteur(entreprise, session, cible.code, cible.type)
    : { lignes: 0, zoneVidee: false, avertissements: [] };

  // 5) Fiches groupées des IMPORTS : supprimée côté source (plus de lignes),
  //    régénérée côté cible (sans impression automatique).
  await enregistrerFicheZoneImports({
    entreprise,
    session,
    zoneCode: source.code,
    zoneType: source.type,
    impressionAuto: false,
  });
  await enregistrerFicheZoneImports({
    entreprise,
    session,
    zoneCode: cible.code,
    zoneType: cible.type,
    impressionAuto: false,
  });

  // 6) Premier comptage de la cible : papillonnage et bipage passent à
  //    « fait », comme pour un import (sans ça la zone resterait rouge alors
  //    qu'elle porte désormais un comptage complet).
  const phasesMarquees = cibleVierge
    ? await marquerPhasesImport(
        session,
        { code: cible.code, type: cible.type },
        req.user._id,
      )
    : [];

  emitInventaireMaj(entreprise._id, "depot");
  res.json({
    message:
      `Comptage déplacé de ${source.code}${source.type ? ` (${source.type})` : ""} vers ${cible.code}${cible.type ? ` (${cible.type})` : ""} : ` +
      `${nbCollectes} bipage(s) collecteur, ${nbImports} ligne(s) d'import, ${nbManuels} ligne(s) manuelle(s)/contrôle. ` +
      `Zone source vidée (fiche retirée${recompoSource.zoneVidee ? ", phase bipage remise à zéro" : ""}) ; ` +
      `${
        cibleACollectes
          ? `zone cible recomposée (${recompoCible.lignes} ligne(s), fiche régénérée — imprimable depuis l'écran Fiches de contrôle)`
          : "fiche d'imports de la zone cible régénérée (imprimable depuis l'écran Fiches de contrôle)"
      }` +
      `${phasesMarquees.length ? ` ; phases ${phasesMarquees.join(" et ")} cochées sur la cible` : ""}.`,
    source,
    cible,
    nbCollectes,
    nbImports,
    nbManuels,
    phasesMarquees,
    sourceVidee: recompoSource.zoneVidee,
    lignesCible: recompoCible.lignes,
    avertissements: [
      ...(recompoSource.avertissements || []),
      ...(recompoCible.avertissements || []),
    ],
  });
});

// @desc    Indique si un inventaire (session ZONE) est EN COURS pour l'entreprise.
//          Sert de porte d'entrée à l'app mobile : on n'entre dans l'inventaire
//          que s'il y a une session active (sinon le dépôt .dat ne serait pas
//          surveillé/imprimé).
// @route   GET /api/inventaires-collecte/session-active/:entrepriseId
// @access  Private
const getSessionActive = asyncHandler(async (req, res) => {
  const session = await InventaireZoneSession.findOne({
    entreprise: req.params.entrepriseId,
    statut: "actif",
  }).select("nom totalZones createdAt");
  res.json({
    active: !!session,
    session: session
      ? {
          _id: session._id,
          nom: session.nom,
          totalZones: session.totalZones,
          createdAt: session.createdAt,
        }
      : null,
  });
});

// ===========================================
// SUIVI BIPAGE (écran web « Suivi bipage »)
// ===========================================

// Seuil de pause + reconstitution du temps d'une collecte : extraits dans
// `services/inventaireTempsService.js` (partagés avec le bilan de clôture).

const nomUtilisateur = (u) => {
  if (!u) return "";
  const complet = `${u.prenom || ""} ${u.nom || ""}`.trim();
  return complet || u.email || "";
};

/**
 * @desc    ZONES SANS AUCUN BIPAGE (12/12/2026) : les zones ACTIVES d'un
 *          inventaire (présentes au snapshot de la session, NON neutralisées)
 *          qui n'ont AUCUNE ligne de bipage — jamais comptées, ni au
 *          collecteur, ni par import, ni à la main. Diagnostic « qu'est-ce
 *          qu'il reste à faire ».
 *
 *          « Aucune ligne de bipage » = aucune `LigneBipage` sur le couple
 *          (zoneCode, zoneType) de la session. Une zone dont un bipage est
 *          OUVERT mais pas encore déposé (pas de LigneBipage) remonte donc
 *          ici, mais avec le drapeau `bipageEnCours` pour ne pas la confondre
 *          avec une zone vraiment vierge.
 * @route   GET /api/inventaires-collecte/zones-sans-bipage/:entrepriseId
 * @query   session=active|<id> · type=<emplacement> · search=
 * @access  Private (module inventaire, read)
 */
const getZonesSansBipage = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;
  const { session: sessionFiltre = "active", type = "", search = "" } =
    req.query;

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  // Session de référence : l'active par défaut, ou une session précise.
  let session = null;
  if (sessionFiltre && sessionFiltre !== "active") {
    session = await InventaireZoneSession.findOne({
      _id: sessionFiltre,
      entreprise: entreprise._id,
    }).lean();
  } else {
    session = await InventaireZoneSession.findOne({
      entreprise: entreprise._id,
      statut: "actif",
    }).lean();
  }
  if (!session) {
    return res.json({
      active: false,
      session: null,
      total: 0,
      totalSansBipage: 0,
      zones: [],
    });
  }

  const norm = (v) => String(v || "").trim();
  const cle = (code, t) => `${norm(code)}|${norm(t)}`;

  // Couples (zoneCode, zoneType) qui portent AU MOINS une LigneBipage dans la
  // session — toutes provenances confondues (collecteur, import proforma /
  // Excel, ajout manuel, contrôle, vérification point rouge) : « aucune ligne
  // de bipage » veut dire aucune, quelle qu'en soit l'origine.
  const avecLignes = await LigneBipage.aggregate([
    { $match: { session: session._id } },
    { $group: { _id: { c: "$zoneCode", t: "$zoneType" } } },
  ]);
  const bipees = new Set(avecLignes.map((r) => cle(r._id.c, r._id.t)));

  // Zones avec un bipage collecteur OUVERT (déposé → LigneBipage ; en cours →
  // pas encore de ligne) : on les remonte quand même, mais signalées.
  const collectesOuvertes = await InventaireCollecte.aggregate([
    {
      $match: {
        session: session._id,
        status: "en_cours",
        annulee: { $ne: true },
      },
    },
    { $group: { _id: { c: "$zoneCode", t: "$zoneType" } } },
  ]);
  const enCours = new Set(collectesOuvertes.map((r) => cle(r._id.c, r._id.t)));

  const rxSearch = search
    ? new RegExp(escapeRegex(norm(search)), "i")
    : null;

  // Zones ACTIVES du snapshot = non neutralisées. On garde celles SANS ligne.
  const zonesActives = (session.zones || []).filter((z) => !z.neutralisee);
  let zones = zonesActives
    .filter((z) => !bipees.has(cle(z.code, z.type)))
    .filter((z) => (type ? norm(z.type) === norm(type) : true))
    .filter((z) =>
      rxSearch ? rxSearch.test(z.code || "") || rxSearch.test(z.libelle || "") : true,
    )
    .map((z) => ({
      code: z.code,
      type: z.type || "",
      libelle: z.libelle || "",
      // État des phases (coupons détachables) : une zone « sans ligne » peut
      // tout de même avoir un coupon papillonnage/bipage/contrôle scanné.
      papillonnage: !!z.papillonnage?.fait,
      bipage: !!z.bipage?.fait,
      controle: !!z.controle?.fait,
      // Bipage collecteur ouvert mais pas encore déposé.
      bipageEnCours: enCours.has(cle(z.code, z.type)),
    }))
    .sort(
      (a, b) =>
        norm(a.type).localeCompare(norm(b.type), "fr") ||
        a.code.localeCompare(b.code, "fr", { numeric: true }),
    );

  // Emplacements présents parmi les zones actives (pour le filtre de l'écran).
  const types = [
    ...new Set(zonesActives.map((z) => norm(z.type)).filter(Boolean)),
  ].sort((a, b) => a.localeCompare(b, "fr"));

  res.json({
    active: true,
    session: { _id: session._id, nom: session.nom, statut: session.statut },
    // Total des zones actives (dénominateur) et nb sans aucun bipage.
    total: zonesActives.length,
    totalSansBipage: zonesActives.filter((z) => !bipees.has(cle(z.code, z.type)))
      .length,
    types,
    zones,
  });
});

/**
 * @desc    Suivi des bipages : qui a bipé quelle zone, quand, combien de temps,
 *          et l'observation laissée par l'agent ou par le suivi.
 * @route   GET /api/inventaires-collecte/suivi-bipage/:entrepriseId
 * @query   session=active|toutes|<id> · statut=en_cours|exporte · search=
 * @access  Private (module inventaire, read)
 */
const getSuiviBipage = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;
  const { session: sessionFiltre = "active", statut = "", search = "" } = req.query;

  const entreprise = await Entreprise.findById(entrepriseId);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  // Sessions connues (sélecteur de l'écran). ⚠️ Depuis le 24/11/2026 la
  // réinitialisation NE PURGE PLUS les collectes : chaque session archivée
  // garde ses bipages, et « Tous les inventaires » (?session=toutes) cumule
  // donc RÉELLEMENT plusieurs années — totaux et synthèse par agent compris.
  const sessions = await InventaireZoneSession.find({ entreprise: entreprise._id })
    .select("nom statut createdAt archivedAt")
    .sort({ createdAt: -1 })
    .lean();
  const sessionActive = sessions.find((s) => s.statut === "actif") || null;

  const filtre = { entreprise: entreprise._id };
  if (sessionFiltre === "active") {
    // Même convention que le récap par zone : borné à la session active, ou
    // aux collectes hors session s'il n'y en a pas.
    filtre.session = sessionActive ? sessionActive._id : null;
  } else if (sessionFiltre && sessionFiltre !== "toutes") {
    filtre.session = sessionFiltre;
  }
  if (statut === "en_cours" || statut === "exporte") filtre.status = statut;

  // `lignes.scannedAt` SEUL (27/11/2026) : le calcul du temps actif a besoin
  // des horodatages ligne à ligne, mais pas du reste du sous-document
  // (nart, gencod, désignation, quantités…) — qui faisait transiter TOUTES
  // les lignes scannées de chaque collecte pour un écran qui n'en affiche
  // aucune. Sur « Tous les inventaires » (cumul pluriannuel), la réponse
  // était massive à chaque tour de polling.
  const collectes = await InventaireCollecte.find(filtre)
    .select(
      "zoneCode zoneLibelle zoneType sessionNom status user observationPar " +
        "createdAt exportedAt totalArticles totalQuantite estComplement " +
        "annulee miseAZero miseAZeroAt fichierExport observationAgent " +
        "observation observationAt lignes.scannedAt",
    )
    .populate("user", "nom prenom email")
    .populate("observationPar", "nom prenom email")
    .sort({ createdAt: -1 })
    .lean();

  let bipages = collectes.map((c) => {
    const temps = calculerTempsBipage(c);
    return {
      _id: c._id,
      zoneCode: c.zoneCode,
      zoneLibelle: c.zoneLibelle,
      zoneType: c.zoneType,
      sessionNom: c.sessionNom,
      status: c.status,
      agent: c.user
        ? { _id: c.user._id, nom: nomUtilisateur(c.user), email: c.user.email }
        : null,
      debutAt: c.createdAt,
      finAt: c.exportedAt,
      ...temps,
      totalArticles: c.totalArticles || 0,
      totalQuantite: c.totalQuantite || 0,
      // Reprise d'une zone déjà déposée (les bipages se sont AJOUTÉS) et
      // comptage jeté par « Recommencer la zone » : le suivi doit les
      // distinguer d'un bipage normal.
      estComplement: !!c.estComplement,
      annulee: !!c.annulee,
      // Bipage MIS À 0 depuis cet écran : lignes conservées, quantités nulles.
      miseAZero: !!c.miseAZero,
      miseAZeroAt: c.miseAZeroAt || null,
      fichierExport: c.fichierExport || "",
      observationAgent: c.observationAgent || "",
      observation: c.observation || "",
      observationPar: c.observationPar ? nomUtilisateur(c.observationPar) : "",
      observationAt: c.observationAt || null,
    };
  });

  if (search) {
    const rx = new RegExp(String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    bipages = bipages.filter(
      (b) =>
        rx.test(b.zoneCode || "") ||
        rx.test(b.zoneLibelle || "") ||
        rx.test(b.agent?.nom || "") ||
        rx.test(b.observationAgent || "") ||
        rx.test(b.observation || ""),
    );
  }

  // Synthèse par agent : c'est la lecture la plus utile de l'écran (qui a bipé
  // combien de zones, en combien de temps).
  const parAgent = new Map();
  for (const b of bipages) {
    const cle = b.agent?._id ? String(b.agent._id) : "?";
    if (!parAgent.has(cle)) {
      parAgent.set(cle, {
        user: b.agent?._id || null,
        nom: b.agent?.nom || "(inconnu)",
        nbBipages: 0,
        nbTermines: 0,
        totalArticles: 0,
        totalQuantite: 0,
        tempsActifMs: 0,
      });
    }
    const a = parAgent.get(cle);
    a.nbBipages += 1;
    if (b.status === "exporte") a.nbTermines += 1;
    a.totalArticles += b.totalArticles;
    a.totalQuantite += b.totalQuantite;
    a.tempsActifMs += b.tempsActifMs;
  }
  const agents = [...parAgent.values()].sort((x, y) => y.nbBipages - x.nbBipages);

  res.json({
    session: sessionActive
      ? { _id: sessionActive._id, nom: sessionActive.nom, createdAt: sessionActive.createdAt }
      : null,
    sessions: sessions.map((s) => ({
      _id: s._id,
      nom: s.nom,
      statut: s.statut,
      createdAt: s.createdAt,
    })),
    seuilPauseMs: PAUSE_BIPAGE_MS,
    totaux: {
      nbBipages: bipages.length,
      nbTermines: bipages.filter((b) => b.status === "exporte").length,
      // Les bipages annulés ne sont plus « en cours » : un comptage supprimé
      // depuis le suivi ne doit pas laisser croire qu'une zone reste ouverte.
      nbEnCours: bipages.filter(
        (b) => b.status === "en_cours" && !b.annulee,
      ).length,
      totalArticles: bipages.reduce((s, b) => s + b.totalArticles, 0),
      totalQuantite: bipages.reduce((s, b) => s + b.totalQuantite, 0),
      tempsActifMs: bipages.reduce((s, b) => s + b.tempsActifMs, 0),
    },
    agents,
    bipages,
  });
});

/**
 * @desc    Les AGENTS d'un inventaire : tout le monde ayant travaillé dessus,
 *          avec ce qu'il a fait. Deux sources, réunies par utilisateur :
 *            · le collecteur (`InventaireCollecte`) → zones bipées, articles,
 *              unités, temps effectif / brut ;
 *            · les coupons détachables (`session.zones[].<phase>.by`) →
 *              papillonnage / bipage / contrôle validés.
 *          Un agent peut n'apparaître que d'un côté (il a rapporté des coupons
 *          sans jamais toucher au collecteur, ou l'inverse) : les deux sources
 *          sont donc fusionnées, jamais l'une au détriment de l'autre.
 * @route   GET /api/inventaires-collecte/agents-inventaire/:entrepriseId
 * @query   session=active|toutes|<id>
 * @access  Private (module inventaire, read)
 */
const getAgentsInventaire = asyncHandler(async (req, res) => {
  const { entrepriseId } = req.params;
  const { session: sessionFiltre = "active" } = req.query;

  // Phase 05 (07/12/2026) — l'entreprise ne sert qu'au contrôle d'existence et
  // à son _id : projection minimale, et lecture en parallèle des sessions.
  const [entreprise, sessions] = await Promise.all([
    Entreprise.findById(entrepriseId).select("_id").lean(),
    InventaireZoneSession.find({ entreprise: entrepriseId })
      .select("nom statut createdAt zones")
      .sort({ createdAt: -1 })
      .lean(),
  ]);
  if (!entreprise) {
    res.status(404);
    throw new Error("Entreprise non trouvée");
  }

  const PHASES = ["papillonnage", "bipage", "controle"];
  const sessionActive = sessions.find((s) => s.statut === "actif") || null;

  // Périmètre : même convention que le suivi bipage.
  let sessionsRetenues;
  const filtre = { entreprise: entreprise._id };
  if (sessionFiltre === "toutes") {
    sessionsRetenues = sessions;
  } else if (sessionFiltre && sessionFiltre !== "active") {
    sessionsRetenues = sessions.filter((s) => String(s._id) === String(sessionFiltre));
    filtre.session = sessionFiltre;
  } else {
    sessionsRetenues = sessionActive ? [sessionActive] : [];
    filtre.session = sessionActive ? sessionActive._id : null;
  }

  // Phase 05 — les CINQ lectures restantes ne dépendent que du périmètre de
  // sessions calculé ci-dessus : elles partent EN PARALLÈLE (l'ancien
  // enchaînement payait ~6 allers-retours Atlas en série), puis sont traitées
  // dans le MÊME ordre qu'avant — résultats identiques.
  //
  // ⚠️ PROJECTION des collectes : le contrôleur ne lit que les champs listés
  // ici (vérifié champ par champ — `calculerTempsBipage` ne consomme que
  // `lignes[].scannedAt`, `createdAt`, `exportedAt`). L'ancien `find()` sans
  // projection rapatriait TOUTES les lignes de TOUTES les collectes (nart,
  // gencod, désignation, codeScanne, articleOriginal… ≈ 95 % du volume) sur
  // une route pollée toutes les 15 s par écran ouvert. Même motif que le
  // suivi bipage (`lignes.scannedAt`), corrigé là-bas le 27/11/2026.
  const sessionIdsRetenus = sessionsRetenues.map((s) => s._id);
  // Coupons détachables : les agents crédités sont `zone[phase].agents`
  // (repli `by` pour les phases antérieures au multi-agents). Calculé AVANT
  // les lectures : la liste d'ids permet de charger les identités en même
  // temps que le reste.
  const creditesPhase = (p) =>
    (p?.agents?.length ? p.agents : p?.by ? [p.by] : []).map(String);
  const idsPhases = new Set();
  for (const s of sessionsRetenues) {
    for (const z of s.zones || []) {
      for (const ph of PHASES) {
        if (z[ph]?.fait)
          creditesPhase(z[ph]).forEach((id) => idsPhases.add(id));
      }
    }
  }

  const [collectes, usersPhases, lignesCorrigees, inconnusAgg, deltasAgg] =
    await Promise.all([
      InventaireCollecte.find(filtre)
        .select(
          "user session status totalArticles totalQuantite zoneCode zoneLibelle zoneType estComplement annulee exportedAt createdAt lignes.scannedAt",
        )
        .populate("user", "nom prenom email")
        .lean(),
      idsPhases.size
        ? User.find({ _id: { $in: [...idsPhases] } })
            .select("nom prenom email")
            .lean()
        : [],
      sessionIdsRetenus.length
        ? LigneBipage.find({
            entreprise: entreprise._id,
            session: { $in: sessionIdsRetenus },
            source: "dat",
            modifie: true,
          })
            .select(
              "session agentNom zoneCode zoneType nart designation qteScan qteScanOrigine nartOrigine modifieAt modifieParNom",
            )
            .lean()
        : [],
      sessionIdsRetenus.length
        ? LigneBipage.aggregate([
            {
              $match: {
                entreprise: entreprise._id,
                session: { $in: sessionIdsRetenus },
                source: "dat",
                found: false,
              },
            },
            {
              $group: {
                _id: {
                  session: "$session",
                  zoneCode: "$zoneCode",
                  zoneType: "$zoneType",
                  agentNom: "$agentNom",
                },
                n: { $sum: 1 },
              },
            },
          ])
        : [],
      sessionIdsRetenus.length
        ? LigneBipage.aggregate([
            {
              $match: {
                entreprise: entreprise._id,
                session: { $in: sessionIdsRetenus },
                source: "verification",
              },
            },
            {
              $group: {
                _id: {
                  session: "$session",
                  zoneCode: "$zoneCode",
                  zoneType: "$zoneType",
                },
                n: { $sum: 1 },
                qte: { $sum: { $abs: { $ifNull: ["$qteScan", 0] } } },
              },
            },
          ])
        : [],
    ]);

  // ── Agrégation par utilisateur ───────────────────────────────────────────
  const parAgent = new Map();
  const agent = (id, nom, email) => {
    const cle = id ? String(id) : "?";
    if (!parAgent.has(cle)) {
      parAgent.set(cle, {
        user: id || null,
        nom: nom || "(inconnu)",
        email: email || "",
        nbZones: 0,
        nbTermines: 0,
        nbEnCours: 0,
        totalArticles: 0,
        totalQuantite: 0,
        tempsActifMs: 0,
        tempsBrutMs: 0,
        phases: { papillonnage: 0, bipage: 0, controle: 0 },
        totalPhases: 0,
        // Fiabilité : lignes bipées par l'agent puis CORRIGÉES après coup
        // (Détail des bipages / feuille d'écarts) = erreurs de comptage.
        nbErreurs: 0,
        erreurs: [],
        // Gravité des erreurs : somme des |qté corrigée − qté bipée| (et le
        // nombre de corrections où la quantité d'origine est connue, pour la
        // moyenne) — distingue l'agent qui se trompe de 1 de celui de 20.
        graviteTotale: 0,
        nbErreursQte: 0,
        // Lignes bipées dont le code n'a résolu AUCUN article du catalogue
        // (found: false) : codes mal douchés ou saisis de travers.
        nbInconnus: 0,
        // Zones bipées par l'agent puis COMPLÉTÉES par quelqu'un d'autre
        // (collecte estComplement d'un autre utilisateur) : des références
        // oubliées à son passage.
        zonesReprises: 0,
        // Vérification point rouge : deltas relevés sur des zones qu'il a
        // bipées (le scotch a contredit le comptage).
        nbDeltasVerif: 0,
        zonesAvecDelta: 0,
        // ── Qualité du CONTRÔLE (l'agent comme contrôleur) ──
        // Attrapées : lignes corrigées sur les zones qu'il a contrôlées — le
        // contrôle a fait son travail. Ratées : deltas point rouge sur une
        // zone qu'il avait contrôlée — l'erreur lui est passée au travers.
        erreursAttrapees: 0,
        deltasApresControle: 0,
        zonesControleAvecDelta: 0,
        // Jalons des coupons validés à son nom, pour reconstituer les temps
        // de papillonnage / contrôle (voir statsPhase plus bas).
        phaseEvents: [],
        premiereActiviteAt: null,
        derniereActiviteAt: null,
        // Deux détails distincts, jamais mélangés : le collecteur mesure un
        // temps de travail, le coupon atteste seulement d'un passage.
        zones: [],
        zonesPhases: [],
      });
    }
    const a = parAgent.get(cle);
    if (nom && a.nom === "(inconnu)") a.nom = nom;
    if (email && !a.email) a.email = email;
    return a;
  };

  const marquerActivite = (a, date) => {
    if (!date) return;
    const d = new Date(date);
    if (!a.premiereActiviteAt || d < a.premiereActiviteAt) a.premiereActiviteAt = d;
    if (!a.derniereActiviteAt || d > a.derniereActiviteAt) a.derniereActiviteAt = d;
  };

  // ── Analyse PAR ZONE (les rayons ne font pas la même taille) ─────────────
  // Une entrée par (session, zone, emplacement) : nombre de références bipées,
  // temps passé, cadence, agents — puis, plus bas, les erreurs corrigées, les
  // codes inconnus et les deltas de la vérification point rouge. C'est elle
  // qui répond à « quelles zones sont les plus longues / les plus
  // problématiques ».
  const nomsSessions = new Map(
    sessions.map((s) => [String(s._id), s.nom || ""]),
  );
  const parZone = new Map();
  const cleDeZone = (sessionId, code, type) =>
    `${sessionId || ""}||${code || ""}||${type || ""}`;
  const zoneEntry = (sessionId, code, type, libelle = "") => {
    const k = cleDeZone(sessionId, code, type);
    if (!parZone.has(k)) {
      parZone.set(k, {
        sessionId: String(sessionId || ""),
        sessionNom: nomsSessions.get(String(sessionId)) || "",
        code: code || "",
        type: type || "",
        libelle: libelle || "",
        nbRefs: 0,
        unites: 0,
        tempsActifMs: 0,
        tempsBrutMs: 0,
        nbCollectes: 0,
        nbComplements: 0,
        agents: [],
        agentUserIds: new Set(),
        nbErreurs: 0,
        graviteTotale: 0,
        nbInconnus: 0,
        nbDeltasVerif: 0,
        qteDeltasVerif: 0,
        dernierDepotAt: null,
      });
    }
    const z = parZone.get(k);
    if (libelle && !z.libelle) z.libelle = libelle;
    return z;
  };
  // Pour « zones reprises » : qui a ouvert la zone, qui l'a complétée.
  const reprisesParZone = new Map(); // clé zone -> {origine:Set, complement:Set}

  for (const c of collectes) {
    const a = agent(c.user?._id, nomUtilisateur(c.user), c.user?.email);
    const temps = calculerTempsBipage(c);
    a.nbZones += 1;
    if (c.status === "exporte") a.nbTermines += 1;
    else a.nbEnCours += 1;
    a.totalArticles += c.totalArticles || 0;
    a.totalQuantite += c.totalQuantite || 0;
    a.tempsActifMs += temps.tempsActifMs;
    a.tempsBrutMs += temps.tempsBrutMs;
    a.zones.push({
      code: c.zoneCode,
      libelle: c.zoneLibelle || "",
      type: c.zoneType || "",
      status: c.status,
      tempsActifMs: temps.tempsActifMs,
      totalArticles: c.totalArticles || 0,
      at: c.exportedAt || c.createdAt,
      // Bipage d'AJOUT (zone complétée après un premier dépôt) : badge
      // « AJOUT » dans le détail de l'agent, même vocabulaire que la fiche.
      estComplement: !!c.estComplement,
    });
    marquerActivite(a, c.createdAt);
    marquerActivite(a, c.exportedAt);

    // Zone : les collectes ANNULÉES (« Recommencer la zone ») sont exclues —
    // leur comptage a été jeté, elles ne décrivent plus la zone. Les stats
    // AGENT ci-dessus les gardent : le travail a bien été fait.
    if (!c.annulee) {
      const z = zoneEntry(c.session, c.zoneCode, c.zoneType, c.zoneLibelle);
      z.nbRefs += c.totalArticles || 0;
      z.unites += c.totalQuantite || 0;
      z.tempsActifMs += temps.tempsActifMs;
      z.tempsBrutMs += temps.tempsBrutMs;
      z.nbCollectes += 1;
      if (c.estComplement) z.nbComplements += 1;
      const nomA = nomUtilisateur(c.user);
      if (nomA && !z.agents.includes(nomA)) z.agents.push(nomA);
      if (c.user?._id) z.agentUserIds.add(String(c.user._id));
      const depotAt = c.exportedAt || c.createdAt;
      if (depotAt && (!z.dernierDepotAt || depotAt > z.dernierDepotAt)) {
        z.dernierDepotAt = depotAt;
      }

      const kz = cleDeZone(c.session, c.zoneCode, c.zoneType);
      if (!reprisesParZone.has(kz)) {
        reprisesParZone.set(kz, {
          origine: new Set(),
          complement: new Set(),
        });
      }
      const r = reprisesParZone.get(kz);
      if (c.user?._id) {
        (c.estComplement ? r.complement : r.origine).add(String(c.user._id));
      }
    }
  }

  // Zones reprises : la zone a été complétée par QUELQU'UN D'AUTRE que ses
  // agents d'origine (un agent qui complète sa propre zone n'est pas compté —
  // il a corrigé son oubli lui-même).
  for (const r of reprisesParZone.values()) {
    const autres = [...r.complement].filter((u) => !r.origine.has(u));
    if (!autres.length) continue;
    for (const u of r.origine) {
      const a = parAgent.get(u);
      if (a) a.zonesReprises += 1;
    }
  }

  // Les agents connus uniquement par les coupons n'ont pas de collecte : leur
  // identité a été chargée en parallèle plus haut (et ils peuvent venir d'une
  // AUTRE société).
  const nomsPhases = new Map();
  usersPhases.forEach((u) => nomsPhases.set(String(u._id), u));

  // Contrôleurs par zone : pour créditer/débiter la QUALITÉ du contrôle.
  const controleursParZone = new Map(); // clé zone -> Set(userId)
  for (const s of sessionsRetenues) {
    for (const z of s.zones || []) {
      for (const ph of PHASES) {
        const p = z[ph];
        if (!p?.fait) continue;
        const kz = cleDeZone(s._id, z.code, z.type);
        for (const id of creditesPhase(p)) {
          const u = nomsPhases.get(id);
          const a = agent(id, nomUtilisateur(u), u?.email);
          a.phases[ph] += 1;
          a.totalPhases += 1;
          a.zonesPhases.push({
            code: z.code,
            libelle: z.libelle || "",
            type: z.type || "",
            phase: ph,
            at: p.at || null,
            sessionNom: s.nom || "",
          });
          a.phaseEvents.push({ ph, at: p.at || null, k: kz });
          if (ph === "controle") {
            if (!controleursParZone.has(kz)) {
              controleursParZone.set(kz, new Set());
            }
            controleursParZone.get(kz).add(id);
          }
          marquerActivite(a, p.at);
        }
      }
    }
  }

  // ── Fiabilité : les ERREURS DE COMPTAGE relevées après coup ──────────────
  // Une ligne de bipage CORRIGÉE depuis le web (Détail des bipages ou feuille
  // d'écarts — drapeau `modifie`) signifie que l'agent n'avait pas bipé la
  // bonne quantité (ou pas le bon article) : elle compte comme UNE erreur de
  // l'agent qui a bipé la ligne. Seules les lignes TERRAIN (`source: "dat"`)
  // sont considérées — une ligne importée (proforma/Excel) ou ajoutée à la
  // main depuis le web n'a jamais été bipée par un collecteur.
  // L'attribution se fait par le NOM porté par la ligne (`agentNom`, posé par
  // le watcher depuis la collecte — même format « prénom nom » que
  // nomUtilisateur) : le .dat ne porte aucun identifiant. Une ligne sans nom
  // (antérieure au champ, ou fichier posé à la main sur le partage) part dans
  // `erreursNonAttribuees` plutôt que d'être passée sous silence.
  const normaliserNom = (s) =>
    String(s || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
  // (`lignesCorrigees` a été chargé en parallèle plus haut.)
  const parNom = new Map();
  for (const a of parAgent.values()) {
    const n = normaliserNom(a.nom);
    if (n && !parNom.has(n)) parNom.set(n, a);
  }
  let erreursNonAttribuees = 0;
  for (const l of lignesCorrigees) {
    // Gravité : de combien le comptage était faux. Inconnue quand la ligne
    // antérieure aux champs d'origine ne porte pas la quantité bipée.
    const gravite =
      l.qteScanOrigine != null
        ? Math.abs((Number(l.qteScan) || 0) - (Number(l.qteScanOrigine) || 0))
        : null;
    // La zone de la ligne encaisse l'erreur, agent retrouvé ou non.
    const z = zoneEntry(l.session, l.zoneCode, l.zoneType);
    z.nbErreurs += 1;
    if (gravite != null) z.graviteTotale += gravite;
    // Le CONTRÔLEUR de la zone est crédité de la prise : une ligne corrigée
    // sur une zone contrôlée, c'est le contrôle qui a fait son travail.
    for (const id of controleursParZone.get(
      cleDeZone(l.session, l.zoneCode, l.zoneType),
    ) || []) {
      const ctrl = parAgent.get(id);
      if (ctrl) ctrl.erreursAttrapees += 1;
    }
    // Une vieille ligne fusionnée peut porter plusieurs noms (« A / B ») :
    // l'erreur est alors créditée à chacun des agents retrouvés.
    const cibles = String(l.agentNom || "")
      .split(" / ")
      .map(normaliserNom)
      .filter(Boolean)
      .map((n) => parNom.get(n))
      .filter(Boolean);
    if (!cibles.length) {
      erreursNonAttribuees += 1;
      continue;
    }
    for (const a of cibles) {
      a.nbErreurs += 1;
      if (gravite != null) {
        a.graviteTotale += gravite;
        a.nbErreursQte += 1;
      }
      a.erreurs.push({
        zoneCode: l.zoneCode,
        zoneType: l.zoneType || "",
        nart: l.nart || "",
        designation: l.designation || "",
        // Ce que l'agent avait compté → ce que le contrôle a établi.
        qteOrigine: l.qteScanOrigine,
        qteCorrigee: l.qteScan,
        nartOrigine: l.nartOrigine || "",
        corrigePar: l.modifieParNom || "",
        at: l.modifieAt || null,
        sessionNom: nomsSessions.get(String(l.session)) || "",
      });
    }
  }

  // ── Codes INCONNUS (found: false) : par agent et par zone ────────────────
  // Agrégé côté Mongo (une session peut porter des dizaines de milliers de
  // lignes) ; l'attribution à l'agent passe par le même nom normalisé que les
  // erreurs.
  if (sessionIdsRetenus.length) {
    // (`inconnusAgg` et `deltasAgg` ont été chargés en parallèle plus haut ;
    // le traitement garde strictement l'ordre d'origine.)
    const inconnus = inconnusAgg;
    for (const g of inconnus) {
      const z = zoneEntry(g._id.session, g._id.zoneCode, g._id.zoneType);
      z.nbInconnus += g.n;
      for (const n of String(g._id.agentNom || "").split(" / ")) {
        const a = parNom.get(normaliserNom(n));
        if (a) a.nbInconnus += g.n;
      }
    }

    // ── Deltas de la VÉRIFICATION POINT ROUGE, par zone ────────────────────
    // Un delta = le scotch a contredit le comptage de la zone. La ligne porte
    // le vérificateur, pas le bipeur : l'erreur est créditée aux agents qui
    // ont bipé la zone (tous, quand ils sont plusieurs).
    const deltas = deltasAgg;
    for (const g of deltas) {
      const z = zoneEntry(g._id.session, g._id.zoneCode, g._id.zoneType);
      z.nbDeltasVerif += g.n;
      z.qteDeltasVerif += g.qte;
      for (const uid of z.agentUserIds) {
        const a = parAgent.get(uid);
        if (a) {
          a.nbDeltasVerif += g.n;
          a.zonesAvecDelta += 1;
        }
      }
      // Le point rouge n'intervient qu'après le contrôle de l'allée : un
      // delta sur une zone contrôlée est une erreur passée au travers du
      // contrôleur — le débit qui fait face aux « erreurs attrapées ».
      for (const id of controleursParZone.get(
        cleDeZone(g._id.session, g._id.zoneCode, g._id.zoneType),
      ) || []) {
        const ctrl = parAgent.get(id);
        if (ctrl) {
          ctrl.deltasApresControle += g.n;
          ctrl.zonesControleAvecDelta += 1;
        }
      }
    }
  }

  // ── Cadence des phases à coupon (papillonnage / contrôle) ────────────────
  // Un coupon n'a qu'une heure de FIN : le temps actif est reconstitué en
  // enchaînant les validations successives d'un même agent sur la même phase
  // — un silence au-delà du seuil est une pause (ou une autre activité), la
  // première zone d'une chaîne ne porte pas de durée. Le seuil est bien plus
  // large que celui du bipage : l'intervalle entre deux coupons contient le
  // travail de TOUTE la zone, pas un simple scan.
  const PAUSE_PHASE_MS = 30 * 60 * 1000;
  const statsPhase = (a, ph) => {
    const evts = a.phaseEvents
      .filter((e) => e.ph === ph && e.at)
      .map((e) => ({ t: new Date(e.at).getTime(), k: e.k }))
      .filter((e) => !isNaN(e.t))
      .sort((x, y) => x.t - y.t);
    let tempsMs = 0;
    let zonesChainees = 0;
    // Réfs/heure : seulement sur les intervalles dont la zone a un nombre de
    // réfs connu (zone bipée) — temps et réfs restent appariés.
    let refs = 0;
    let tempsRefsMs = 0;
    for (let i = 1; i < evts.length; i += 1) {
      const d = evts[i].t - evts[i - 1].t;
      if (d <= 0 || d > PAUSE_PHASE_MS) continue;
      tempsMs += d;
      zonesChainees += 1;
      const z = parZone.get(evts[i].k);
      if (z?.nbRefs) {
        refs += z.nbRefs;
        tempsRefsMs += d;
      }
    }
    return {
      nbZones: evts.length,
      tempsActifMs: tempsMs,
      zonesChainees,
      zonesParHeure:
        tempsMs > 0
          ? Math.round((zonesChainees / (tempsMs / 3600000)) * 10) / 10
          : null,
      refsParHeure:
        tempsRefsMs > 0 ? Math.round(refs / (tempsRefsMs / 3600000)) : null,
    };
  };

  const agents = [...parAgent.values()]
    .map((a) => ({
      ...a,
      // Le classement met en tête celui qui a le plus produit, coupons compris.
      score: a.nbZones + a.totalPhases,
      // Rapidité des phases à coupon, et qualité du contrôle.
      statsPapillonnage: statsPhase(a, "papillonnage"),
      statsControle: statsPhase(a, "controle"),
      efficaciteControle:
        a.erreursAttrapees + a.deltasApresControle > 0
          ? Math.round(
              (a.erreursAttrapees /
                (a.erreursAttrapees + a.deltasApresControle)) *
                100,
            )
          : null,
      phaseEvents: undefined,
      moyenneParZoneMs: a.nbZones ? Math.round(a.tempsActifMs / a.nbZones) : 0,
      // Rapidité : articles bipés par minute de temps EFFECTIF (pauses
      // exclues). `null` tant qu'aucun temps n'est mesuré — l'écran affiche
      // alors « — » plutôt qu'un 0 trompeur.
      articlesParMinute:
        a.tempsActifMs > 0
          ? Math.round((a.totalArticles / (a.tempsActifMs / 60000)) * 10) / 10
          : null,
      // Fiabilité : part des lignes bipées qui ont dû être corrigées (en %).
      tauxErreur:
        a.totalArticles > 0
          ? Math.round((a.nbErreurs / a.totalArticles) * 1000) / 10
          : null,
      // Unités par minute : complète articles/min pour les agents qui bipent
      // des grosses quantités par ligne.
      unitesParMinute:
        a.tempsActifMs > 0
          ? Math.round((a.totalQuantite / (a.tempsActifMs / 60000)) * 10) / 10
          : null,
      // Secondes par ligne : la même rapidité, lisible directement.
      secondesParLigne:
        a.totalArticles > 0 && a.tempsActifMs > 0
          ? Math.round(a.tempsActifMs / 1000 / a.totalArticles)
          : null,
      // Taux d'occupation : temps effectif / temps brut (pauses visibles).
      tauxOccupation:
        a.tempsBrutMs > 0
          ? Math.round((a.tempsActifMs / a.tempsBrutMs) * 100)
          : null,
      // Gravité moyenne d'une erreur : |qté corrigée − qté bipée| moyen.
      graviteMoyenne:
        a.nbErreursQte > 0
          ? Math.round((a.graviteTotale / a.nbErreursQte) * 10) / 10
          : null,
      tauxInconnus:
        a.totalArticles > 0
          ? Math.round((a.nbInconnus / a.totalArticles) * 1000) / 10
          : null,
      // Taux d'erreur COMBINÉ (corrections + codes inconnus) : l'axe
      // « fiabilité » du graphique et du score.
      tauxErreurCombine:
        a.totalArticles > 0
          ? Math.round(
              ((a.nbErreurs + a.nbInconnus) / a.totalArticles) * 1000,
            ) / 10
          : null,
      erreurs: a.erreurs.sort(
        (x, y) => new Date(y.at || 0) - new Date(x.at || 0),
      ),
      zones: a.zones.sort((x, y) => new Date(y.at) - new Date(x.at)),
      zonesPhases: a.zonesPhases.sort(
        (x, y) => new Date(y.at || 0) - new Date(x.at || 0),
      ),
    }))
    .sort((x, y) => y.score - x.score || x.nom.localeCompare(y.nom));

  // ── SCORE D'EFFICACITÉ (0-100) : rapidité × fiabilité ────────────────────
  // Percentile de cadence (articles/min) et percentile INVERSE du taux
  // d'erreur combiné (corrections + inconnus), à parts égales. Classés
  // uniquement les agents au-dessus d'un volume minimum : 10 articles sans
  // erreur ne font pas un champion. ⚠️ `score` (nbZones + coupons) reste le
  // tri historique de la liste — le score d'efficacité est un champ À PART.
  const MIN_LIGNES_SCORE = 50;
  const classables = agents.filter(
    (a) => a.totalArticles >= MIN_LIGNES_SCORE && a.articlesParMinute != null,
  );
  const percentile = (valeurs, v) => {
    if (valeurs.length <= 1) return 1;
    let dessous = 0;
    let egaux = 0;
    for (const x of valeurs) {
      if (x < v) dessous += 1;
      else if (x === v) egaux += 1;
    }
    return (dessous + Math.max(0, egaux - 1) / 2) / (valeurs.length - 1);
  };
  const vitesses = classables.map((a) => a.articlesParMinute);
  const tauxCombines = classables.map((a) => a.tauxErreurCombine ?? 0);
  // Phase 05 : Set au lieu de `includes` dans la boucle (O(n²) → O(n)).
  const classablesSet = new Set(classables);
  for (const a of agents) {
    if (!classablesSet.has(a)) {
      a.scoreEfficacite = null;
      continue;
    }
    const pVitesse = percentile(vitesses, a.articlesParMinute);
    const pFiab = 1 - percentile(tauxCombines, a.tauxErreurCombine ?? 0);
    a.scoreEfficacite = Math.round(100 * (0.5 * pVitesse + 0.5 * pFiab));
  }

  // ── Les zones, prêtes à trier côté écran ─────────────────────────────────
  const zonesAnalyse = [...parZone.values()]
    .map((z) => ({
      ...z,
      agentUserIds: undefined,
      nbAgents: z.agentUserIds.size || z.agents.length,
      cadence:
        z.tempsActifMs > 0
          ? Math.round((z.nbRefs / (z.tempsActifMs / 60000)) * 10) / 10
          : null,
      graviteTotale: Math.round(z.graviteTotale * 1000) / 1000,
      qteDeltasVerif: Math.round(z.qteDeltasVerif * 1000) / 1000,
    }))
    // Les plus longues d'abord : la question première de l'écran.
    .sort((x, y) => y.tempsActifMs - x.tempsActifMs);

  res.json({
    session: sessionActive
      ? { _id: sessionActive._id, nom: sessionActive.nom, createdAt: sessionActive.createdAt }
      : null,
    sessions: sessions.map((s) => ({
      _id: s._id,
      nom: s.nom,
      statut: s.statut,
      createdAt: s.createdAt,
    })),
    seuilPauseMs: PAUSE_BIPAGE_MS,
    totaux: {
      nbAgents: agents.length,
      nbZones: agents.reduce((t, a) => t + a.nbZones, 0),
      nbPhases: agents.reduce((t, a) => t + a.totalPhases, 0),
      totalArticles: agents.reduce((t, a) => t + a.totalArticles, 0),
      totalQuantite: agents.reduce((t, a) => t + a.totalQuantite, 0),
      tempsActifMs: agents.reduce((t, a) => t + a.tempsActifMs, 0),
      // Erreurs de comptage (lignes bipées puis corrigées), attribuées ou non.
      nbErreurs: agents.reduce((t, a) => t + a.nbErreurs, 0),
      erreursNonAttribuees,
      nbInconnus: agents.reduce((t, a) => t + a.nbInconnus, 0),
      nbDeltasVerif: zonesAnalyse.reduce((t, z) => t + z.nbDeltasVerif, 0),
    },
    // Volume minimum pour entrer au classement (score d'efficacité).
    minLignesScore: MIN_LIGNES_SCORE,
    // Seuil de pause des phases à coupon (papillonnage / contrôle).
    seuilPausePhaseMs: PAUSE_PHASE_MS,
    agents,
    zones: zonesAnalyse,
  });
});

/**
 * @desc    Écrire l'observation « suivi » d'un bipage (depuis le web).
 *          N'écrase JAMAIS l'observation laissée par l'agent sur le collecteur.
 * @route   PATCH /api/inventaires-collecte/suivi-bipage/:entrepriseId/:id/observation
 * @access  Private (module inventaire, write)
 */
const updateObservationCollecte = asyncHandler(async (req, res) => {
  const collecte = await InventaireCollecte.findById(req.params.id);
  if (!collecte) {
    res.status(404);
    throw new Error("Bipage non trouvé");
  }
  // L'id du bipage vient du client : on vérifie qu'il appartient bien à la
  // société dont l'accès a été validé par checkEntrepriseAccess.
  if (String(collecte.entreprise) !== String(req.params.entrepriseId)) {
    res.status(403);
    throw new Error("Ce bipage n'appartient pas à cette société.");
  }

  collecte.observation = String(req.body.observation || "").trim();
  collecte.observationPar = req.user._id;
  collecte.observationAt = new Date();
  await collecte.save();

  res.json({
    _id: collecte._id,
    observation: collecte.observation,
    observationPar: nomUtilisateur(req.user),
    observationAt: collecte.observationAt,
  });
});

export {
  resoudreZone,
  getSessionActive,
  createCollecte,
  getSuiviBipage,
  getZonesSansBipage,
  supprimerBipageCollecte,
  setMiseAZeroCollecte,
  getLignesBipageCollecte,
  lignesActionCollecte,
  deplacerComptageZone,
  getAgentsInventaire,
  updateObservationCollecte,
  getCollectesEnCours,
  getCollecteById,
  scanArticleCollecte,
  addLigneCollecte,
  updateLigneCollecte,
  deleteLigneCollecte,
  exportCollecte,
  getRecapZones,
  getRecapZonePdf,
  deleteCollecte,
  getCatalogueOffline,
  depotHorsLigne,
};