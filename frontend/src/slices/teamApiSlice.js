import { apiSlice } from "./apiSlice";
import { TEAMS_URL } from "../constants";

export const teamApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    // Défaut = « mes équipes » (dirigées ou créées par moi, admins compris —
    // décision client du 21/12/2026). { vue: "toutes" } rouvre le périmètre
    // d'administration historique (admins seulement, ignoré sinon).
    getTeams: builder.query({
      query: (params = {}) => ({
        url: TEAMS_URL,
        params: params?.vue ? { vue: params.vue } : undefined,
      }),
      providesTags: ["Team"],
      keepUnusedDataFor: 5,
    }),
    getTeamById: builder.query({
      query: (id) => ({ url: `${TEAMS_URL}/${id}` }),
      providesTags: ["Team"],
      keepUnusedDataFor: 5,
    }),
    createTeam: builder.mutation({
      query: (data) => ({
        url: TEAMS_URL,
        method: "POST",
        body: data,
      }),
      invalidatesTags: ["Team"],
    }),
    updateTeam: builder.mutation({
      query: ({ id, ...data }) => ({
        url: `${TEAMS_URL}/${id}`,
        method: "PUT",
        body: data,
      }),
      invalidatesTags: ["Team"],
    }),
    deleteTeam: builder.mutation({
      query: (id) => ({
        url: `${TEAMS_URL}/${id}`,
        method: "DELETE",
      }),
      invalidatesTags: ["Team"],
    }),
    addTeamMembers: builder.mutation({
      query: ({ id, userIds }) => ({
        url: `${TEAMS_URL}/${id}/membres`,
        method: "POST",
        body: { userIds },
      }),
      invalidatesTags: ["Team"],
    }),
    removeTeamMember: builder.mutation({
      query: ({ id, userId }) => ({
        url: `${TEAMS_URL}/${id}/membres/${userId}`,
        method: "DELETE",
      }),
      invalidatesTags: ["Team"],
    }),
    // Réinitialisation du mot de passe d'un membre : le serveur génère un mot
    // de passe temporaire et le renvoie UNE fois ({ email, password }).
    resetTeamMemberPassword: builder.mutation({
      query: ({ id, userId }) => ({
        url: `${TEAMS_URL}/${id}/membres/${userId}/reset-password`,
        method: "POST",
      }),
    }),
  }),
});

export const {
  useGetTeamsQuery,
  useGetTeamByIdQuery,
  useCreateTeamMutation,
  useUpdateTeamMutation,
  useDeleteTeamMutation,
  useAddTeamMembersMutation,
  useRemoveTeamMemberMutation,
  useResetTeamMemberPasswordMutation,
} = teamApiSlice;
