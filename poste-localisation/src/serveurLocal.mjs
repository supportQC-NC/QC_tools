// poste-localisation/src/serveurLocal.mjs
//
// Le petit serveur HTTP local du poste (127.0.0.1 uniquement) : il sert le
// build web de l'écran kiosque et implémente les MÊMES routes que
// /api/localisation-kiosque — l'écran web tourne donc tel quel, sans aucune
// modification. Les données viennent exclusivement des partages réseau :
//   - article.dbf / fourniss.dbf (cheminBase)        → services DBF du backend
//   - dictionnaire des rayons (cheminRapportReception → dossier collecteur)
//   - photos (dossierPhotos)
//   - snapshots de bipages (dossierSnapshots)         → bipagesLocaux
// Aucun appel internet, aucun Mongo. Ce fichier est BUNDLÉ par esbuild avec
// les services backend qu'il importe (scripts/build.mjs) : une seule source.

import express from "express";
import path from "path";
import fs from "fs";
import {
  ficheArticle,
  nartsParFournisseur,
  suggestionsCatalogue,
  corrigerSaisie,
  avecBudget,
  construireTesteurFoto,
  BUDGET_FOURNISSEUR_MS,
} from "../../backend/services/localisationAssisteeService.js";
import {
  findPhotoFile,
  nettoyerNartPhoto,
  MIME_TYPES,
} from "../../backend/utils/photosArticles.js";
import articleCacheService from "../../backend/services/articleService.js";
import fournissCacheService from "../../backend/services/fournissCacheService.js";
import { buildIndexRayons } from "../../backend/services/dictionnaireRayonsService.js";
import * as bip from "./bipagesLocaux.mjs";

export const creerServeurLocal = ({ config, dossierBuild: dossierBuildBrut }) => {
  // res.sendFile exige un chemin ABSOLU — on résout une fois pour toutes.
  const dossierBuild = path.resolve(dossierBuildBrut);
  // L'« entreprise » des services DBF : un objet simple portant les chemins
  // du config.json (pas de Mongo, pas de getters d'environnement).
  const entreprise = {
    _id: "poste-local",
    nomDossierDBF: config.nomDossierDBF,
    trigramme: config.trigramme,
    nomComplet: config.nomComplet,
    cheminBase: config.cheminBase,
    cheminRapportReception: config.cheminRapportReception,
  };

  // PRÉCHAUFFAGE des caches DBF au démarrage : sans lui, le PREMIER scan du
  // jour attendait le chargement d'article.dbf (~15 s via le partage). Sur ce
  // poste dédié c'est sans risque — contrairement au process de l'API, aucun
  // collecteur ne partage son event loop (l'interdiction de préchauffage du
  // 07/12/2026 ne vise que le VPS). Best-effort : partage injoignable au
  // boot → le premier scan rechargera, comme avant.
  setTimeout(() => {
    articleCacheService.getArticles(entreprise).catch(() => {});
    fournissCacheService.getFournisseurs(entreprise).catch(() => {});
    buildIndexRayons(entreprise).catch(() => {});
  }, 500);

  const app = express();
  const api = express.Router();

  // Express 4 n'attrape pas les rejets des handlers async : on les route
  // vers le middleware d'erreur (même rôle que asyncHandler côté serveur).
  const ah = (fn) => (req, res, next) => fn(req, res, next).catch(next);

  const chargerOu404 = (req, res) => {
    const charge = bip.chargerSession(
      config.dossierSnapshots,
      req.params.sessionId,
    );
    if (!charge) {
      res.status(404).json({
        message:
          "Inventaire introuvable — snapshot absent du partage (voir dossierSnapshots).",
      });
      return null;
    }
    return charge;
  };

  api.get("/entreprise", (req, res) => {
    res.json({
      _id: entreprise._id,
      trigramme: entreprise.trigramme,
      nomComplet: entreprise.nomComplet,
    });
  });

  // Diagnostic du poste : chaque partage est-il joignable ? (ouvrir
  // /api/localisation-kiosque/etat dans le navigateur du poste)
  api.get("/etat", (req, res) => {
    const teste = (p) => {
      try {
        return fs.existsSync(p);
      } catch {
        return false;
      }
    };
    res.json({
      base: teste(path.join(config.cheminBase, config.nomDossierDBF)),
      photos: teste(config.dossierPhotos),
      snapshots: teste(path.join(config.dossierSnapshots, "index.json")),
      dictionnaire: teste(config.cheminRapportReception),
    });
  });

  api.get("/photo/:nart", (req, res) => {
    const nartClean = nettoyerNartPhoto(req.params.nart);
    const resultat = nartClean
      ? findPhotoFile(config.dossierPhotos, nartClean)
      : null;
    if (!resultat) {
      res.status(404).json({ message: "Photo non trouvée." });
      return;
    }
    res.setHeader(
      "Content-Type",
      MIME_TYPES[resultat.extension.toLowerCase()] || "image/jpeg",
    );
    res.setHeader("Cache-Control", "public, max-age=3600");
    fs.createReadStream(resultat.photoPath).pipe(res);
  });

  api.get("/:entrepriseId/inventaires", (req, res) => {
    res.json(bip.listerInventaires(config.dossierSnapshots));
  });

  api.get("/:entrepriseId/inventaires/:sessionId/emplacements", (req, res) => {
    const charge = chargerOu404(req, res);
    if (!charge) return;
    res.json(bip.listerEmplacements(charge.session));
  });

  api.get("/:entrepriseId/inventaires/:sessionId/plan", (req, res) => {
    const charge = chargerOu404(req, res);
    if (!charge) return;
    res.json(bip.construirePlan({ charge }));
  });

  // Même déroulé que le contrôleur serveur (recherche → fiche ERP → repli
  // rayon → vignettes), SANS compteur d'usage (choix client pour le poste).
  api.get(
    "/:entrepriseId/inventaires/:sessionId/recherche",
    ah(async (req, res) => {
      const code = String(req.query.code || "").trim();
      if (!code) {
        res
          .status(400)
          .json({ message: "Saisissez un code article (NART ou code-barres)." });
        return;
      }
      const charge = chargerOu404(req, res);
      if (!charge) return;
      const resultat = bip.rechercherArticle({
        charge,
        code,
        emplacement: String(req.query.emplacement || "").trim(),
      });
      const fiche = await ficheArticle(entreprise, code);
      let rayons = [];
      if (!resultat.occurrences.length && !fiche) {
        rayons = bip.contenuRayon({ charge, saisie: code });
      }
      try {
        const aFoto = await construireTesteurFoto(entreprise);
        for (const o of resultat.occurrences) {
          for (const v of o.voisins) v.foto = aFoto(v.nart);
        }
        for (const r of rayons) {
          for (const l of r.lignes) l.foto = aFoto(l.nart);
        }
      } catch {
        /* DBF inaccessible : pas de vignettes */
      }
      res.json({
        session: {
          _id: charge.session._id,
          nom: charge.session.nom,
          statut: charge.session.statut,
        },
        code,
        fiche,
        rayons,
        ...resultat,
      });
    }),
  );

  // Même assemblage que le contrôleur serveur : bipés d'abord, catalogue
  // ensuite, correction de frappe quand la passe stricte n'est pas pertinente.
  const assemblerSuggestions = async ({ charge, q }) => {
    const [narts, catalogue] = await Promise.all([
      avecBudget(nartsParFournisseur(entreprise, q), BUDGET_FOURNISSEUR_MS),
      avecBudget(suggestionsCatalogue(entreprise, q), BUDGET_FOURNISSEUR_MS),
    ]);
    const reponse = bip.suggererArticles({
      charge,
      q,
      nartsFournisseur: narts,
    });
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

  api.get(
    "/:entrepriseId/inventaires/:sessionId/suggestions",
    ah(async (req, res) => {
      const q = String(req.query.q || "").trim();
      if (!q) {
        res.json({ suggestions: [] });
        return;
      }
      const charge = chargerOu404(req, res);
      if (!charge) return;
      let { reponse, pertinent } = await assemblerSuggestions({ charge, q });
      if (!pertinent) {
        const corrige = await avecBudget(
          corrigerSaisie(entreprise, q),
          BUDGET_FOURNISSEUR_MS,
        );
        if (corrige && corrige !== q.toLowerCase()) {
          const seconde = await assemblerSuggestions({ charge, q: corrige });
          if (seconde.pertinent) {
            seconde.reponse.corrige = corrige;
            reponse = seconde.reponse;
          }
        }
      }
      res.json(reponse);
    }),
  );

  app.use("/api/localisation-kiosque", api);

  // Le build web de l'écran (CRA) : fichiers statiques + repli SPA.
  app.use(express.static(dossierBuild));
  app.get("*", (req, res) => {
    if (req.path.startsWith("/api/")) {
      res.status(404).json({ message: "Route inconnue sur le poste." });
      return;
    }
    res.sendFile(path.join(dossierBuild, "index.html"));
  });

  // En DERNIER : le middleware d'erreur (sinon il ne voit rien passer).
  app.use((err, req, res, next) => {
    console.error(`[poste] ${req.method} ${req.url} :`, err.message);
    res.status(500).json({ message: err.message });
  });

  return app;
};
