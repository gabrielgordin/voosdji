// Cache do app para uso offline. Ao publicar mudanças, aumente VERSION.
const VERSION = "voos-dji-1.4.0";
const SHELL = [
  "./", "index.html", "manifest.webmanifest", "css/app.css", "js/app.js", "js/flight.js", "js/match.js", "js/media.js", "js/zip.js", "js/geo.js", "js/analysis.js", "js/areas.js", "js/report.js", "js/report-docx.js", "vendor/docx.iife.js", "vendor/exifr.mjs", "vendor/jspdf.umd.min.js",
  "vendor/dji_log_parser_js.mjs", "vendor/leaflet/leaflet.js", "vendor/leaflet/leaflet.css",
  "vendor/leaflet/images/layers.png", "vendor/leaflet/images/layers-2x.png",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png",
];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION && !k.startsWith("tiles-")).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  // Arquivos do app: rede primeiro (pega atualizações na hora); sem sinal, usa o cache
  if (url.origin === location.origin) {
    e.respondWith(
      fetch(req, { cache: "no-cache" })
        .then((r) => {
          if (r.ok) { const copy = r.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
          return r;
        })
        .catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r || Response.error()))
    );
    return;
  }
  // Mapas (satélite/OSM): rede primeiro, guarda o que já foi visto para usar sem sinal
  if (/arcgisonline\.com|tile\.openstreetmap\.org/.test(url.host)) {
    e.respondWith(
      caches.open("tiles-1").then(async (c) => {
        try {
          const r = await fetch(req);
          if (r.ok || r.type === "opaque") c.put(req, r.clone());
          return r;
        } catch {
          return (await c.match(req)) || Response.error();
        }
      })
    );
  }
});
