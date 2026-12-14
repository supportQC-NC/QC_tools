// frontend/src/slices/localisationInventaireApiSlice.js
//
// Module Localisation inventaire : où trouver un article en magasin, d'après
// les bipages d'un inventaire (actif ou archivé).
//
// MODE KIOSQUE (15/12/2026) : les mêmes lectures existent SANS authentification
// sur /api/localisation-kiosque (postes du magasin, société QC uniquement —
// voir backend/routes/localisationKiosqueRoutes.js). Chaque requête de lecture
// accepte un drapeau `kiosque` qui ne change que la base de l'URL ; le
// renommage, lui, reste exclusivement sur la base authentifiée.
import { apiSlice } from "./apiSlice";

const BASE = "/api/localisation-inventaire";
const BASE_KIOSQUE = "/api/localisation-kiosque";
const base = (kiosque) => (kiosque ? BASE_KIOSQUE : BASE);

export const localisationInventaireApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    // Société servie par le kiosque (id + trigramme pour le plan magasin SVG) :
    // la page publique n'a ni session ni sélecteur de société dans l'en-tête.
    getEntrepriseKiosque: builder.query({
      query: () => `${BASE_KIOSQUE}/entreprise`,
    }),

    // Inventaires interrogeables (actif + archivés, avec année et nb de lignes)
    getInventairesLocalisation: builder.query({
      query: ({ entrepriseId, kiosque }) =>
        `${base(kiosque)}/${entrepriseId}/inventaires`,
      providesTags: ["LocalisationInventaire"],
    }),

    // Emplacements (types des fiches d'inventaire) d'un inventaire donné
    getEmplacementsLocalisation: builder.query({
      query: ({ entrepriseId, sessionId, kiosque }) =>
        `${base(kiosque)}/${entrepriseId}/inventaires/${sessionId}/emplacements`,
    }),

    // Localiser un code (NART ou gencod) : zones + voisins de séquence
    rechercherLocalisation: builder.query({
      query: ({ entrepriseId, sessionId, code, emplacement, kiosque }) => ({
        url: `${base(kiosque)}/${entrepriseId}/inventaires/${sessionId}/recherche`,
        params: { code, ...(emplacement ? { emplacement } : {}) },
      }),
    }),

    // Suggestions de la barre de recherche : code partiel OU mots de la
    // désignation (« marteau »), avec les zones de chaque article proposé.
    // `keepUnusedDataFor` court : la frappe produit une requête par saisie
    // stabilisée, inutile de garder longtemps des résultats intermédiaires.
    getSuggestionsLocalisation: builder.query({
      query: ({ entrepriseId, sessionId, q, kiosque }) => ({
        url: `${base(kiosque)}/${entrepriseId}/inventaires/${sessionId}/suggestions`,
        params: { q },
      }),
      keepUnusedDataFor: 30,
    }),

    // Plan schématique de l'inventaire : emplacements → allées → zones
    getPlanLocalisation: builder.query({
      query: ({ entrepriseId, sessionId, kiosque }) =>
        `${base(kiosque)}/${entrepriseId}/inventaires/${sessionId}/plan`,
      providesTags: ["LocalisationInventaire"],
    }),

    // Compteur d'usage (écran admin seulement — pas de variante kiosque,
    // la route n'existe pas sur la base publique).
    getStatsLocalisation: builder.query({
      query: ({ entrepriseId, jours }) => ({
        url: `${BASE}/${entrepriseId}/stats`,
        params: jours ? { jours } : undefined,
      }),
      keepUnusedDataFor: 60,
    }),

    // Renommer un inventaire (nom d'affichage seulement, jamais le slug).
    // ⚠️ JAMAIS de variante kiosque : le kiosque est en lecture seule.
    renommerInventaireLocalisation: builder.mutation({
      query: ({ entrepriseId, sessionId, nom }) => ({
        url: `${BASE}/${entrepriseId}/inventaires/${sessionId}/nom`,
        method: "PATCH",
        body: { nom },
      }),
      invalidatesTags: ["LocalisationInventaire", "InventaireZone"],
    }),
  }),
});

export const {
  useGetEntrepriseKiosqueQuery,
  useGetInventairesLocalisationQuery,
  useGetEmplacementsLocalisationQuery,
  useLazyRechercherLocalisationQuery,
  useGetSuggestionsLocalisationQuery,
  useGetPlanLocalisationQuery,
  useGetStatsLocalisationQuery,
  useRenommerInventaireLocalisationMutation,
} = localisationInventaireApiSlice;
