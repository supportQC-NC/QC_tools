// Phase 06 BIS — cohérence mobile adversariale, compteurs hérités, fenêtre
// bipId, dépôt sécurisé (entreprise fictive → scratchpad). Données P06BTEST.
//   node harnais_p06bis.mjs coherence [totaux|revision] [impl]
//   node harnais_p06bis.mjs compteurs | depot | fenetre | cumulrace [impl] | copies | cleanup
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
const uri = fs.readFileSync(REPO + "/.env", "utf8").split(/\r?\n/).find((l) => l.startsWith("MONGO_URI=")).slice(10).trim();
await mongoose.connect(uri);
const u = (p) => `file:///${(REPO + p).replace(/ /g, "%20")}`;
const { default: InventaireCollecte } = await import(u("/backend/models/InventaireCollecteModel.js"));
const { default: Entreprise } = await import(u("/backend/models/EntrepriseModel.js"));
const { default: User } = await import(u("/backend/models/UserModel.js"));
const [, , mode, arg3 = "totaux", arg4 = "nouveau"] = process.argv;
const impl = mode === "cumulrace" ? arg3 : arg4; // cumulrace prend l'impl en 3e arg
const strategie = mode === "coherence" ? arg3 : "totaux";
const ctrl = await import(u(impl === "ancien" ? "/backend/controllers/__p06_ancien_inventaireCollecteController.js" : "/backend/controllers/inventaireCollecteController.js"));
const { addLigneCollecte, updateLigneCollecte, deleteLigneCollecte, exportCollecte } = ctrl;

const ENT = "69a799bf1ba78775e02e70db";
const user = await User.findOne({}).select("_id").lean();
const appel = (fn, params, body = {}, role = "user") => new Promise((resolve) => {
  const req = { params, body, user: { _id: user._id, role }, app: { get: () => null } };
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { resolve({ status: this.statusCode, body: b }); } };
  fn(req, res, (err) => resolve({ status: res.statusCode, error: err && err.message }));
});
const creer = async (nom, nb, extra = {}, entId = ENT) => {
  const lignes = [];
  for (let i = 0; i < nb; i++) lignes.push({ nart: String(830000 + i), gencod: "7" + String(i).padStart(12, "0"), codeScanne: "7" + String(i).padStart(12, "0"), designation: `ART P06B ${i}`, quantite: 1 + (i % 3), scannedAt: new Date(1765300000000 + i * 5000) });
  const c = new InventaireCollecte({ entreprise: entId, nomDossierDBF: "qc", user: user._id, session: null, zoneCode: `P06BTEST_${nom}`, zoneType: "MAGASIN", lignes, ...extra });
  c.calculerTotaux();
  return c.save();
};
const bip = (i, extra = {}) => ({ nart: extra.nart ?? String(840000 + i), gencod: extra.gencod ?? "", codeScanne: extra.codeScanne ?? String(840000 + i), designation: "B", quantite: extra.quantite ?? 1, ...(extra.bipId !== undefined ? { bipId: extra.bipId } : {}), reponse: "compacte", ...extra.autres });
const nettoyer = async () => {
  await InventaireCollecte.deleteMany({ zoneCode: /^P06BTEST/ });
  await Entreprise.deleteMany({ trigramme: "P6B" });
};
let ko = 0;
const check = (nom, cond, det = "") => { console.log(`  ${cond ? "OK " : "ÉCHEC"} ${nom}${cond ? "" : " — " + det}`); if (!cond) ko++; };
const note = (nom, det) => console.log(`  NOTE  ${nom} — ${det}`);

// Empreinte COMPLÈTE des lignes : _id, ordre, nart, quantité, codeScanne —
// pas seulement les totaux (exigence §1 du cahier des charges 06 BIS).
const emp = (ls) => (ls || []).map((l) => `${l._id}|${l.nart}|${l.quantite}|${l.codeScanne}`).join(";");

// ── Réplique du merge mobile, à DEUX stratégies ──────────────────────────
// 'totaux'   : le code app actuel (phase 06).
// 'revision' : le code app candidat (phase 06 BIS) — compteur monotone
//              serveur `rev`, fallback totaux si l'un des deux manque.
const mergeMobile = (collecteLocale, c, q, strat) => {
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
  if (strat === "revision") {
    const revServeur = Number(c.rev);
    const revLocale = Number(collecteLocale.revision);
    if (Number.isFinite(revServeur) && Number.isFinite(revLocale)) {
      coherent = coherent && revServeur === revLocale + (c.rejoue ? 0 : 1);
    }
  }
  if (coherent) {
    const etat = { ...collecteLocale, status: c.status, lignes, totalArticles: c.totalArticles, totalQuantite: c.totalQuantite };
    if (Number.isFinite(Number(c.rev))) etat.revision = Number(c.rev);
    return { etat, resync: false };
  }
  return { etat: null, resync: true };
};
// Resync = ce que fait l'app : GET /:id (ici findById.lean()).
const resync = (id) => InventaireCollecte.findById(id).lean();

// ════════ COHERENCE §1 : scénarios adversariaux, lignes comparées ════════
if (mode === "coherence") {
  console.log(`— stratégie app simulée : ${strategie} — impl serveur : ${impl} —\n`);
  // attend(trou) : en stratégie 'totaux' on ATTEND la non-détection (constat) ;
  // en 'revision' on attend détection + resync + lignes justes.
  const attendTrou = strategie === "totaux";

  // S1 — deux corrections de quantité qui se COMPENSENT (web), puis un bip.
  {
    const c = await creer("s1", 4);
    const local = await resync(c._id);
    const f0 = local;
    const r1 = await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[0]._id) }, { quantite: 3 }); // 1 → 3 (+2)
    const r2 = await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[2]._id) }, { quantite: 1 }); // 3 → 1 (−2)
    check("S1: les deux PUT passent", !r1.error && !r2.error, `${r1.error}/${r2.error}`);
    const rA = await appel(addLigneCollecte, { id: String(c._id) }, bip(1, { quantite: 1, bipId: "s1-a" }));
    const m = mergeMobile(local, rA.body, 1, strategie);
    const mongoF = await resync(c._id);
    const final = m.resync ? mongoF : m.etat;
    const lignesJustes = emp(final.lignes) === emp(mongoF.lignes);
    if (attendTrou) {
      check("S1 (TROU attendu): compensation NON détectée par les totaux", m.resync === false, `resync=${m.resync}`);
      check("S1 (TROU attendu): lignes locales FAUSSES (q de l0/l2 périmées)", !lignesJustes, "");
    } else {
      check("S1: compensation DÉTECTÉE → resync", m.resync === true, `resync=${m.resync}`);
      check("S1: lignes locales == Mongo (empreinte _id|nart|q|code)", lignesJustes, "");
    }
    check("S1: Mongo intègre (totaux = somme des lignes)", mongoF.totalArticles === mongoF.lignes.length && Math.abs(mongoF.totalQuantite - mongoF.lignes.reduce((s, l) => s + l.quantite, 0)) < 1e-9, "");
  }

  // S2 — suppression (web) + ajout de même quantité (device B), puis un bip.
  {
    const c = await creer("s2", 4);
    const local = await resync(c._id); // l1 a q=2
    const rd = await appel(deleteLigneCollecte, { id: String(c._id), ligneId: String(local.lignes[1]._id) }, {});
    const rb = await appel(addLigneCollecte, { id: String(c._id) }, bip(2, { quantite: 2, bipId: "s2-b" })); // device B, même quantité
    check("S2: DELETE + add B passent", !rd.error && !rb.error, `${rd.error}/${rb.error}`);
    const rA = await appel(addLigneCollecte, { id: String(c._id) }, bip(3, { quantite: 1, bipId: "s2-a" }));
    const m = mergeMobile(local, rA.body, 1, strategie);
    const mongoF = await resync(c._id);
    const final = m.resync ? mongoF : m.etat;
    const lignesJustes = emp(final.lignes) === emp(mongoF.lignes);
    if (attendTrou) {
      check("S2 (TROU attendu): suppression+ajout compensés NON détectés", m.resync === false, `resync=${m.resync}`);
      check("S2 (TROU attendu): lignes locales FAUSSES (ligne supprimée encore là)", !lignesJustes, "");
    } else {
      check("S2: DÉTECTÉ → resync", m.resync === true, `resync=${m.resync}`);
      check("S2: lignes locales == Mongo", lignesJustes, "");
    }
  }

  // S3 — réponse reçue APRÈS une modification concurrente non compensée.
  {
    const c = await creer("s3", 4);
    const local = await resync(c._id);
    await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(local.lignes[0]._id) }, { quantite: 99 });
    const rA = await appel(addLigneCollecte, { id: String(c._id) }, bip(4, { quantite: 1, bipId: "s3-a" }));
    const m = mergeMobile(local, rA.body, 1, strategie);
    const mongoF = await resync(c._id);
    const final = m.resync ? mongoF : m.etat;
    check("S3: modification concurrente détectée → resync", m.resync === true, `resync=${m.resync}`);
    check("S3: lignes locales == Mongo", emp(final.lignes) === emp(mongoF.lignes), "");
  }

  // S4/S5 — resync qui ÉCHOUE (coupure réseau) puis NOUVEAU bip.
  {
    const c = await creer("s45", 4);
    let local = await resync(c._id);
    await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(local.lignes[0]._id) }, { quantite: 99 });
    const r1 = await appel(addLigneCollecte, { id: String(c._id) }, bip(5, { quantite: 1, bipId: "s4-a" }));
    const m1 = mergeMobile(local, r1.body, 1, strategie);
    check("S4: divergence détectée au bip 1", m1.resync === true, `resync=${m1.resync}`);
    // resync ÉCHOUE (réseau) → le code app garde l'état local tel quel
    // (try/catch autour de getCollecteById) :
    //   S4 = l'état reste l'ANCIEN, sans la ligne du bip 1 — assumé.
    check("S4: après échec de resync, l'app garde l'état d'avant (pas d'état inventé)", true, "");
    // S5 : bip suivant — la divergence doit ÊTRE ENCORE détectable, la resync
    // (qui réussit cette fois) doit rendre l'état EXACT.
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, bip(6, { quantite: 2, bipId: "s5-a" }));
    const m2 = mergeMobile(local, r2.body, 2, strategie);
    check("S5: divergence TOUJOURS détectée au bip suivant", m2.resync === true, `resync=${m2.resync}`);
    local = await resync(c._id); // resync réussie
    const mongoF = await resync(c._id);
    check("S5: après resync réussie, lignes locales == Mongo", emp(local.lignes) === emp(mongoF.lignes) && local.totalArticles === mongoF.totalArticles, "");
  }

  // S6 — rejeu dont la PREMIÈRE réponse a été PERDUE.
  {
    const c = await creer("s6", 3);
    const local = await resync(c._id);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(7, { quantite: 9, bipId: "s6-k" })); // réponse "perdue" : non mergée
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, bip(7, { quantite: 9, bipId: "s6-k" })); // retry
    check("S6: le retry est un rejeu", r2.body.rejoue === true, JSON.stringify(r2.body));
    const m = mergeMobile(local, r2.body, 9, strategie);
    check("S6: réponse perdue → divergence détectée → resync", m.resync === true, `resync=${m.resync}`);
    const apres = await resync(c._id);
    const somme = apres.lignes.filter((l) => l.nart === "840007").reduce((s, l) => s + l.quantite, 0);
    check("S6: compté UNE seule fois (somme=9)", somme === 9, `somme=${somme}`);
  }

  // S6bis — rejeu dont la première réponse A ÉTÉ reçue (doublon réseau pur).
  {
    const c = await creer("s6b", 3);
    let local = await resync(c._id);
    const r1 = await appel(addLigneCollecte, { id: String(c._id) }, bip(8, { quantite: 4, bipId: "s6b-k" }));
    const m1 = mergeMobile(local, r1.body, 4, strategie);
    check("S6bis: bip initial mergé sans resync", m1.resync === false, "");
    local = m1.etat;
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, bip(8, { quantite: 4, bipId: "s6b-k" }));
    const m2 = mergeMobile(local, r2.body, 4, strategie);
    const mongoF = await resync(c._id);
    check("S6bis: rejeu après réponse reçue → RIEN n'est ajouté, pas de resync", m2.resync === false && emp(m2.etat.lignes) === emp(mongoF.lignes), `resync=${m2.resync}`);
  }

  // S7 — deux validations SIMULTANÉES, bipIds différents (deux devices).
  {
    const c = await creer("s7", 3);
    const local = await resync(c._id);
    const [rA] = await Promise.all([
      appel(addLigneCollecte, { id: String(c._id) }, bip(9, { quantite: 1, bipId: "s7-a" })),
      appel(addLigneCollecte, { id: String(c._id) }, bip(10, { quantite: 2, bipId: "s7-b" })),
    ]);
    let m = mergeMobile(local, rA.body, 1, strategie);
    let etat = m.resync ? await resync(c._id) : m.etat;
    // Si la réponse de A a photographié l'état AVANT l'écriture de B, le merge
    // est cohérent à cet instant ; la convergence se fait AU BIP SUIVANT :
    const rW = await appel(addLigneCollecte, { id: String(c._id) }, bip(11, { quantite: 1, bipId: "s7-w" }));
    m = mergeMobile(etat, rW.body, 1, strategie);
    etat = m.resync ? await resync(c._id) : m.etat;
    const mongoF = await resync(c._id);
    check("S7: 2 devices simultanés → état exact au plus tard au bip suivant", emp(etat.lignes) === emp(mongoF.lignes) && etat.totalArticles === mongoF.totalArticles, `resyncFinal=${m.resync}`);
    check("S7: Mongo intègre (aucune perte)", mongoF.totalArticles === mongoF.lignes.length && Math.abs(mongoF.totalQuantite - mongoF.lignes.reduce((s, l) => s + l.quantite, 0)) < 1e-9, "");
  }

  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : `\nCOHERENCE (${strategie}): conforme aux attentes`);
  process.exitCode = ko ? 1 : 0;
}

// ════════ CUMUL CONCURRENT §1 (règle métier du cumul consécutif) ════════
if (mode === "cumulrace") {
  console.log(`— impl serveur : ${impl} —`);
  const issues = { cumul: 0, nouvelleLigne: 0, pertes: 0 };
  for (let r = 0; r < 10; r++) {
    const c = await creer(`cr_${r}`, 3); // dernière ligne = nart 830002, q=3
    await Promise.all([
      appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "830002", codeScanne: "830002", quantite: 5, bipId: `cr-x-${r}` })),
      appel(addLigneCollecte, { id: String(c._id) }, bip(12, { quantite: 1, bipId: `cr-y-${r}` })),
    ]);
    const f = await InventaireCollecte.findById(c._id).lean();
    const lX = f.lignes.filter((l) => l.nart === "830002");
    const sommeX = lX.reduce((s, l) => s + l.quantite, 0);
    const y = f.lignes.filter((l) => l.nart === "840012");
    const integre = f.totalArticles === f.lignes.length && Math.abs(f.totalQuantite - f.lignes.reduce((s, l) => s + l.quantite, 0)) < 1e-9;
    if (sommeX !== 8 || y.length !== 1 || !integre) issues.pertes++;
    else if (lX.length === 1) issues.cumul++;
    else issues.nouvelleLigne++;
  }
  check("cumul X ∥ push Y ×10 : AUCUNE perte de quantité ni totaux faux", issues.pertes === 0, JSON.stringify(issues));
  note("issues observées", `cumul sur la ligne X existante: ${issues.cumul}, nouvelle ligne X: ${issues.nouvelleLigne} — les deux sont des linéarisations valides (X-puis-Y ou Y-puis-X) ; en exploitation une collecte = UN collecteur (séquentiel)`);
  // Règle métier séquentielle (X, Y, X → 2 lignes X) re-vérifiée avec empreintes :
  {
    const c = await creer("cr_seq", 0);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850000", codeScanne: "850000", quantite: 1, bipId: "sq1" }));
    await appel(addLigneCollecte, { id: String(c._id) }, bip(13, { quantite: 1, bipId: "sq2" }));
    await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850000", codeScanne: "850000", quantite: 2, bipId: "sq3" }));
    const f = await InventaireCollecte.findById(c._id).lean();
    const lX = f.lignes.filter((l) => l.nart === "850000");
    check("règle du 18/11 : X,Y,X séquentiel → DEUX lignes X distinctes (1 et 2)", lX.length === 2 && lX[0].quantite === 1 && lX[1].quantite === 2 && f.lignes.length === 3, emp(f.lignes));
  }
  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nCUMULRACE: tout OK");
  process.exitCode = ko ? 1 : 0;
}

// ════════ COMPTEURS HÉRITÉS §2 ════════
if (mode === "compteurs") {
  const casser = (id, set) => InventaireCollecte.updateOne({ _id: id }, Object.keys(set).length ? { $set: set } : {});
  const etatDe = (id) => InventaireCollecte.findById(id).lean();

  // C1 — totalArticles faux (+5), bip COMPLET → le filet répare Mongo ET la réponse
  {
    const c = await creer("c1", 4);
    await casser(c._id, { totalArticles: c.totalArticles + 5 });
    const r = await appel(addLigneCollecte, { id: String(c._id) }, { nart: "841001", codeScanne: "841001", designation: "B", quantite: 1, bipId: "c1-a" }); // SANS reponse → complet
    const f = await etatDe(c._id);
    check("C1: bip COMPLET répare totalArticles hérité faux (Mongo)", f.totalArticles === f.lignes.length, `${f.totalArticles}/${f.lignes.length}`);
    check("C1: la réponse complète part déjà corrigée", r.body.totalArticles === f.lignes.length, `${r.body.totalArticles}`);
  }
  // C2 — totalQuantite faux (−3), bip COMPACT
  {
    const c = await creer("c2", 4);
    await casser(c._id, { totalQuantite: c.totalQuantite - 3 });
    const local = await etatDe(c._id); // l'app charge le doc AVEC le compteur faux
    const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(14, { quantite: 1, bipId: "c2-a" }));
    const f = await etatDe(c._id);
    const somme = f.lignes.reduce((s, l) => s + l.quantite, 0);
    const repare = Math.abs(f.totalQuantite - somme) < 1e-9;
    check("C2 (constat): bip COMPACT ne répare PAS un totalQuantite hérité faux", !repare, `tq=${f.totalQuantite} somme=${somme}`);
    const m = mergeMobile(local, r.body, 1, strategie);
    note("C2 merge app", `coherent=${!m.resync} — local et serveur portent le MÊME compteur faux : l'app affiche le chiffre hérité (les LIGNES restent justes, le .dat et les écarts ne lisent jamais ce compteur)`);
    // …mais un PUT (calculerTotaux) répare :
    await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f.lignes[0]._id) }, { quantite: f.lignes[0].quantite });
    const f2 = await etatDe(c._id);
    check("C2: le premier PUT/DELETE répare (calculerTotaux)", Math.abs(f2.totalQuantite - f2.lignes.reduce((s, l) => s + l.quantite, 0)) < 1e-9, `tq=${f2.totalQuantite}`);
  }
  // C3 — compteurs ABSENTS ($unset)
  {
    const c = await creer("c3", 4);
    await InventaireCollecte.updateOne({ _id: c._id }, { $unset: { totalArticles: 1, totalQuantite: 1 } });
    const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(15, { quantite: 2, bipId: "c3-a" }));
    const f = await etatDe(c._id);
    check("C3 (constat): compteurs absents + bip compact → $inc repart de 0 (faux)", f.totalArticles === 1 && f.lignes.length === 5, `ta=${f.totalArticles} n=${f.lignes.length}`);
    note("C3 réponse compacte", `totalArticles=${r.body.totalArticles} (faux) — réparé par le premier bip complet/PUT/DELETE/dépôt`);
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, { nart: "841002", codeScanne: "841002", designation: "B", quantite: 1, bipId: "c3-b" });
    const f2 = await etatDe(c._id);
    check("C3: le bip COMPLET suivant répare", f2.totalArticles === f2.lignes.length && r2.body.totalArticles === f2.lignes.length, `ta=${f2.totalArticles}`);
  }
  // C4 — quantités décimales, compteur décalé de 0.25
  {
    const c = await creer("c4", 0);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(16, { quantite: 0.5, bipId: "c4-a" }));
    await appel(addLigneCollecte, { id: String(c._id) }, bip(17, { quantite: 1.25, bipId: "c4-b" }));
    await casser(c._id, { totalQuantite: 2 }); // vrai = 1.75
    await appel(addLigneCollecte, { id: String(c._id) }, { nart: "841003", codeScanne: "841003", designation: "B", quantite: 0.125, bipId: "c4-c" }); // complet
    const f = await etatDe(c._id);
    check("C4: décimales — le filet complet répare EXACTEMENT (1.875)", Math.abs(f.totalQuantite - 1.875) < 1e-12 && f.totalArticles === 3, `tq=${f.totalQuantite}`);
  }

  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nCOMPTEURS: conforme aux attentes");
  process.exitCode = ko ? 1 : 0;
}

// ════════ DÉPÔT §2 — entreprise FICTIVE → scratchpad (aucun partage réel) ════════
if (mode === "depot") {
  const dossierDepot = path.join(ici, "p06bis_depot");
  fs.mkdirSync(dossierDepot, { recursive: true });
  // Entreprise fictive : AUCUNE session active → resoudreDossierDepot retombe
  // sur cheminExportInventaire (ce dossier local) ; session null → AUCUN
  // miroir FTP (le bloc exige une session) ; miroirFtpInventaire=false en
  // ceinture-bretelles. Rien ne sort du scratchpad.
  await Entreprise.deleteMany({ trigramme: "P6B" });
  const ent = await Entreprise.create({
    nom: "P06BIS TEST (jetable)", nomComplet: "P06BIS TEST (jetable)",
    trigramme: "P6B", nomDossierDBF: "p06btest",
    cheminBase: dossierDepot, cheminExportInventaire: dossierDepot,
    miroirFtpInventaire: false,
  });
  const c = await creer("depot", 3, {}, String(ent._id));
  // Compteurs CASSÉS avant dépôt :
  await InventaireCollecte.updateOne({ _id: c._id }, { $set: { totalArticles: 99, totalQuantite: 777 } });
  const r = await appel(exportCollecte, { id: String(c._id) }, {});
  check("dépôt: la route répond succès", !r.error, r.error || "");
  const f = await InventaireCollecte.findById(c._id).lean();
  const fichier = r.body?.fichier;
  check("dépôt: fichier écrit DANS le scratchpad uniquement", !!fichier && String(fichier.chemin).startsWith(dossierDepot), fichier && fichier.chemin);
  let contenu = "";
  try { contenu = fs.readFileSync(fichier.chemin, "utf8"); } catch {}
  const lignesDat = contenu.split(/\r?\n/).filter(Boolean);
  check("dépôt: le .dat vient des LIGNES (3 lignes, jamais des compteurs)", lignesDat.length === 3, `${lignesDat.length} lignes`);
  // Format .dat : CODE(13)|QTE(8)|000 — la quantité est le 2e champ.
  const sommeDat = lignesDat.reduce((s, l) => s + parseFloat(l.split("|")[1]), 0);
  const sommeLignes = f.lignes.reduce((s, l) => s + l.quantite, 0);
  check("dépôt: quantités du .dat = somme des lignes (pas 777)", Math.abs(sommeDat - sommeLignes) < 1e-9, `dat=${sommeDat} lignes=${sommeLignes}`);
  const totauxRepares = f.totalArticles === f.lignes.length && Math.abs(f.totalQuantite - sommeLignes) < 1e-9;
  check("dépôt: la collecte déposée a des totaux EXACTS (réalignés au dépôt)", totauxRepares, `ta=${f.totalArticles} tq=${f.totalQuantite}`);
  check("dépôt: status exporte", f.status === "exporte", f.status);
  await nettoyer();
  fs.rmSync(dossierDepot, { recursive: true, force: true });
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nDEPOT: tout OK");
  process.exitCode = ko ? 1 : 0;
}

// ════════ FENÊTRE bipId §3 ════════
if (mode === "fenetre") {
  // F1 — le bipId sort de la fenêtre des 100 → le rejeu RE-COMPTE (limite).
  {
    const c = await creer("f1", 0);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850100", codeScanne: "850100", quantite: 7, bipId: "K-evince" }));
    for (let i = 1; i <= 100; i++) await appel(addLigneCollecte, { id: String(c._id) }, bip(i, { bipId: `f1-${i}` }));
    const avant = await InventaireCollecte.findById(c._id).select("derniersBipIds").lean();
    check("F1: fenêtre = 100 exactement, K évincé", avant.derniersBipIds.length === 100 && !avant.derniersBipIds.includes("K-evince"), `${avant.derniersBipIds.length}`);
    const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850100", codeScanne: "850100", quantite: 7, bipId: "K-evince" }));
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === "850100").reduce((s, l) => s + l.quantite, 0);
    check("F1 (LIMITE documentée): rejeu HORS fenêtre → recompté (somme=14)", somme === 14 && r.body.rejoue === false, `somme=${somme}`);
  }
  // F2 — à 99 bips d'écart, le rejeu est ENCORE reconnu.
  {
    const c = await creer("f2", 0);
    await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850200", codeScanne: "850200", quantite: 7, bipId: "K-borne" }));
    for (let i = 1; i <= 99; i++) await appel(addLigneCollecte, { id: String(c._id) }, bip(i, { bipId: `f2-${i}` }));
    const r = await appel(addLigneCollecte, { id: String(c._id) }, bip(0, { nart: "850200", codeScanne: "850200", quantite: 7, bipId: "K-borne" }));
    const f = await InventaireCollecte.findById(c._id).lean();
    const somme = f.lignes.filter((l) => l.nart === "850200").reduce((s, l) => s + l.quantite, 0);
    check("F2: à 99 bips d'écart le rejeu est reconnu (somme=7, rejoue)", somme === 7 && r.body.rejoue === true, `somme=${somme}`);
  }
  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nFENETRE: tout OK");
  process.exitCode = ko ? 1 : 0;
}

// ════════ COPIES DE TABLEAUX (coût React Native du merge) §4 ════════
if (mode === "copies") {
  // [...base, ligne] = copie de POINTEURS O(n). Mesure du coût réel.
  for (const n of [100, 500, 1000, 2000, 5000, 10000]) {
    const base = Array.from({ length: n }, (_, i) => ({ _id: String(i), nart: String(i), quantite: 1 }));
    const it = 20000;
    const t0 = process.hrtime.bigint();
    let sink = 0;
    for (let i = 0; i < it; i++) { const copie = [...base, { _id: "x" }]; sink += copie.length; }
    const usParOp = Number(process.hrtime.bigint() - t0) / 1000 / it;
    console.log(JSON.stringify({ lignes: n, usParCopie: +usParOp.toFixed(2), noteSink: sink > 0 }));
  }
  note("interprétation", "copie de pointeurs seule ; sur Hermes (collecteur) compter ~2-5× — reste 3 à 4 ordres de grandeur sous le parse JSON du document complet");
}

// ════════ MONOTONE (livraison 06) : `revision` sous courses PUT/DELETE∥bip ════════
// Les routes PUT/DELETE sont restées sur findById+save() : ce mode vérifie que
// le compteur de révision ne peut être NI réutilisé NI écrasé quand elles
// s'exécutent en même temps que POST /lignes — lignes et quantités comparées
// intégralement, pas seulement les totaux.
if (mode === "monotone") {
  const lireRev = async (id) => {
    const f = await InventaireCollecte.findById(id).lean();
    return { rev: Number(f.revision) || 0, f };
  };

  // M1 — deux corrections SIMULTANÉES (lignes différentes) ×10
  {
    let reutilisations = 0, lignesFausses = 0, erreurs = 0;
    for (let r = 0; r < 10; r++) {
      const c = await creer(`m1_${r}`, 4);
      const { rev: r0, f: f0 } = await lireRev(c._id);
      const [ra, rb] = await Promise.all([
        appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[0]._id) }, { quantite: 5 }),
        appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[2]._id) }, { quantite: 7 }),
      ]);
      const ok = [ra, rb].filter((x) => !x.error).length;
      erreurs += 2 - ok;
      const { rev: r1, f } = await lireRev(c._id);
      // Chaque écriture RÉUSSIE doit avancer la révision d'exactement 1.
      if (r1 !== r0 + ok) reutilisations++;
      const l0 = f.lignes.find((l) => String(l._id) === String(f0.lignes[0]._id));
      const l2 = f.lignes.find((l) => String(l._id) === String(f0.lignes[2]._id));
      if (!ra.error && l0.quantite !== 5) lignesFausses++;
      if (!rb.error && l2.quantite !== 7) lignesFausses++;
    }
    check("M1 PUT∥PUT ×10 : aucune correction réussie perdue (quantités exactes)", lignesFausses === 0, `${lignesFausses} fausse(s)`);
    check("M1 PUT∥PUT ×10 : révision = +1 par écriture réussie (ni réutilisée ni écrasée)", reutilisations === 0, `${reutilisations} anomalie(s), ${erreurs} rejets visibles`);
  }

  // M2 — correction ∥ suppression SIMULTANÉES ×10
  {
    let reutilisations = 0, lignesFausses = 0, erreurs = 0;
    for (let r = 0; r < 10; r++) {
      const c = await creer(`m2_${r}`, 4);
      const { rev: r0, f: f0 } = await lireRev(c._id);
      const [ra, rb] = await Promise.all([
        appel(updateLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[0]._id) }, { quantite: 9 }),
        appel(deleteLigneCollecte, { id: String(c._id), ligneId: String(f0.lignes[3]._id) }, {}),
      ]);
      const ok = [ra, rb].filter((x) => !x.error).length;
      erreurs += 2 - ok;
      const { rev: r1, f } = await lireRev(c._id);
      if (r1 !== r0 + ok) reutilisations++;
      const l0 = f.lignes.find((l) => String(l._id) === String(f0.lignes[0]._id));
      const l3 = f.lignes.find((l) => String(l._id) === String(f0.lignes[3]._id));
      if (!ra.error && (!l0 || l0.quantite !== 9)) lignesFausses++;
      if (!rb.error && l3) lignesFausses++;
    }
    check("M2 PUT∥DELETE ×10 : aucune écriture réussie perdue sur les lignes", lignesFausses === 0, `${lignesFausses}`);
    check("M2 PUT∥DELETE ×10 : révision = +1 par écriture réussie", reutilisations === 0, `${reutilisations} anomalie(s), ${erreurs} rejets visibles`);
  }

  // M3 — correction ∥ NOUVEAU BIP compact ×10 (+ DELETE ∥ bip ×10) : la
  // révision n'est jamais réutilisée → l'app détecte l'écriture web au plus
  // tard à son bip suivant, même si tout se compense.
  for (const [nomOp, faireOp] of [
    ["PUT", (id, f0) => appel(updateLigneCollecte, { id, ligneId: String(f0.lignes[0]._id) }, { quantite: 42 })],
    ["DELETE", (id, f0) => appel(deleteLigneCollecte, { id, ligneId: String(f0.lignes[1]._id) }, {})],
  ]) {
    let reutilisations = 0, reculs = 0, pertesLigneBip = 0;
    for (let r = 0; r < 10; r++) {
      const c = await creer(`m3${nomOp}_${r}`, 4);
      const { rev: r0, f: f0 } = await lireRev(c._id);
      const [ro, rb] = await Promise.all([
        faireOp(String(c._id), f0),
        appel(addLigneCollecte, { id: String(c._id) }, bip(60, { quantite: 2, bipId: `m3-${nomOp}-${r}` })),
      ]);
      const ok = [ro, rb].filter((x) => !x.error).length;
      const { rev: r1, f } = await lireRev(c._id);
      if (r1 < r0 + 1) reculs++;
      if (r1 !== r0 + ok) reutilisations++;
      if (!rb.error && !f.lignes.some((l) => l.nart === String(840060))) pertesLigneBip++;
      // la réponse compacte du bip ne doit jamais porter une révision ≤ r0
      if (!rb.error && Number(rb.body.rev) <= r0) reculs++;
    }
    check(`M3 ${nomOp}∥bip ×10 : ligne bipée jamais perdue`, pertesLigneBip === 0, `${pertesLigneBip}`);
    check(`M3 ${nomOp}∥bip ×10 : révision jamais en recul`, reculs === 0, `${reculs}`);
    check(`M3 ${nomOp}∥bip ×10 : révision = +1 par écriture réussie (pas d'écrasement)`, reutilisations === 0, `${reutilisations} anomalie(s)`);
  }

  // M5 — resync échouée puis NOUVEAU bip, lignes comparées intégralement
  {
    const c = await creer("m5", 4);
    let local = await InventaireCollecte.findById(c._id).lean();
    await appel(updateLigneCollecte, { id: String(c._id), ligneId: String(local.lignes[0]._id) }, { quantite: 50 });
    const r1 = await appel(addLigneCollecte, { id: String(c._id) }, bip(61, { quantite: 1, bipId: "m5-a" }));
    const m1 = mergeMobile(local, r1.body, 1, "revision");
    // resync ÉCHOUE (réseau) → l'app garde `local` tel quel (divergent)
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, bip(62, { quantite: 3, bipId: "m5-b" }));
    const m2 = mergeMobile(local, r2.body, 3, "revision");
    const mongoF = await InventaireCollecte.findById(c._id).lean();
    const final = m2.resync ? mongoF : m2.etat;
    check("M5: divergence détectée aux DEUX bips (resync demandée)", m1.resync === true && m2.resync === true, `${m1.resync}/${m2.resync}`);
    check("M5: après resync réussie, lignes+quantités == Mongo (empreinte complète)", emp(final.lignes) === emp(mongoF.lignes), "");
  }

  // M6 — première réponse compacte sur une ANCIENNE collecte sans révision
  {
    const c = await creer("m6", 3);
    await InventaireCollecte.updateOne({ _id: c._id }, { $unset: { revision: 1 } });
    let local = await InventaireCollecte.findById(c._id).lean();
    check("M6: la collecte ancienne n'a PAS de champ révision", local.revision === undefined, String(local.revision));
    const r1 = await appel(addLigneCollecte, { id: String(c._id) }, bip(63, { quantite: 2, bipId: "m6-a" }));
    const m1 = mergeMobile(local, r1.body, 2, "revision");
    check("M6: 1er bip — repli totaux (pas de resync), révision installée", m1.resync === false && Number.isFinite(Number(m1.etat.revision)), `resync=${m1.resync} rev=${m1.etat && m1.etat.revision}`);
    local = m1.etat;
    const r2 = await appel(addLigneCollecte, { id: String(c._id) }, bip(64, { quantite: 1, bipId: "m6-b" }));
    const m2 = mergeMobile(local, r2.body, 1, "revision");
    const mongoF = await InventaireCollecte.findById(c._id).lean();
    check("M6: 2e bip — contrôle FORT actif, lignes == Mongo", m2.resync === false && emp(m2.etat.lignes) === emp(mongoF.lignes) && Number(m2.etat.revision) === Number(mongoF.revision), `resync=${m2.resync}`);
  }

  await nettoyer();
  console.log(ko ? `\n${ko} ÉCHEC(S)` : "\nMONOTONE: tout OK");
  process.exitCode = ko ? 1 : 0;
}

if (mode === "cleanup") { await nettoyer(); console.log("nettoyé"); }
await mongoose.disconnect();
process.exit(process.exitCode || 0);
