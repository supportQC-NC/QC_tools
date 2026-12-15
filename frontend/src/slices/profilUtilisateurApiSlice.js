// frontend/src/slices/profilUtilisateurApiSlice.js
//
// PROFILS TYPES de permissions (16/12/2026) : modèles nommés (« Magasinier »,
// « Réception »…) qui PRÉ-REMPLISSENT le formulaire utilisateur (rôle + grille
// de modules). Aucun effet sur la connexion ni les droits : l'enregistrement
// du compte passe par les gardes existantes. Lecture admin/responsable,
// écriture admin (voir backend/routes/profilUtilisateurRoutes.js).

import { apiSlice } from "./apiSlice";

const BASE = "/api/profils-utilisateur";

export const profilUtilisateurApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    getProfilsUtilisateur: builder.query({
      query: () => BASE,
      providesTags: ["ProfilUtilisateur"],
    }),
    createProfilUtilisateur: builder.mutation({
      query: (body) => ({ url: BASE, method: "POST", body }),
      invalidatesTags: ["ProfilUtilisateur"],
    }),
    updateProfilUtilisateur: builder.mutation({
      query: ({ id, ...body }) => ({
        url: `${BASE}/${id}`,
        method: "PUT",
        body,
      }),
      invalidatesTags: ["ProfilUtilisateur"],
    }),
    deleteProfilUtilisateur: builder.mutation({
      query: (id) => ({ url: `${BASE}/${id}`, method: "DELETE" }),
      invalidatesTags: ["ProfilUtilisateur"],
    }),
  }),
});

export const {
  useGetProfilsUtilisateurQuery,
  useCreateProfilUtilisateurMutation,
  useUpdateProfilUtilisateurMutation,
  useDeleteProfilUtilisateurMutation,
} = profilUtilisateurApiSlice;
