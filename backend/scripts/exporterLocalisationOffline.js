// backend/scripts/exporterLocalisationOffline.js
//
// UN tour d'export des snapshots « localisation hors ligne » (voir
// services/localisationOfflineExportService.js), puis sortie. Pour forcer un
// export complet depuis le poste d'impression ou un poste de dev — l'export
// périodique vit dans printAgent.
//
//   node backend/scripts/exporterLocalisationOffline.js [--force]
//
// Racine de dépôt : LOCALISATION_OFFLINE_DIR, sinon
// <partage STOCK>/localisation_offline.

import "../loadEnv.js";
import mongoose from "mongoose";
import connectDB from "../config/db.js";
import { exporterLocalisationOffline } from "../services/localisationOfflineExportService.js";

await connectDB();
console.log(`Base : ${mongoose.connection.name} (${mongoose.connection.host})`);
const force = process.argv.includes("--force");
const bilan = await exporterLocalisationOffline({ force });
console.log(
  `Terminé : ${bilan.exportes} exporté(s), ${bilan.inchanges} inchangé(s), ${bilan.erreurs} erreur(s) → ${bilan.racine}`,
);
await mongoose.connection.close();
process.exit(bilan.erreurs ? 1 : 0);
