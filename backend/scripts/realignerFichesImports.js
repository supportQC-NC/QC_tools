// backend/scripts/realignerFichesImports.js
//
// RÉALIGNEMENT ONE-SHOT des zones à IMPORTS (proforma / Excel) de la session
// ACTIVE d'une société, après le correctif du 09/12/2026 (fin du cumul par
// article sur la fiche de contrôle groupée — NL papier ≠ NL interface).
//
// Pour chaque zone portant des lignes d'import, repasse par
// `enregistrerFicheZoneImports` en mode SILENCIEUX (`reimprimer: false`) :
//   - renumérote `LigneBipage.ordre` globalement (1..N, ordre canonique
//     chronologique) → le NL de l'interface == le NL de la fiche ;
//   - recalcule les stats de la fiche groupée (nombre de lignes, anomalies).
// ⚠️ NE MODIFIE NI quantité, NI article, NI phase, NI drapeau d'impression :
// rien ne part à l'imprimante, le comptage de l'inventaire est intact.
// Les fiches PAPIER déjà imprimées restent fausses (cumul) : réimprimer
// celles qu'on veut depuis l'écran Fiches de contrôle, à la main.
//
// Usage (depuis la racine du dépôt, backend DÉJÀ déployé avec le correctif) :
//   node backend/scripts/realignerFichesImports.js <nomDossierDBF>
//   node backend/scripts/realignerFichesImports.js qc

import "../loadEnv.js";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import Entreprise from "../models/EntrepriseModel.js";
import InventaireZoneSession from "../models/InventaireZoneSessionModel.js";
import LigneBipage from "../models/LigneBipageModel.js";
import { enregistrerFicheZoneImports } from "../services/bipageImportService.js";

const main = async () => {
  const dossier = String(process.argv[2] || "").trim();
  if (!dossier) {
    console.error(
      "Usage : node backend/scripts/realignerFichesImports.js <nomDossierDBF>",
    );
    process.exit(1);
  }

  await connectDB();
  const entreprise = await Entreprise.findOne({ nomDossierDBF: dossier });
  if (!entreprise) {
    console.error(`Société « ${dossier} » introuvable.`);
    process.exit(1);
  }
  const session = await InventaireZoneSession.findOne({
    entreprise: entreprise._id,
    statut: "actif",
  });
  if (!session) {
    console.error(`Aucun inventaire actif pour ${dossier}.`);
    process.exit(1);
  }
  console.log(`Inventaire actif : ${session.nom} (${session._id})`);

  // Les zones qui portent des lignes d'import (mêmes critères que la fiche).
  const zonesImports = await LigneBipage.aggregate([
    {
      $match: {
        session: session._id,
        $or: [
          { source: { $in: ["proforma", "excel"] } },
          {
            source: { $in: [null, ""] },
            datFileName: { $regex: /^(?:deduction |excel |proforma )/ },
          },
        ],
      },
    },
    {
      $group: {
        _id: { z: "$zoneCode", t: "$zoneType" },
        nb: { $sum: 1 },
      },
    },
  ]);
  console.log(`${zonesImports.length} zone(s) à imports à réaligner.`);

  let faites = 0;
  for (const z of zonesImports) {
    const zoneCode = String(z._id.z || "").trim();
    const zoneType = String(z._id.t || "").trim();
    // eslint-disable-next-line no-await-in-loop
    await enregistrerFicheZoneImports({
      entreprise,
      session,
      zoneCode,
      zoneType,
      // SILENCIEUX : renumérotation + stats, aucun drapeau d'impression
      // touché — rien ne part à l'imprimante.
      reimprimer: false,
    });
    faites += 1;
    console.log(
      `  ✓ ${zoneCode}${zoneType ? ` (${zoneType})` : ""} — ${z.nb} ligne(s) renumérotée(s)`,
    );
  }

  console.log(
    `\nTerminé : ${faites}/${zonesImports.length} zone(s) réalignée(s). ` +
      "NL interface == NL fiche partout ; réimprimez à la main les fiches " +
      "papier que vous voulez remplacer (écran Fiches de contrôle).",
  );
  await mongoose.disconnect();
  process.exit(0);
};

main().catch(async (e) => {
  console.error("Échec du réalignement :", e);
  try {
    await mongoose.disconnect();
  } catch {
    /* déjà déconnecté */
  }
  process.exit(1);
});
