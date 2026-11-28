// Núcleo: converte os frames do dji-log-parser em um modelo de voo e exporta KML, GeoJSON e CSV.
// Sem dependência de DOM — roda no navegador e no Node (testes).
import { utmLabel, epsgSirgas } from "./geo.js";

const R_EARTH = 6371008.8;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;
const norm360 = (d) => ((d % 360) + 360) % 360;

export function haversine(lat1, lon1, lat2, lon2) {
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.sqrt(a));
}

const CARDINAIS = ["N", "NNE", "NE", "ENE", "L", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
export const cardinal = (deg) => CARDINAIS[Math.round(norm360(deg) / 22.5) % 16];

const validCoord = (lat, lon) =>
  Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 &&
  !(Math.abs(lat) < 1e-6 && Math.abs(lon) < 1e-6);

const MOVING = 0.3; // m/s — abaixo disso considera "parado" (sem sentido de deslocamento)

/**
 * Monta o modelo de voo.
 * @param {object} details  parser.details
 * @param {object[]} frames parser.frames(...)
 */
export function buildFlight(details, frames, fileName = "") {
  const pts = [];
  let lastT = null;
  for (const f of frames) {
    const o = f.osd;
    if (!validCoord(o.latitude, o.longitude)) continue;
    let t = Date.parse(f.custom?.dateTime);
    if (!(t > 946684800000)) t = null; // datas inválidas (1970) no início do log
    if (lastT !== null && t !== null && t === lastT && pts.length) {
      // mesmo instante: só aproveita eventos de câmera
      if (f.camera?.isPhoto) pts[pts.length - 1].photo = true;
      continue;
    }
    lastT = t;
    const vN = o.xSpeed || 0, vE = o.ySpeed || 0;
    const hSpeed = Math.hypot(vN, vE);
    pts.push({
      t,
      flyTime: o.flyTime,
      lat: o.latitude,
      lon: o.longitude,
      height: o.height,                  // m, relativo à decolagem
      vps: o.vpsHeight,
      hSpeed,                            // m/s
      vSpeed: -(o.zSpeed || 0),          // m/s, positivo = subindo (log usa NED)
      course: hSpeed >= MOVING ? norm360(toDeg(Math.atan2(vE, vN))) : null, // sentido do deslocamento
      heading: norm360(o.yaw || 0),      // para onde o nariz aponta
      gimbalPitch: f.gimbal?.pitch ?? null,
      gimbalYaw: f.gimbal ? norm360(f.gimbal.yaw) : null,
      battery: f.battery?.chargeLevel ?? null,
      gps: o.gpsNum,
      onGround: o.isOnGround,
      mode: typeof o.flycState === "string" ? o.flycState : "",
      photo: !!f.camera?.isPhoto,
      video: !!f.camera?.isVideo,
      homeLat: f.home?.latitude,
      homeLon: f.home?.longitude,
      homeAlt: f.home?.altitude,
      tip: f.app?.tip || "",
      warn: f.app?.warn || "",
    });
  }
  if (!pts.length) throw new Error("O log não contém posições de GPS válidas.");

  // Ponto de decolagem (home): o último home registrado válido, senão a primeira posição
  let home = null;
  for (const p of pts) if (validCoord(p.homeLat, p.homeLon)) { home = { lat: p.homeLat, lon: p.homeLon }; break; }
  if (!home || haversine(home.lat, home.lon, pts[0].lat, pts[0].lon) > 2000) home = { lat: pts[0].lat, lon: pts[0].lon };

  let dist = 0, maxDistHome = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    if (i) {
      const d = haversine(pts[i - 1].lat, pts[i - 1].lon, p.lat, p.lon);
      if (d < 200) dist += d; // descarta saltos de GPS
    }
    p.dist = dist;
    p.distHome = haversine(home.lat, home.lon, p.lat, p.lon);
    maxDistHome = Math.max(maxDistHome, p.distHome);
  }

  // Fotos
  const photos = pts.filter((p) => p.photo).map((p, i) => ({ ...p, n: i + 1, src: p }));

  // Vídeos: trechos contínuos com gravação ligada
  const videos = [];
  let cur = null;
  pts.forEach((p, i) => {
    if (p.video && !cur) cur = { start: i, end: i };
    else if (p.video && cur) cur.end = i;
    else if (!p.video && cur) { videos.push(cur); cur = null; }
  });
  if (cur) videos.push(cur);
  videos.forEach((v, i) => {
    v.n = i + 1;
    v.points = pts.slice(v.start, v.end + 1);
    const a = v.points[0], b = v.points[v.points.length - 1];
    v.duration = a.t && b.t ? (b.t - a.t) / 1000 : b.flyTime - a.flyTime;
  });

  const airborne = pts.filter((p) => !p.onGround);
  const startT = pts.find((p) => p.t)?.t ?? Date.parse(details?.startTime);
  const endT = [...pts].reverse().find((p) => p.t)?.t ?? null;
  const aircraft = details?.aircraftName && !/\./.test(details.aircraftName) ? details.aircraftName : "";
  return {
    fileName,
    product: typeof details?.productType === "string" ? details.productType : "",
    aircraft,
    aircraftSn: details?.aircraftSn || "",
    startT,
    endT,
    duration: startT && endT ? (endT - startT) / 1000 : pts[pts.length - 1].flyTime,
    home,
    points: pts,
    photos,
    videos,
    stats: {
      distance: dist,
      maxHeight: Math.max(...pts.map((p) => p.height)),
      maxHSpeed: Math.max(...pts.map((p) => p.hSpeed)),
      maxClimb: Math.max(0, ...pts.map((p) => p.vSpeed)),
      maxDescent: Math.max(0, ...pts.map((p) => -p.vSpeed)),
      maxDistHome,
      batteryStart: pts.find((p) => p.battery)?.battery ?? null,
      batteryEnd: [...pts].reverse().find((p) => p.battery)?.battery ?? null,
      airborneCount: airborne.length,
    },
  };
}

// ---------- formatação ----------
const nf = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toLocaleString("pt-BR", { minimumFractionDigits: d, maximumFractionDigits: d }));
export const fmt = { nf };

export function fmtTime(t, tz) {
  if (!t) return "—";
  return new Date(t).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: tz });
}
export function fmtDateTime(t, tz) {
  if (!t) return "—";
  return new Date(t).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "medium", timeZone: tz });
}
export function fmtDuration(s) {
  if (!Number.isFinite(s)) return "—";
  s = Math.round(s);
  const m = Math.floor(s / 60), r = s % 60;
  return m ? `${m} min ${String(r).padStart(2, "0")} s` : `${r} s`;
}
const pad = (n) => String(n).padStart(2, "0");

/** Nome-base de arquivo sem vírgulas, colchetes ou espaços. */
export function baseName(flight, tz) {
  const d = new Date(flight.startT || Date.now());
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(d).reduce((a, p) => ((a[p.type] = p.value), a), {});
  const prod = (flight.product || "").replace(/[^A-Za-z0-9]/g, "");
  return `Voo_${parts.year}-${parts.month}-${parts.day}_${parts.hour}h${parts.minute}${prod ? "_" + prod : ""}`;
}

// ---------- cores ----------
// Rampa azul → ciano → verde → amarelo → laranja → vermelho
const RAMP = ["#2c7bb6", "#00a6ca", "#00ccbc", "#90eb9d", "#ffff8c", "#f9d057", "#f29e2e", "#d7191c"];
export const RAMP_COLORS = RAMP;
const hexToKml = (hex, alpha = "ff") => {
  const h = hex.replace("#", "");
  return alpha + h.slice(4, 6) + h.slice(2, 4) + h.slice(0, 2);
};

export function colorScale(flight, by) {
  if (by === "none") return null;
  const key = by === "speed" ? "hSpeed" : "height";
  const vals = flight.points.map((p) => p[key]);
  const min = Math.min(0, ...vals), max = Math.max(...vals);
  const span = max - min || 1;
  const bins = RAMP.map((c, i) => ({ color: c, from: min + (span * i) / RAMP.length, to: min + (span * (i + 1)) / RAMP.length }));
  return {
    key, by, min, max, bins,
    unit: by === "speed" ? "km/h" : "m",
    conv: by === "speed" ? (v) => v * 3.6 : (v) => v,
    index: (v) => Math.min(RAMP.length - 1, Math.max(0, Math.floor(((v - min) / span) * RAMP.length))),
  };
}

/** Divide a trajetória em trechos contínuos da mesma faixa de cor. */
export function colorSegments(flight, scale) {
  const pts = flight.points;
  if (!scale) return [{ color: "#ff3b30", points: pts, bin: null }];
  const segs = [];
  let cur = null;
  for (const p of pts) {
    const b = scale.index(p[scale.key]);
    if (!cur || cur.bin !== b) {
      if (cur) cur.points.push(p); // fecha o trecho no ponto de transição (sem buracos)
      cur = { bin: b, color: RAMP[b], points: [p] };
      segs.push(cur);
    } else cur.points.push(p);
  }
  return segs;
}

/** Amostra pontos a cada `step` segundos (sempre inclui primeiro e último). */
export function samplePoints(flight, step) {
  const pts = flight.points;
  const out = [];
  let next = -Infinity;
  for (const p of pts) {
    const tt = p.t ? p.t / 1000 : p.flyTime;
    if (tt >= next) { out.push(p); next = tt + step; }
  }
  if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
  return out;
}

// ---------- altitude ----------
function altOf(p, opts) {
  if (opts.altitudeMode === "absolute") return (opts.groundElevation || 0) + p.height;
  if (opts.altitudeMode === "clampToGround") return 0;
  return Math.max(0, p.height);
}
const kmlAltMode = (opts) => (opts.altitudeMode === "absolute" ? "absolute" : opts.altitudeMode === "clampToGround" ? "clampToGround" : "relativeToGround");

// ---------- KML ----------
const semDesloc = (p) => (p.vSpeed > 0.3 ? "subindo na vertical" : p.vSpeed < -0.3 ? "descendo na vertical" : "parado (pairando)");
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const coord = (p, opts) => `${p.lon.toFixed(7)},${p.lat.toFixed(7)},${altOf(p, opts).toFixed(1)}`;
const iso = (t) => (t ? new Date(t).toISOString() : "");

function pointTable(p, flight, opts, extra = []) {
  const tz = opts.tz;
  const rows = [
    ...extra,
    ["Hora", fmtTime(p.t, tz)],
    ["Tempo de voo", fmtDuration(p.flyTime)],
    ["Altura (rel. decolagem)", `${nf(p.height)} m`],
    opts.altitudeMode === "absolute" && opts.groundElevation != null ? ["Altitude estimada", `${nf(opts.groundElevation + p.height, 0)} m`] : null,
    ["Velocidade horizontal", `${nf(p.hSpeed * 3.6)} km/h (${nf(p.hSpeed)} m/s)`],
    ["Velocidade vertical", `${p.vSpeed > 0.05 ? "subindo " : p.vSpeed < -0.05 ? "descendo " : ""}${nf(Math.abs(p.vSpeed))} m/s`],
    ["Sentido do deslocamento", p.course === null ? semDesloc(p) : `${nf(p.course, 0)}° (${cardinal(p.course)})`],
    ["Proa (nariz do drone)", `${nf(p.heading, 0)}° (${cardinal(p.heading)})`],
    p.gimbalPitch !== null ? ["Inclinação da câmera", `${nf(p.gimbalPitch, 0)}°`] : null,
    ["Distância da decolagem", `${nf(p.distHome, 0)} m`],
    ["Distância percorrida", `${nf(p.dist, 0)} m`],
    p.battery ? ["Bateria", `${p.battery}%`] : null,
    ["Satélites GPS", p.gps],
    ["Coordenadas", `${p.lat.toFixed(7)}, ${p.lon.toFixed(7)}`],
    p.utmE != null && flight.utm ? [`UTM SIRGAS 2000 ${utmLabel(flight.utm.zone, flight.utm.south)}`, `E ${nf(p.utmE, 1)} · N ${nf(p.utmN, 1)}`] : null,
    p.footprint ? ["Área no solo da foto", `${nf(p.footprint.area, 0)} m²${p.footprint.truncated ? " (foto oblíqua, recortada)" : ""}`] : null,
  ].filter(Boolean);
  return `<![CDATA[<table style="font-family:sans-serif;font-size:12px">${rows
    .map(([k, v]) => `<tr><td style="color:#666;padding-right:8px">${esc(k)}</td><td><b>${esc(v)}</b></td></tr>`)
    .join("")}</table>]]>`;
}

function mediaHtml(r) {
  if (!r || !r.href) return "";
  const m = r.media;
  const how = { disparo: "casada com o disparo registrado", "gravação": "casado com a gravação registrada", "trajetória": "posicionada pelo horário na trajetória", gps: "posicionada pelo GPS da própria foto", ordem: "casada pela ordem dos arquivos (sem horário no arquivo)" }[r.how] || "";
  const vid = m.kind === "video" ? `Vídeo ${esc(m.name)}${m.duration ? " — " + fmtDuration(m.duration) : ""}<br>` : "";
  const w = r.w && r.h && r.h > r.w ? 300 : 480;
  return `<a href="${r.href}"><img src="${r.href}" width="${w}" style="max-width:100%"></a><br><span style="font-size:11px;color:#666">${vid}${esc(m.name)} · ${how}</span><br>`;
}
const withMedia = (table, r) => (r && r.href ? table.replace("<![CDATA[", "<![CDATA[" + mediaHtml(r)) : table);
function mediaIconStyle(r, scale = 1.6) {
  return r && r.thumbHref ? `<Style><IconStyle><scale>${scale}</scale><Icon><href>${r.thumbHref}</href></Icon></IconStyle><LabelStyle><scale>0.7</scale></LabelStyle></Style>` : "";
}

const ICON_ARROW = "https://earth.google.com/images/kml-icons/track-directional/track-0.png";
const ICON_PHOTO = "https://maps.google.com/mapfiles/kml/shapes/camera.png";
const ICON_VIDEO = "https://maps.google.com/mapfiles/kml/shapes/movies.png";
const ICON_HOME = "https://maps.google.com/mapfiles/kml/paddle/H.png";
const ICON_LAND = "https://maps.google.com/mapfiles/kml/paddle/red-square.png";

function flightFolderKml(flight, opts, idx = 0) {
  const tz = opts.tz;
  const scale = colorScale(flight, opts.colorBy);
  const segs = colorSegments(flight, scale);
  const am = kmlAltMode(opts);
  const ext = opts.extrude ? "<extrude>1</extrude>" : "";
  const pre = `f${idx}`;
  const s = flight.stats;
  const title = `${flight.product || "Voo"} — ${fmtDateTime(flight.startT, tz)}`;

  const summary = `<![CDATA[<div style="font-family:sans-serif;font-size:12px">
<b>${esc(title)}</b><br>
Duração: ${fmtDuration(flight.duration)}<br>
Distância percorrida: ${nf(s.distance / 1000, 2)} km<br>
Altura máxima: ${nf(s.maxHeight)} m<br>
Velocidade máxima: ${nf(s.maxHSpeed * 3.6)} km/h<br>
Subida máx.: ${nf(s.maxClimb)} m/s — Descida máx.: ${nf(s.maxDescent)} m/s<br>
Afastamento máx. da decolagem: ${nf(s.maxDistHome, 0)} m<br>
Fotos: ${flight.photos.length} — Vídeos: ${flight.videos.length}<br>
${flight.analysis?.nPrints ? `Área fotografada: ${nf(flight.analysis.coverage.area / 1e4, 2)} ha<br>` : ""}
${flight.utm ? `Decolagem UTM SIRGAS 2000 ${utmLabel(flight.utm.zone, flight.utm.south)}${epsgSirgas(flight.utm.zone, flight.utm.south) ? " (EPSG " + epsgSirgas(flight.utm.zone, flight.utm.south) + ")" : ""}: E ${nf(flight.home.utmE, 1)} · N ${nf(flight.home.utmN, 1)}<br>` : ""}
${s.batteryStart ? `Bateria: ${s.batteryStart}% → ${s.batteryEnd}%<br>` : ""}
${flight.aircraftSn ? `S/N aeronave: ${esc(flight.aircraftSn)}<br>` : ""}
Arquivo: ${esc(flight.fileName)}
${scale ? `<br><br>Cores por ${scale.by === "speed" ? "velocidade" : "altura"}:<br>${scale.bins
      .map((b) => `<span style="background:${b.color}">&nbsp;&nbsp;&nbsp;&nbsp;</span> ${nf(scale.conv(b.from), 0)}–${nf(scale.conv(b.to), 0)} ${scale.unit}`)
      .join("<br>")}` : ""}
</div>]]>`;

  let k = `<Folder><name>${esc(title)}</name><open>1</open><description>${summary}</description>\n`;
  if (flight.startT && flight.endT) k += `<TimeSpan><begin>${iso(flight.startT)}</begin><end>${iso(flight.endT)}</end></TimeSpan>\n`;

  // Trajetória
  k += `<Folder><name>Trajetória</name>\n`;
  segs.forEach((sg, i) => {
    const label = scale ? `${nf(scale.conv(scale.bins[sg.bin].from), 0)}–${nf(scale.conv(scale.bins[sg.bin].to), 0)} ${scale.unit}` : "Trajetória";
    k += `<Placemark><name>${esc(label)}</name><styleUrl>#${pre}seg${sg.bin ?? "x"}</styleUrl><LineString><tessellate>1</tessellate>${ext}<altitudeMode>${am}</altitudeMode><coordinates>${sg.points.map((p) => coord(p, opts)).join(" ")}</coordinates></LineString></Placemark>\n`;
  });
  k += `</Folder>\n`;

  // Pontos de direção
  if (opts.sampleStep > 0) {
    const sp = samplePoints(flight, opts.sampleStep);
    k += `<Folder><name>Pontos (a cada ${opts.sampleStep} s) — altura, velocidade e sentido</name><visibility>${opts.showPoints ? 1 : 0}</visibility>\n`;
    for (const p of sp) {
      const dir = p.course ?? p.heading;
      k += `<Placemark><name></name><visibility>${opts.showPoints ? 1 : 0}</visibility>${p.t ? `<TimeStamp><when>${iso(p.t)}</when></TimeStamp>` : ""}<description>${pointTable(p, flight, opts)}</description><Style><IconStyle><scale>0.6</scale><heading>${dir.toFixed(0)}</heading><color>${p.course === null ? "ffaaaaaa" : "ffffffff"}</color><Icon><href>${ICON_ARROW}</href></Icon></IconStyle><LabelStyle><scale>0</scale></LabelStyle></Style><Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(p, opts)}</coordinates></Point></Placemark>\n`;
    }
    k += `</Folder>\n`;
  }

  // Fotos
  const matches = flight.mediaMatches || [];
  const byPhotoN = new Map(matches.filter((r) => r.photoN).map((r) => [r.photoN, r]));
  const extraPhotos = matches.filter((r) => !r.photoN && r.media.kind === "photo");
  if (flight.photos.length || extraPhotos.length) {
    k += `<Folder><name>Fotos (${flight.photos.length + extraPhotos.length})</name>\n`;
    for (const p of flight.photos) {
      const r = byPhotoN.get(p.n);
      const nm = `Foto ${String(p.n).padStart(2, "0")} — ${fmtTime(p.t, tz)}${r ? " — " + r.media.name : ""}`;
      k += `<Placemark><name>${esc(nm)}</name>${p.t ? `<TimeStamp><when>${iso(p.t)}</when></TimeStamp>` : ""}<description>${withMedia(pointTable(p, flight, opts, [["Foto", `nº ${p.n} do voo`]]), r)}</description>${r && r.thumbHref ? mediaIconStyle(r) : `<styleUrl>#${pre}photo</styleUrl>`}<Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(p, opts)}</coordinates></Point></Placemark>\n`;
    }
    for (const r of extraPhotos) {
      const p = r.point;
      k += `<Placemark><name>${esc(r.media.name)}${p.t ? " — " + fmtTime(p.t, tz) : ""}</name>${p.t ? `<TimeStamp><when>${iso(p.t)}</when></TimeStamp>` : ""}<description>${withMedia(pointTable(p, flight, opts), r)}</description>${r.thumbHref ? mediaIconStyle(r) : `<styleUrl>#${pre}photo</styleUrl>`}<Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(p, opts)}</coordinates></Point></Placemark>\n`;
    }
    k += `</Folder>\n`;
  }

  // Vídeos
  const byVideoN = new Map(matches.filter((r) => r.videoN).map((r) => [r.videoN, r]));
  const extraVideos = matches.filter((r) => !r.videoN && r.media.kind === "video");
  if (flight.videos.length || extraVideos.length) {
    k += `<Folder><name>Vídeos (${flight.videos.length + extraVideos.length})</name>\n`;
    for (const r of extraVideos) {
      const p = r.point;
      k += `<Placemark><name>${esc(r.media.name)}${p.t ? " — " + fmtTime(p.t, tz) : ""}</name><description>${withMedia(pointTable(p, flight, opts), r)}</description>${r.thumbHref ? mediaIconStyle(r) : `<styleUrl>#${pre}video</styleUrl>`}<Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(p, opts)}</coordinates></Point></Placemark>\n`;
    }
    for (const v of flight.videos) {
      const a = v.points[0], b = v.points[v.points.length - 1];
      const r = byVideoN.get(v.n);
      const info = [["Vídeo", `nº ${v.n} — duração ${fmtDuration(v.duration)}`], ["Fim às", fmtTime(b.t, tz)]];
      k += `<Placemark><name>Vídeo ${v.n} — início ${fmtTime(a.t, tz)}${r ? " — " + esc(r.media.name) : ""}</name>${a.t ? `<TimeStamp><when>${iso(a.t)}</when></TimeStamp>` : ""}<description>${withMedia(pointTable(a, flight, opts, info), r)}</description>${r && r.thumbHref ? mediaIconStyle(r) : `<styleUrl>#${pre}video</styleUrl>`}<Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(a, opts)}</coordinates></Point></Placemark>\n`;
      k += `<Placemark><name>Vídeo ${v.n} — fim ${fmtTime(b.t, tz)}</name><description>${pointTable(b, flight, opts, info)}</description><styleUrl>#${pre}videoEnd</styleUrl><Point><altitudeMode>${am}</altitudeMode><coordinates>${coord(b, opts)}</coordinates></Point></Placemark>\n`;
      k += `<Placemark><name>Vídeo ${v.n} — trecho gravado (${fmtDuration(v.duration)})</name><styleUrl>#${pre}videoLine</styleUrl><LineString><tessellate>1</tessellate><altitudeMode>${am}</altitudeMode><coordinates>${v.points.map((p) => coord(p, opts)).join(" ")}</coordinates></LineString></Placemark>\n`;
    }
    k += `</Folder>\n`;
  }

  // Área fotografada e áreas de referência
  const an = flight.analysis;
  if (an && opts.footprints !== false && an.nPrints) {
    k += `<Folder><name>Área fotografada (${an.nPrints} fotos · ${nf(an.coverage.area / 1e4, 2)} ha)</name><description><![CDATA[<div style="font-family:sans-serif;font-size:12px">Área no solo de cada foto, calculada pela altura, inclinação e direção da câmera e pelo ângulo de visão (${esc(an.shots.find((x) => x.fov)?.fov.src || "")}). Supõe terreno plano no nível da decolagem.<br>${an.basis === "verticais" ? `Área coberta pelas ${an.nVertical} foto(s) verticais/quase verticais (câmera a −45° ou mais): <b>${nf(an.coverage.area / 1e4, 2)} ha</b>` : `Nenhuma foto vertical; área coberta pelas fotos oblíquas (recortadas a ~8× a altura): <b>${nf(an.coverage.area / 1e4, 2)} ha</b>`} · sobreposição: ${nf(an.coverage.overlap2 * 100, 0)}% da área coberta aparece em 2 ou mais fotos.${an.coverageAll > an.coverage.area ? `<br>Incluindo as fotos oblíquas: ${nf(an.coverageAll / 1e4, 2)} ha.` : ""}</div>]]></description><visibility>${opts.showFootprints === false ? 0 : 1}</visibility>\n`;
    for (const sh of an.shots) {
      const fp = sh.footprint;
      if (!fp) continue;
      const ring = [...fp.cornersLL, fp.cornersLL[0]].map((c) => `${c.lon.toFixed(7)},${c.lat.toFixed(7)},0`).join(" ");
      k += `<Placemark><name>${esc(sh.label)} — ${nf(fp.area, 0)} m²</name><visibility>${opts.showFootprints === false ? 0 : 1}</visibility><styleUrl>#${pre}fp${fp.truncated ? "t" : ""}</styleUrl><Polygon><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><outerBoundaryIs><LinearRing><coordinates>${ring}</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>\n`;
    }
    k += `</Folder>\n`;
  }
  if (an && an.areasLL.length) {
    k += `<Folder><name>Áreas de referência</name>\n`;
    an.areasLL.forEach((a, i) => {
      const st = an.coverage.areas[i];
      const ringTxt = (r) => [...r, r[0]].map(([x, y]) => `${x.toFixed(7)},${y.toFixed(7)},0`).join(" ");
      const desc = `<![CDATA[<div style="font-family:sans-serif;font-size:12px"><b>${esc(a.name)}</b><br>Área: ${nf(st.area / 1e4, 2)} ha<br>Coberta pelas fotos: ${nf(st.covered / 1e4, 2)} ha (${nf(st.pct * 100, 1)}%)<br>Fotos dentro: ${st.photosIn} · fora: ${st.photosOut}</div>]]>`;
      k += `<Placemark><name>${esc(a.name)} — ${nf(st.area / 1e4, 2)} ha · ${nf(st.pct * 100, 0)}% fotografada</name><description>${desc}</description><styleUrl>#${pre}area</styleUrl><Polygon><tessellate>1</tessellate><altitudeMode>clampToGround</altitudeMode><outerBoundaryIs><LinearRing><coordinates>${ringTxt(a.outer)}</coordinates></LinearRing></outerBoundaryIs>${(a.holes || []).map((h) => `<innerBoundaryIs><LinearRing><coordinates>${ringTxt(h)}</coordinates></LinearRing></innerBoundaryIs>`).join("")}</Polygon></Placemark>\n`;
    });
    k += `</Folder>\n`;
  }

  // Decolagem e pouso
  const first = flight.points[0], last = flight.points[flight.points.length - 1];
  k += `<Placemark><name>Decolagem ${fmtTime(first.t, tz)}</name><description>${pointTable(first, flight, opts)}</description><styleUrl>#${pre}home</styleUrl><Point><coordinates>${flight.home.lon.toFixed(7)},${flight.home.lat.toFixed(7)},0</coordinates></Point></Placemark>\n`;
  k += `<Placemark><name>Fim ${fmtTime(last.t, tz)}</name><description>${pointTable(last, flight, opts)}</description><styleUrl>#${pre}land</styleUrl><Point><coordinates>${last.lon.toFixed(7)},${last.lat.toFixed(7)},0</coordinates></Point></Placemark>\n`;
  k += `</Folder>\n`;

  // estilos deste voo
  let st = RAMP.map((c, i) => `<Style id="${pre}seg${i}"><LineStyle><color>${hexToKml(c)}</color><width>4</width></LineStyle><PolyStyle><color>${hexToKml(c, "40")}</color></PolyStyle></Style>`).join("\n");
  st += `\n<Style id="${pre}segx"><LineStyle><color>${hexToKml("#ff3b30")}</color><width>4</width></LineStyle><PolyStyle><color>${hexToKml("#ff3b30", "40")}</color></PolyStyle></Style>`;
  st += `\n<Style id="${pre}photo"><IconStyle><scale>1.0</scale><color>ff00d7ff</color><Icon><href>${ICON_PHOTO}</href></Icon></IconStyle><LabelStyle><scale>0.7</scale></LabelStyle></Style>`;
  st += `\n<Style id="${pre}video"><IconStyle><scale>1.0</scale><color>ff3c14dc</color><Icon><href>${ICON_VIDEO}</href></Icon></IconStyle><LabelStyle><scale>0.7</scale></LabelStyle></Style>`;
  st += `\n<Style id="${pre}videoEnd"><IconStyle><scale>0.7</scale><color>ff3c14dc</color><Icon><href>${ICON_VIDEO}</href></Icon></IconStyle><LabelStyle><scale>0.6</scale></LabelStyle></Style>`;
  st += `\n<Style id="${pre}videoLine"><LineStyle><color>c0ff00ff</color><width>9</width></LineStyle></Style>`;
  st += `\n<Style id="${pre}fp"><LineStyle><color>ff00d7ff</color><width>1.5</width></LineStyle><PolyStyle><color>3300d7ff</color></PolyStyle></Style>`;
  st += `\n<Style id="${pre}fpt"><LineStyle><color>ff0080ff</color><width>1.5</width></LineStyle><PolyStyle><color>220080ff</color></PolyStyle></Style>`;
  st += `\n<Style id="${pre}area"><LineStyle><color>ffffffff</color><width>3</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>`;
  st += `\n<Style id="${pre}home"><IconStyle><Icon><href>${ICON_HOME}</href></Icon><hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/></IconStyle></Style>`;
  st += `\n<Style id="${pre}land"><IconStyle><Icon><href>${ICON_LAND}</href></Icon><hotSpot x="0.5" y="0" xunits="fraction" yunits="fraction"/></IconStyle></Style>`;
  return { folder: k, styles: st };
}

export function toKML(flights, opts) {
  const list = Array.isArray(flights) ? flights : [flights];
  const parts = list.map((f, i) => flightFolderKml(f, { ...opts, groundElevation: f.groundElevation ?? opts.groundElevation }, i));
  const name = list.length === 1 ? baseName(list[0], opts.tz) : `Voos_${list.length}`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>
<name>${esc(name)}</name>
<open>1</open>
${parts.map((p) => p.styles).join("\n")}
${parts.map((p) => p.folder).join("\n")}
</Document>
</kml>
`;
}

// ---------- GeoJSON (simplestyle: lido pelo Guru Maps, geojson.io etc.) ----------
export function toGeoJSON(flights, opts) {
  const list = Array.isArray(flights) ? flights : [flights];
  const features = [];
  const ptProps = (p) => ({
    hora: fmtTime(p.t, opts.tz),
    altura_m: +p.height.toFixed(1),
    vel_h_kmh: +(p.hSpeed * 3.6).toFixed(1),
    vel_v_ms: +p.vSpeed.toFixed(1),
    sentido_graus: p.course === null ? null : Math.round(p.course),
    sentido: p.course === null ? semDesloc(p) : cardinal(p.course),
    proa_graus: Math.round(p.heading),
    camera_inclinacao: p.gimbalPitch === null ? null : Math.round(p.gimbalPitch),
    dist_decolagem_m: Math.round(p.distHome),
    ...(p.utmE != null ? { utm_e: +p.utmE.toFixed(2), utm_n: +p.utmN.toFixed(2) } : {}),
    ...(p.footprint ? { area_foto_m2: Math.round(p.footprint.area) } : {}),
  });
  const c3 = (p, f) => [+p.lon.toFixed(7), +p.lat.toFixed(7), +altOf(p, { ...opts, groundElevation: f.groundElevation }).toFixed(1)];
  for (const f of list) {
    const scale = colorScale(f, opts.colorBy);
    for (const sg of colorSegments(f, scale)) {
      features.push({
        type: "Feature",
        properties: {
          name: scale ? `${nf(scale.conv(scale.bins[sg.bin].from), 0)}–${nf(scale.conv(scale.bins[sg.bin].to), 0)} ${scale.unit}` : "Trajetória",
          voo: baseName(f, opts.tz), stroke: sg.color, "stroke-width": 4, "stroke-opacity": 1,
        },
        geometry: { type: "LineString", coordinates: sg.points.map((p) => c3(p, f)) },
      });
    }
    for (const p of f.photos)
      features.push({ type: "Feature", properties: { name: `Foto ${String(p.n).padStart(2, "0")} — ${fmtTime(p.t, opts.tz)}`, tipo: "foto", "marker-color": "#ffd700", "marker-symbol": "camera", ...ptProps(p) }, geometry: { type: "Point", coordinates: c3(p, f) } });
    for (const v of f.videos) {
      const a = v.points[0];
      features.push({ type: "Feature", properties: { name: `Vídeo ${v.n} — ${fmtTime(a.t, opts.tz)} (${fmtDuration(v.duration)})`, tipo: "video", "marker-color": "#dc143c", "marker-symbol": "cinema", ...ptProps(a) }, geometry: { type: "Point", coordinates: c3(a, f) } });
      features.push({ type: "Feature", properties: { name: `Vídeo ${v.n} — trecho gravado`, tipo: "video_trecho", stroke: "#ff00ff", "stroke-width": 8, "stroke-opacity": 0.75 }, geometry: { type: "LineString", coordinates: v.points.map((p) => c3(p, f)) } });
    }
    if (opts.sampleStep > 0 && opts.showPoints)
      for (const p of samplePoints(f, opts.sampleStep))
        features.push({ type: "Feature", properties: { name: `${fmtTime(p.t, opts.tz)} — ${nf(p.height, 0)} m — ${nf(p.hSpeed * 3.6, 0)} km/h`, tipo: "ponto", "marker-color": "#888888", "marker-size": "small", ...ptProps(p) }, geometry: { type: "Point", coordinates: c3(p, f) } });
    const an = f.analysis;
    if (an && opts.footprints !== false)
      for (const sh of an.shots) if (sh.footprint)
        features.push({ type: "Feature", properties: { name: `${sh.label} — área no solo ${Math.round(sh.footprint.area)} m²`, tipo: "area_foto", stroke: "#ffd700", "stroke-width": 1, fill: "#ffd700", "fill-opacity": 0.2 }, geometry: { type: "Polygon", coordinates: [[...sh.footprint.cornersLL, sh.footprint.cornersLL[0]].map((c) => [+c.lon.toFixed(7), +c.lat.toFixed(7)])] } });
    if (an) an.areasLL.forEach((a, i) => features.push({ type: "Feature", properties: { name: a.name, tipo: "area_referencia", area_ha: +(an.coverage.areas[i].area / 1e4).toFixed(4), fotografada_pct: +(an.coverage.areas[i].pct * 100).toFixed(1), stroke: "#ffffff", "stroke-width": 3, "fill-opacity": 0 }, geometry: { type: "Polygon", coordinates: [[...a.outer, a.outer[0]], ...(a.holes || []).map((h) => [...h, h[0]])] } }));
    features.push({ type: "Feature", properties: { name: `Decolagem ${fmtTime(f.points[0].t, opts.tz)}`, tipo: "decolagem", "marker-color": "#1e90ff", "marker-symbol": "heliport" }, geometry: { type: "Point", coordinates: [f.home.lon, f.home.lat] } });
  }
  return JSON.stringify({ type: "FeatureCollection", features }, null, 1);
}

// ---------- CSV (Excel pt-BR: separador ;) ----------
export function toCSV(flight, opts) {
  const zl = flight.utm ? utmLabel(flight.utm.zone, flight.utm.south) : "";
  const head = ["hora", "tempo_voo_s", "latitude", "longitude", `utm_e_${zl}`, `utm_n_${zl}`, "altura_m", "vel_horizontal_kmh", "vel_vertical_ms", "sentido_graus", "sentido", "proa_graus", "camera_inclinacao", "dist_decolagem_m", "dist_percorrida_m", "bateria", "satelites", "foto", "area_foto_m2", "gravando_video"];
  const n = (v, d) => (v === null || v === undefined || !Number.isFinite(v) ? "" : v.toFixed(d).replace(".", ","));
  const step = opts.csvStep ?? 1;
  const rows = (step > 0 ? samplePoints(flight, step) : flight.points);
  // garante que todas as fotos apareçam
  const set = new Set(rows);
  flight.points.forEach((p) => { if (p.photo && !set.has(p)) set.add(p); });
  const all = [...set].sort((a, b) => a.flyTime - b.flyTime || (a.t ?? 0) - (b.t ?? 0));
  const lines = [head.join(";")];
  for (const p of all)
    lines.push([fmtTime(p.t, opts.tz), n(p.flyTime, 1), p.lat.toFixed(7).replace(".", ","), p.lon.toFixed(7).replace(".", ","), n(p.utmE, 2), n(p.utmN, 2), n(p.height, 1), n(p.hSpeed * 3.6, 1), n(p.vSpeed, 1), p.course === null ? "" : Math.round(p.course), p.course === null ? semDesloc(p) : cardinal(p.course), Math.round(p.heading), n(p.gimbalPitch, 0), Math.round(p.distHome), Math.round(p.dist), p.battery ?? "", p.gps ?? "", p.photo ? "sim" : "", p.footprint ? Math.round(p.footprint.area) : "", p.video ? "sim" : ""].join(";"));
  return "﻿" + lines.join("\r\n");
}
