// frontend/scripts/smokeRender.js
//
// TEST DE RENDU RÉEL des écrans (09/12/2026). Pourquoi : la compilation ne
// détecte PAS les erreurs d'exécution — un « Cannot access X before
// initialization » (TDZ : un useMemo qui lit une const déclarée plus bas) a
// atteint la prod sur le dashboard inventaire alors que le build passait.
// Ce script MONTE réellement chaque écran dans un DOM simulé (jsdom) avec le
// vrai store Redux : tout ce qui explose au premier rendu est attrapé ici.
//
// Usage :  NODE_OPTIONS= node scripts/smokeRender.js        (tous les écrans listés)
//          NODE_OPTIONS= node scripts/smokeRender.js Admin…  (filtre par nom)
//
// Limites assumées : recharts est REMPLACÉ par des composants vides (ses
// dépendances d3 sont ESM-only, impossibles à require() — et la géométrie des
// graphiques n'est pas ce qu'on teste ici) ; les requêtes RTK partent sur un
// fetch factice qui répond {} ; le socket est factice. On teste l'EXÉCUTION
// du code de l'écran, pas son pixel-perfect.

/* eslint-disable no-console */
process.env.NODE_ENV = "test";
process.env.BABEL_ENV = "test"; // preset react-app => modules CommonJS

const path = require("path");
const { JSDOM } = require("jsdom");
const babel = require("@babel/core");

// ── DOM simulé + globals navigateur ────────────────────────────────────────
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
  url: "https://localhost/",
  pretendToBeVisual: true,
});
global.window = dom.window;
global.document = dom.window.document;
global.navigator = dom.window.navigator;
global.localStorage = dom.window.localStorage;
global.sessionStorage = dom.window.sessionStorage;
global.HTMLElement = dom.window.HTMLElement;
global.Element = dom.window.Element;
global.Node = dom.window.Node;
global.getComputedStyle = dom.window.getComputedStyle;
global.requestAnimationFrame = (cb) => setTimeout(cb, 0);
global.cancelAnimationFrame = (id) => clearTimeout(id);
window.matchMedia =
  window.matchMedia ||
  (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} }));
window.scrollTo = window.scrollTo || (() => {});
window.ResizeObserver =
  window.ResizeObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
global.ResizeObserver = window.ResizeObserver;
window.IntersectionObserver =
  window.IntersectionObserver ||
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
global.IntersectionObserver = window.IntersectionObserver;
// fetch factice : toute requête répond un objet vide — on teste le rendu, pas
// les données. (Un écran doit survivre à data == {} de toute façon.)
const fauxFetch = async () => ({
  ok: true,
  status: 200,
  headers: { get: () => null },
  json: async () => ({}),
  text: async () => "",
  blob: async () => new dom.window.Blob([]),
  clone() {
    return this;
  },
});
global.fetch = fauxFetch;
window.fetch = fauxFetch;
global.Request = dom.window.Request || class {};
global.Headers = dom.window.Headers || class {};
global.AbortController = global.AbortController || dom.window.AbortController;

// ── Hook require : src/ compilé par Babel, assets/CSS neutralisés, stubs ──
const SRC = path.resolve(__dirname, "..", "src");
const Module = require("module");
const vraiResolve = Module._resolveFilename;
const vraiLoad = Module._load;

// Modules REMPLACÉS (chemin résolu → fabrique de stub).
const stubs = [
  {
    quand: (f) => /[\\/]node_modules[\\/]recharts[\\/]/.test(f),
    fabrique: () =>
      new Proxy(
        {},
        {
          get: (_t, nom) => {
            if (nom === "__esModule") return true;
            // Chaque export est un composant qui rend ses enfants (le
            // ResponsiveContainer…) ou rien : le code de l'écran s'exécute,
            // la géométrie recharts n'est pas le sujet.
            const React = require("react");
            const C = ({ children }) => React.createElement(React.Fragment, null, children || null);
            C.displayName = `RechartsStub(${String(nom)})`;
            return C;
          },
        },
      ),
  },
  {
    quand: (f) => /[\\/]src[\\/]socketClient/.test(f),
    fabrique: () => ({
      __esModule: true,
      getSocket: () => ({ on() {}, off() {}, emit() {}, connected: false }),
    }),
  },
  {
    quand: (f) => /[\\/]node_modules[\\/](mapbox-gl|react-map-gl)[\\/]/.test(f),
    fabrique: () => new Proxy({}, { get: () => () => null }),
  },
];

Module._load = function (request, parent, isMain) {
  // Assets : rien à exécuter.
  if (/\.(css|scss|png|jpe?g|gif|svg|webp|dbf|xlsx)$/i.test(request)) return {};
  let resolu = "";
  try {
    resolu = vraiResolve.call(Module, request, parent, isMain);
  } catch {
    resolu = "";
  }
  if (resolu) {
    for (const s of stubs) {
      if (s.quand(resolu)) {
        if (!s.cache) s.cache = s.fabrique();
        return s.cache;
      }
    }
  }
  return vraiLoad.call(Module, request, parent, isMain);
};

// Compilation Babel des fichiers de src/ (JSX + ESM → CJS via BABEL_ENV=test).
const compile = (module_, filename) => {
  const { code } = babel.transformFileSync(filename, {
    presets: [require.resolve("babel-preset-react-app")],
    babelrc: false,
    configFile: false,
  });
  module_._compile(code, filename);
};
require.extensions[".jsx"] = compile;
const jsParDefaut = require.extensions[".js"];
require.extensions[".js"] = (module_, filename) => {
  if (filename.startsWith(SRC)) return compile(module_, filename);
  return jsParDefaut(module_, filename);
};

// ── Écrans à monter : ajouter ici chaque écran retouché « à risque ». ──────
const ECRANS = [
  "screens/admin/AdminInventaireDashboardScreen",
  "screens/admin/AdminVerificationPointRougeScreen",
  "screens/admin/AdminBipagesScreen",
  "screens/admin/AdminArticlesSansPhotoScreen",
  "screens/admin/AdminAgentsInventaireScreen",
  "screens/admin/AdminSuiviBipageScreen",
  "screens/admin/AdminEcartsZonesScreen",
  "screens/admin/AdminZonesRetoucheesScreen",
  "screens/admin/AdminInventaireBilansScreen",
  "screens/admin/AdminFichesControleScreen",
  "screens/admin/AdminRecapZonesScreen",
  "screens/admin/AdminLocalisationInventaireScreen",
  "screens/admin/AdminInventaireProgressionScreen",
  "screens/admin/AdminSuiviInventaireScreen",
];

const filtre = process.argv[2] || "";

const main = async () => {
  const React = require(path.join(SRC, "..", "node_modules", "react"));
  const { createRoot } = require("react-dom/client");
  const { Provider } = require("react-redux");
  const { MemoryRouter } = require("react-router-dom");
  const store = require(path.join(SRC, "store.js")).default;

  let echecs = 0;
  for (const ecran of ECRANS) {
    if (filtre && !ecran.includes(filtre)) continue;
    const conteneur = document.createElement("div");
    document.body.appendChild(conteneur);
    try {
      const Composant = require(path.join(SRC, ecran)).default;
      // Erreur de rendu : React la relance de façon synchrone via l'option
      // onUncaughtError — c'est elle qu'on veut faire échouer le script.
      let erreurRendu = null;
      const root = createRoot(conteneur, {
        onUncaughtError: (e) => {
          erreurRendu = e;
        },
      });
      root.render(
        React.createElement(
          Provider,
          { store },
          React.createElement(MemoryRouter, null, React.createElement(Composant)),
        ),
      );
      // Laisser passer le premier commit + premiers effets.
      await new Promise((r) => setTimeout(r, 120));
      if (erreurRendu) throw erreurRendu;
      console.log("OK   ", ecran);
      root.unmount();
    } catch (e) {
      echecs += 1;
      console.error("ÉCHEC", ecran, "—", e && e.message ? e.message.split("\n")[0] : e);
    }
    conteneur.remove();
  }
  if (echecs) {
    console.error(`\n${echecs} écran(s) en échec de rendu.`);
    process.exit(1);
  }
  console.log("\nTous les écrans montent sans erreur d'exécution.");
  process.exit(0);
};

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
