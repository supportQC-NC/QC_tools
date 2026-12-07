// Phase 06 — réponse compacte de POST /lignes. Données P06TEST auto-nettoyées.
//   node harnais_p06.mjs <compact|concurrence|bench|charge|cleanup> [impl]
import fs from "fs";
import path from "path";
import dns from "dns";
import zlib from "zlib";
import { fileURLToPath } from "url";
import { createRequire } from "module";

dns.setServers(["8.8.8.8", "1.1.1.1"]);
dns.promises.setServers(["8.8.8.8", "1.1.1.1"]);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(REPO + "/package.json");
const mongoose = require("mongoose");
const ici = path.dirname(fileURLToPath(import.meta.url));
const uri = fs.readFileSync(REPO + "/.env", "utf8").split(/\r?\n/).find((l) => l.startsWith("MONGO_URI=")).slice(10).trim();
await mongoose.connect(uri);
const u = (p) => `file:///${(REPO + p).replace(/ /g, "%20")}`;
const { default: InventaireCollecte } = await import(u("/backend/models/InventaireCollecteModel.js"));
const { default: User } = await import(u("/backend/models/UserModel.js"));
const [, , mode, impl = "nouveau"] = process.argv;
const ctrl = await import(u(impl === "ancien" ? "/backend/controllers/__p06_ancien_inventaireCollecteController.js" : "/backend/controllers/inventaireCollecteController.js"));
const { addLigneCollecte, updateLigneCollecte, deleteLigneCollecte, exportCollecte } = ctrl;

const ENT = "69a799bf1ba78775e02e70db";
const user = await User.findOne({}).select("_id").lean();
const appel = (fn, params, body = {}) => new Promise((resolve) => {
  const req = { params, body, user: { _id: user._id }, app: { get: () => null } };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
  fn(req, res, (err) => resolve({ status: res.statusCode, error: err && err.message }));
});
const creer = async (nom, nb, extra = {}) => {
  const lignes = [];
  for (let i = 0; i < nb; i++) lignes.push({ nart: String(830000 + i), gencod: "7" + String(i).padStart(12, "0"), codeScanne: "7" + String(i).padStart(12, "0"), designation: `ART P06 ${i}`, quantite: 1 + (i % 3), scannedAt: new Date(1765300000000 + i * 5000) });
  const c = new InventaireCollecte({ entreprise: ENT, nomDossierDBF: "qc", user: user._id, session: null, zoneCode: `P06TEST_${nom}`, zoneType: "MAGASIN", lignes, ...extra });
  c.calculerTotaux();
  return c.save();
};
const bip = (i, extra = {}) => ({ nart: extra.nart ?? String(840000 + i), gencod: extra.gencod ?? "", codeScanne: extra.codeScanne ?? String(840000 + i), designation: "B", quantite: extra.quantite ?? 1, ...(extra.bipId !== undefined ? { bipId: extra.bipId } : {}), ...(extra.compact ? { reponse: "compacte" } : {}), ...extra.autres });
const pct = (a, p) => { const t = [...a].sort((x, y) => x - y); return +t[Math.min(t.length - 1, Math.floor((p / 100) * t.length))].toFixed(1); };
const nettoyer = () => InventaireCollecte.deleteMany({ entreprise: ENT, zoneCode: /^P06TEST/ });

// ── Réplique EXACTE du merge mobile (InventaireScreen.validerQuantite) ──
// q = quantité envoyée par ce bip (connue de l'app au moment de la validation)
// Phase 06 BIS : détecteur principal = compteur de révision serveur (rev),
// totaux en second rideau + repli quand l'une des deux révisions manque.
const mergeMobile = (collecteLocale, c, q) => {
  if (Array.isArray(c && c.lignes)) return { etat: c, resync: false };
  const base = collecteLocale.lignes || [];
  let lignes = base;
  if (c.ligne) {
    if (c.cumulee) {
      const i = base.length - 1;
      if (i >= 0 && String(base[i]._id) === String(c.ligne._id)) lignes = [...base.slice(0, i), c.ligne];
      else lignes = null;
    } else lignes = [...base, c.ligne];
  }
  const totalAttendu = (collecteLocale.totalQuantite || 0) + (c.rejoue ? 0 : q);
  let coherent = lignes !== null && lignes.length === c.totalArticles && Math.abs(c.totalQuantite - totalAttendu) < 1e-6;
  const revServeur = Number(c.rev);
  const revLocale = Number(collecteLocale.revision);
  if (Number.isFinite(revServeur) && Number.isFinite(revLocale)) {
    coherent = coherent && revServeur === revLocale + (c.rejoue ? 0 : 1);
  }
  if (coherent) {
    const suivant = { ...collecteLocale, status: c.status, lignes, totalArticles: c.totalArticles, totalQuantite: c.totalQuantite };
    if (Number.isFinite(revServeur)) suivant.revision = revServeur;
    return { etat: suivant, resync: false };
  }
  return { etat: null, resync: true };
};
const normaliserLignes = (ls) => (ls || []).map((l) => `${l.nart}|${l.quantite}|${l.codeScanne}|${l.isUnknown ? 1 : 0}`).join(";");

// ════════ COMPACT : scénarios fonctionnels, état Mongo vs complet + merge mobile ════════
if (mode === "compact") {
  let ko = 0;
  const check = (nom, cond, det = "") => { console.log(`  ${cond ? "OK " : "ÉCHEC"} ${nom}${cond ? "" : " — " + det}`); if (!cond) ko++; };

  // Chaque scénario = liste de bips (quantité CONNUE pour le merge mobile),
  // rejouée DEUX fois : compact et complet, sur deux collectes jumelles —
  // l'état Mongo final doit être IDENTIQUE (hors _id/horodatages).
  const scenarios = [
    ["nouvelle ligne", [[1, { quantite: 4, bipId: "a1" }]]],
    ["cumul consecutif", [[2, { quantite: 2, bipId: "b1" }], [2, { quantite: 3.5, bipId: "b2" }]]],
    ["cumul UPC-A/EAN-13", [[0, { nart: "850001", gencod: "088381121774", codeScanne: "088381121774", bipId: "c1" }], [0, { nart: "850001", gencod: "0088381121774", codeScanne: "0088381121774", quantite: 2, bipId: "c2" }]]],
    ["deja present plus haut", [[3, { bipId: "d1" }], [4, { bipId: "d2" }], [3, { quantite: 2, bipId: "d3" }]]],
    ["article inconnu", [[0, { nart: "999123", codeScanne: "999123", autres: { isUnknown: true }, quantite: 7, bipId: "e1" }]]],
    ["rejeu meme bipId", [[5, { quantite: 9, bipId: "f-un" }], [5, { quantite: 9, bipId: "f-un" }]]],
    ["rejeu apres plusieurs bips", [[6, { bipId: "g1" }], [7, { bipId: "g2" }], [8, { bipId: "g3" }], [6, { bipId: "g1" }]]],
    ["zone deposee 400", [[9, { bipId: "h1" }]]],
  ];
  // Exécute la liste de bips : renvoie [{rep, q}] — q est la quantité du bip,
  // que l'app connaît au moment où elle merge la réponse.
  const run = async (id, compact, bips) => {
    const out = [];
    for (const [i, extra] of bips) out.push({ rep: await appel(addLigneCollecte, { id }, bip(i, { ...extra, compact })), q: extra.quantite ?? 1 });
    return out;
  };

  for (const [nom, bips] of scenarios) {
    const extra = nom.includes("deposee") ? { status: "exporte" } : {};
    const cA = await creer(`cp_${nom.slice(0, 8)}`, 3, extra);
    const cB = await creer(`fl_${nom.slice(0, 8)}`, 3, extra);
    const repsCompact = await run(String(cA._id), true, bips);
    await run(String(cB._id), false, bips);
    const fA = await InventaireCollecte.findById(cA._id).lean();
    const fB = await InventaireCollecte.findById(cB._id).lean();
    check(`${nom}: état Mongo compact == complet`, normaliserLignes(fA.lignes) === normaliserLignes(fB.lignes) && fA.totalArticles === fB.totalArticles && Math.abs(fA.totalQuantite - fB.totalQuantite) < 1e-9 && fA.status === fB.status, `A=${fA.totalArticles}/${fA.totalQuantite} B=${fB.totalArticles}/${fB.totalQuantite}`);
    // Formes compactes
    for (const { rep: r } of repsCompact) {
      if (r.error) { check(`${nom}: erreur attendue ?`, nom.includes("deposee"), r.error); continue; }
      const b = r.body;
      check(`${nom}: réponse compacte sans tableau lignes`, !Array.isArray(b.lignes), JSON.stringify(Object.keys(b)));
      if (!b.rejoue) check(`${nom}: ligne._id = ligne en base`, !!b.ligne && fA.lignes.some((l) => String(l._id) === String(b.ligne._id)), "");
    }
    // Merge mobile simulé pas à pas : état local final == Mongo
    if (!nom.includes("deposee")) {
      const cC = await creer(`mb_${nom.slice(0, 8)}`, 3);
      let etatLocal = await InventaireCollecte.findById(cC._id).lean();
      let resyncs = 0;
      const reps = await run(String(cC._id), true, bips);
      for (const { rep: r, q } of reps) {
        if (r.error) continue;
        const m = mergeMobile(etatLocal, r.body, q);
        if (m.resync) { resyncs++; etatLocal = await InventaireCollecte.findById(cC._id).lean(); }
        else etatLocal = m.etat;
      }
      const fC = await InventaireCollecte.findById(cC._id).lean();
      check(`${nom}: état MOBILE == Mongo (resyncs=${resyncs})`, normaliserLignes(etatLocal.lignes) === normaliserLignes(fC.lignes) && etatLocal.totalArticles === fC.totalArticles && Math.abs(etatLocal.totalQuantite - fC.totalQuantite) < 1e-9, `local=${etatLocal.totalArticles}/${etatLocal.totalQuantite} mongo=${fC.totalArticles}/${fC.totalQuantite}`);
    }
  }
  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nCOMPACT: tout OK");
  process.exitCode = ko ? 1 : 0;
}

// ════════ CONCURRENCE §8 ════════
if (mode === "concurrence") {
  let ko = 0;
  const check = (nom, cond, det = "") => { console.log(`  ${cond ? "OK " : "ÉCHEC"} ${nom}${cond ? "" : " — " + det}`); if (!cond) ko++; };

  // 1. MÊME bipId, 2 requêtes SIMULTANÉES ×20 répétitions (les deux modes)
  for (const compact of [false, true]) {
    let doubles = 0;
    for (let r = 0; r < 20; r++) {
      const c = await creer(`sim_${compact ? "c" : "f"}_${r}`, 2);
      await Promise.all([
        appel(addLigneCollecte, { id: String(c._id) }, bip(50, { quantite: 3, bipId: `dup-${r}`, compact })),
        appel(addLigneCollecte, { id: String(c._id) }, bip(50, { quantite: 3, bipId: `dup-${r}`, compact })),
      ]);
      const f = await InventaireCollecte.findById(c._id).lean();
      const somme = f.lignes.filter((l) => l.nart === String(840050)).reduce((s, l) => s + l.quantite, 0);
      if (somme !== 3) doubles++;
    }
    check(`même bipId simultané ×2 (${compact ? "compact" : "complet"}) : 0 double sur 20`, doubles === 0, `${doubles} double(s)`);
  }

  // 2. 3 retries séquentiels même bipId (compact)
  {
    const c = await creer("retry3", 2);
    const rs = [];
    for (let i = 0; i < 3; i++) rs.push(await appel(addLigneCollecte, { id: String(c._id) }, bip(51, { quantite: 4, bipId: "rt-1", compact: true })));
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === String(840051)).reduce((s, l) => s + l.quantite, 0);
    check("3 retries même bipId → compté 1×, rejoue marqué", somme === 4 && rs[1].body.rejoue === true && rs[2].body.rejoue === true, `somme=${somme}`);
    // Merge mobile du rejeu : l'app a DÉJÀ intégré ce bip (totaux serveur =
    // totaux locaux, rejoue → +0) → pas d'ajout, pas de resync. q = 4 (le bip).
    const local = { lignes: f.lignes, totalArticles: f.totalArticles, totalQuantite: f.totalQuantite };
    const m = mergeMobile(local, rs[2].body, 4);
    check("rejeu: merge mobile n'ajoute rien", !m.resync && m.etat.lignes.length === f.lignes.length, `resync=${m.resync}`);
  }

  // 3. Deux bipIds différents même article (double comptage LÉGITIME)
  {
    const c = await creer("deuxids", 1);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(52, { quantite: 2, bipId: "x1", compact: true }));
    await appel(addLigneCollecte, { id: String(c._id) }, bip(52, { quantite: 2, bipId: "x2", compact: true }));
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === String(840052)).reduce((s, l) => s + l.quantite, 0);
    check("2 bipIds différents même article → cumule (4)", somme === 4, `somme=${somme}`);
  }

  // 4a. Course réelle PUT ∥ bip compact : AUCUNE perte silencieuse.
  // Le PUT reste sur l'ancien motif findById+save() (dette P03 §17.3, hors
  // périmètre) : s'il perd la course, mongoose le rejette en VersionError
  // (erreur VISIBLE côté web), il n'écrase jamais le bip en silence. Deux
  // issues légitimes : PUT appliqué (q=99) OU PUT rejeté avec erreur.
  {
    const c = await creer("putpend", 4);
    const f0 = await InventaireCollecte.findById(c._id).lean();
    const [rPut, rAdd] = await Promise.all([
      appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[0]._id) }, { quantite: 99 }),
      appel(addLigneCollecte, { id: String(c._id) }, bip(53, { bipId: "pp-1", compact: true })),
    ]);
    const f = await InventaireCollecte.findById(c._id).lean();
    const l0 = f.lignes.find((l) => String(l._id) === String(f0.lignes[0]._id));
    const putApplique = l0.quantite === 99;
    const putRejeteVisible = !putApplique && !!rPut.error && l0.quantite === f0.lignes[0].quantite;
    const sommeReelle = f.lignes.reduce((s, l) => s + l.quantite, 0);
    check(`PUT∥bip : bip présent + PUT ${putApplique ? "appliqué" : "rejeté AVEC erreur"} (aucune perte silencieuse)`, f.lignes.length === 5 && (putApplique || putRejeteVisible) && f.totalArticles === f.lignes.length && Math.abs(f.totalQuantite - sommeReelle) < 1e-9, `q=${l0.quantite} n=${f.lignes.length} errPut=${rPut.error}`);
    // Si le PUT a réellement été appliqué, le merge mobile (état local
    // d'avant-PUT) doit détecter la divergence ; sinon les totaux concordent
    // et l'absence de resync est le comportement juste. Les deux branches
    // doivent finir sur l'état Mongo exact.
    const local = { lignes: f0.lignes, totalArticles: f0.totalArticles, totalQuantite: f0.totalQuantite };
    const m = mergeMobile(local, rAdd.body, 1); // q = 1 (bip(53) défaut)
    const apresResync = m.resync ? await InventaireCollecte.findById(c._id).lean() : m.etat;
    check("PUT∥bip : merge mobile finit sur l'état Mongo exact", normaliserLignes(apresResync.lignes) === normaliserLignes(f.lignes) && (putApplique ? m.resync === true : true), `resync=${m.resync} putApplique=${putApplique}`);
  }

  // 4b. Détection de divergence DÉTERMINISTE : PUT appliqué AVANT le bip,
  // mais l'app merge avec son état local d'AVANT le PUT (correction faite
  // depuis le web qu'elle n'a pas vue) → totaux serveur ≠ attendu → resync.
  {
    const c = await creer("putdet", 4);
    const f0 = await InventaireCollecte.findById(c._id).lean();
    const rPut = await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[0]._id) }, { quantite: 99 });
    const rAdd = await appel(addLigneCollecte, { id: String(c._id) }, bip(56, { bipId: "pd-1", compact: true }));
    const f = await InventaireCollecte.findById(c._id).lean();
    check("PUT séquentiel appliqué + bip présent", !rPut.error && f.lignes[0].quantite === 99 && f.lignes.length === 5, `q=${f.lignes[0].quantite} n=${f.lignes.length} err=${rPut.error}`);
    const local = { lignes: f0.lignes, totalArticles: f0.totalArticles, totalQuantite: f0.totalQuantite };
    const m = mergeMobile(local, rAdd.body, 1);
    check("PUT non vu par l'app : divergence détectée → resync", m.resync === true, `resync=${m.resync}`);
    const apresResync = m.resync ? await InventaireCollecte.findById(c._id).lean() : m.etat;
    check("divergence → resync → état juste", normaliserLignes(apresResync.lignes) === normaliserLignes(f.lignes) && apresResync.totalArticles === f.totalArticles, "");
  }

  // 5. Suppression pendant validation compacte. DELETE est resté sur l'ancien
  // motif findById+save() (dette P03 §17.3, hors périmètre) : son save() peut
  // écraser les $inc de totaux du bip concurrent (le $pull ne déclenche pas
  // de VersionError) — course NON déterministe. GARANTIES réelles vérifiées :
  // (a) AUCUNE perte de LIGNE (la bipée présente, la supprimée absente) ;
  // (b) si les compteurs sont périmés, le filet du prochain bip COMPLET les
  //     répare (et le dépôt les réaligne aussi — phase 06 BIS §2).
  {
    const c = await creer("delpend", 4);
    const f0 = await InventaireCollecte.findById(c._id).lean();
    await Promise.all([
      appel(deleteLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[1]._id) }, {}),
      appel(addLigneCollecte, { id: String(c._id) }, bip(54, { bipId: "dp-1", compact: true })),
    ]);
    const f = await InventaireCollecte.findById(c._id).lean();
    const bipee = f.lignes.some((l) => l.nart === String(840054));
    const suppAbsente = !f.lignes.some((l) => String(l._id) === String(f0.lignes[1]._id));
    check("DELETE ∥ bip : AUCUNE perte de ligne (bipée présente, supprimée absente)", bipee && suppAbsente && f.lignes.length === 4, `n=${f.lignes.length}`);
    const sommeReelle = f.lignes.reduce((s, l) => s + l.quantite, 0);
    const compteursJustes = f.totalArticles === f.lignes.length && Math.abs(f.totalQuantite - sommeReelle) < 1e-9;
    if (!compteursJustes) console.log(`  NOTE  DELETE ∥ bip : compteurs périmés (ta=${f.totalArticles}/${f.lignes.length} tq=${f.totalQuantite}/${sommeReelle}) — lost update PRÉEXISTANT du save() (P03 §17.3), lignes intactes`);
    // Réparation par le filet du bip COMPLET suivant :
    await appel(addLigneCollecte, { id: String(c._id) }, bip(57, { bipId: "dp-2" }));
    const f2 = await InventaireCollecte.findById(c._id).lean();
    const somme2 = f2.lignes.reduce((s, l) => s + l.quantite, 0);
    check("DELETE ∥ bip : le bip complet suivant réaligne les compteurs (filet)", f2.totalArticles === f2.lignes.length && Math.abs(f2.totalQuantite - somme2) < 1e-9, `ta=${f2.totalArticles}/${f2.lignes.length}`);
  }

  // 6. Validation pendant dépôt (status flip) : 400 propre, rien d'écrit après
  {
    const c = await creer("deppend", 3);
    await InventaireCollecte.updateOne({ _id: c._id }, { $set: { status: "exporte" } });
    const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(55, { bipId: "dz-1", compact: true }));
    const f = await InventaireCollecte.findById(c._id).lean();
    check("bip sur zone déposée → 400, rien écrit", !!r.error && f.lignes.length === 3, `err=${r.error}`);
  }

  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nCONCURRENCE: tout OK");
  process.exitCode = ko ? 1 : 0;
}

// ════════ BENCH : tailles × {implémentation courante complet|compact} ════════
if (mode === "bench") {
  for (const n of [10, 100, 300, 500, 1000, 2000, 5000, 10000]) {
    for (const compact of impl === "ancien" ? [false] : [false, true]) {
      const c = await creer(`b${n}${compact ? "c" : "f"}`, n);
      await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { bipId: "w", compact }));
      const ds = [], tailles = [];
      const cpu0 = process.cpuUsage();
      for (let i = 0; i < 12; i++) {
        const t0 = process.hrtime.bigint();
        const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(i + 1, { bipId: `b-${i}`, compact }));
        ds.push(Number(process.hrtime.bigint() - t0) / 1e6);
        if (i === 0) { const j = JSON.stringify(r.body); tailles.push(Buffer.byteLength(j), zlib.gzipSync(j).length); }
      }
      const cpu = process.cpuUsage(cpu0);
      console.log(JSON.stringify({ impl, mode: compact ? "compact" : "complet", lignes: n, p50: pct(ds, 50), p95: pct(ds, 95), max: pct(ds, 100), reponseBrute: tailles[0], gzip: tailles[1], cpuMsParBip: +((cpu.user + cpu.system) / 1000 / 12).toFixed(1) }));
      await InventaireCollecte.deleteMany({ _id: c._id });
    }
  }
  await nettoyer();
}

// ════════ CHARGE 1/5/10/15 collecteurs en compact ════════
if (mode === "charge") {
  for (const N of [1, 5, 10, 15]) {
    const cs = [];
    for (let i = 0; i < N; i++) cs.push(await creer(`ch${N}_${i}`, 2000));
    const lat = [];
    let erreurs = 0;
    const t0 = Date.now();
    await Promise.all(cs.map(async (c, k) => {
      for (let i = 0; i < 15; i++) {
        const d0 = process.hrtime.bigint();
        const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(500 + i, { bipId: `cg-${N}-${k}-${i}`, compact: true }));
        lat.push(Number(process.hrtime.bigint() - d0) / 1e6);
        if (r.error) erreurs++;
      }
    }));
    let integriteOk = true;
    for (const c of cs) {
      const f = await InventaireCollecte.findById(c._id).lean();
      if (f.totalArticles !== f.lignes.length || Math.abs(f.totalQuantite - f.lignes.reduce((s, l) => s + l.quantite, 0)) > 1e-9) integriteOk = false;
    }
    console.log(JSON.stringify({ modeRep: "compact", taille: 2000, collecteurs: N, p50: pct(lat, 50), p95: pct(lat, 95), p99: pct(lat, 99), max: pct(lat, 100), bipsParSec: +(lat.length / ((Date.now() - t0) / 1000)).toFixed(1), erreurs, integriteOk }));
    await nettoyer();
  }
}

if (mode === "cleanup") { const r = await nettoyer(); console.log("supprimés:", r.deletedCount); }
await mongoose.disconnect();
process.exit(process.exitCode || 0);
