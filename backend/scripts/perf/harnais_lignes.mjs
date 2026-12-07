// Harnais phase 03 — POST /lignes (addLigneCollecte).
// Appelle le VRAI contrôleur contre la base Atlas DEV, avec des collectes de
// test au préfixe P03TEST (créées et supprimées par ce harnais — les
// inventaires réels ne sont jamais touchés).
//
// Modes :
//   referentiel <tag>   capture les réponses + états finaux normalisés
//   comparer <t1> <t2>  diffe deux référentiels
//   mesures <tag>       latences par taille de zone (10..2000 lignes)
//   charge <tag>        N collecteurs simulés (1,2,5,10,15)
//   concurrence         scénarios concurrents avec assertions
//   cleanup             supprime toutes les données P03TEST
import fs from "fs";
import path from "path";
import dns from "dns";
import { fileURLToPath } from "url";
import { createRequire } from "module";

dns.setServers(["8.8.8.8", "1.1.1.1"]);
dns.promises.setServers(["8.8.8.8", "1.1.1.1"]);

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require = createRequire(REPO + "/package.json");
const mongoose = require("mongoose");
const ici = path.dirname(fileURLToPath(import.meta.url));

const uri = fs
  .readFileSync(REPO + "/.env", "utf8")
  .split(/\r?\n/)
  .find((l) => l.startsWith("MONGO_URI="))
  .slice(10)
  .trim();

// ─── Comptage des commandes Mongo (driver) ───
const mongoOps = { actives: false, liste: [] };
await mongoose.connect(uri, { monitorCommands: true });
mongoose.connection.getClient().on("commandSucceeded", (ev) => {
  if (!mongoOps.actives) return;
  if (["find", "update", "findAndModify", "insert"].includes(ev.commandName)) {
    mongoOps.liste.push({ cmd: ev.commandName, ms: ev.duration });
  }
});

const url = (p) => `file:///${(REPO + p).replace(/ /g, "%20")}`;
const { default: InventaireCollecte } = await import(
  url("/backend/models/InventaireCollecteModel.js")
);
const { default: User } = await import(url("/backend/models/UserModel.js"));
const ctrl = await import(url("/backend/controllers/inventaireCollecteController.js"));
const { addLigneCollecte, updateLigneCollecte } = ctrl;

const ENTREPRISE_QC = "69a799bf1ba78775e02e70db";
const userDoc = await User.findOne({}).select("_id").lean();

// ─── Appel du contrôleur avec req/res factices ───
const appel = (fn, { params = {}, body = {} } = {}) =>
  new Promise((resolve) => {
    const req = { params, body, user: { _id: userDoc._id }, app: { get: () => null } };
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(b) { resolve({ status: this.statusCode, body: b }); },
    };
    fn(req, res, (err) => resolve({ status: res.statusCode, error: err && err.message }));
  });

// ─── Fixtures ───
const nartN = (i) => String(600000 + i);
const gencodN = (i) => "2" + String(i).padStart(12, "0");
const creerCollecte = async (nom, nbLignes, extra = {}) => {
  const lignes = [];
  for (let i = 0; i < nbLignes; i++) {
    lignes.push({
      nart: nartN(i),
      gencod: gencodN(i),
      codeScanne: gencodN(i),
      designation: `ARTICLE TEST ${i}`,
      quantite: i % 7 === 0 ? 2.5 : 1 + (i % 3),
      scannedAt: new Date(1765000000000 + i * 1000),
    });
  }
  const c = new InventaireCollecte({
    entreprise: ENTREPRISE_QC,
    nomDossierDBF: "qc",
    user: userDoc._id,
    session: null,
    zoneCode: `P03TEST_${nom}`,
    zoneLibelle: `Zone de test phase 03 (${nom})`,
    zoneType: "MAGASIN",
    lignes,
    ...extra,
  });
  c.calculerTotaux();
  await c.save();
  return c;
};
const bip = (collecteId, i, opts = {}) => ({
  params: { id: String(collecteId) },
  body: {
    nart: opts.nart ?? nartN(i),
    gencod: opts.gencod ?? gencodN(i),
    codeScanne: opts.codeScanne ?? gencodN(i),
    designation: opts.designation ?? `ARTICLE TEST ${i}`,
    quantite: opts.quantite ?? 1,
    isUnknown: opts.isUnknown ?? false,
    isRenvoi: opts.isRenvoi ?? false,
    articleOriginal: opts.articleOriginal ?? null,
    ...(opts.bipId !== undefined ? { bipId: opts.bipId } : {}),
  },
});

// ─── Normalisation (comparaison structurelle, pas byte-à-byte) ───
const normaliser = (v) => {
  const brut = JSON.parse(JSON.stringify(v ?? null));
  const marcher = (x) => {
    if (Array.isArray(x)) return x.map(marcher);
    if (x && typeof x === "object") {
      const o = {};
      for (const k of Object.keys(x).sort()) o[k] = marcher(x[k]);
      return o;
    }
    if (typeof x === "string") {
      if (/^[0-9a-f]{24}$/i.test(x)) return "<oid>";
      if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(x)) return "<date>";
    }
    return x;
  };
  return marcher(brut);
};

const pct = (arr, p) => {
  const t = [...arr].sort((a, b) => a - b);
  return t[Math.min(t.length - 1, Math.floor((p / 100) * t.length))];
};

const mode = process.argv[2];
const tag = process.argv[3] || "sans-tag";

// ════════════ RÉFÉRENTIEL ════════════
if (mode === "referentiel") {
  const sortie = {};
  const sc = async (nom, fab) => {
    sortie[nom] = await fab();
    console.log(`  scénario ${nom}: ok`);
  };

  await sc("nouvelle_ligne", async () => {
    const c = await creerCollecte("ref_a", 3);
    const r = await appel(addLigneCollecte, bip(c._id, 50, { quantite: 4, bipId: "bip-a1" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("cumul_consecutif_meme_nart", async () => {
    const c = await creerCollecte("ref_b", 3);
    await appel(addLigneCollecte, bip(c._id, 51, { quantite: 2, bipId: "bip-b1" }));
    const r = await appel(addLigneCollecte, bip(c._id, 51, { quantite: 3.5, bipId: "bip-b2" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("cumul_gencod_equivalent_upc_ean", async () => {
    const c = await creerCollecte("ref_c", 0);
    // UPC-A 12 chiffres puis le même en EAN-13 préfixé 0 : doit CUMULER
    await appel(addLigneCollecte, bip(c._id, 0, { nart: "610001", gencod: "088381121774", codeScanne: "088381121774", quantite: 1, bipId: "c1" }));
    const r = await appel(addLigneCollecte, bip(c._id, 0, { nart: "610001", gencod: "0088381121774", codeScanne: "0088381121774", quantite: 2, bipId: "c2" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("rebip_apres_article_intercale", async () => {
    const c = await creerCollecte("ref_d", 0);
    await appel(addLigneCollecte, bip(c._id, 60, { quantite: 5, bipId: "d1" }));
    await appel(addLigneCollecte, bip(c._id, 61, { quantite: 1, bipId: "d2" }));
    const r = await appel(addLigneCollecte, bip(c._id, 60, { quantite: 3, bipId: "d3" })); // NOUVELLE ligne (18/11)
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("rejeu_meme_bipId", async () => {
    const c = await creerCollecte("ref_e", 2);
    await appel(addLigneCollecte, bip(c._id, 70, { quantite: 9, bipId: "e-unique" }));
    const r = await appel(addLigneCollecte, bip(c._id, 70, { quantite: 9, bipId: "e-unique" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("app_ancienne_sans_bipId", async () => {
    const c = await creerCollecte("ref_f", 1);
    await appel(addLigneCollecte, bip(c._id, 80, { quantite: 1.25 }));
    const r = await appel(addLigneCollecte, bip(c._id, 80, { quantite: 1.25 })); // cumul légitime
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("article_inconnu", async () => {
    const c = await creerCollecte("ref_g", 1);
    const r = await appel(addLigneCollecte, bip(c._id, 0, { nart: "999999999", gencod: "", codeScanne: "999999999", designation: "Article inconnu", isUnknown: true, quantite: 7, bipId: "g1" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("renvoi_avec_articleOriginal", async () => {
    const c = await creerCollecte("ref_h", 0);
    const r = await appel(addLigneCollecte, bip(c._id, 0, { nart: "620001", gencod: "4000000000017", codeScanne: "4000000000017", isRenvoi: true, articleOriginal: { nart: "619999", gencod: "4000000000000", designation: "ANCIENNE FICHE" }, quantite: 2, bipId: "h1" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("codeScanne_premier_conserve", async () => {
    const c = await creerCollecte("ref_i", 0);
    await appel(addLigneCollecte, bip(c._id, 90, { codeScanne: "088381121774", bipId: "i1" }));
    const r = await appel(addLigneCollecte, bip(c._id, 90, { codeScanne: "0088381121774", bipId: "i2" }));
    return { reponse: normaliser(r), final: normaliser(await InventaireCollecte.findById(c._id).lean()) };
  });

  await sc("zone_deja_deposee_400", async () => {
    const c = await creerCollecte("ref_j", 2, { status: "exporte" });
    const r = await appel(addLigneCollecte, bip(c._id, 1, { bipId: "j1" }));
    return { reponse: normaliser(r) };
  });

  await sc("collecte_inexistante_404", async () => {
    const r = await appel(addLigneCollecte, bip("000000000000000000000000", 1, { bipId: "k1" }));
    return { reponse: normaliser(r) };
  });

  await sc("fenetre_bipIds_100", async () => {
    const c = await creerCollecte("ref_l", 0);
    for (let i = 0; i < 105; i++) {
      await appel(addLigneCollecte, bip(c._id, 100 + i, { quantite: 1, bipId: `l-${i}` }));
    }
    const fin = await InventaireCollecte.findById(c._id).lean();
    return {
      nbBipIds: fin.derniersBipIds.length,
      premier: fin.derniersBipIds[0],
      dernier: fin.derniersBipIds[fin.derniersBipIds.length - 1],
      totalArticles: fin.totalArticles,
      totalQuantite: fin.totalQuantite,
    };
  });

  const fichier = path.join(ici, `p03_referentiel_${tag}.json`);
  fs.writeFileSync(fichier, JSON.stringify(sortie, null, 1));
  console.log(`Référentiel écrit: ${fichier}`);
}

// ════════════ COMPARER ════════════
if (mode === "comparer") {
  const a = JSON.parse(fs.readFileSync(path.join(ici, `p03_referentiel_${process.argv[3]}.json`), "utf8"));
  const b = JSON.parse(fs.readFileSync(path.join(ici, `p03_referentiel_${process.argv[4]}.json`), "utf8"));
  let ecarts = 0;
  const cmp = (chemin, x, y) => {
    if (typeof x !== typeof y) { ecarts++; console.log(`DIFF type ${chemin}: ${typeof x} vs ${typeof y}`); return; }
    if (x === null || typeof x !== "object") {
      if (x !== y) { ecarts++; if (ecarts <= 40) console.log(`DIFF ${chemin}: ${JSON.stringify(x)} -> ${JSON.stringify(y)}`); }
      return;
    }
    for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) cmp(`${chemin}.${k}`, x[k], y[k]);
  };
  cmp("", a, b);
  console.log(`\n${ecarts} divergence(s) entre ${process.argv[3]} et ${process.argv[4]}.`);
  process.exitCode = ecarts ? 1 : 0;
}

// ════════════ MESURES PAR TAILLE ════════════
if (mode === "mesures") {
  const tailles = [10, 50, 100, 300, 500, 1000, 2000];
  const lignesRes = [];
  // sonde event loop
  const gaps = [];
  let lastTick = Date.now();
  const sonde = setInterval(() => { const g = Date.now() - lastTick - 5; if (g > 10) gaps.push(g); lastTick = Date.now(); }, 5);

  for (const n of tailles) {
    const c = await creerCollecte(`mes_${n}_${tag}`, n);
    await appel(addLigneCollecte, bip(c._id, n + 1, { bipId: `w-${n}` })); // échauffement
    const durees = [], serial = [], taillesRep = [];
    mongoOps.liste = [];
    gaps.length = 0;
    const cpu0 = process.cpuUsage();
    mongoOps.actives = true;
    const NB = 20;
    for (let i = 0; i < NB; i++) {
      const t0 = process.hrtime.bigint();
      const r = await appel(addLigneCollecte, bip(c._id, n + 10 + i, { quantite: 1 + (i % 2 ? 0.5 : 0), bipId: `m-${n}-${i}` }));
      const t1 = process.hrtime.bigint();
      const s0 = process.hrtime.bigint();
      const json = JSON.stringify(r.body);
      const s1 = process.hrtime.bigint();
      durees.push(Number(t1 - t0) / 1e6);
      serial.push(Number(s1 - s0) / 1e6);
      taillesRep.push(Buffer.byteLength(json));
    }
    mongoOps.actives = false;
    const cpu = process.cpuUsage(cpu0);
    const parCmd = {};
    for (const o of mongoOps.liste) {
      parCmd[o.cmd] = parCmd[o.cmd] || { n: 0, ms: 0 };
      parCmd[o.cmd].n++;
      parCmd[o.cmd].ms += o.ms;
    }
    const ligne = {
      taille: n,
      p50: +pct(durees, 50).toFixed(1),
      p95: +pct(durees, 95).toFixed(1),
      max: +Math.max(...durees).toFixed(1),
      serialMs: +pct(serial, 95).toFixed(2),
      tailleReponseKo: +(pct(taillesRep, 50) / 1024).toFixed(1),
      mongoOpsParBip: +(mongoOps.liste.length / NB).toFixed(1),
      mongoDetail: Object.fromEntries(Object.entries(parCmd).map(([k, v]) => [k, `${(v.n / NB).toFixed(1)}×/${(v.ms / NB).toFixed(1)}ms`])),
      cpuMsParBip: +((cpu.user + cpu.system) / 1000 / NB).toFixed(1),
      gelMaxEventLoop: gaps.length ? Math.max(...gaps) : 0,
      rssMo: Math.round(process.memoryUsage().rss / 1048576),
    };
    lignesRes.push(ligne);
    console.log(JSON.stringify(ligne));
  }
  clearInterval(sonde);
  fs.writeFileSync(path.join(ici, `p03_mesures_${tag}.json`), JSON.stringify(lignesRes, null, 1));
}

// ════════════ CHARGE ════════════
if (mode === "charge") {
  for (const N of [1, 2, 5, 10, 15]) {
    const collectes = [];
    for (let k = 0; k < N; k++) collectes.push(await creerCollecte(`chg_${N}_${k}_${tag}`, 300));
    const durees = [];
    let erreurs = 0, octets = 0;
    mongoOps.liste = [];
    mongoOps.actives = true;
    const t0 = Date.now();
    await Promise.all(
      collectes.map(async (c, k) => {
        for (let i = 0; i < 20; i++) {
          const d0 = process.hrtime.bigint();
          const r = await appel(addLigneCollecte, bip(c._id, 400 + i, { bipId: `c-${N}-${k}-${i}` }));
          durees.push(Number(process.hrtime.bigint() - d0) / 1e6);
          if (r.status !== 200 || r.error) erreurs++;
          else octets += Buffer.byteLength(JSON.stringify(r.body));
        }
      }),
    );
    const total = Date.now() - t0;
    mongoOps.actives = false;
    // Intégrité : chaque collecte doit avoir 320 lignes et des totaux exacts
    let integriteOk = true;
    for (const c of collectes) {
      const f = await InventaireCollecte.findById(c._id).lean();
      const somme = f.lignes.reduce((s, l) => s + l.quantite, 0);
      if (f.lignes.length !== 320 || f.totalArticles !== 320 || Math.abs(f.totalQuantite - somme) > 1e-9) integriteOk = false;
    }
    console.log(
      JSON.stringify({
        collecteurs: N,
        bips: durees.length,
        p50: +pct(durees, 50).toFixed(1),
        p95: +pct(durees, 95).toFixed(1),
        p99: +pct(durees, 99).toFixed(1),
        max: +Math.max(...durees).toFixed(1),
        totalMs: total,
        bipsParSec: +(durees.length / (total / 1000)).toFixed(1),
        erreurs,
        mongoOps: mongoOps.liste.length,
        MoTransferes: +(octets / 1048576).toFixed(1),
        integriteOk,
      }),
    );
  }
}

// ════════════ CONCURRENCE ════════════
if (mode === "concurrence") {
  let ko = 0;
  const attendre = (nom, cond, detail) => {
    console.log(`  ${cond ? "OK " : "ÉCHEC"} ${nom}${cond ? "" : " — " + detail}`);
    if (!cond) ko++;
  };

  {
    // Deux bips LÉGITIMES simultanés du même article (2 agents ne partagent
    // pas une collecte en vrai, mais double-clic / double envoi possible)
    const c = await creerCollecte("conc_a", 5);
    await Promise.all([
      appel(addLigneCollecte, bip(c._id, 200, { quantite: 2, bipId: "ca-1" })),
      appel(addLigneCollecte, bip(c._id, 200, { quantite: 3, bipId: "ca-2" })),
    ]);
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === nartN(200)).reduce((s, l) => s + l.quantite, 0);
    attendre("2 bips simultanés même article: 5 unités au total", somme === 5, `somme=${somme}`);
    const sommeT = f.lignes.reduce((s, l) => s + l.quantite, 0);
    attendre("totaux cohérents avec les lignes", Math.abs(f.totalQuantite - sommeT) < 1e-9 && f.totalArticles === f.lignes.length, `tq=${f.totalQuantite} vs ${sommeT}, ta=${f.totalArticles}/${f.lignes.length}`);
  }

  {
    // 10 articles différents en parallèle sur la même collecte
    const c = await creerCollecte("conc_b", 0);
    await Promise.all(
      Array.from({ length: 10 }, (_, i) => appel(addLigneCollecte, bip(c._id, 300 + i, { quantite: 1, bipId: `cb-${i}` }))),
    );
    const f = await InventaireCollecte.findById(c._id).lean();
    attendre("10 articles parallèles → 10 lignes", f.lignes.length === 10 && f.totalArticles === 10 && f.totalQuantite === 10, `lignes=${f.lignes.length} tq=${f.totalQuantite}`);
  }

  {
    // Rejeu séquentiel du même bipId après timeout simulé
    const c = await creerCollecte("conc_c", 2);
    await appel(addLigneCollecte, bip(c._id, 210, { quantite: 4, bipId: "cc-1" }));
    await appel(addLigneCollecte, bip(c._id, 210, { quantite: 4, bipId: "cc-1" }));
    await appel(addLigneCollecte, bip(c._id, 210, { quantite: 4, bipId: "cc-1" }));
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === nartN(210)).reduce((s, l) => s + l.quantite, 0);
    attendre("3 envois même bipId → compté UNE fois", somme === 4, `somme=${somme}`);
  }

  {
    // Correction de quantité (PUT) pendant des bips
    const c = await creerCollecte("conc_d", 5);
    const f0 = await InventaireCollecte.findById(c._id).lean();
    const ligneId = String(f0.lignes[0]._id);
    await Promise.all([
      appel(updateLigneCollecte, { params: { id: String(c._id), ligneId }, body: { quantite: 99 } }),
      appel(addLigneCollecte, bip(c._id, 220, { quantite: 1, bipId: "cd-1" })),
      appel(addLigneCollecte, bip(c._id, 221, { quantite: 1, bipId: "cd-2" })),
    ]);
    const f = await InventaireCollecte.findById(c._id).lean();
    const l0 = f.lignes.find((l) => String(l._id) === ligneId);
    const sommeT = f.lignes.reduce((s, l) => s + l.quantite, 0);
    attendre("correction appliquée (99)", l0 && l0.quantite === 99, `q=${l0 && l0.quantite}`);
    attendre("les 2 bips parallèles présents", f.lignes.length === 7, `lignes=${f.lignes.length}`);
    attendre("totaux finaux = somme des lignes", Math.abs(f.totalQuantite - sommeT) < 1e-9, `tq=${f.totalQuantite} vs ${sommeT}`);
  }

  {
    // 3 zones (collectes) et 2 sociétés simulées en parallèle
    const cs = await Promise.all([
      creerCollecte("conc_e1", 10),
      creerCollecte("conc_e2", 10),
      creerCollecte("conc_e3", 10),
    ]);
    await Promise.all(
      cs.flatMap((c, k) =>
        Array.from({ length: 5 }, (_, i) => appel(addLigneCollecte, bip(c._id, 230 + i, { quantite: 2, bipId: `ce-${k}-${i}` }))),
      ),
    );
    let ok = true;
    for (const c of cs) {
      const f = await InventaireCollecte.findById(c._id).lean();
      if (f.lignes.length !== 15 || Math.abs(f.totalQuantite - f.lignes.reduce((s, l) => s + l.quantite, 0)) > 1e-9) ok = false;
    }
    attendre("3 zones parallèles isolées et justes", ok, "");
  }

  console.log(ko === 0 ? "\nCONCURRENCE: tout OK" : `\nCONCURRENCE: ${ko} échec(s)`);
  process.exitCode = ko ? 1 : 0;
}

// ════════════ CLEANUP ════════════
if (mode === "cleanup") {
  const r = await InventaireCollecte.deleteMany({
    entreprise: ENTREPRISE_QC,
    zoneCode: { $regex: "^P03TEST" },
  });
  console.log(`Collectes de test supprimées: ${r.deletedCount}`);
}

await mongoose.disconnect();
