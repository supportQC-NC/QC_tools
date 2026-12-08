// src/slices/articlesSansPhotoApiSlice.js
//
// ARTICLES SANS PHOTO (09/12/2026) : liste paginée par société des articles
// dont article.FOTO ≠ "F". Lecture seule — pas de tag de cache à invalider.
import { apiSlice } from "./apiSlice";

const URL = "/api/articles-sans-photo";

export const articlesSansPhotoApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    getArticlesSansPhoto: builder.query({
      query: ({ dossier, search, page, limit }) => ({
        url: `${URL}/${dossier}`,
        params: {
          ...(search ? { search } : {}),
          ...(page ? { page } : {}),
          ...(limit ? { limit } : {}),
        },
      }),
      keepUnusedDataFor: 60,
    }),
  }),
});

export const { useGetArticlesSansPhotoQuery } = articlesSansPhotoApiSlice;

// URL de l'export Excel (téléchargé en fetch + blob par l'écran, cookies
// inclus — même motif que la feuille d'écarts).
export const getArticlesSansPhotoExportUrl = (dossier, search) =>
  `${URL}/${dossier}/export${search ? `?search=${encodeURIComponent(search)}` : ""}`;
