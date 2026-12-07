// Phase 06 — combinaison 3 : ANCIEN backend (HEAD déployé) + NOUVELLE app
// (envoie reponse:"compacte") → le champ doit être IGNORÉ, réponse COMPLÈTE,
// et le merge mobile (nouvelle app) doit la traiter par le chemin historique.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import dns from "dns";
import { createRequire } from "module";

dns.setServers(["8.8.8.8", "1.1.1.1"]);
dns.promises.setServers(["8.8.8.8", "1.1.1.1"]);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(REPO + "/package.json");
const mongoose = require("mongoose");
const uri = fs.readFileSync(REPO + "/.env", "utf8").split(/\r?\n/).find((l) => l.startsWith("MONGO_URI=")).slice(10).trim();
await mongoose.connect(uri);
const u = (p) => `file:///${(REPO + p).replace(/ /g, "%20")}`;
const { default: InventaireCollecte } = await import(u("/backend/models/InventaireCollecteModel.js"));
const { default: User } = await import(u("/backend/models/UserModel.js"));
const { addLigneCollecte } = await import(u("/backend/controllers/__p06_ancien_inventaireCollecteController.js"));

const ENT = "69a799bf1ba78775e02e70db";
const user = await User.findOne({}).select("_id").lean();
const appel = (fn, params, body = {}) => new Promise((resolve) => {
  const req = { params, body, user: { _id: user._id }, app: { get: () => null } };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
  fn(req, res, (err) => resolve({ status: res.statusCode, error: err && err.message }));
});

let ko = 0;
const check = (nom, cond, det = "") => { console.log(`  ${cond ? "OK " : "ÉCHEC"} ${nom}${cond ? "" : " — " + det}`); if (!cond) ko++; };

const c = new InventaireCollecte({
  entreprise: ENT, nomDossierDBF: "qc", user: user._id, session: null,
  zoneCode: "P06TEST_combo3", zoneType: "MAGASIN",
  lignes: [{ nart: "830000", gencod: "7000000000000", codeScanne: "7000000000000", designation: "ART", quantite: 2, scannedAt: new Date() }],
});
c.calculerTotaux();
await c.save();

// Bip NOUVELLE app : bipId + reponse:"compacte" dans le body
const r = await appel(addLigneCollecte, { id: String(c._id) }, {
  nart: "841000", gencod: "", codeScanne: "841000", designation: "B",
  quantite: 3, bipId: "cb3-1", reponse: "compacte",
});
const b = r.body;
check("ancien backend ignore `reponse` : réponse = document COMPLET (tableau lignes)", Array.isArray(b && b.lignes) && b.lignes.length === 2, JSON.stringify(b && Object.keys(b)));
check("totaux présents et justes dans la réponse complète", b.totalArticles === 2 && Math.abs(b.totalQuantite - 5) < 1e-9, `${b.totalArticles}/${b.totalQuantite}`);
// Le chemin NOUVELLE app face à cette réponse : Array.isArray → setCollecte(c)
// (comportement historique, aucune logique compacte déclenchée).
check("nouvelle app : détection Array.isArray → chemin historique", Array.isArray(b.lignes), "");
// Idempotence historique conservée : rejeu même bipId → rien compté
const r2 = await appel(addLigneCollecte, { id: String(c._id) }, {
  nart: "841000", gencod: "", codeScanne: "841000", designation: "B",
  quantite: 3, bipId: "cb3-1", reponse: "compacte",
});
check("rejeu même bipId sur ancien backend : rien compté, réponse complète", Array.isArray(r2.body.lignes) && r2.body.totalQuantite === 5, `tq=${r2.body.totalQuantite}`);

await InventaireCollecte.deleteMany({ entreprise: ENT, zoneCode: /^P06TEST/ });
console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nCOMBO 3: tout OK");
await mongoose.disconnect();
process.exit(ko ? 1 : 0);
