// poste-localisation/src/main.cjs
//
// Processus principal Electron du poste Localisation Inventaire :
//   1. lit config.json (à côté de l'exécutable, sinon %APPDATA%, sinon copie
//      de config.exemple.json) ;
//   2. démarre le serveur local (dist/serveur.bundle.cjs — bundle esbuild du
//      serveur + services backend) sur 127.0.0.1 ;
//   3. ouvre la fenêtre kiosque plein écran sur /localisation-kiosque.
// Aucun accès internet : tout vient des partages réseau du config.json.

const { app, BrowserWindow, dialog } = require("electron");
const path = require("path");
const fs = require("fs");

// JOURNAL DE BORD (%APPDATA%\poste-localisation\journal.log) : chaque étape
// du démarrage y est tracée — sur un poste de magasin sans outils de dev,
// c'est la seule façon de diagnostiquer un écran noir ou un plantage muet.
// MIROIR SUR LE PARTAGE (1.0.2) : la même trace part aussi dans
// <localisation_offline>\journaux\<NOM-DU-POSTE>.log — le support lit les
// journaux de TOUS les postes sans se déplacer. Best-effort dans les deux cas.
let dossierJournauxPartage = null; // posé après lecture de la config
const nomPoste = (process.env.COMPUTERNAME || "poste-inconnu").replace(
  /[^\w.-]/g,
  "_",
);
const journal = (message) => {
  const ligne = `${new Date().toISOString()} ${message}\n`;
  try {
    const dossier = app.getPath("userData");
    fs.mkdirSync(dossier, { recursive: true });
    fs.appendFileSync(path.join(dossier, "journal.log"), ligne);
  } catch {
    /* journal best-effort */
  }
  if (dossierJournauxPartage) {
    try {
      fs.mkdirSync(dossierJournauxPartage, { recursive: true });
      fs.appendFileSync(
        path.join(dossierJournauxPartage, `${nomPoste}.log`),
        ligne,
      );
    } catch {
      /* partage injoignable : le journal local reste */
    }
  }
};

process.on("uncaughtException", (err) => {
  journal(`ERREUR NON RATTRAPÉE : ${(err && err.stack) || err}`);
  try {
    dialog.showErrorBox(
      "Localisation Inventaire — erreur",
      String((err && err.stack) || err),
    );
  } catch {
    /* rien de plus à faire */
  }
});

// ÉCRAN NOIR sur certains postes de magasin (15/12/2026) : pilotes vidéo
// anciens + accélération GPU d'Electron = fenêtre ouverte mais rien de
// rendu. Le rendu logiciel suffit largement à cet écran (listes, SVG) — on
// désactive l'accélération partout, c'est le réglage robuste pour un parc
// hétérogène. DOIT être appelé avant app.whenReady(). Les deux commutateurs
// supplémentaires couvrent les cas où disableHardwareAcceleration ne suffit
// pas (compositing GPU encore actif sur certains pilotes).
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-gpu-compositing");

// PAGE JAMAIS CHARGÉE sur PC-MAG1 (1.0.3) : serveur OK, partages OK, mais ni
// did-finish-load ni did-fail-load — signature d'un PROXY SYSTÈME d'entreprise
// que Chromium applique même à 127.0.0.1. Cette application ne parle qu'à
// elle-même : aucun proxy, jamais.
app.commandLine.appendSwitch("no-proxy-server");

const lireConfig = () => {
  const defauts = {
    nomDossierDBF: "qc",
    trigramme: "QC",
    nomComplet: "Quincaillerie Calédonienne",
    cheminBase: "\\\\192.168.0.250\\Bases",
    cheminRapportReception: "\\\\192.168.0.250\\Rcommun\\STOCK\\collecteur",
    dossierPhotos: "\\\\192.168.0.250\\Rcommun\\STOCK\\photos",
    dossierSnapshots:
      "\\\\192.168.0.250\\Rcommun\\STOCK\\localisation_offline\\qc",
    port: 4810,
    // false = fenêtre normale maximisée (poste de travail) ; true = plein
    // écran dès l'ouverture (borne dédiée). Dans les deux cas : F11 bascule,
    // Échap quitte le plein écran.
    pleinEcranAuto: false,
    demarrerAvecWindows: true,
  };
  // Priorité : config.json à côté de l'exe (install), puis %APPDATA%, puis
  // (en dev, electron .) à la racine du projet.
  const candidats = [
    path.join(path.dirname(app.getPath("exe")), "config.json"),
    path.join(app.getPath("userData"), "config.json"),
  ];
  if (!app.isPackaged) {
    candidats.unshift(path.join(__dirname, "..", "config.json"));
  }
  for (const fichier of candidats) {
    try {
      if (fs.existsSync(fichier)) {
        return {
          ...defauts,
          ...JSON.parse(fs.readFileSync(fichier, "utf8")),
          _fichier: fichier,
        };
      }
    } catch (err) {
      dialog.showErrorBox(
        "Localisation Inventaire",
        `config.json illisible (${fichier}) : ${err.message}`,
      );
    }
  }
  // Premier démarrage : on dépose l'exemple dans %APPDATA% pour que le
  // support puisse l'ajuster sans réinstaller.
  try {
    const cible = path.join(app.getPath("userData"), "config.json");
    fs.mkdirSync(app.getPath("userData"), { recursive: true });
    fs.writeFileSync(cible, JSON.stringify(defauts, null, 2));
    return { ...defauts, _fichier: cible };
  } catch {
    return { ...defauts, _fichier: "(défauts intégrés)" };
  }
};

let fenetre = null;

const demarrer = async () => {
  journal(`── démarrage v${app.getVersion()} ──`);
  const config = lireConfig();
  // Miroir du journal sur le partage, à côté des snapshots (…\journaux\).
  try {
    dossierJournauxPartage = path.join(
      config.dossierSnapshots,
      "..",
      "journaux",
    );
  } catch {
    dossierJournauxPartage = null;
  }
  journal(`config : ${config._fichier}`);
  journal(`pleinEcranAuto=${config.pleinEcranAuto} port=${config.port}`);
  const { creerServeurLocal } = require(
    path.join(__dirname, "..", "dist", "serveur.bundle.cjs"),
  );
  const dossierBuild = path.join(__dirname, "..", "build");
  const serveur = creerServeurLocal({ config, dossierBuild });
  journal("serveur local créé");

  // Le port est purement INTERNE (la fenêtre charge 127.0.0.1) : si le port
  // configuré est pris par un autre logiciel, on essaie les suivants plutôt
  // que d'échouer. Le cas « l'application tourne déjà » est, lui, traité en
  // amont par le verrou d'instance unique.
  const essayerPort = (port) =>
    new Promise((resoudre, rejeter) => {
      const ecoute = serveur.listen(port, "127.0.0.1", () => resoudre(port));
      ecoute.on("error", rejeter);
    });
  let portUtilise = null;
  let derniereErreur = null;
  for (let i = 0; i < 10 && portUtilise == null; i++) {
    try {
      portUtilise = await essayerPort(config.port + i);
    } catch (err) {
      derniereErreur = err;
      if (err.code !== "EADDRINUSE") break;
    }
  }
  if (portUtilise == null) {
    journal(
      `ÉCHEC serveur (ports ${config.port}-${config.port + 9}) : ${derniereErreur?.message}`,
    );
    dialog.showErrorBox(
      "Localisation Inventaire",
      `Impossible de démarrer le serveur local (ports ${config.port} à ${config.port + 9}) : ${derniereErreur?.message || "erreur inconnue"}`,
    );
    app.quit();
    throw derniereErreur || new Error("aucun port disponible");
  }
  config.port = portUtilise;
  journal(`serveur à l'écoute sur 127.0.0.1:${portUtilise}`);
  // Auto-contrôle des partages, écrit au journal : on sait immédiatement si
  // CE poste voit la base, les photos, les snapshots et le dictionnaire.
  fetch(`http://127.0.0.1:${portUtilise}/api/localisation-kiosque/etat`)
    .then((r) => r.text())
    .then((t) => journal(`état des partages : ${t}`))
    .catch((err) => journal(`état des partages : ÉCHEC (${err.message})`));

  if (app.isPackaged && config.demarrerAvecWindows) {
    app.setLoginItemSettings({ openAtLogin: true });
  }

  fenetre = new BrowserWindow({
    width: 1280,
    height: 800,
    fullscreen: !!config.pleinEcranAuto,
    autoHideMenuBar: true,
    backgroundColor: "#15151f",
    // Le titre porte la VERSION — avec plusieurs Setup qui circulent, c'est
    // le moyen de savoir d'un coup d'œil ce qui tourne sur un poste.
    title: `Localisation Inventaire ${app.getVersion()}`,
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  // La page web ne remplace pas ce titre (sinon il redevient « QC tools »).
  fenetre.on("page-title-updated", (evt) => evt.preventDefault());
  // Poste de travail : fenêtre normale MAXIMISÉE — on doit pouvoir réduire
  // l'application et naviguer sur le poste (retour client du 15/12/2026,
  // le plein écran forcé est réservé aux bornes via pleinEcranAuto).
  if (!config.pleinEcranAuto) fenetre.maximize();
  // F11 bascule le plein écran, Échap en sort — quel que soit le mode.
  fenetre.webContents.on("before-input-event", (evt, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11") {
      fenetre.setFullScreen(!fenetre.isFullScreen());
      evt.preventDefault();
    } else if (input.key === "Escape" && fenetre.isFullScreen()) {
      fenetre.setFullScreen(false);
      evt.preventDefault();
    }
  });
  // ── DÉMARRAGE RÉSILIENT (1.0.4, constaté sur PC-MAG1) ────────────────────
  // Sur certains postes, la PREMIÈRE connexion du rendu vers 127.0.0.1 reste
  // suspendue 1 à 2 minutes (filtre web d'un antivirus) puis passe. On ne
  // dépend donc plus du premier essai : écran d'attente immédiat (jamais de
  // fenêtre noire), puis tentatives toutes les 12 s jusqu'au succès — le tout
  // journalisé, sans AUCUNE boîte de dialogue bloquante (showErrorBox gèle le
  // processus principal tant qu'elle est ouverte : c'est elle qui retenait la
  // page prête derrière l'écran noir).
  const urlKiosque = `http://127.0.0.1:${config.port}/localisation-kiosque`;
  const pageAttente =
    "data:text/html;charset=utf-8," +
    encodeURIComponent(
      `<html><body style="margin:0;height:100vh;display:flex;align-items:center;justify-content:center;background:#15151f;color:#cfd2e4;font-family:system-ui,sans-serif;text-align:center">
        <div><div style="font-size:1.5rem;font-weight:700;margin-bottom:10px">Localisation Inventaire</div>
        <div>Démarrage… connexion au service local.</div>
        <div style="margin-top:8px;color:#8b8fa8;font-size:.9rem">Sur certains postes, l'antivirus retarde la première ouverture (jusqu'à 2 min) : l'écran se lancera tout seul.</div></div>
      </body></html>`,
    );
  let pageChargee = false;
  let tentatives = 0;
  const TENTATIVES_MAX = 30;
  const tenter = () => {
    if (pageChargee || !fenetre) return;
    tentatives += 1;
    journal(`chargement de la page, tentative ${tentatives}`);
    fenetre.loadURL(urlKiosque);
  };
  const relance = setInterval(() => {
    if (pageChargee || tentatives >= TENTATIVES_MAX) {
      clearInterval(relance);
      if (!pageChargee) journal("ABANDON après 30 tentatives");
      return;
    }
    tenter();
  }, 12000);
  fenetre.webContents.on(
    "did-fail-load",
    (evt, code, description, urlEchouee) => {
      // -3 (ERR_ABORTED) = notre propre relance qui annule l'essai suspendu :
      // attendu, pas une erreur.
      if (code !== -3) {
        journal(`échec de chargement : ${urlEchouee} (${code} ${description})`);
      }
    },
  );
  fenetre.webContents.on("did-finish-load", () => {
    if (!fenetre.webContents.getURL().startsWith("http")) return; // page d'attente
    pageChargee = true;
    clearInterval(relance);
    journal(`page kiosque affichée (tentative ${tentatives})`);
  });
  fenetre.loadURL(pageAttente);
  setTimeout(tenter, 300);
  // Les ERREURS DE LA PAGE elle-même (JS qui plante, ressource manquante)
  // partent au journal : un écran sombre « vide » n'est plus muet.
  fenetre.webContents.on(
    "console-message",
    (evt, niveau, message, ligne, source) => {
      if (niveau >= 2) {
        journal(`[page] ${message} (${source}:${ligne})`);
      }
    },
  );
  fenetre.webContents.on("render-process-gone", (evt, details) => {
    // Journal seulement — pas de boîte bloquante (voir le démarrage résilient).
    journal(`RENDU PLANTÉ : ${details.reason} (code ${details.exitCode})`);
  });
  fenetre.on("closed", () => {
    fenetre = null;
  });
};

// INSTANCE UNIQUE (15/12/2026) : l'application démarre déjà toute seule
// (fin d'installation, ouverture de session) — la relancer par le raccourci
// créait une 2e instance qui échouait en « address already in use ». Avec le
// verrou, un nouveau lancement ramène simplement la fenêtre existante au
// premier plan.
const verrouUnique = app.requestSingleInstanceLock();
if (!verrouUnique) {
  // Une instance tourne déjà : elle reçoit « second-instance » et remonte sa
  // fenêtre — celle-ci s'arrête sans rien démarrer.
  app.quit();
} else {
  app.on("second-instance", () => {
    if (fenetre) {
      if (fenetre.isMinimized()) fenetre.restore();
      fenetre.show();
      fenetre.focus();
    }
  });

  app.whenReady().then(() =>
    demarrer().catch((err) => {
      console.error("Démarrage impossible :", err);
      // TOUJOURS une boîte d'erreur : un plantage silencieux (« la fenêtre
      // disparaît et plus rien ») est indiagnosticable sur un poste de magasin.
      try {
        dialog.showErrorBox(
          "Localisation Inventaire — démarrage impossible",
          String((err && err.stack) || err),
        );
      } catch {
        /* au pire on quitte quand même */
      }
      app.quit();
    }),
  );

  app.on("window-all-closed", () => app.quit());
}
