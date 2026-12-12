// frontend/src/slices/inventaireCollecteApiSlice.js
import { apiSlice } from "./apiSlice";

const BASE = "/api/inventaires-collecte";

// Phase 05 (07/12/2026) — tags SCOPÉS PAR SOCIÉTÉ (même motif que
// bipageApiSlice) : une action sur la société A ne fait plus refetcher les
// écrans montés sur la société B. Les invalidations « type seul » émises par
// d'autres slices (zoneApiSlice, localisation…) atteignent toujours ces tags
// scopés — c'est la sémantique RTK Query. Fraîcheur et comportements pour UNE
// société : inchangés.
const tagZone = (entrepriseId) => [
  { type: "InventaireZone", id: entrepriseId || "?" },
];
const tagSuivi = (entrepriseId) => [
  { type: "SuiviBipage", id: entrepriseId || "?" },
];

export const inventaireCollecteApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    // Récap de la session ACTIVE, regroupé par zone, avec écarts
    // (quantité bipée − stock théorique S1+S2+S3+S4+S5).
    getRecapZones: builder.query({
      query: (entrepriseId) => `${BASE}/recap-zones/${entrepriseId}`,
      providesTags: (r, e, entrepriseId) => tagZone(entrepriseId),
    }),

    // Résumé des écarts PAR ZONE, sans le détail des lignes. Endpoint séparé
    // plutôt qu'un paramètre sur getRecapZones : les deux réponses n'ont ni la
    // même forme ni le même poids, les mélanger dans une même entrée de cache
    // ferait servir l'une à la place de l'autre.
    getRecapZonesResume: builder.query({
      query: (entrepriseId) =>
        `${BASE}/recap-zones/${entrepriseId}?resume=1`,
      providesTags: (r, e, entrepriseId) => tagZone(entrepriseId),
    }),

    // ─── Suivi bipage ────────────────────────────────────────────────────
    // Qui a bipé quelle zone, quand, combien de temps, avec quelles
    // observations (agent sur le collecteur + suivi depuis le web).
    getSuiviBipage: builder.query({
      query: ({ entrepriseId, session, statut, search }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}`,
        params: {
          ...(session && { session }),
          ...(statut && { statut }),
          ...(search && { search }),
        },
      }),
      providesTags: (r, e, arg) => tagSuivi(arg?.entrepriseId),
    }),

    // ─── Zones sans aucun bipage ─────────────────────────────────────────
    // Zones ACTIVES (snapshot, non neutralisées) qui n'ont aucune ligne de
    // bipage — ce qu'il reste à compter. Scopé par société comme le reste.
    getZonesSansBipage: builder.query({
      query: ({ entrepriseId, session, type, search }) => ({
        url: `${BASE}/zones-sans-bipage/${entrepriseId}`,
        params: {
          ...(session && { session }),
          ...(type && { type }),
          ...(search && { search }),
        },
      }),
      providesTags: (r, e, arg) => tagZone(arg?.entrepriseId),
    }),

    // ─── Agents de l'inventaire ──────────────────────────────────────────
    // Une ligne par personne ayant travaillé sur l'inventaire : zones bipées
    // au collecteur ET coupons détachables rapportés.
    getAgentsInventaire: builder.query({
      query: ({ entrepriseId, session }) => ({
        url: `${BASE}/agents-inventaire/${entrepriseId}`,
        params: { ...(session && { session }) },
      }),
      providesTags: (r, e, arg) => tagSuivi(arg?.entrepriseId),
    }),

    updateObservationBipage: builder.mutation({
      query: ({ entrepriseId, id, observation }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}/${id}/observation`,
        method: "PATCH",
        body: { observation },
      }),
      invalidatesTags: (r, e, arg) => tagSuivi(arg?.entrepriseId),
    }),

    // ─── Actions sur UN bipage (inventaire actif seulement, 01/12/2026) ───
    // Mise à 0 réversible (lignes conservées, quantités nulles) et suppression
    // (zone recomposée sans ce comptage). Invalident AUSSI le type « Bipage »
    // entier : le Détail des bipages et la feuille d'écarts doivent refléter
    // la recomposition de la zone.
    setMiseAZeroBipage: builder.mutation({
      query: ({ entrepriseId, id, actif }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}/${id}/mise-a-zero`,
        method: "PATCH",
        body: { actif },
      }),
      // « Bipage » reste type entier : ses fournisseurs (bipageApiSlice) ont
      // leur propre scoping et une invalidation de type les atteint tous.
      invalidatesTags: (r, e, arg) => [
        ...tagSuivi(arg?.entrepriseId),
        ...tagZone(arg?.entrepriseId),
        "Bipage",
      ],
    }),
    supprimerBipage: builder.mutation({
      query: ({ entrepriseId, id }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}/${id}`,
        method: "DELETE",
      }),
      invalidatesTags: (r, e, arg) => [
        ...tagSuivi(arg?.entrepriseId),
        ...tagZone(arg?.entrepriseId),
        "Bipage",
      ],
    }),

    // Lignes d'UN bipage (écran Danger : « dérouler » avant d'agir sur une
    // partie seulement). Tag par collecte : l'action sur des lignes invalide
    // exactement le détail déroulé.
    getLignesBipage: builder.query({
      query: ({ entrepriseId, id }) =>
        `${BASE}/suivi-bipage/${entrepriseId}/${id}/lignes`,
      providesTags: (r, e, arg) => [
        { type: "SuiviBipage", id: `LIGNES-${arg?.id}` },
      ],
    }),

    // DÉPLACER tout le comptage d'une zone vers une autre (écran Danger) :
    // bipages collecteur + imports + ajouts manuels réétiquetés, les deux
    // zones recomposées, fiches régénérées — d'où l'invalidation large.
    deplacerComptageZone: builder.mutation({
      query: ({ entrepriseId, source, cible }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}/deplacer-zone`,
        method: "POST",
        body: { source, cible },
      }),
      invalidatesTags: (r, e, arg) => [
        ...tagSuivi(arg?.entrepriseId),
        ...tagZone(arg?.entrepriseId),
        "Bipage",
        "FicheControle",
      ],
    }),

    // Action sur une PARTIE des lignes d'un bipage : supprimer / zero (qté 0,
    // origine conservée — réversible) / retablir. La zone est recomposée côté
    // serveur → mêmes invalidations qu'une suppression de bipage, plus le
    // détail déroulé.
    lignesActionBipage: builder.mutation({
      query: ({ entrepriseId, id, ligneIds, action }) => ({
        url: `${BASE}/suivi-bipage/${entrepriseId}/${id}/lignes-action`,
        method: "POST",
        body: { ligneIds, action },
      }),
      invalidatesTags: (r, e, arg) => [
        { type: "SuiviBipage", id: `LIGNES-${arg?.id}` },
        ...tagSuivi(arg?.entrepriseId),
        ...tagZone(arg?.entrepriseId),
        "Bipage",
      ],
    }),
  }),
});

export const {
  useGetRecapZonesQuery,
  useGetRecapZonesResumeQuery,
  useGetSuiviBipageQuery,
  useGetZonesSansBipageQuery,
  useGetAgentsInventaireQuery,
  useUpdateObservationBipageMutation,
  useSetMiseAZeroBipageMutation,
  useSupprimerBipageMutation,
  useGetLignesBipageQuery,
  useLignesActionBipageMutation,
  useDeplacerComptageZoneMutation,
} = inventaireCollecteApiSlice;
