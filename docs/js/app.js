import { DJILog } from "../vendor/dji_log_parser_js.mjs";
import {
  buildFlight, toKML, toGeoJSON, toCSV, baseName, colorScale, colorSegments, samplePoints,
  fmtTime, fmtDateTime, fmtDuration, fmt, cardinal, RAMP_COLORS,
} from "./flight.js";
import { matchMedia, tzOffsetMs } from "./match.js";
import { readMedia } from "./media.js";
import { makeZip } from "./zip.js";
import { applyUTM, analyze } from "./analysis.js";
import { utmLabel, epsgSirgas, toUTM, utmZoneOf, polyToUTM, polyArea } from "./geo.js";
import { readAreaFile } from "./areas.js";

const APP_VERSION = "1.4.0";
const nf = fmt.nf;
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/Sao_Paulo";
const $ = (s, el = document) => el.querySelector(s);


// ---------- armazenamento local (try/catch: Safari privado pode bloquear) ----------
const store = {
  get(k, d = null) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch {} },
  keys() { try { return Object.keys(localStorage); } catch { return []; } },
};

const DEFAULTS = { proxy: "", colorBy: "height", altitudeMode: "absolute", sampleStep: 2, showPoints: false, extrude: false, autoNew: true, footprints: true, annex: true, author: "" };
let cfg = { ...DEFAULTS, ...store.get("cfg", {}) };
const opts = () => ({ tz: TZ, colorBy: cfg.colorBy, altitudeMode: cfg.altitudeMode, sampleStep: +cfg.sampleStep, showPoints: cfg.showPoints, extrude: cfg.extrude, footprints: cfg.footprints });

// ---------- configurações ----------
const dlg = $("#dlgSettings");
function fillSettings() {
  $("#cfgProxy").value = cfg.proxy;
  $("#cfgColor").value = cfg.colorBy;
  $("#cfgAlt").value = cfg.altitudeMode;
  $("#cfgStep").value = String(cfg.sampleStep);
  $("#cfgShowPts").checked = cfg.showPoints;
  $("#cfgAuto").checked = cfg.autoNew;
  $("#cfgExtrude").checked = cfg.extrude;
  $("#cfgFootprints").checked = cfg.footprints;
  $("#cfgAnnex").checked = cfg.annex;
  $("#cfgAuthor").value = cfg.author || "";
  const n = store.keys().filter((k) => k.startsWith("kc:")).length;
  $("#versionInfo").textContent = `Versão ${APP_VERSION} — ${n} voo(s) com chave guardada neste aparelho. Fuso: ${TZ}.`;
}
$("#btnSettings").onclick = () => { fillSettings(); dlg.showModal(); };
$("#btnSaveSettings").onclick = () => {
  cfg = {
    proxy: $("#cfgProxy").value.trim().replace(/\/+$/, ""),
    colorBy: $("#cfgColor").value,
    altitudeMode: $("#cfgAlt").value,
    sampleStep: +$("#cfgStep").value,
    showPoints: $("#cfgShowPts").checked,
    autoNew: $("#cfgAuto").checked,
    extrude: $("#cfgExtrude").checked,
    footprints: $("#cfgFootprints").checked,
    annex: $("#cfgAnnex").checked,
    author: $("#cfgAuthor").value.trim(),
  };
  store.set("cfg", cfg);
  updateSetupWarn();
  redrawAll();
};
$("#btnClearCache").onclick = () => {
  if (!confirm("Apagar as chaves de voo guardadas e o histórico de voos processados? Logs criptografados precisarão de internet de novo.")) return;
  store.keys().filter((k) => k.startsWith("kc:") || k.startsWith("elev:") || k.startsWith("hist:")).forEach((k) => store.del(k));
  fillSettings();
};
function updateSetupWarn() { $("#setupWarn").hidden = !!cfg.proxy; }
updateSetupWarn();

// ---------- mapa ----------
let map, layerGroup;
function ensureMap() {
  if (map) return;
  $("#mapWrap").hidden = false;
  map = L.map("map", { zoomControl: true });
  const sat = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", { maxZoom: 20, maxNativeZoom: 19, attribution: "Esri World Imagery" });
  const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 20, maxNativeZoom: 19, attribution: "© OpenStreetMap" });
  sat.addTo(map);
  L.control.layers({ "Satélite": sat, "Mapa": osm }, null, { position: "topright" }).addTo(map);
  layerGroup = L.layerGroup().addTo(map);
}

function popupHtml(p, extra = []) {
  const rows = [
    ...extra,
    ["Hora", fmtTime(p.t, TZ)],
    ["Altura", `${nf(p.height)} m`],
    ["Vel. horizontal", `${nf(p.hSpeed * 3.6)} km/h`],
    ["Vel. vertical", `${nf(p.vSpeed)} m/s`],
    ["Sentido", p.course === null ? "sem deslocamento horizontal" : `${nf(p.course, 0)}° (${cardinal(p.course)})`],
    ["Proa", `${nf(p.heading, 0)}° (${cardinal(p.heading)})`],
    p.gimbalPitch !== null ? ["Câmera", `${nf(p.gimbalPitch, 0)}°`] : null,
    ["Dist. decolagem", `${nf(p.distHome, 0)} m`],
    p.utmE != null ? ["UTM", `E ${nf(p.utmE, 1)}<br>N ${nf(p.utmN, 1)}`] : null,
    p.footprint ? ["Área no solo", `${nf(p.footprint.area, 0)} m²${p.footprint.truncated ? " (oblíqua)" : ""}`] : null,
  ].filter(Boolean);
  return `<table>${rows.map(([k, v]) => `<tr><td>${k}</td><td><b>${v}</b></td></tr>`).join("")}</table>`;
}

function drawFlight(entry, fit = true) {
  ensureMap();
  layerGroup.clearLayers();
  const f = entry.flight;
  const scale = colorScale(f, cfg.colorBy);
  const bounds = [];
  const an = f.analysis;
  if (an) {
    an.areasLL.forEach((a, i) => {
      const st = an.coverage.areas[i];
      L.polygon([a.outer.map(([x, y]) => [y, x]), ...(a.holes || []).map((h) => h.map(([x, y]) => [y, x]))], { color: "#fff", weight: 3, fill: false, dashArray: "6 4" })
        .addTo(layerGroup).bindPopup(`<b>${a.name}</b><br>${nf(st.area / 1e4, 2)} ha · ${nf(st.pct * 100, 1)}% fotografada<br>fotos dentro: ${st.photosIn} · fora: ${st.photosOut}`);
    });
    if (cfg.footprints)
      for (const sh of an.shots) if (sh.footprint)
        L.polygon(sh.footprint.cornersLL.map((c) => [c.lat, c.lon]), { color: sh.footprint.truncated ? "#ff8000" : "#ffd700", weight: 1, fillOpacity: 0.15, interactive: false }).addTo(layerGroup);
  }
  for (const sg of colorSegments(f, scale)) {
    const ll = sg.points.map((p) => [p.lat, p.lon]);
    bounds.push(...ll);
    L.polyline(ll, { color: sg.color, weight: 4, opacity: 0.95 }).addTo(layerGroup);
  }
  for (const v of f.videos)
    L.polyline(v.points.map((p) => [p.lat, p.lon]), { color: "#ff00ff", weight: 10, opacity: 0.35 }).addTo(layerGroup)
      .bindPopup(`<b>Vídeo ${v.n}</b> — ${fmtTime(v.points[0].t, TZ)} a ${fmtTime(v.points.at(-1).t, TZ)} (${fmtDuration(v.duration)})`);

  // setas de sentido (no máx. ~60)
  const dur = Math.max(1, f.duration || 1);
  const step = Math.max(+cfg.sampleStep || 2, Math.ceil(dur / 60));
  for (const p of samplePoints(f, step)) {
    if (p.course === null) continue;
    const icon = L.divIcon({ className: "", iconSize: [14, 14], html: `<div style="transform:rotate(${p.course}deg);color:#fff;text-shadow:0 0 2px #000;font-size:13px;line-height:14px;text-align:center">▲</div>` });
    L.marker([p.lat, p.lon], { icon }).addTo(layerGroup).bindPopup(popupHtml(p));
  }
  const mm = f.mediaMatches || [];
  const byN = new Map(mm.filter((r) => r.photoN).map((r) => [r.photoN, r]));
  const imgTag = (r) => (r?.media.thumbUrl ? `<img src="${r.media.thumbUrl}" alt="">` : "");
  for (const p of f.photos) {
    const r = byN.get(p.n);
    const icon = r?.media.thumbUrl
      ? L.divIcon({ className: "photo-thumb", iconSize: [34, 26], html: "", })
      : L.divIcon({ className: "photo-marker", html: String(p.n) });
    const mk = L.marker([p.lat, p.lon], { icon, zIndexOffset: 500 }).addTo(layerGroup)
      .bindPopup(imgTag(r) + popupHtml(p, [["Foto", `nº ${p.n}${r ? " — " + r.media.name : ""}`]]));
    if (r?.media.thumbUrl) mk.on("add", () => { const el = mk.getElement(); if (el) el.style.backgroundImage = `url(${r.media.thumbUrl})`; });
    if (r?.media.thumbUrl) { const el = mk.getElement(); if (el) el.style.backgroundImage = `url(${r.media.thumbUrl})`; }
  }
  for (const r of mm.filter((r) => !r.photoN && !r.videoN)) {
    const mk = L.marker([r.point.lat, r.point.lon], { icon: L.divIcon({ className: "photo-thumb" + (r.media.kind === "video" ? " video" : ""), iconSize: [34, 26] }), zIndexOffset: 450 })
      .addTo(layerGroup).bindPopup(imgTag(r) + `<b>${r.media.name}</b><br>${fmtTime(r.point.t, TZ)}`);
    const el = mk.getElement(); if (el && r.media.thumbUrl) el.style.backgroundImage = `url(${r.media.thumbUrl})`;
  }
  const byV = new Map(mm.filter((r) => r.videoN).map((r) => [r.videoN, r]));
  for (const v of f.videos) {
    const a = v.points[0], r = byV.get(v.n);
    const mk = L.marker([a.lat, a.lon], { icon: r?.media.thumbUrl ? L.divIcon({ className: "photo-thumb video", iconSize: [34, 26] }) : L.divIcon({ className: "video-marker", html: "▶" + v.n }), zIndexOffset: 600 })
      .addTo(layerGroup).bindPopup(imgTag(r) + popupHtml(a, [["Vídeo", `nº ${v.n} — ${fmtDuration(v.duration)}${r ? " — " + r.media.name : ""}`]]));
    const el = mk.getElement(); if (el && r?.media.thumbUrl) el.style.backgroundImage = `url(${r.media.thumbUrl})`;
  }
  L.marker([f.home.lat, f.home.lon], { icon: L.divIcon({ className: "home-marker", html: "H" }), zIndexOffset: 700 }).addTo(layerGroup).bindPopup(`Decolagem — ${fmtTime(f.startT, TZ)}`);

  if (fit && bounds.length) map.fitBounds(bounds, { padding: [24, 24], maxZoom: 19 });
  setTimeout(() => map.invalidateSize(), 50);

  const lg = $("#legend");
  lg.innerHTML = scale
    ? `<span>${scale.by === "speed" ? "Velocidade" : "Altura"}:</span>` + scale.bins.map((b) => `<span><i style="background:${b.color}"></i>${nf(scale.conv(b.from), 0)}–${nf(scale.conv(b.to), 0)} ${scale.unit}</span>`).join("")
    : "";
  lg.innerHTML += ` <span><i style="background:#ffd700"></i>fotos</span><span><i style="background:#ff00ff"></i>vídeo</span>` +
    (an?.nPrints && cfg.footprints ? `<span><i style="background:rgba(255,215,0,.35);border:1px solid #ffd700"></i>área no solo das fotos</span>` : "") +
    (an?.areasLL.length ? `<span><i style="background:transparent;border:2px dashed #fff"></i>área de referência</span>` : "");
  document.querySelectorAll(".flight").forEach((el) => el.classList.toggle("active", el === entry.el));
}

// ---------- chaves DJI (logs v13+) ----------
function cacheKey(log) {
  const d = log.details;
  return `kc:${d.aircraftSn || "x"}|${d.startTime}|${d.recordLineCount}`;
}
async function getKeychains(log) {
  const key = cacheKey(log);
  const cached = store.get(key);
  if (cached) return cached;
  if (!cfg.proxy) throw new Error("Log criptografado (versão " + log.version + "). Configure o endereço do repassador em ⚙︎.");
  if (!navigator.onLine) throw new Error("Sem internet — este voo ainda não tem a chave guardada. Tente de novo com conexão.");
  let res;
  try {
    res = await fetch(cfg.proxy, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(log.keychainsRequest()) });
  } catch (e) {
    throw new Error("Não consegui falar com o repassador (" + e.message + "). Confira o endereço em ⚙︎.");
  }
  const txt = await res.text();
  let j;
  try { j = JSON.parse(txt); } catch { throw new Error(`Resposta inesperada do repassador (HTTP ${res.status}): ${txt.slice(0, 160)}`); }
  if (j.error) throw new Error("Repassador: " + j.error);
  if (j.result && j.result.code !== 0) throw new Error(`DJI recusou (código ${j.result.code}): ${j.result.msg || "sem mensagem"}. Confira a API key no Worker.`);
  if (!Array.isArray(j.data)) throw new Error("A DJI não devolveu as chaves deste voo.");
  store.set(key, j.data);
  return j.data;
}

// ---------- elevação do terreno na decolagem ----------
async function groundElevation(f) {
  const key = `elev:${f.home.lat.toFixed(5)},${f.home.lon.toFixed(5)}`;
  const c = store.get(key);
  if (c !== null) return c;
  if (!navigator.onLine) return null;
  try {
    const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${f.home.lat.toFixed(6)}&longitude=${f.home.lon.toFixed(6)}`);
    const j = await r.json();
    const e = j?.elevation?.[0];
    if (Number.isFinite(e)) { store.set(key, e); return e; }
  } catch {}
  return null;
}
function optsFor(entry) {
  const o = opts();
  if (o.altitudeMode === "absolute") {
    if (entry.flight.groundElevation == null) o.altitudeMode = "relativeToGround";
    else o.groundElevation = entry.flight.groundElevation;
  }
  return o;
}

// ---------- exportação ----------
const MIME = { kmz: "application/vnd.google-earth.kmz", kml: "application/vnd.google-earth.kml+xml", geojson: "application/geo+json", csv: "text/csv" };
function makeFile(text, name, ext) { return new File([text], `${name}.${ext}`, { type: MIME[ext] }); }
function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}
async function share(file) {
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: file.name }); return; }
    catch (e) { if (e.name === "AbortError") return; }
  }
  download(file);
}
function kmzBytes(flights, o) {
  const files = [];
  for (const f of flights)
    for (const r of f.mediaMatches || []) {
      if (r.media.photo) files.push({ name: r.href, data: r.media.photo.bytes });
      if (r.media.thumb) files.push({ name: r.thumbHref, data: r.media.thumb.bytes });
    }
  return makeZip([{ name: "doc.kml", data: toKML(flights.length === 1 ? flights[0] : flights, o) }, ...files]);
}
function exportEntry(entry, act) {
  const f = entry.flight, o = optsFor(entry), name = baseName(f, TZ);
  if (act === "share-kmz") return share(makeFile(kmzBytes([f], o), name + "_fotos", "kmz"));
  if (act === "share-kml") return share(makeFile(toKML(f, o), name, "kml"));
  if (act === "dl-kml") return download(makeFile(toKML(f, o), name, "kml"));
  if (act === "dl-geojson") return download(makeFile(toGeoJSON(f, o), name, "geojson"));
  if (act === "dl-csv") return download(makeFile(toCSV(f, { ...o, csvStep: 1 }), name, "csv"));
  if (act === "report") return makeReport(entry, "pdf");
  if (act === "report-docx") return makeReport(entry, "docx");
}

// ---------- fluxo principal ----------
const entries = [];
function stat(label, value) { return `<div><dt>${label}</dt><dd>${value}</dd></div>`; }

function renderEntry(entry) {
  const el = entry.el, f = entry.flight, s = f.stats;
  $(".f-title", el).textContent = `${f.product || "Voo"} — ${fmtDateTime(f.startT, TZ)}`;
  const status = $(".f-status", el);
  status.className = "f-status ok";
  status.textContent = `Log versão ${entry.version}${entry.encrypted ? " (criptografado — chave guardada)" : ""}` +
    (cfg.altitudeMode === "absolute" ? (f.groundElevation != null ? ` · terreno na decolagem: ${nf(f.groundElevation, 0)} m` : " · sem elevação do terreno: altitude relativa") : "");
  const st = $(".f-stats", el);
  st.hidden = false;
  st.innerHTML =
    stat("Duração", fmtDuration(f.duration)) +
    stat("Distância percorrida", `${nf(s.distance / 1000, 2)} km`) +
    stat("Altura máxima", `${nf(s.maxHeight)} m`) +
    stat("Velocidade máx.", `${nf(s.maxHSpeed * 3.6)} km/h`) +
    stat("Subida / descida máx.", `${nf(s.maxClimb)} / ${nf(s.maxDescent)} m/s`) +
    stat("Afastamento máx.", `${nf(s.maxDistHome, 0)} m`) +
    stat("Fotos", f.photos.length) +
    stat("Vídeos", f.videos.length ? `${f.videos.length} (${fmtDuration(f.videos.reduce((a, v) => a + v.duration, 0))})` : "0") +
    (s.batteryStart ? stat("Bateria", `${s.batteryStart}% → ${s.batteryEnd}%`) : "");
  let extra = el.querySelector(".f-extra");
  if (!extra) { extra = document.createElement("div"); extra.className = "f-extra"; st.after(extra); }
  const an = f.analysis;
  extra.innerHTML = [
    f.utm ? `Decolagem em UTM SIRGAS 2000 ${utmLabel(f.utm.zone, f.utm.south)}${epsgSirgas(f.utm.zone, f.utm.south) ? ` (EPSG ${epsgSirgas(f.utm.zone, f.utm.south)})` : ""}: <b>E ${nf(f.home.utmE, 1)} · N ${nf(f.home.utmN, 1)}</b>` : "",
    an?.nPrints ? `Área fotografada: <b>${nf(an.coverage.area / 1e4, 2)} ha</b> (${an.basis === "verticais" ? `${an.nVertical} foto(s) verticais` : "fotos oblíquas, valor aproximado"}) · sobreposição ${nf(an.coverage.overlap2 * 100, 0)}%` : "",
    ...(an?.areasLL || []).map((a, i) => { const c = an.coverage.areas[i]; return `${a.name}: <b>${nf(c.area / 1e4, 2)} ha</b>, <b>${nf(c.pct * 100, 1)}%</b> fotografada · fotos dentro ${c.photosIn}, fora ${c.photosOut}`; }),
  ].filter(Boolean).join("<br>");
  $(".f-actions", el).hidden = false;
  $(".f-show", el).hidden = false;
  const nMedia = (f.mediaMatches || []).length;
  const kmzBtn = $("[data-act=share-kmz]", el);
  kmzBtn.hidden = !nMedia;
  kmzBtn.textContent = `Compartilhar KMZ com ${nMedia} foto(s)/vídeo(s)`;
  $("[data-act=share-kml]", el).className = nMedia ? "secondary" : "";

  const media = $(".f-media", el);
  if (f.photos.length || f.videos.length) {
    media.hidden = false;
    $("summary", media).textContent = `Lista de fotos e vídeos (${f.photos.length + f.videos.length})`;
    const items = [
      ...f.photos.map((p) => { const r = (f.mediaMatches || []).find((x) => x.photoN === p.n); return { t: p.t ?? 0, html: `<b>Foto ${p.n}</b> — ${fmtTime(p.t, TZ)} · ${nf(p.height, 0)} m · proa ${cardinal(p.heading)} · câmera ${nf(p.gimbalPitch, 0)}°${p.utmE != null ? ` · E ${nf(p.utmE, 0)} N ${nf(p.utmN, 0)}` : ""}${p.footprint ? ` · ${nf(p.footprint.area, 0)} m²` : ""}${r ? ` · <b>${r.media.name}</b>` : ""}` }; }),
      ...f.videos.map((v) => { const r = (f.mediaMatches || []).find((x) => x.videoN === v.n); return { t: v.points[0].t ?? 0, html: `<b>Vídeo ${v.n}</b> — ${fmtTime(v.points[0].t, TZ)} a ${fmtTime(v.points.at(-1).t, TZ)} (${fmtDuration(v.duration)})${r ? ` · <b>${r.media.name}</b>` : ""}` }; }),
      ...(f.mediaMatches || []).filter((r) => !r.photoN && !r.videoN).map((r) => ({ t: r.point.t ?? 0, html: `<b>${r.media.name}</b> — ${fmtTime(r.point.t, TZ)} (${r.how === "gps" ? "pelo GPS da foto" : "pelo horário"})` })),
    ].sort((a, b) => a.t - b.t);
    $("ol", media).innerHTML = items.map((i) => `<li>${i.html}</li>`).join("");
  }
}

function histKey(d) { return `hist:${d.aircraftSn || "x"}|${d.startTime}|${d.recordLineCount}`; }

async function processFile(file) {
  const el = $("#tplFlight").content.firstElementChild.cloneNode(true);
  $("#flights").appendChild(el);
  $(".f-title", el).textContent = file.name;
  $(".f-sub", el).textContent = file.name;
  const status = $(".f-status", el);
  status.textContent = "Lendo…";
  const entry = { el, file };
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const log = new DJILog(bytes);
    entry.version = log.version;
    entry.encrypted = log.version >= 13;
    let frames;
    if (entry.encrypted) {
      status.textContent = "Buscando a chave do voo na DJI…";
      const kc = await getKeychains(log);
      frames = log.frames(kc);
    } else frames = log.frames();
    status.textContent = "Montando trajetória…";
    entry.flight = buildFlight(log.details, frames, file.name);
    applyUTM(entry.flight);
    analyze(entry.flight, areas);
    const hk = histKey(log.details);
    if (log.free) log.free();
    if (cfg.altitudeMode === "absolute") entry.flight.groundElevation = await groundElevation(entry.flight);
    store.set(hk, { at: Date.now(), name: file.name });
    entries.push(entry);
    entries.sort((a, b) => (a.flight.startT || 0) - (b.flight.startT || 0));
    renderEntry(entry);
    $(".f-show", el).onclick = () => { drawFlight(entry); $("#mapWrap").scrollIntoView({ behavior: "smooth" }); };
    $(".f-actions", el).onclick = (ev) => { const act = ev.target?.dataset?.act; if (act) exportEntry(entry, act); };
    drawFlight(entry);
    if (mediaItems.length) rematchMedia();
  } catch (e) {
    status.className = "f-status err";
    status.textContent = "Erro: " + (e?.message || e);
    console.error(e);
  }
  updateAllBar();
}

function updateAllBar() {
  const ok = entries.filter((e) => e.flight);
  $("#mediaBox").hidden = !ok.length;
  $("#areaBox").hidden = !ok.length && !areas.length;
  $("#allBar").hidden = ok.length < 2;
  $("#allInfo").textContent = `${ok.length} voos lidos · ${ok.reduce((a, e) => a + e.flight.photos.length, 0)} fotos`;
}
$("#btnAllKml").onclick = async () => {
  const ok = entries.filter((e) => e.flight);
  if (!ok.length) return;
  const o = opts();
  const flights = ok.map((e) => e.flight);
  if (o.altitudeMode === "absolute" && flights.some((f) => f.groundElevation == null)) o.altitudeMode = "relativeToGround";
  const first = flights[0];
  const name = `${baseName(first, TZ)}_e_mais_${flights.length - 1}`;
  if (flights.some((f) => f.mediaMatches?.length)) await share(makeFile(kmzBytes(flights, o), name + "_fotos", "kmz"));
  else await share(makeFile(toKML(flights, o), name, "kml"));
};

function redrawAll() {
  for (const e of entries) if (e.flight) renderEntry(e);
  const active = entries.find((e) => e.el.classList.contains("active")) || entries[0];
  if (active?.flight) drawFlight(active, false);
}

$("#file").addEventListener("change", async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = "";
  for (const f of files) await processFile(f);
});

// ---------- pasta inteira (iOS 18.4+) ----------
const FR_NAME = /^DJIFlightRecord_.*\.txt$/i;
let folderItems = [];

$("#folder").addEventListener("change", async (ev) => {
  const all = [...ev.target.files];
  ev.target.value = "";
  let files = all.filter((f) => FR_NAME.test(f.name));
  if (!files.length) files = all.filter((f) => /\.txt$/i.test(f.name) && !/\/MCDat/i.test(f.webkitRelativePath || ""));
  const box = $("#folderList");
  box.hidden = false;
  if (!files.length) {
    $("#flTitle").textContent = all.length ? "Nenhum registro de voo nesta pasta" : "Pasta vazia ou sem acesso";
    $("#flItems").innerHTML = `<li>Abra a pasta <b>FlightRecords</b> dentro de DJI Fly (ou DJI GO 4). Se o seletor não deixar escolher pasta, atualize o iOS (18.4 ou mais novo) ou use "escolher arquivos avulsos".</li>`;
    $(".fl-actions", box).hidden = true;
    return;
  }
  $(".fl-actions", box).hidden = false;
  $("#flTitle").textContent = `Lendo ${files.length} registros…`;
  $("#flItems").innerHTML = "";
  folderItems = [];
  const done = new Set(entries.filter((e) => e.file).map((e) => e.file.name + "|" + e.file.size));
  for (const file of files) {
    const it = { file };
    try {
      const log = new DJILog(new Uint8Array(await file.arrayBuffer()));
      const d = log.details;
      it.startT = Date.parse(d.startTime) || 0;
      it.product = typeof d.productType === "string" ? d.productType : "";
      it.totalTime = d.totalTime || 0;
      it.maxHeight = d.maxHeight || 0;
      it.photos = d.captureNum || 0;
      it.version = log.version;
      it.processed = store.get(histKey(d)) !== null;
      if (log.free) log.free();
    } catch (e) {
      it.error = e?.message || String(e);
    }
    it.inSession = done.has(file.name + "|" + file.size);
    // logs de quem só ligou o drone, sem voar
    it.short = !it.error && it.totalTime < 10 && it.maxHeight < 1;
    folderItems.push(it);
  }
  folderItems.sort((a, b) => (b.startT || 0) - (a.startT || 0));
  renderFolderList();
  const fresh = folderItems.filter(isNew);
  if (cfg.autoNew && fresh.length) {
    $("#flTitle").textContent = `${folderItems.length} registros — processando ${fresh.length} novo(s)…`;
    await runFolder(fresh);
  } else if (cfg.autoNew) {
    $("#flTitle").textContent = `${folderItems.length} registros — nenhum voo novo. Marque os que quiser reprocessar.`;
  }
});

const isNew = (it) => !it.error && !it.short && !it.processed && !it.inSession;

function renderFolderList() {
  const n = folderItems.filter(isNew).length;
  $("#flTitle").textContent = `${folderItems.length} registros na pasta · ${n} novo(s)`;
  $("#flItems").innerHTML = folderItems.map((it, i) => {
    const when = it.startT ? fmtDateTime(it.startT, TZ) : it.file.name;
    const tag = it.error ? `<span class="tag short">ilegível</span>` : it.short ? `<span class="tag short">sem voo</span>` : it.processed || it.inSession ? `<span class="tag done">já processado</span>` : `<span class="tag new">novo</span>`;
    const sub = it.error ? it.error : `${it.product || "—"} · ${fmtDuration(it.totalTime)} · até ${nf(it.maxHeight, 0)} m${it.photos ? ` · ${it.photos} foto(s)` : ""}`;
    return `<li class="${it.short || it.error ? "skip" : ""}"><input type="checkbox" data-i="${i}" ${isNew(it) ? "checked" : ""} ${it.error ? "disabled" : ""}><div><div>${when}${tag}</div><div class="fl-sub">${sub}</div></div></li>`;
  }).join("");
}

async function runFolder(items) {
  const btn = $("#flRun");
  btn.disabled = true;
  for (const it of items) {
    await processFile(it.file);
    it.inSession = true;
  }
  btn.disabled = false;
  renderFolderList();
  $("#flTitle").textContent += ` — ${items.length} processado(s)`;
}

$("#flRun").onclick = () => {
  const sel = [...$("#flItems").querySelectorAll("input:checked")].map((c) => folderItems[+c.dataset.i]);
  if (sel.length) runFolder(sel.sort((a, b) => (a.startT || 0) - (b.startT || 0)));
};
$("#flAllNew").onclick = () => $("#flItems").querySelectorAll("input[data-i]").forEach((c) => (c.checked = isNew(folderItems[+c.dataset.i])));
$("#flClose").onclick = () => ($("#folderList").hidden = true);

// ---------- áreas de referência ----------
let areas = store.get("areas", []);
function renderAreas() {
  $("#areaBox").hidden = !areas.length && !entries.some((e) => e.flight);
  $("#areaList").innerHTML = areas.map((a, i) => {
    const z = utmZoneOf(a.outer[0][0]), south = a.outer[0][1] < 0;
    const ha = polyArea(polyToUTM(a, z, south)) / 1e4;
    return `<li><div>${a.name} <span class="muted">· ${nf(ha, 2)} ha</span></div><button class="secondary" data-del="${i}" type="button">Remover</button></li>`;
  }).join("");
  $("#areaHint").hidden = !!areas.length;
}
function reanalyzeAll() {
  for (const e of entries) if (e.flight) analyze(e.flight, areas);
  redrawAll();
}
$("#areaFile").addEventListener("change", async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = "";
  let added = 0;
  for (const f of files) {
    try {
      const polys = await readAreaFile(f);
      if (!polys.length) { alert(`Nenhum polígono encontrado em ${f.name}.`); continue; }
      areas.push(...polys); added += polys.length;
    } catch (e) { alert(`Não consegui ler ${f.name}: ${e.message}`); }
  }
  if (added) { if (!store.set("areas", areas)) alert("Área carregada, mas grande demais para ficar guardada no aparelho."); renderAreas(); reanalyzeAll(); }
});
$("#areaList").addEventListener("click", (ev) => {
  const i = ev.target?.dataset?.del;
  if (i == null) return;
  areas.splice(+i, 1);
  store.set("areas", areas);
  renderAreas(); reanalyzeAll();
});
renderAreas();

// ---------- relatório PDF (carregado só quando usado) ----------
async function makeReport(entry, kind = "pdf") {
  const btn = $(`[data-act=${kind === "docx" ? "report-docx" : "report"}]`, entry.el);
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = "Gerando…";
  try {
    const o = { tz: TZ, author: cfg.author, annex: cfg.annex, colorBy: cfg.colorBy, footprints: cfg.footprints, appVersion: APP_VERSION, logVersion: entry.version };
    const name = `Relatorio_${baseName(entry.flight, TZ)}`;
    if (kind === "docx") {
      const { buildReportDocx } = await import("./report-docx.js");
      const bytes = await buildReportDocx(entry.flight, o);
      await share(new File([bytes], `${name}.docx`, { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }));
    } else {
      const { buildReport } = await import("./report.js");
      const bytes = await buildReport(entry.flight, o);
      await share(new File([bytes], `${name}.pdf`, { type: "application/pdf" }));
    }
  } catch (e) {
    console.error(e);
    alert("Não consegui gerar o relatório: " + (e?.message || e));
  } finally {
    btn.disabled = false; btn.textContent = old;
  }
}

// ---------- fotos e vídeos da galeria ----------
let mediaItems = [];
let mediaSeq = 0;
const safe = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60);

$("#media").addEventListener("change", async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = "";
  const st = $("#mediaStatus");
  const known = new Set(mediaItems.map((m) => m.name + "|" + m.size));
  const fresh = files.filter((f) => !known.has(f.name + "|" + f.size));
  let i = 0;
  for (const f of fresh) {
    i++;
    st.innerHTML = `Lendo ${i} de ${fresh.length}: ${f.name}…`;
    try {
      const m = await readMedia(f, ++mediaSeq);
      if (m.thumb) m.thumbUrl = URL.createObjectURL(new Blob([m.thumb.bytes], { type: "image/jpeg" }));
      mediaItems.push(m);
    } catch (e) {
      console.error(e);
      mediaItems.push({ id: ++mediaSeq, kind: /^video/.test(f.type) ? "video" : "photo", name: f.name, size: f.size, failed: true, noTime: true });
    }
    await new Promise((r) => setTimeout(r, 0));
  }
  rematchMedia();
});

function rematchMedia() {
  const ok = entries.filter((e) => e.flight);
  const flights = ok.map((e) => e.flight);
  const usable = mediaItems.filter((m) => !m.failed);
  const prefer = tzOffsetMs(TZ, flights[0]?.startT || Date.now());
  const res = matchMedia(flights, usable, prefer);
  flights.forEach((f, fi) => {
    const list = res.byFlight.get(fi) || [];
    list.forEach((r, k) => {
      const base = `${String(k + 1).padStart(3, "0")}_${safe(r.media.name)}`;
      r.href = r.media.photo ? `fotos/${base}.jpg` : null;
      r.thumbHref = r.media.thumb ? `mini/${base}.jpg` : null;
      r.w = r.media.photo?.w; r.h = r.media.photo?.h;
    });
    f.mediaMatches = list;
    analyze(f, areas);
  });
  const all = [...res.byFlight.values()].flat();
  const c = (h) => all.filter((r) => r.how === h).length;
  const nPh = mediaItems.filter((m) => m.kind === "photo").length, nV = mediaItems.length - nPh;
  const parts = [];
  if (c("disparo")) parts.push(`${c("disparo")} foto(s) no disparo exato`);
  if (c("gravação")) parts.push(`${c("gravação")} vídeo(s) na gravação registrada`);
  if (c("ordem")) parts.push(`${c("ordem")} pela ordem dos arquivos`);
  if (c("trajetória")) parts.push(`${c("trajetória")} pelo horário na trajetória`);
  if (c("gps")) parts.push(`${c("gps")} pelo GPS da foto`);
  const un = [...res.unmatched, ...mediaItems.filter((m) => m.failed)];
  const offH = res.offset / 3600e3;
  const fuso = `defasagem usada: ${offH >= 0 ? "+" : ""}${nf(offH, offH % 1 ? 2 : 0)} h`;
  $("#mediaStatus").innerHTML =
    `<b>${all.length} de ${mediaItems.length}</b> arquivo(s) colocados no mapa (${nPh} foto(s), ${nV} vídeo(s))` +
    (parts.length ? `: ${parts.join(", ")}.` : ".") + ` <span>(${fuso})</span>` +
    (un.length ? `<details><summary>${un.length} não pertencem a estes voos ou ficaram sem horário</summary>${un.map((m) => `${m.name}${m.failed ? " (não consegui ler)" : m.noTime ? " (sem horário e sem GPS)" : ""}`).join("<br>")}</details>` : "") +
    ` <button id="btnClearMedia" class="secondary small-btn" type="button">Limpar</button>`;
  $("#btnClearMedia").onclick = () => {
    mediaItems.forEach((m) => m.thumbUrl && URL.revokeObjectURL(m.thumbUrl));
    mediaItems = [];
    flights.forEach((f) => { f.mediaMatches = []; analyze(f, areas); });
    $("#mediaStatus").innerHTML = "";
    redrawAll();
  };
  redrawAll();
}

// ---------- offline ----------
if ("serviceWorker" in navigator) {
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  // Quando uma versão nova assume, recarrega uma vez para mostrar o app atualizado
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading || entries.length) return; // não recarrega no meio de um trabalho
    reloading = true;
    location.reload();
  });
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => {
    const check = () => reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
    check();
  }).catch(() => {});
}
