// src/slices/ticketsInfodisApiSlice.js
//
// Endpoints RTK Query du module « Tickets Infodis ».
// Deux familles : interne (/api/tickets-infodis/*) et prestataire
// (/api/tickets-infodis/presta/*, réservée au compte Infodis).
// La création passe en multipart (pièces jointes) : on envoie un FormData.
import { apiSlice } from "./apiSlice";
import { TICKETS_INFODIS_URL } from "../constants";

export const ticketsInfodisApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    // ─── Interne ─────────────────────────────────────────────────────────
    getTicketsInfodis: builder.query({
      // params : { statut, entrepriseId, archives }
      query: (params = {}) => ({ url: TICKETS_INFODIS_URL, params }),
      providesTags: ["TicketInfodis"],
    }),

    getTicketInfodis: builder.query({
      query: (id) => ({ url: `${TICKETS_INFODIS_URL}/${id}` }),
      providesTags: (r, e, id) => [{ type: "TicketInfodis", id }],
    }),

    // Catégories + sociétés + état du mode test, pour le formulaire.
    getTicketsInfodisReferentiel: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/referentiel` }),
      providesTags: ["TicketInfodisConfig"],
    }),

    createTicketInfodis: builder.mutation({
      // body = FormData (champs + fichiers[])
      query: (formData) => ({
        url: TICKETS_INFODIS_URL,
        method: "POST",
        body: formData,
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    commenterTicketInfodis: builder.mutation({
      query: ({ id, texte }) => ({
        url: `${TICKETS_INFODIS_URL}/${id}/commentaires`,
        method: "POST",
        body: { texte },
      }),
      invalidatesTags: (r, e, { id }) => [
        "TicketInfodis",
        { type: "TicketInfodis", id },
      ],
    }),

    planifierTicketInfodis: builder.mutation({
      query: ({ id, dateIntervention }) => ({
        url: `${TICKETS_INFODIS_URL}/${id}/date`,
        method: "PATCH",
        body: { dateIntervention },
      }),
      invalidatesTags: (r, e, { id }) => [
        "TicketInfodis",
        { type: "TicketInfodis", id },
      ],
    }),

    cloturerTicketInfodis: builder.mutation({
      query: ({ id, tempsMinutes, intervenant }) => ({
        url: `${TICKETS_INFODIS_URL}/${id}/cloture`,
        method: "PATCH",
        body: { tempsMinutes, intervenant },
      }),
      // La clôture débite le contrat d'heures : la jauge doit se rafraîchir.
      invalidatesTags: (r, e, { id }) => [
        "TicketInfodis",
        { type: "TicketInfodis", id },
        "TicketInfodisContrat",
      ],
    }),

    annulerTicketInfodis: builder.mutation({
      query: (id) => ({
        url: `${TICKETS_INFODIS_URL}/${id}/annuler`,
        method: "PATCH",
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    deleteTicketInfodis: builder.mutation({
      query: (id) => ({
        url: `${TICKETS_INFODIS_URL}/${id}`,
        method: "DELETE",
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    // ─── DEMANDES (tout utilisateur connecté, écran /demandes-infodis) ───
    // Décision client du 21/12/2026 : tout le monde peut demander une
    // intervention ; le ticket part chez Infodis à la VALIDATION (admin ou
    // responsable d'équipe du demandeur).
    getMesDemandesInfodis: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/demandes/mes` }),
      providesTags: ["TicketInfodis"],
    }),

    getDemandesInfodisAValider: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/demandes/a-valider` }),
      providesTags: ["TicketInfodis"],
    }),

    // Référentiel ouvert à tous (catégories, sociétés, mode test).
    getDemandesInfodisReferentiel: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/demandes/referentiel` }),
      providesTags: ["TicketInfodisConfig"],
    }),

    createDemandeInfodis: builder.mutation({
      // body = FormData (champs + fichiers[])
      query: (formData) => ({
        url: `${TICKETS_INFODIS_URL}/demandes`,
        method: "POST",
        body: formData,
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    validerDemandeInfodis: builder.mutation({
      query: (id) => ({
        url: `${TICKETS_INFODIS_URL}/demandes/${id}/valider`,
        method: "PATCH",
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    refuserDemandeInfodis: builder.mutation({
      query: ({ id, motif }) => ({
        url: `${TICKETS_INFODIS_URL}/demandes/${id}/refuser`,
        method: "PATCH",
        body: { motif },
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    annulerDemandeInfodis: builder.mutation({
      query: (id) => ({
        url: `${TICKETS_INFODIS_URL}/demandes/${id}/annuler`,
        method: "PATCH",
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    // ─── Configuration (admin) ───────────────────────────────────────────
    getTicketsInfodisConfig: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/config` }),
      providesTags: ["TicketInfodisConfig"],
    }),

    updateTicketsInfodisConfig: builder.mutation({
      query: (body) => ({
        url: `${TICKETS_INFODIS_URL}/config`,
        method: "PUT",
        body,
      }),
      invalidatesTags: ["TicketInfodisConfig"],
    }),

    // Compteurs légers pour la carte du tableau de bord d'accueil.
    getTicketsInfodisResume: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/resume` }),
      providesTags: ["TicketInfodis"],
    }),

    // ─── Statistiques & pièces jointes ────────────────────────────────────
    getTicketsInfodisStats: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/stats` }),
      providesTags: ["TicketInfodis"],
    }),

    addDocumentsTicketInfodis: builder.mutation({
      // body = FormData (fichiers[])
      query: ({ id, formData }) => ({
        url: `${TICKETS_INFODIS_URL}/${id}/documents`,
        method: "POST",
        body: formData,
      }),
      invalidatesTags: (r, e, { id }) => [
        "TicketInfodis",
        { type: "TicketInfodis", id },
      ],
    }),

    addDocumentsTicketPresta: builder.mutation({
      query: ({ id, formData }) => ({
        url: `${TICKETS_INFODIS_URL}/presta/${id}/documents`,
        method: "POST",
        body: formData,
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    // ─── Contrat d'heures (tranches de 50 h renouvelables) ───────────────
    getContratsInfodis: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/contrats` }),
      providesTags: ["TicketInfodisContrat"],
    }),

    renouvelerContratInfodis: builder.mutation({
      query: (body = {}) => ({
        url: `${TICKETS_INFODIS_URL}/contrats`,
        method: "POST",
        body,
      }),
      invalidatesTags: ["TicketInfodisContrat"],
    }),

    updateContratInfodis: builder.mutation({
      query: ({ id, ...body }) => ({
        url: `${TICKETS_INFODIS_URL}/contrats/${id}`,
        method: "PUT",
        body,
      }),
      invalidatesTags: ["TicketInfodisContrat"],
    }),

    // ─── Prestataire (compte Infodis) ────────────────────────────────────
    getTicketsPresta: builder.query({
      query: () => ({ url: `${TICKETS_INFODIS_URL}/presta` }),
      providesTags: ["TicketInfodis"],
    }),

    planifierTicketPresta: builder.mutation({
      query: ({ id, dateIntervention }) => ({
        url: `${TICKETS_INFODIS_URL}/presta/${id}/date`,
        method: "PATCH",
        body: { dateIntervention },
      }),
      invalidatesTags: ["TicketInfodis"],
    }),

    commenterTicketPresta: builder.mutation({
      query: ({ id, texte }) => ({
        url: `${TICKETS_INFODIS_URL}/presta/${id}/commentaires`,
        method: "POST",
        body: { texte },
      }),
      invalidatesTags: ["TicketInfodis"],
    }),
  }),
});

export const {
  useGetTicketsInfodisQuery,
  useGetTicketInfodisQuery,
  useGetTicketsInfodisReferentielQuery,
  useCreateTicketInfodisMutation,
  useCommenterTicketInfodisMutation,
  usePlanifierTicketInfodisMutation,
  useCloturerTicketInfodisMutation,
  useAnnulerTicketInfodisMutation,
  useDeleteTicketInfodisMutation,
  useGetMesDemandesInfodisQuery,
  useGetDemandesInfodisAValiderQuery,
  useGetDemandesInfodisReferentielQuery,
  useCreateDemandeInfodisMutation,
  useValiderDemandeInfodisMutation,
  useRefuserDemandeInfodisMutation,
  useAnnulerDemandeInfodisMutation,
  useGetTicketsInfodisConfigQuery,
  useUpdateTicketsInfodisConfigMutation,
  useGetTicketsInfodisResumeQuery,
  useGetTicketsInfodisStatsQuery,
  useAddDocumentsTicketInfodisMutation,
  useAddDocumentsTicketPrestaMutation,
  useGetContratsInfodisQuery,
  useRenouvelerContratInfodisMutation,
  useUpdateContratInfodisMutation,
  useGetTicketsPrestaQuery,
  usePlanifierTicketPrestaMutation,
  useCommenterTicketPrestaMutation,
} = ticketsInfodisApiSlice;
