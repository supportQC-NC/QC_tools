// backend/models/InventaireZoneSessionModel.js
import mongoose from "mongoose";

/**
 * Session d'inventaire "par zones" (distincte de l'Inventaire article).
 * À l'initialisation, on fige (snapshot) les zones de l'entreprise pour que
 * un ré-import du CSV pendant l'inventaire ne modifie pas une session en cours.
 *
 * ⚠️ Le snapshot protège le TRAVAIL FAIT, il ne ferme pas la porte : depuis le
 * 13/11/2026, toute zone du référentiel absente du snapshot y est AJOUTÉE
 * (phases vierges) au premier accès à la session — une fiche ajoutée à la main
 * parce qu'un rayon manque au dictionnaire doit apparaître dans la progression
 * et voir ses coupons validés. Voir `synchroniserZonesReferentiel`
 * (inventaireZoneController). Rien n'est jamais RETIRÉ par cette
 * réconciliation : une zone déjà comptée reste dans l'inventaire même si sa
 * fiche disparaît du référentiel.
 *
 * Chaque zone comporte 3 phases indépendantes (ordre libre) :
 *   papillonnage / bipage / controle
 * marquées "faites" en bipant le code-barres correspondant de la zone.
 * `eanPrincipal` ne marque aucune phase (sert juste à identifier la zone).
 */

const phaseSchema = new mongoose.Schema(
  {
    fait: { type: Boolean, default: false },
    at: { type: Date, default: null },
    // `by` = l'AGENT qui a réalisé la phase sur le terrain. Le coupon détachable
    // ne porte aucune identité : la personne au poste choisit l'agent dans la
    // liste au moment du scan. À défaut de choix, c'est elle qui est créditée.
    by: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    // PLUSIEURS agents sur une même phase (30/11/2026) : une grande zone est
    // papillonnée à plusieurs, chacun doit être crédité de son travail. `by`
    // reste le PREMIER de la liste — tout ce qui ne connaît pas `agents`
    // (écrans/app déployés, phases anciennes) continue de lire un nom.
    agents: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }],
    // `saisiPar` = qui a scanné le coupon / coché la case dans l'application.
    // Distinct de `by` : sans lui on perdrait la trace de la saisie dès qu'un
    // agent est désigné.
    saisiPar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { _id: false },
);

const zoneProgressSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, trim: true },
    libelle: { type: String, default: "" },
    type: { type: String, default: "" },
    // Snapshot des codes-barres au moment de l'init
    eanPrincipal: { type: String, default: "" },
    eanPapillonnage: { type: String, default: "" },
    eanBipage: { type: String, default: "" },
    eanControle: { type: String, default: "" },
    // Phases
    papillonnage: { type: phaseSchema, default: () => ({}) },
    bipage: { type: phaseSchema, default: () => ({}) },
    controle: { type: phaseSchema, default: () => ({}) },
    // ZONE NEUTRALISÉE (16/11/2026) : le rayon n'existe plus physiquement
    // (réaménagement du magasin). La zone reste dans le snapshot — on ne
    // supprime jamais une zone qui peut porter du travail — mais elle sort de
    // l'avancement (computeProgress l'ignore) et ses coupons sont refusés au
    // scan. Réversible : la réactivation rend les phases déjà faites telles
    // quelles.
    neutralisee: { type: Boolean, default: false },
    neutraliseeAt: { type: Date, default: null },
    neutraliseePar: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
  },
  { _id: false },
);

const sessionSchema = new mongoose.Schema(
  {
    entreprise: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Entreprise",
      required: true,
      index: true,
    },
    nom: { type: String, default: "" },
    // DESTINATION du dossier de l'inventaire, choisie à l'initialisation :
    //  - "rcommun"     : partage STOCK (STOCK_SHARE_PATH, ou le partage
    //    Windows Rcommun\STOCK en dev),
    //    défaut historique et seul dossier surveillé par l'agent d'impression
    //    de QC ;
    //  - "collect_sec" : le dossier d'export de la société
    //    (`Entreprise.cheminExportInventaire` : collect_sec, collect_sec_aw…),
    //    pour les sociétés qui n'ont pas de partage STOCK.
    // ⚠️ On stocke le MODE, pas un chemin : la racine est recalculée à chaque
    // usage pour l'environnement courant (Windows UNC en dev, montage Linux en
    // prod — même Mongo). Voir `racineInventaire()`.
    // Le FTP n'est PAS une destination : il reste le MIROIR de référence
    // (`dossierFtp` ci-dessous), parce que le watcher lit un système de
    // fichiers et qu'un inventaire vivant uniquement sur le FTPS ne
    // produirait ni fiche de contrôle, ni LigneBipage, ni impression.
    destination: {
      type: String,
      enum: ["rcommun", "collect_sec"],
      default: "rcommun",
    },
    // DATE CIBLE de fin (03/12/2026, facultative, choisie à l'initialisation) :
    // le tableau de bord en déduit le rythme NÉCESSAIRE (zones/jour) et le
    // compare au rythme réel. Purement indicative — aucun verrou dessus.
    dateCible: { type: Date, default: null },
    // Dossier réseau où le collecteur dépose les .DAT, tel que calculé à
    // l'initialisation (INDICATIF : affiché à l'écran et conservé en trace).
    // Ne JAMAIS s'en servir pour écrire ou scanner — cf. `destination`.
    dossierDat: { type: String, default: "" },
    // Slug UNIQUE du dossier (nom + horodatage) : chaque réinitialisation crée un
    // dossier distinct. Le watcher / le dépôt recalculent le chemin via
    // getInventaireDirs(dossierSlug) pour l'environnement courant (cross-OS).
    dossierSlug: { type: String, default: "" },
    // Dossier MIROIR sur le FTPS robot-documents : inventaire/<TRIG>/<slug>.
    // C'est le dossier de RÉFÉRENCE de l'inventaire (demande client 29/10/2026) ;
    // le partage STOCK reste le flux opérationnel (watcher / impression).
    dossierFtp: { type: String, default: "" },
    // STOCK FIGÉ : quand `actif`, la feuille d'écarts compare les comptages à
    // la PHOTO du stock (InventaireStockSnapshot) prise au moment du gel, pas
    // au stock réel qui bouge pendant l'inventaire.
    // Depuis le 16/11/2026, DÉFIGER NE SUPPRIME PLUS LA PHOTO : `actif` repasse
    // à false (écarts sur le stock réel) mais `at`/`par`/`nbArticles`/
    // `nbCatalogue` restent les métadonnées de la photo CONSERVÉE, que
    // « Reprendre le stock figé » peut réactiver telle quelle. Seul « Figer »
    // (nouvelle photo) remplace la photo ; l'annulation / la réinitialisation
    // de l'inventaire la suppriment toujours. Un `at` nul = aucune photo
    // disponible (jamais figé, ou défigé par l'ancien code qui supprimait).
    stockFige: {
      actif: { type: Boolean, default: false },
      at: { type: Date, default: null },
      par: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
      // nbArticles = articles à stock ≠ 0 photographiés ; nbCatalogue = taille
      // totale du catalogue au gel (les absents de la photo valent stock 0).
      nbArticles: { type: Number, default: 0 },
      nbCatalogue: { type: Number, default: 0 },
    },
    // EXCLUSIONS de la feuille d'écarts (12/12/2026, demande client) : liste
    // de NART mémorisée SUR L'INVENTAIRE (elle survit aux rechargements et
    // vaut pour tous les utilisateurs — c'est un réglage de l'inventaire, pas
    // de l'écran) + interrupteur. Quand `actif`, tout article de la liste est
    // retiré de la feuille d'écarts — écran, PDF, Excel, Excel brut — même
    // s'il passe tous les autres filtres (seuil, périmètre, anomalie, liste de
    // NART, affichage forcé des corrigés). Décocher CONSERVE la liste :
    // l'interrupteur sert à comparer avec/sans sans ressaisir. Ne touche PAS
    // la liste des lignes bipées ni l'intégration Stock XL : la feuille
    // d'écarts seulement.
    ecartsExclusions: {
      narts: { type: [String], default: [] },
      actif: { type: Boolean, default: false },
      majAt: { type: Date, default: null },
      majParNom: { type: String, default: "" },
    },
    statut: {
      type: String,
      enum: ["actif", "archive"],
      default: "actif",
    },
    // Sélection des proformas servant au « comptage sans collecteur ».
    // Définie UNE FOIS pour tout l'inventaire (à l'initialisation, modifiable
    // ensuite) : avant, l'opérateur ressaisissait la plage de dates et les
    // clients à CHAQUE import, alors que ce sont les mêmes du début à la fin.
    // Les dates sont conservées telles que saisies (`AAAA-MM-JJ`) : les
    // convertir en Date décalerait le jour selon le fuseau.
    filtreProformas: {
      dateDebut: { type: String, default: "" },
      dateFin: { type: String, default: "" },
      // Clients bruts, tels que saisis ("9900, 9901") — découpés à la lecture.
      clients: { type: String, default: "" },
      definiAt: { type: Date, default: null },
      definiPar: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        default: null,
      },
    },
    zones: [zoneProgressSchema],
    // VÉRIFICATION CONTRÔLE (01/12/2026) : étape manuelle APRÈS le contrôle,
    // SANS code-barres — marquée depuis le Détail des bipages, zone filtrée.
    // Une entrée par PAIRE (code, type) vérifiée. C'est volontairement une
    // liste au niveau SESSION et non une 4e phase de zoneProgressSchema :
    // les zones hors snapshot (imports proforma S3/S4/S5, pseudo-zone
    // CONTROLE) doivent aussi être marquables pour purger le tableau.
    // Démarquer = retirer l'entrée. Ne pèse PAS dans computeProgress
    // (l'avancement reste 3 phases par zone) — c'est un suivi de relecture.
    // `parNom` est figé à l'écriture (pas de populate à la lecture).
    verificationsControle: [
      new mongoose.Schema(
        {
          code: { type: String, required: true, trim: true },
          type: { type: String, default: "" },
          at: { type: Date, default: null },
          par: {
            type: mongoose.Schema.Types.ObjectId,
            ref: "User",
            default: null,
          },
          parNom: { type: String, default: "" },
        },
        { _id: false },
      ),
    ],
    totalZones: { type: Number, default: 0 },
    totalPhases: { type: Number, default: 0 },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    archivedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// Une seule session ACTIVE par entreprise (index unique partiel)
sessionSchema.index(
  { entreprise: 1, statut: 1 },
  { unique: true, partialFilterExpression: { statut: "actif" } },
);

const InventaireZoneSession = mongoose.model(
  "InventaireZoneSession",
  sessionSchema,
);

export default InventaireZoneSession;