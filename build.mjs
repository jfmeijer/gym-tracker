// Bouwt de web-app (map docs/) uit dezelfde code als het Scriptable-script.
// Gebruik: node build.mjs
import fs from "fs";
import path from "path";
import crypto from "crypto";

const OUT = path.resolve("docs");
fs.mkdirSync(OUT, { recursive: true });

// Minimale Scriptable-stubs, alleen zodat GymTracker.js kan laden.
const noop = () => {};
const fmStub = { documentsDirectory: () => "/tmp", joinPath: (a, b) => a + "/" + b, fileExists: () => true, createDirectory: noop };
let parts;
Object.assign(globalThis, { FileManager: { iCloud: () => fmStub, local: () => fmStub }, __EXPORT__: (p) => (parts = p) });
const src = fs.readFileSync("GymTracker.js", "utf8");
await new Function("return (async()=>{" + src + "\n})()")();
delete globalThis.__EXPORT__;

const { SHARED, APP, CSS, BODY, ONERROR } = parts;

const app = `// Gegenereerd door build.mjs uit GymTracker.js. Niet hier bewerken.
${ONERROR}
var KEY = "gymtracker-data";
var IS_WEB = true, START_ROUTINE = null;
var DATA;
try { DATA = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
if (!DATA || !DATA.exercises) DATA = { version: 2, exercises: {}, routines: [], logs: [] };
window.__persist = function (d) {
  try { localStorage.setItem(KEY, JSON.stringify(d)); }
  catch (e) { alert("Opslaan mislukt: " + e.message); }
};
if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
${SHARED.map((f) => f.toString()).join("\n")}
(${APP.toString()})();
`;
fs.writeFileSync(path.join(OUT, "app.js"), app);

const html = `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,viewport-fit=cover">
<title>Gym</title>
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Gym">
<meta name="theme-color" content="#0B0B0C">
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icon-180.png">
<style>${CSS}</style>
</head>
<body>
${BODY}
<input type="file" id="file" hidden>
<script src="chart.umd.js"></script>
<script src="app.js"></script>
</body>
</html>
`;
fs.writeFileSync(path.join(OUT, "index.html"), html);

if (!fs.existsSync(path.join(OUT, "chart.umd.js"))) fs.copyFileSync("_test/docs/GymTracker/chart.umd.js", path.join(OUT, "chart.umd.js"));

fs.writeFileSync(path.join(OUT, "manifest.webmanifest"), JSON.stringify({
  name: "Gym Tracker", short_name: "Gym", start_url: "./", scope: "./", display: "standalone",
  background_color: "#0B0B0C", theme_color: "#0B0B0C",
  icons: [{ src: "icon-180.png", sizes: "180x180", type: "image/png" }, { src: "icon-512.png", sizes: "512x512", type: "image/png" }],
}, null, 2));

// Service worker: alles in de cache, zodat de app offline werkt. Nieuwe versie = nieuwe cachenaam.
const files = ["./", "index.html", "app.js", "chart.umd.js", "manifest.webmanifest", "icon-180.png", "icon-512.png"];
const hash = crypto.createHash("sha1").update(app + html).digest("hex").slice(0, 8);
fs.writeFileSync(path.join(OUT, "sw.js"), `const CACHE = "gym-${hash}";
const FILES = ${JSON.stringify(files)};
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Eerst uit de cache (snel en offline), op de achtergrond verversen.
self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(caches.open(CACHE).then((c) => c.match(e.request, { ignoreSearch: true }).then((hit) => {
    const net = fetch(e.request).then((res) => { if (res.ok) c.put(e.request, res.clone()); return res; }).catch(() => hit);
    return hit || net;
  })));
});
`);
console.log("docs/ gebouwd, cache gym-" + hash);
