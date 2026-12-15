// frontend/src/slices/bipageApiSlice.js
import { apiSlice } from "./apiSlice";

const BASE = "/api/bipages";

// Invalidations CIBLÉES par société (27/11/2026) : le tag nu "Bipage"
// refetchait TOUTES les queries du module (liste + chaque combinaison de
// filtres en cache + feuille d'écarts + stats + contexte contrôle), sur un
// backend où chacune coûte cher. Chaque facette porte un id par société ;
// une invalidation du TYPE nu (init/annulation d'inventaire, vérification
// point rouge) continue de tout rafraîchir — c'est voulu, c'est une table
// rase. `updateBipage` reste SANS invalidation (mise à jour locale).
const tagsBipage = (entrepriseId, ...facettes) =>
  facettes.map((f) => ({ type: "Bipage", id: `${f}-${entrepriseId}` }));

/** URL d'export CSV (relative à BASE_URL). Inclut zone, type et recherches. */
export const getBipagesCsvUrl = (
  entrepriseId,
  { zone, type, search, nart, gencod, marque, verif, pointrouge } = {},
) => {
  const params = new URLSearchParams();
  if (zone) params.set("zone", zone);
  if (type) params.set("type", type);
  if (search) params.set("search", search);
  // Recherches SÉPARÉES NART / GENCODE (12/12/2026) — remplacent `search` à
  // l'écran, qui reste accepté côté serveur.
  if (nart) params.set("nart", nart);
  if (gencod) params.set("gencod", gencod);
  // Audit point rouge négatif (magasin).
  if (pointrouge) params.set("pointrouge", "1");
  // L'export suit le filtre affiché : exporter « tout » depuis un écran filtré
  // sur les lignes corrigées serait un piège.
  if (marque) params.set("marque", marque);
  // Même logique pour le filtre de vérification contrôle (non = à vérifier).
  if (verif) params.set("verif", verif);
  const qs = params.toString();
  return `${BASE}/${entrepriseId}/export${qs ? `?${qs}` : ""}`;
};

export const bipageApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    getBipages: builder.query({
      query: ({
        entrepriseId,
        zone,
        type,
        search,
        nart,
        gencod,
        marque,
        surstock,
        verif,
        pointrouge,
        anomalie,
      }) => {
        const params = new URLSearchParams();
        if (zone) params.set("zone", zone);
        if (type) params.set("type", type);
        if (search) params.set("search", search);
        // Recherches séparées NART / GENCODE (12/12/2026).
        if (nart) params.set("nart", nart);
        if (gencod) params.set("gencod", gencod);
        if (marque) params.set("marque", marque);
        // Sur-comptage : somme bipée par article > stock théorique.
        if (surstock) params.set("surstock", "1");
        // Audit point rouge négatif (magasin) + bipages d'origine même NART.
        if (pointrouge) params.set("pointrouge", "1");
        // Vérification contrôle : non = zones à vérifier, oui = vérifiées.
        if (verif) params.set("verif", verif);
        // Filtre ANOMALIE serveur (13/12/2026) : toute la session, plafond
        // appliqué après.
        if (anomalie) params.set("anomalie", anomalie);
        const qs = params.toString();
        return `${BASE}/${entrepriseId}${qs ? `?${qs}` : ""}`;
      },
      providesTags: (r, e, arg) => [
        { type: "Bipage", id: `LISTE-${arg.entrepriseId}` },
      ],
    }),

    // Classement des zones les plus retouchées à la main, par emplacement.
    // `tout` : renvoie TOUTES les zones (listing complet) au lieu des seules
    // zones à problème. Le tableau de bord n'en a pas besoin — lui envoyer les
    // 622 zones à chaque chargement serait du gâchis.
    getStatsZonesRetouchees: builder.query({
      query: ({ entrepriseId, tout = false }) =>
        `${BASE}/${entrepriseId}/stats-zones${tout ? "?tout=1" : ""}`,
      providesTags: (r, e, arg) => [
        { type: "Bipage", id: `STATS-${arg.entrepriseId}` },
      ],
    }),

    // Détection doublons : zones où un même article revient plusieurs fois
    // avec la même quantité bipée (zone probablement re-bipée par erreur).
    // Rafraîchie par toute invalidation du type « Bipage » (mise à 0,
    // suppression d'un bipage, recommencer la zone…).
    getDoublonsBipage: builder.query({
      query: (entrepriseId) => `${BASE}/${entrepriseId}/doublons`,
      providesTags: (r, e, entrepriseId) => [
        { type: "Bipage", id: `DOUBLONS-${entrepriseId}` },
      ],
    }),

    // Proformas intégrées par zone sur l'inventaire actif (tableau de bord).
    getStatsProformasZones: builder.query({
      query: ({ entrepriseId }) => `${BASE}/${entrepriseId}/stats-proformas-zones`,
      providesTags: (r, e, arg) => [
        { type: "Bipage", id: `STATS-${arg.entrepriseId}` },
      ],
    }),

    // TOUS les imports (proformas / Excel) de l'inventaire actif, par document
    // × zone × mode — section « Imports » de l'écran Danger.
    getImportsBipage: builder.query({
      query: (entrepriseId) => `${BASE}/${entrepriseId}/imports`,
      providesTags: (r, e, entrepriseId) => [
        { type: "Bipage", id: `IMPORTS-${entrepriseId}` },
      ],
    }),

    // SUPPRESSION d'imports (écran Danger, super-admin) : `references` pour
    // des imports précis, ou { zoneCode, zoneType } pour toute la zone. Les
    // fiches des zones touchées sont régénérées côté serveur → on invalide
    // aussi FicheControle (liste de l'écran Fiches de contrôle et du Danger).
    supprimerImportsBipage: builder.mutation({
      query: ({ entrepriseId, references, zoneCode, zoneType }) => ({
        url: `${BASE}/${entrepriseId}/imports`,
        method: "DELETE",
        body: { references, zoneCode, zoneType },
      }),
      invalidatesTags: (r, e, arg) => [
        ...tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS", "IMPORTS", "CONTEXTE"),
        "InventaireZone",
        "FicheControle",
      ],
    }),

    updateBipage: builder.mutation({
      query: ({ entrepriseId, id, body }) => ({
        url: `${BASE}/${entrepriseId}/${id}`,
        method: "PUT",
        body,
      }),
      // pas d'invalidation globale : on met à jour la ligne localement
    }),

    // Ajout d'une ligne A LA MAIN dans la zone filtree. La zone et
    // l'emplacement viennent du filtre de l'ecran, jamais d'une saisie.
    // Invalide la liste : la nouvelle ligne doit apparaître a sa place dans le
    // tri du serveur, pas être poussée a la main en fin de tableau.
    ajouterLigneBipage: builder.mutation({
      query: ({ entrepriseId, body }) => ({
        url: `${BASE}/${entrepriseId}/ligne`,
        method: "POST",
        body,
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // Ajout de PLUSIEURS lignes d'un bloc (« NART / qté » par ligne) dans la
    // zone filtrée — mêmes règles que l'ajout unitaire.
    ajouterLignesBipage: builder.mutation({
      query: ({ entrepriseId, body }) => ({
        url: `${BASE}/${entrepriseId}/lignes`,
        method: "POST",
        body,
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // ─── Ajout contrôle inventaire ────────────────────────────────────────
    // Contexte du formulaire : session active, zones de l'inventaire et
    // emplacements (mêmes types que le filtre du Détail des bipages).
    getContexteControle: builder.query({
      query: (entrepriseId) => `${BASE}/${entrepriseId}/controle-contexte`,
      providesTags: (r, e, entrepriseId) => [
        { type: "Bipage", id: `CONTEXTE-${entrepriseId}` },
      ],
    }),

    // Résolution dynamique du code saisi (NART ou gencode, renvois GENDOUBL
    // suivis vers la fiche active) : désignation, NART, gencode, stock.
    resoudreArticleControle: builder.query({
      query: ({ entrepriseId, code }) =>
        `${BASE}/${entrepriseId}/resoudre-article?code=${encodeURIComponent(code)}`,
      keepUnusedDataFor: 30,
    }),

    // Ajout d'une ligne de bipage « contrôle » (zone facultative → CONTROLE).
    // Invalide la liste : la ligne doit apparaître dans le Détail des bipages
    // et dans le calcul des écarts.
    ajouterLigneControle: builder.mutation({
      query: ({ entrepriseId, body }) => ({
        url: `${BASE}/${entrepriseId}/ligne-controle`,
        method: "POST",
        body,
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // Ajout de PLUSIEURS bipages de contrôle d'un coup (13/12/2026) — une
    // ligne « CODE / qté » par article, mêmes règles que l'unitaire.
    ajouterLignesControle: builder.mutation({
      query: ({ entrepriseId, body }) => ({
        url: `${BASE}/${entrepriseId}/lignes-controle`,
        method: "POST",
        body,
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // Correction d'un ajout de contrôle saisi par erreur (code re-résolu,
    // zone/emplacement/quantité/observation) — lignes « controle » seulement,
    // sans marquage « corrigée ».
    modifierLigneControle: builder.mutation({
      query: ({ entrepriseId, id, body }) => ({
        url: `${BASE}/${entrepriseId}/ligne-controle/${id}`,
        method: "PUT",
        body,
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // Suppression d'un ajout de contrôle saisi par erreur.
    supprimerLigneControle: builder.mutation({
      query: ({ entrepriseId, id }) => ({
        url: `${BASE}/${entrepriseId}/ligne-controle/${id}`,
        method: "DELETE",
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // « Recommencer » une zone : efface lignes + statut imprimé + fichiers .DAT/PDF,
    // et réautorise le re-bipage. Invalide la liste pour rafraîchir l'écran.
    recommencerZone: builder.mutation({
      query: ({ entrepriseId, zoneCode }) => ({
        url: `${BASE}/${entrepriseId}/recommencer`,
        method: "POST",
        body: { zoneCode },
      }),
      // La table rase emporte aussi les imports de la zone.
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS", "IMPORTS"),
    }),

    // VÉRIFICATION CONTRÔLE : marquer/démarquer une zone « vérifiée » (étape
    // manuelle après le contrôle, sans code-barres). Invalide la liste (le
    // filtre « À vérifier » doit purger la zone) et la session de zones (la
    // Progression affiche l'état).
    setVerificationZone: builder.mutation({
      query: ({ entrepriseId, zoneCode, zoneType, verifie }) => ({
        url: `${BASE}/${entrepriseId}/zone-verification`,
        method: "POST",
        body: { zoneCode, zoneType, verifie },
      }),
      invalidatesTags: (r, e, arg) => [
        ...tagsBipage(arg.entrepriseId, "LISTE"),
        "InventaireZone",
      ],
    }),

    // Figer / défiger / reprendre le stock : photo de la base article pour que
    // la feuille d'écarts compare à un stock STABLE pendant l'inventaire.
    // `mode` : "figer" (photo NEUVE, remplace la précédente), "defiger"
    // (retour au stock live, la photo est CONSERVÉE), "reprendre" (réactive la
    // photo conservée telle quelle). `actif` est envoyé en plus pour un
    // backend antérieur au mode « reprendre » (figer/défiger seulement).
    setStockFige: builder.mutation({
      query: ({ entrepriseId, mode }) => ({
        url: `${BASE}/${entrepriseId}/stock-fige`,
        method: "POST",
        body: { mode, actif: mode !== "defiger" },
      }),
      // « InventaireZone » : la feuille d'écarts du bloc Danger lit la photo
      // (session.stockFige) via getActiveSession — l'état figé/défigé doit s'y
      // refléter sans recharger la page (16/12/2026).
      invalidatesTags: (r, e, arg) => [
        ...tagsBipage(arg.entrepriseId, "LISTE", "ECARTS"),
        "InventaireZone",
      ],
    }),

    // Mode « Calcul des écarts » : la feuille d'écarts en JSON (mêmes filtres
    // et mêmes groupes que le document imprimé), pour relecture et correction
    // à l'écran avant impression. `ordre` : tri dans les groupes (nart|design).
    getEcartsBipage: builder.query({
      query: ({
        entrepriseId,
        groupBy,
        seuil,
        perimetre,
        ordre,
        anomalie,
        narts,
        zone,
        type,
        search,
        nart,
        gencod,
        marque,
        groupe,
        gisement,
        valeurs,
      }) => {
        const params = new URLSearchParams({ format: "json" });
        // Sous-filtre du regroupement (15/12/2026) : clés de groupe cochées
        // (fournisseurs, familles…) — l'écran affiche ce que le PDF sortira.
        if (valeurs) params.set("valeurs", valeurs);
        if (groupBy) params.set("groupBy", groupBy);
        if (seuil) params.set("seuil", seuil);
        if (perimetre) params.set("perimetre", perimetre);
        if (ordre) params.set("ordre", ordre);
        // Filtres « par fiche article » (groupe / gisement Stock XL,
        // 13/12/2026) : la feuille ne garde que les articles de ce groupe /
        // de ce gisement (GISM1 ou GISM2).
        if (groupe) params.set("groupe", groupe);
        if (gisement) params.set("gisement", gisement);
        // Type d'anomalie : manquant | excedent | multizone | inconnu.
        if (anomalie) params.set("anomalie", anomalie);
        // Regroupement « Liste de NART » : les NART saisis (séparés par des
        // virgules) — la liste EST le périmètre de la feuille.
        if (narts) params.set("narts", narts);
        if (zone) params.set("zone", zone);
        if (type) params.set("type", type);
        if (search) params.set("search", search);
        // Recherches séparées NART / GENCODE (12/12/2026).
        if (nart) params.set("nart", nart);
        if (gencod) params.set("gencod", gencod);
        if (marque) params.set("marque", marque);
        return `${BASE}/${entrepriseId}/ecarts?${params.toString()}`;
      },
      providesTags: (r, e, arg) => [
        { type: "Bipage", id: `ECARTS-${arg.entrepriseId}` },
      ],
    }),

    // SYNTHÈSE des écarts pour le TABLEAU DE BORD (16/12/2026, demande
    // client) : les MÊMES chiffres que la feuille d'écarts générée (périmètre
    // « articles comptés », seuil 0, exclusions, corrections, stock figé) —
    // totaux net/manquants/excédents/ampleur, classement des zones (articles
    // multi-zones à part) et des fournisseurs. Même facette de cache que la
    // feuille : toute correction la rafraîchit.
    getEcartsDashboard: builder.query({
      query: (entrepriseId) =>
        `${BASE}/${entrepriseId}/ecarts?format=dashboard`,
      providesTags: (r, e, entrepriseId) => tagsBipage(entrepriseId, "ECARTS"),
    }),

    // Correction du TOTAL bipé d'un article dans UN gisement (mode « Calcul
    // des écarts ») : la différence est appliquée à la ligne la plus récente
    // du couple article × gisement, avec la traçabilité d'une correction.
    setEcartQteZone: builder.mutation({
      // `ligneId` (12/12/2026, feuille sans fusion) : cible UNE LigneBipage
      // précise — sans lui le serveur retombe sur l'ancien total par couple.
      query: ({ entrepriseId, cle, zoneCode, zoneType, qte, ligneId }) => ({
        url: `${BASE}/${entrepriseId}/ecarts/qte`,
        method: "PUT",
        body: { cle, zoneCode, zoneType, qte, ligneId },
      }),
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS"),
    }),

    // Liste d'EXCLUSION de la feuille d'écarts (12/12/2026) : NART mémorisés
    // sur l'inventaire + interrupteur — serveur, pas localStorage : la liste
    // vaut pour tous les utilisateurs et pour le PDF/Excel.
    getEcartsExclusions: builder.query({
      query: ({ entrepriseId }) => `${BASE}/${entrepriseId}/ecarts/exclusions`,
      providesTags: (r, e, arg) => tagsBipage(arg.entrepriseId, "EXCLUSIONS"),
    }),
    setEcartsExclusions: builder.mutation({
      query: ({ entrepriseId, narts, actif }) => ({
        url: `${BASE}/${entrepriseId}/ecarts/exclusions`,
        method: "PUT",
        body: { narts, actif },
      }),
      // ECARTS : la feuille (écran) se recalcule dès que la liste ou
      // l'interrupteur change.
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "EXCLUSIONS", "ECARTS"),
    }),

    // Attributs artplus (groupe/famille/sous-famille) de la société :
    // conditionne les options « Regrouper par » de la feuille d'écarts.
    // Tout à false quand la société n'a pas d'artplus.dbf.
    getArtplusGroupes: builder.query({
      query: (entrepriseId) => `${BASE}/${entrepriseId}/artplus-groupes`,
      keepUnusedDataFor: 600,
    }),

    // Valeurs disponibles des filtres « par fiche article » des réglages de
    // la feuille d'écarts : groupes (article.GROUPE) et gisements (GISM1 +
    // GISM2) du fichier articles, avec compteur (13/12/2026).
    getFiltresArticlesEcarts: builder.query({
      query: (entrepriseId) => `${BASE}/${entrepriseId}/filtres-articles`,
      keepUnusedDataFor: 600,
    }),

    // Purge de l'affichage « corrigé » de la feuille d'écarts : les lignes
    // corrigées (affichées même sous le seuil) redeviennent soumises aux
    // filtres normaux. Portée = les filtres COURANTS de l'écran. La trace de
    // correction (repère du mode lignes, valeurs d'origine) est conservée.
    purgerCorrectionsEcarts: builder.mutation({
      query: ({ entrepriseId, zone, type, search, nart, gencod, marque }) => {
        const params = new URLSearchParams();
        if (zone) params.set("zone", zone);
        if (type) params.set("type", type);
        if (search) params.set("search", search);
        // Recherches séparées NART / GENCODE (12/12/2026).
        if (nart) params.set("nart", nart);
        if (gencod) params.set("gencod", gencod);
        if (marque) params.set("marque", marque);
        const qs = params.toString();
        return {
          url: `${BASE}/${entrepriseId}/ecarts/purger-corrections${qs ? `?${qs}` : ""}`,
          method: "POST",
        };
      },
      invalidatesTags: (r, e, arg) =>
        tagsBipage(arg.entrepriseId, "LISTE", "ECARTS"),
    }),

    // Gisements d'un emplacement, lus dans la fiche article (zones proposées
    // à l'import, même sans bipage ni fiche zone).
    getGisementsEmplacement: builder.query({
      query: ({ entrepriseId, emplacement }) =>
        `${BASE}/${entrepriseId}/gisements-emplacement?emplacement=${encodeURIComponent(emplacement)}`,
      keepUnusedDataFor: 300,
    }),

    // ─── Import depuis les proformas de l'ERP ──────────────────────────────
    getProformasBipage: builder.query({
      query: ({ entrepriseId, dateDebut, dateFin, clients }) => {
        const params = new URLSearchParams();
        if (dateDebut) params.set("dateDebut", dateDebut);
        if (dateFin) params.set("dateFin", dateFin);
        if (clients) params.set("clients", clients);
        const qs = params.toString();
        return `${BASE}/${entrepriseId}/proformas${qs ? `?${qs}` : ""}`;
      },
      keepUnusedDataFor: 30,
    }),

    // Aperçu AVANT écriture : impact article par article (déjà compté →
    // mouvement → résultat) et état des phases de la zone.
    apercuImportProformas: builder.mutation({
      query: ({ entrepriseId, zoneCode, emplacement, items, mode }) => ({
        url: `${BASE}/${entrepriseId}/proformas/apercu`,
        method: "POST",
        body: { zoneCode, emplacement, items, mode },
      }),
    }),

    importProformasBipage: builder.mutation({
      // La ZONE est choisie dans l'écran et vaut pour toute la sélection ;
      // `items` ne porte plus que les numéros (et l'agent si on le surcharge).
      // `mode` : inventaire | deduction. `imprimer: false` (08/12/2026) :
      // l'écran demande APRÈS l'import si la fiche part à l'imprimante —
      // l'archivage et les lignes sont identiques dans les deux cas.
      query: ({ entrepriseId, zoneCode, emplacement, items, mode, imprimer }) => ({
        url: `${BASE}/${entrepriseId}/import-proformas`,
        method: "POST",
        body: { zoneCode, emplacement, items, mode, imprimer },
      }),
      // La session porte les phases : un import peut les cocher automatiquement.
      invalidatesTags: (r, e, arg) => [
        ...tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS", "IMPORTS", "CONTEXTE"),
        "InventaireZone",
      ],
    }),

    // Impression À LA DEMANDE de la fiche d'imports d'une zone : le choix
    // « Imprimer » proposé après l'import. L'agent local imprime au passage
    // suivant (reprintRequested).
    imprimerFicheImportsZone: builder.mutation({
      query: ({ entrepriseId, zoneCode, emplacement }) => ({
        url: `${BASE}/${entrepriseId}/fiche-zone-imports/imprimer`,
        method: "POST",
        body: { zoneCode, emplacement },
      }),
      // L'écran Fiches de contrôle affiche « Envoi imprimante… ».
      invalidatesTags: ["FicheControle"],
    }),

    // ─── Import depuis un fichier Excel ───────────────────────────────────
    // Le nom du fichier n'a plus aucun rôle fonctionnel : zone, emplacement et
    // mode voyagent en query (et non en champs de formulaire), ils restent
    // lisibles côté serveur quel que soit l'ordre des parties du multipart.
    // Aperçu AVANT écriture (13/12/2026) : même écran de confirmation que les
    // proformas — le fichier est renvoyé une seconde fois à l'import réel.
    apercuImportExcelBipage: builder.mutation({
      query: ({ entrepriseId, file, mode, zoneCode, emplacement }) => {
        const formData = new FormData();
        formData.append("file", file, file.name);
        const params = new URLSearchParams({
          mode: mode === "deduction" ? "deduction" : "inventaire",
          zoneCode: zoneCode || "",
        });
        if (emplacement) params.set("emplacement", emplacement);
        return {
          url: `${BASE}/${entrepriseId}/import-excel/apercu?${params.toString()}`,
          method: "POST",
          body: formData,
        };
      },
    }),
    importExcelBipage: builder.mutation({
      // `imprimer: false` (13/12/2026) : l'écran demande APRÈS l'import si la
      // fiche part à l'imprimante — défaut (omis) = impression auto historique.
      query: ({ entrepriseId, file, mode, zoneCode, emplacement, imprimer }) => {
        const formData = new FormData();
        formData.append("file", file, file.name);
        const params = new URLSearchParams({
          mode: mode === "deduction" ? "deduction" : "inventaire",
          zoneCode: zoneCode || "",
        });
        if (emplacement) params.set("emplacement", emplacement);
        if (imprimer === false) params.set("imprimer", "0");
        return {
          url: `${BASE}/${entrepriseId}/import-excel?${params.toString()}`,
          method: "POST",
          body: formData,
        };
      },
      invalidatesTags: (r, e, arg) => [
        ...tagsBipage(arg.entrepriseId, "LISTE", "ECARTS", "STATS", "IMPORTS", "CONTEXTE"),
        "InventaireZone",
      ],
    }),
  }),
});

/** URL du modèle Excel d'import (relative à BASE_URL). */
export const getModeleExcelBipageUrl = (entrepriseId) =>
  `${BASE}/${entrepriseId}/modele-excel`;

/** URL de l'export PDF des doublons isolés (liste de contrôle rayon). */
export const getDoublonsPdfUrl = (entrepriseId, { type } = {}) => {
  const params = new URLSearchParams();
  if (type) params.set("type", type);
  const qs = params.toString();
  return `${BASE}/${entrepriseId}/doublons/pdf${qs ? `?${qs}` : ""}`;
};

export const {
  useGetBipagesQuery,
  useGetStatsZonesRetoucheesQuery,
  useGetDoublonsBipageQuery,
  useGetStatsProformasZonesQuery,
  useGetImportsBipageQuery,
  useSupprimerImportsBipageMutation,
  useUpdateBipageMutation,
  useAjouterLigneBipageMutation,
  useAjouterLignesBipageMutation,
  useImprimerFicheImportsZoneMutation,
  useGetContexteControleQuery,
  useLazyResoudreArticleControleQuery,
  useAjouterLigneControleMutation,
  useAjouterLignesControleMutation,
  useModifierLigneControleMutation,
  useSupprimerLigneControleMutation,
  useRecommencerZoneMutation,
  useSetVerificationZoneMutation,
  useSetStockFigeMutation,
  useGetEcartsBipageQuery,
  useGetEcartsDashboardQuery,
  useSetEcartQteZoneMutation,
  useGetEcartsExclusionsQuery,
  useSetEcartsExclusionsMutation,
  usePurgerCorrectionsEcartsMutation,
  useGetArtplusGroupesQuery,
  useGetFiltresArticlesEcartsQuery,
  useGetGisementsEmplacementQuery,
  useLazyGetProformasBipageQuery,
  useApercuImportProformasMutation,
  useImportProformasBipageMutation,
  useApercuImportExcelBipageMutation,
  useImportExcelBipageMutation,
} = bipageApiSlice;