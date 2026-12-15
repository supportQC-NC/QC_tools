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
    pleinEcranAuto: true,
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
  const config = lireConfig();
  const { creerServeurLocal } = require(
    path.join(__dirname, "..", "dist", "serveur.bundle.cjs"),
  );
  const dossierBuild = path.join(__dirname, "..", "build");
  const serveur = creerServeurLocal({ config, dossierBuild });

  await new Promise((resoudre, rejeter) => {
    const ecoute = serveur.listen(config.port, "127.0.0.1", resoudre);
    ecoute.on("error", rejeter);
  }).catch((err) => {
    dialog.showErrorBox(
      "Localisation Inventaire",
      `Impossible de démarrer le serveur local sur le port ${config.port} : ${err.message}`,
    );
    app.quit();
    throw err;
  });

  if (app.isPackaged && config.demarrerAvecWindows) {
    app.setLoginItemSettings({ openAtLogin: true });
  }

  fenetre = new BrowserWindow({
    width: 1280,
    height: 800,
    fullscreen: !!config.pleinEcranAuto,
    autoHideMenuBar: true,
    backgroundColor: "#15151f",
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  });
  fenetre.loadURL(`http://127.0.0.1:${config.port}/localisation-kiosque`);
  fenetre.on("closed", () => {
    fenetre = null;
  });
};

app.whenReady().then(() =>
  demarrer().catch((err) => {
    console.error("Démarrage impossible :", err);
    app.quit();
  }),
);

app.on("window-all-closed", () => app.quit());
