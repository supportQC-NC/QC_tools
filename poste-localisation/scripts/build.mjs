// poste-localisation/scripts/build.mjs
//
// Prépare l'application du poste :
//   1. bundle le serveur local + les services backend qu'il importe
//      (esbuild → dist/serveur.bundle.cjs ; les dépendances npm — express,
//      dbffile, exceljs — restent externes, electron-builder les embarque) ;
//   2. copie le build web de l'écran (frontend/build → ./build).
// Pré-requis : `cd frontend && npm run build` (en vidant NODE_OPTIONS et CI,
// piège connu du poste de dev).

import { build } from "esbuild";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ici = path.dirname(fileURLToPath(import.meta.url));
const racine = path.join(ici, "..");

await build({
  entryPoints: [path.join(racine, "src", "serveurLocal.mjs")],
  bundle: true,
  platform: "node",
  format: "cjs",
  target: "node20",
  // TOUT est inliné (express, dbffile, exceljs compris) : l'application
  // packagée n'embarque AUCUN node_modules. L'ancien `packages: "external"`
  // laissait electron-builder collecter les dépendances — il en oubliait des
  // transitives (« Cannot find module 'call-bind-apply-helpers' ») et l'app
  // plantait au premier lancement installé.
  outfile: path.join(racine, "dist", "serveur.bundle.cjs"),
  logLevel: "info",
});

const buildFront = path.join(racine, "..", "frontend", "build");
if (!fs.existsSync(path.join(buildFront, "index.html"))) {
  console.error(
    "⚠️  frontend/build absent — lancer d'abord :  cd frontend && npm run build",
  );
  process.exit(1);
}
fs.rmSync(path.join(racine, "build"), { recursive: true, force: true });
fs.cpSync(buildFront, path.join(racine, "build"), { recursive: true });
console.log("build web copié → poste-localisation/build");
