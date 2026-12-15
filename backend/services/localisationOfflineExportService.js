// backend/services/localisationOfflineExportService.js
//
// EXPORT « LOCALISATION HORS LIGNE » (15/12/2026, demande client) : le poste
// isolé du magasin (aucun internet, seulement les partages réseau) doit
// pouvoir localiser un article avec les BIPAGES — qui vivent dans le Mongo
// cloud. Ce service dépose donc sur le partage un SNAPSHOT par inventaire :
//
//   <racine>/<nomDossierDBF>/index.json          — liste des inventaires
//   <racine>/<nomDossierDBF>/<sessionId>.json.gz — zones + lignes de bipage
//
// Racine : LOCALISATION_OFFLINE_DIR, sinon <partage STOCK>/localisation_offline
// (le même partage que les photos — accessible du poste isolé).
//
// QUI l'exécute : l'AGENT D'IMPRESSION (printAgent, poste 192.168.0.250) — le
// seul endroit qui a À LA FOIS Atlas et les partages en écriture fiable. Le
// VPS ne le lance pas. Un tour toutes les 15 min :
//   - inventaire ARCHIVÉ : exporté une fois (réexporté seulement si ses
//     lignes changent encore — corrections depuis l'écran Danger) ;
//   - inventaire ACTIF : réexporté à chaque tour où il a bougé (nbLignes ou
//     dernière écriture de ligne) — le poste isolé voit les bipages avec au
//     pire ~15 min de retard pendant la quinzaine d'inventaire.
//
// Écriture ATOMIQUE : fichier temporaire puis rename — le poste ne lit
// jamais un snapshot à moitié écrit. Best-effort : un partage injoignable
// n'arrête ni l'agent ni le tour suivant.

import fs from "fs";
import path from "path";
import zlib from "zlib";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import LigneBipage from "../models/LigneBipageModel.js";
import Entreprise from "../models/EntrepriseModel.js";
import { config } from "./ficheControleService.js";

export const VERSION_SNAPSHOT = 1;
const INTERVALLE_MS = 15 * 60 * 1000;

const racineExport = () =>
  (process.env.LOCALISATION_OFFLINE_DIR || "").trim() ||
  path.join(config.sharePath, "localisation_offline");

// Champs de ligne embarqués : ceux que l'écran Localisation consomme —
// rien de plus, le fichier doit rester léger (100 k+ lignes chez QC).
const SELECT_LIGNES =
  "datFileName zoneCode zoneType ordre nart gencod codeScanne eanArticle designation qteScan agentNom source modeImport createdAt";

const resumeZone = (z) => ({
  code: z.code,
  libelle: z.libelle || "",
  type: z.type || "",
  neutralisee: !!z.neutralisee,
  eanPrincipal: z.eanPrincipal || "",
  eanPapillonnage: z.eanPapillonnage || "",
  eanBipage: z.eanBipage || "",
  eanControle: z.eanControle || "",
  bipageFait: !!z.bipage?.fait,
  controleFait: !!z.controle?.fait,
});

/** Écrit le snapshot d'UNE session en streaming gzip (tmp puis rename). */
const ecrireSnapshotSession = async (dossier, session, meta) => {
  const cible = path.join(dossier, `${session._id}.json.gz`);
  const tmp = `${cible}.tmp`;
  const sortie = fs.createWriteStream(tmp);
  const gzip = zlib.createGzip({ level: 6 });
  gzip.pipe(sortie);

  const entete = {
    version: VERSION_SNAPSHOT,
    exporteAt: new Date().toISOString(),
    session: {
      _id: String(session._id),
      nom: session.nom || "",
      statut: session.statut,
      createdAt: session.createdAt,
      archivedAt: session.archivedAt || null,
      zones: (session.zones || []).map(resumeZone),
    },
  };
  const ecrire = (texte) =>
    new Promise((resoudre, rejeter) => {
      gzip.write(texte, (err) => (err ? rejeter(err) : resoudre()));
    });

  await ecrire(
    `${JSON.stringify(entete).slice(0, -1)},"lignes":[`,
  );
  // Curseur : jamais toutes les lignes en mémoire (100 k+ chez QC).
  const curseur = LigneBipage.find({ session: session._id })
    .select(SELECT_LIGNES)
    .sort({ zoneType: 1, zoneCode: 1, datFileName: 1, ordre: 1 })
    .lean()
    .cursor();
  let premiere = true;
  for await (const l of curseur) {
    const ligne = {
      id: String(l._id),
      datFileName: l.datFileName || "",
      zoneCode: l.zoneCode || "",
      zoneType: l.zoneType || "",
      ordre: l.ordre || 0,
      nart: l.nart || "",
      gencod: l.gencod || "",
      codeScanne: l.codeScanne || "",
      eanArticle: l.eanArticle || "",
      designation: l.designation || "",
      qteScan: l.qteScan || 0,
      agentNom: l.agentNom || "",
      source: l.source || "dat",
      modeImport: l.modeImport || "inventaire",
      createdAt: l.createdAt,
    };
    await ecrire(`${premiere ? "" : ","}${JSON.stringify(ligne)}`);
    premiere = false;
  }
  await ecrire("]}");
  await new Promise((resoudre, rejeter) => {
    sortie.on("finish", resoudre);
    sortie.on("error", rejeter);
    gzip.end();
  });
  fs.renameSync(tmp, cible);
  return { fichier: path.basename(cible), octets: fs.statSync(cible).size };
};

/**
 * Un tour d'export complet (toutes les sociétés qui ont des inventaires).
 * `force` réexporte tout, état précédent ignoré.
 */
export const exporterLocalisationOffline = async ({ force = false } = {}) => {
  const racine = racineExport();
  const bilan = { racine, exportes: 0, inchanges: 0, erreurs: 0 };

  const sessions = await InventaireZoneSession.find({})
    .select(
      "entreprise nom statut createdAt archivedAt totalZones updatedAt zones",
    )
    .lean();
  if (!sessions.length) return bilan;

  const entreprises = await Entreprise.find({
    _id: { $in: [...new Set(sessions.map((s) => String(s.entreprise)))] },
  })
    .select("nomDossierDBF trigramme")
    .lean();
  const parEntreprise = new Map(entreprises.map((e) => [String(e._id), e]));

  // État des lignes par session en UNE agrégation : le changement se juge
  // sur (nb de lignes, dernière écriture) — les corrections de l'écran
  // Danger touchent updatedAt, les dépôts ajoutent des lignes.
  const etats = await LigneBipage.aggregate([
    { $match: { session: { $in: sessions.map((s) => s._id) } } },
    {
      $group: {
        _id: "$session",
        nbLignes: { $sum: 1 },
        derniereEcriture: { $max: "$updatedAt" },
      },
    },
  ]);
  const etatParSession = new Map(etats.map((e) => [String(e._id), e]));

  const parDossier = new Map();
  for (const s of sessions) {
    const e = parEntreprise.get(String(s.entreprise));
    if (!e?.nomDossierDBF) continue;
    if (!parDossier.has(e.nomDossierDBF)) parDossier.set(e.nomDossierDBF, []);
    parDossier.get(e.nomDossierDBF).push(s);
  }

  for (const [nomDossierDBF, sessionsSociete] of parDossier) {
    const dossier = path.join(racine, nomDossierDBF);
    let index = { version: VERSION_SNAPSHOT, sessions: [] };
    try {
      fs.mkdirSync(dossier, { recursive: true });
      try {
        index = JSON.parse(
          fs.readFileSync(path.join(dossier, "index.json"), "utf8"),
        );
      } catch {
        /* premier export, ou index illisible : on repart de zéro */
      }
    } catch (err) {
      // Partage injoignable : on passe à la société suivante, le prochain
      // tour retentera.
      console.error(
        `[LocOffline] ${nomDossierDBF} : dossier inaccessible (${err.message})`,
      );
      bilan.erreurs += 1;
      continue;
    }

    const anciens = new Map(
      (index.sessions || []).map((s) => [String(s.id), s]),
    );
    const nouvelles = [];
    for (const session of sessionsSociete) {
      const etat = etatParSession.get(String(session._id)) || {
        nbLignes: 0,
        derniereEcriture: null,
      };
      const meta = {
        id: String(session._id),
        nom: session.nom || "",
        statut: session.statut,
        createdAt: session.createdAt,
        archivedAt: session.archivedAt || null,
        annee: new Date(
          session.archivedAt || session.createdAt,
        ).getFullYear(),
        totalZones: session.totalZones || 0,
        nbLignes: etat.nbLignes,
        derniereEcriture: etat.derniereEcriture,
        sessionMaj: session.updatedAt || null,
        fichier: `${session._id}.json.gz`,
      };
      const ancien = anciens.get(meta.id);
      const inchange =
        !force &&
        ancien &&
        ancien.statut === meta.statut &&
        ancien.nom === meta.nom &&
        ancien.nbLignes === meta.nbLignes &&
        String(ancien.derniereEcriture || "") ===
          String(
            meta.derniereEcriture ? meta.derniereEcriture.toISOString() : "",
          ) &&
        String(ancien.sessionMaj || "") ===
          String(meta.sessionMaj ? meta.sessionMaj.toISOString() : "") &&
        fs.existsSync(path.join(dossier, meta.fichier));
      if (inchange) {
        nouvelles.push(ancien);
        bilan.inchanges += 1;
        continue;
      }
      try {
        const { octets } = await ecrireSnapshotSession(dossier, session, meta);
        nouvelles.push({ ...metaPourIndex(meta), octets });
        bilan.exportes += 1;
        console.log(
          `[LocOffline] ${nomDossierDBF}/${meta.fichier} : ${meta.nbLignes} lignes, ${Math.round(octets / 1024)} Ko`,
        );
      } catch (err) {
        console.error(
          `[LocOffline] ${nomDossierDBF}/${meta.fichier} : échec (${err.message})`,
        );
        bilan.erreurs += 1;
        if (ancien) nouvelles.push(ancien); // on garde l'ancien snapshot valable
      }
    }

    try {
      const tmp = path.join(dossier, "index.json.tmp");
      fs.writeFileSync(
        tmp,
        JSON.stringify(
          {
            version: VERSION_SNAPSHOT,
            exporteAt: new Date().toISOString(),
            nomDossierDBF,
            sessions: nouvelles,
          },
          null,
          2,
        ),
      );
      fs.renameSync(tmp, path.join(dossier, "index.json"));
    } catch (err) {
      console.error(
        `[LocOffline] ${nomDossierDBF}/index.json : échec (${err.message})`,
      );
      bilan.erreurs += 1;
    }
  }
  return bilan;
};

// Les dates partent en ISO dans l'index (comparaison de chaîne stable au
// tour suivant, JSON.parse ne relit pas des Date).
const metaPourIndex = (meta) => ({
  ...meta,
  createdAt: meta.createdAt ? new Date(meta.createdAt).toISOString() : null,
  archivedAt: meta.archivedAt ? new Date(meta.archivedAt).toISOString() : null,
  derniereEcriture: meta.derniereEcriture
    ? new Date(meta.derniereEcriture).toISOString()
    : "",
  sessionMaj: meta.sessionMaj ? new Date(meta.sessionMaj).toISOString() : "",
});

let minuteur = null;

/** Démarre l'export périodique (agent d'impression uniquement). */
export const startLocalisationOfflineExport = () => {
  if (minuteur) return;
  const tour = async () => {
    try {
      const bilan = await exporterLocalisationOffline();
      if (bilan.exportes || bilan.erreurs) {
        console.log(
          `[LocOffline] tour terminé : ${bilan.exportes} exporté(s), ${bilan.inchanges} inchangé(s), ${bilan.erreurs} erreur(s) → ${bilan.racine}`,
        );
      }
    } catch (err) {
      console.error(`[LocOffline] tour en échec : ${err.message}`);
    }
  };
  tour();
  minuteur = setInterval(tour, INTERVALLE_MS);
  console.log(
    `[LocOffline] export localisation hors ligne démarré (toutes les ${INTERVALLE_MS / 60000} min) → ${racineExport()}`,
  );
};
