// backend/scripts/auditPerfMongoInventaire.mjs
//
// Audit LECTURE SEULE des collections du module Inventaires :
// stats (volumes, taille moyenne), index réels, 8 plus gros documents de
// collecte, et explain("executionStats") des requêtes des écrans de suivi.
//
// AUCUNE écriture, AUCUNE création/suppression d'index — exécutable sans
// danger contre la base de production (de préférence hors heures d'inventaire,
// les explain exécutent réellement les lectures).
//
// Usage :  node backend/scripts/auditPerfMongoInventaire.mjs
// (lit MONGO_URI depuis l'environnement, sinon depuis .env à la racine)

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";

const racine = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
let uri = process.env.MONGO_URI || process.env.MONGODB_URI;
if (!uri) {
  const env = fs.readFileSync(path.join(racine, ".env"), "utf8");
  const ligne = env
    .split(/\r?\n/)
    .find((l) => l.startsWith("MONGO_URI=") || l.startsWith("MONGODB_URI="));
  if (ligne) uri = ligne.slice(ligne.indexOf("=") + 1).trim();
}
if (!uri) {
  console.error("MONGO_URI introuvable (environnement ou .env).");
  process.exit(1);
}

const client = new MongoClient(uri);
await client.connect();
const db = client.db();
console.log("Base:", db.databaseName, "—", new Date().toISOString());

const cols = [
  "inventairecollectes",
  "lignebipages",
  "inventairezonesessions",
  "verificationinventaires",
  "fichecontroles",
  "inventairestocksnapshots",
  "inventairebilans",
];

const existantes = (await db.listCollections().toArray()).map((c) => c.name);

for (const nom of cols) {
  if (!existantes.includes(nom)) {
    console.log(`\n=== ${nom} : ABSENTE`);
    continue;
  }
  const c = db.collection(nom);
  const stats = await db.command({ collStats: nom }).catch(() => null);
  console.log(`\n=== ${nom} ===`);
  if (stats) {
    console.log(
      `docs=${stats.count}  tailleMoy=${Math.round(stats.avgObjSize || 0)}o  ` +
        `donnees=${Math.round(stats.size / 1024)}Ko  index=${Math.round(stats.totalIndexSize / 1024)}Ko`,
    );
  }
  for (const i of await c.indexes()) {
    console.log(
      `  index ${i.name}: ${JSON.stringify(i.key)}${i.unique ? " UNIQUE" : ""}` +
        (i.partialFilterExpression
          ? ` partiel=${JSON.stringify(i.partialFilterExpression)}`
          : ""),
    );
  }
}

// Les 8 plus gros documents de collecte (zones type FACOM)
if (existantes.includes("inventairecollectes")) {
  const gros = await db
    .collection("inventairecollectes")
    .aggregate([
      {
        $project: {
          taille: { $bsonSize: "$$ROOT" },
          nb: { $size: { $ifNull: ["$lignes", []] } },
          zoneCode: 1,
          status: 1,
        },
      },
      { $sort: { taille: -1 } },
      { $limit: 8 },
    ])
    .toArray();
  console.log("\n=== inventairecollectes : 8 plus gros documents ===");
  for (const d of gros)
    console.log(
      `  ${String(d.zoneCode || "?").padEnd(16)} ${String(d.status || "").padEnd(9)} ` +
        `lignes=${String(d.nb).padEnd(5)} taille=${Math.round(d.taille / 1024)}Ko`,
    );
}

const session = await db
  .collection("inventairezonesessions")
  .findOne({ statut: "actif" }, { projection: { _id: 1, entreprise: 1, nom: 1 } });
console.log("\nSession active:", session ? `${session._id} (${session.nom})` : "aucune");

const expl = async (col, libelle, filtre, tri) => {
  let q = db.collection(col).find(filtre);
  if (tri) q = q.sort(tri);
  const e = await q.explain("executionStats").catch((err) => ({ err: err.message }));
  if (e.err) return console.log(`  ${libelle}: ERREUR ${e.err}`);
  const s = e.executionStats;
  const plan = (p) => (p ? p.stage + (p.inputStage ? "<-" + plan(p.inputStage) : "") : "?");
  console.log(
    `  ${libelle}: plan=${plan(e.queryPlanner?.winningPlan)} ` +
      `renvoyes=${s.nReturned} clesLues=${s.totalKeysExamined} docsLus=${s.totalDocsExamined} ms=${s.executionTimeMillis}`,
  );
};

console.log("\n=== EXPLAIN (executionStats, lecture seule) ===");
// Le COLLSCAN du watcher (toutes les 5 s en dev / print-agent)
await expl("fichecontroles", "watcher reprintRequested", { reprintRequested: true });
await expl("inventairezonesessions", "watcher sessions actives", { statut: "actif" });
if (session) {
  const ent = session.entreprise;
  await expl(
    "inventairecollectes",
    "suivi-bipage {entreprise,session} tri createdAt",
    { entreprise: ent, session: session._id },
    { createdAt: -1 },
  );
  await expl(
    "inventairecollectes",
    "ecarts {entreprise,session,annulee} tri zoneCode+updatedAt",
    { entreprise: ent, session: session._id, annulee: { $ne: true } },
    { zoneCode: 1, updatedAt: 1 },
  );
  await expl("lignebipages", "lignes source=verification", {
    entreprise: ent,
    session: session._id,
    source: "verification",
  });
}

await client.close();
