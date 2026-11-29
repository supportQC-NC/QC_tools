import { apiSlice } from "./apiSlice";

const URL = "/api/composition-kg";

// Module « Composition KG » : vérification des articles vendus au poids d'une
// ou plusieurs proformas contre basecomp.dbf (réf KG → composant, QTE = nb
// d'articles par kg). L'Excel (oubliés + détail) est téléchargé via fetch
// (réponse binaire) directement dans l'écran.
export const compositionKgApiSlice = apiSlice.injectEndpoints({
  endpoints: (builder) => ({
    verifierCompositionKg: builder.query({
      // { nomDossierDBF, numfacts } — numfacts = "0306992,0306993".
      query: ({ nomDossierDBF, numfacts }) => ({
        url: `${URL}/${nomDossierDBF}/verifier`,
        params: { numfacts },
      }),
      // Pas de tag : la vérification est un instantané sans écriture, et la
      // lazy query n'est lancée qu'au clic.
      keepUnusedDataFor: 0,
    }),
  }),
});

export const { useLazyVerifierCompositionKgQuery } = compositionKgApiSlice;
