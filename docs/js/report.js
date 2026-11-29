// Relatório do voo em PDF (A4), gerado no próprio aparelho com jsPDF.
import { fmtTime, fmtDateTime, fmtDuration, fmt, cardinal, colorScale, colorSegments } from "./flight.js";
import { utmLabel, epsgSirgas } from "./geo.js";

const nf = fmt.nf;
const MM = { W: 210, H: 297, M: 14 };

function loadJsPDF() {
  if (window.jspdf?.jsPDF) return Promise.resolve(window.jspdf.jsPDF);
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = new URL("../vendor/jspdf.umd.min.js", import.meta.url).href;
    s.onload = () => (window.jspdf?.jsPDF ? res(window.jspdf.jsPDF) : rej(new Error("jsPDF não carregou")));
    s.onerror = () => rej(new Error("Não consegui carregar o gerador de PDF."));
    document.head.appendChild(s);
  });
}

// ---------- mapa (Web Mercator + imagem de satélite) ----------
const TILE = 256;
const wx = (lon, z) => ((lon + 180) / 360) * TILE * 2 ** z;
const wy = (lat, z) => { const s = Math.sin((lat * Math.PI) / 180); return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z; };

async function fetchTile(z, x, y) {
  const url = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  const ctl = new AbortController();
  const tm = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { mode: "cors", signal: ctl.signal });
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch { return null; } finally { clearTimeout(tm); }
}

export async function renderMap(flight, opt, wPx, hPx) {
  const an = flight.analysis;
  // limites: trajetória, áreas de referência e áreas de fotos não recortadas
  const ll = flight.points.map((p) => [p.lat, p.lon]);
  an?.areasLL.forEach((a) => a.outer.forEach(([x, y]) => ll.push([y, x])));
  if (opt.footprints) an?.shots.forEach((s) => s.footprint && !s.footprint.truncated && s.footprint.cornersLL.forEach((c) => ll.push([c.lat, c.lon])));
  let lat0 = Infinity, lat1 = -Infinity, lon0 = Infinity, lon1 = -Infinity;
  for (const [a, b] of ll) { lat0 = Math.min(lat0, a); lat1 = Math.max(lat1, a); lon0 = Math.min(lon0, b); lon1 = Math.max(lon1, b); }
  const pad = 0.12;
  let z = 19;
  for (; z > 3; z--) {
    const w = wx(lon1, z) - wx(lon0, z), h = wy(lat0, z) - wy(lat1, z);
    if (w <= wPx * (1 - 2 * pad) && h <= hPx * (1 - 2 * pad)) break;
  }
  const cx = (wx(lon0, z) + wx(lon1, z)) / 2, cy = (wy(lat0, z) + wy(lat1, z)) / 2;
  const ox = cx - wPx / 2, oy = cy - hPx / 2;
  const P = (lat, lon) => [wx(lon, z) - ox, wy(lat, z) - oy];

  const c = document.createElement("canvas");
  c.width = wPx; c.height = hPx;
  const g = c.getContext("2d");
  g.fillStyle = "#d9dde2"; g.fillRect(0, 0, wPx, hPx);

  // imagem de satélite
  let tilesOk = 0, tilesAll = 0;
  const tx0 = Math.floor(ox / TILE), tx1 = Math.floor((ox + wPx) / TILE), ty0 = Math.floor(oy / TILE), ty1 = Math.floor((oy + hPx) / TILE);
  const jobs = [];
  for (let tx = tx0; tx <= tx1; tx++) for (let ty = ty0; ty <= ty1; ty++) {
    tilesAll++;
    jobs.push(fetchTile(z, tx, ty).then((img) => { if (img) { g.drawImage(img, tx * TILE - ox, ty * TILE - oy, TILE, TILE); tilesOk++; img.close?.(); } }));
  }
  await Promise.all(jobs);
  if (!tilesOk) {
    g.fillStyle = "#555"; g.font = "28px sans-serif"; g.textAlign = "center";
    g.fillText("Imagem de satélite indisponível (sem internet)", wPx / 2, 40);
  }
  const k = wPx / 900; // escala de traço

  // áreas de referência
  an?.areasLL.forEach((a) => {
    for (const ring of [a.outer, ...(a.holes || [])]) {
      g.beginPath();
      ring.forEach(([x, y], i) => { const [px, py] = P(y, x); i ? g.lineTo(px, py) : g.moveTo(px, py); });
      g.closePath();
      g.lineWidth = 7 * k; g.strokeStyle = "rgba(0,0,0,.55)"; g.stroke();
      g.setLineDash([14 * k, 8 * k]); g.lineWidth = 3.5 * k; g.strokeStyle = "#fff"; g.stroke(); g.setLineDash([]);
    }
  });
  // área de cada foto
  if (opt.footprints && an) for (const s of an.shots) if (s.footprint) {
    g.beginPath();
    s.footprint.cornersLL.forEach((cc, i) => { const [px, py] = P(cc.lat, cc.lon); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.closePath();
    g.fillStyle = s.footprint.truncated ? "rgba(255,128,0,.10)" : "rgba(255,215,0,.16)"; g.fill();
    g.lineWidth = 1.2 * k; g.strokeStyle = s.footprint.truncated ? "rgba(255,128,0,.8)" : "rgba(255,215,0,.9)"; g.stroke();
  }
  // trechos de vídeo
  for (const v of flight.videos) {
    g.beginPath(); v.points.forEach((p, i) => { const [px, py] = P(p.lat, p.lon); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.lineWidth = 12 * k; g.strokeStyle = "rgba(255,0,255,.45)"; g.lineCap = "round"; g.stroke();
  }
  // trajetória colorida
  const scale = colorScale(flight, opt.colorBy);
  for (const sg of colorSegments(flight, scale)) {
    g.beginPath(); sg.points.forEach((p, i) => { const [px, py] = P(p.lat, p.lon); i ? g.lineTo(px, py) : g.moveTo(px, py); });
    g.lineJoin = "round"; g.lineCap = "round";
    g.lineWidth = 7 * k; g.strokeStyle = "rgba(0,0,0,.5)"; g.stroke();
    g.lineWidth = 4.5 * k; g.strokeStyle = sg.color; g.stroke();
  }
  // fotos numeradas
  g.font = `bold ${13 * k}px sans-serif`; g.textAlign = "center"; g.textBaseline = "middle";
  const shots = an?.shots || flight.photos.map((p) => ({ p, n: p.n }));
  for (const s of shots) {
    const [px, py] = P(s.p.lat, s.p.lon);
    g.beginPath(); g.arc(px, py, 10 * k, 0, 2 * Math.PI); g.fillStyle = "#ffd700"; g.fill(); g.lineWidth = 2 * k; g.strokeStyle = "#000"; g.stroke();
    g.fillStyle = "#000"; g.fillText(s.n != null ? String(s.n) : "•", px, py + 0.5 * k);
  }
  // decolagem
  { const [px, py] = P(flight.home.lat, flight.home.lon);
    g.beginPath(); g.arc(px, py, 13 * k, 0, 2 * Math.PI); g.fillStyle = "#2f9bff"; g.fill(); g.lineWidth = 2.5 * k; g.strokeStyle = "#fff"; g.stroke();
    g.fillStyle = "#fff"; g.font = `bold ${15 * k}px sans-serif`; g.fillText("H", px, py + 0.5 * k); }

  // seta do norte
  { const x = wPx - 45 * k, y = 55 * k;
    g.fillStyle = "rgba(255,255,255,.85)"; g.beginPath(); g.arc(x, y, 30 * k, 0, 2 * Math.PI); g.fill();
    g.fillStyle = "#000"; g.beginPath(); g.moveTo(x, y - 22 * k); g.lineTo(x + 10 * k, y + 8 * k); g.lineTo(x, y + 2 * k); g.lineTo(x - 10 * k, y + 8 * k); g.closePath(); g.fill();
    g.font = `bold ${13 * k}px sans-serif`; g.fillText("N", x, y + 18 * k); }
  // escala gráfica
  const mpp = (156543.03392 * Math.cos(((lat0 + lat1) / 2) * Math.PI / 180)) / 2 ** z;
  { const target = (wPx * 0.22) * mpp;
    const pow = 10 ** Math.floor(Math.log10(target));
    const step = [1, 2, 5, 10].map((m) => m * pow).filter((v) => v <= target).pop() || pow;
    const len = step / mpp, x = 20 * k, y = hPx - 26 * k;
    g.fillStyle = "rgba(255,255,255,.85)"; g.fillRect(x - 8 * k, y - 22 * k, len + 16 * k + 40 * k, 34 * k);
    g.fillStyle = "#000"; g.fillRect(x, y, len, 5 * k);
    g.fillStyle = "#fff"; g.fillRect(x + len / 2, y + 1 * k, len / 2 - 1 * k, 3 * k);
    g.fillStyle = "#000"; g.font = `${12 * k}px sans-serif`; g.textAlign = "left"; g.textBaseline = "alphabetic";
    g.fillText(step >= 1000 ? `${step / 1000} km` : `${step} m`, x + len + 6 * k, y + 6 * k); g.fillText("0", x - 2 * k, y - 6 * k); }
  // créditos
  g.font = `${10 * k}px sans-serif`; g.textAlign = "right"; g.fillStyle = "rgba(255,255,255,.9)";
  g.fillText(tilesOk ? "Imagem: Esri World Imagery" : "", wPx - 8 * k, hPx - 8 * k);

  const jpg = c.toDataURL("image/jpeg", 0.85);
  c.width = c.height = 0;
  return { jpg, scale, tilesOk, tilesAll, z, mpp };
}

// ---------- utilidades de layout ----------
function makeDoc(jsPDF) {
  const doc = new jsPDF({ unit: "mm", format: "a4", compress: true });
  let y = MM.M;
  const api = {
    doc,
    get y() { return y; }, set y(v) { y = v; },
    need(h) { if (y + h > MM.H - MM.M - 8) { doc.addPage(); y = MM.M; return true; } return false; },
    h1(t, keep = 0) { api.need(12 + keep); doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.setTextColor(20); doc.text(t, MM.M, y + 5); y += 8; doc.setDrawColor(47, 155, 255); doc.setLineWidth(0.6); doc.line(MM.M, y, MM.W - MM.M, y); y += 4; },
    p(t, size = 9, color = 60) { doc.setFont("helvetica", "normal"); doc.setFontSize(size); doc.setTextColor(color); const lines = doc.splitTextToSize(t, MM.W - 2 * MM.M); for (const l of lines) { api.need(size * 0.45); doc.text(l, MM.M, y + size * 0.35); y += size * 0.45; } y += 1.5; },
    kv(rows, col = 62) {
      doc.setFontSize(9);
      for (const [k, v] of rows) {
        doc.setFont("helvetica", "bold");
        const lines = doc.splitTextToSize(String(v), MM.W - 2 * MM.M - col);
        doc.setFont("helvetica", "normal");
        const klines = doc.splitTextToSize(String(k), col - 3);
        const h = Math.max(lines.length, klines.length, 1) * 4.2 + 1.2;
        api.need(h);
        doc.setFont("helvetica", "normal"); doc.setTextColor(110); doc.text(klines, MM.M, y + 3.3);
        doc.setFont("helvetica", "bold"); doc.setTextColor(25); doc.text(lines, MM.M + col, y + 3.3);
        doc.setDrawColor(225); doc.setLineWidth(0.2); doc.line(MM.M, y + h, MM.W - MM.M, y + h);
        y += h;
      }
      y += 3;
    },
    table(cols, rows, opt = {}) {
      const W = MM.W - 2 * MM.M;
      const tot = cols.reduce((a, c) => a + c.w, 0);
      const ws = cols.map((c) => (c.w / tot) * W);
      const fs = opt.fontSize || 7.6;
      const head = () => {
        doc.setFillColor(36, 49, 66); doc.rect(MM.M, y, W, 6, "F");
        doc.setFont("helvetica", "bold"); doc.setFontSize(fs); doc.setTextColor(255);
        let x = MM.M; cols.forEach((c, i) => { doc.text(c.t, c.right ? x + ws[i] - 1.2 : x + 1.2, y + 4.1, { align: c.right ? "right" : "left" }); x += ws[i]; });
        y += 6;
      };
      api.need(12); head();
      rows.forEach((r, ri) => {
        doc.setFont("helvetica", "normal"); doc.setFontSize(fs);
        const cells = r.map((v, i) => doc.splitTextToSize(String(v ?? "—"), ws[i] - 2.4));
        const h = Math.max(...cells.map((c) => c.length)) * fs * 0.42 + 2.2;
        if (api.need(h)) head();
        if (ri % 2) { doc.setFillColor(243, 245, 248); doc.rect(MM.M, y, W, h, "F"); }
        doc.setTextColor(30);
        let x = MM.M;
        cells.forEach((c, i) => { doc.text(c, cols[i].right ? x + ws[i] - 1.2 : x + 1.2, y + fs * 0.42 + 0.4, { align: cols[i].right ? "right" : "left" }); x += ws[i]; });
        y += h;
      });
      y += 4;
    },
  };
  return api;
}

function profileChart(R, flight) {
  const doc = R.doc;
  const x0 = MM.M + 10, w = MM.W - 2 * MM.M - 12, h = 38;
  R.need(h + 12);
  const y0 = R.y + 2;
  const pts = flight.points.filter((p) => p.t);
  if (pts.length < 2) return;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const hMax = Math.max(5, ...pts.map((p) => p.height));
  const top = Math.ceil(hMax / 10) * 10;
  const X = (t) => x0 + ((t - t0) / (t1 - t0)) * w;
  const Y = (v) => y0 + h - (Math.max(0, v) / top) * h;
  doc.setDrawColor(200); doc.setLineWidth(0.15);
  doc.setFont("helvetica", "normal"); doc.setFontSize(6.5); doc.setTextColor(120);
  for (let i = 0; i <= 4; i++) { const v = (top / 4) * i; doc.line(x0, Y(v), x0 + w, Y(v)); doc.text(`${nf(v, 0)} m`, x0 - 1.5, Y(v) + 1, { align: "right" }); }
  // trechos de vídeo
  doc.setFillColor(255, 205, 255);
  for (const v of flight.videos) { const a = v.points[0].t, b = v.points.at(-1).t; if (a && b) doc.rect(X(a), y0, Math.max(0.4, X(b) - X(a)), h, "F"); }
  // altura
  doc.setDrawColor(47, 123, 182); doc.setLineWidth(0.5);
  const step = Math.max(1, Math.floor(pts.length / 600));
  for (let i = step; i < pts.length; i += step) doc.line(X(pts[i - step].t), Y(pts[i - step].height), X(pts[i].t), Y(pts[i].height));
  // fotos
  doc.setFillColor(255, 200, 0); doc.setDrawColor(0); doc.setLineWidth(0.15);
  for (const p of flight.photos) if (p.t) doc.circle(X(p.t), Y(p.height), 0.9, "FD");
  // eixo de tempo
  doc.setTextColor(120);
  for (let i = 0; i <= 4; i++) { const t = t0 + ((t1 - t0) / 4) * i; doc.text(fmtTime(t, R.tz).slice(0, 5), X(t), y0 + h + 3.5, { align: "center" }); }
  doc.setFontSize(7); doc.setTextColor(90);
  doc.text("Altura acima da decolagem ao longo do voo · pontos amarelos: fotos · faixas rosadas: gravação de vídeo", x0, y0 + h + 8);
  R.y = y0 + h + 11;
}

// ---------- relatório ----------
/** Conteúdo do relatório, comum ao PDF e ao Word. */
export function reportContent(flight, opt, mapScale) {
  const an = flight.analysis;
  const s = flight.stats;
  const tz = opt.tz;
  const zl = flight.utm ? utmLabel(flight.utm.zone, flight.utm.south) : "";
  const epsg = flight.utm ? epsgSirgas(flight.utm.zone, flight.utm.south) : null;
  const C = { zl, epsg };

  C.kicker = "RELATÓRIO DE VOO — AERONAVE REMOTAMENTE PILOTADA";
  C.title = `${flight.product || "Drone DJI"} — ${fmtDateTime(flight.startT, tz)}`;
  C.subtitle = `Registro de voo: ${flight.fileName}`;

  C.legend = [];
  if (mapScale) C.legend.push({ rgb: [44, 123, 182], kind: "box", label: `trajetória (cor = ${mapScale.by === "speed" ? "velocidade" : "altura"}: azul ${nf(mapScale.conv(mapScale.min), 0)} a vermelho ${nf(mapScale.conv(mapScale.max), 0)} ${mapScale.unit})` });
  C.legend.push({ rgb: [255, 215, 0], kind: "circle", label: "fotos (nº)" });
  if (opt.footprints && an?.nPrints) C.legend.push({ rgb: [255, 225, 120], kind: "box", label: "área no solo das fotos" });
  if (flight.videos.length) C.legend.push({ rgb: [255, 130, 255], kind: "box", label: "vídeo" });
  if (an?.areasLL.length) C.legend.push({ rgb: [90, 90, 90], kind: "dash", label: "área de referência" });
  C.legend.push({ rgb: [47, 155, 255], kind: "circle", label: "H decolagem" });

  C.summary = [
    ["Data e horário", `${fmtDateTime(flight.startT, tz)} a ${fmtTime(flight.endT, tz)} (fuso ${tz})`],
    ["Aeronave", [flight.product, flight.aircraftSn ? `nº de série ${flight.aircraftSn}` : ""].filter(Boolean).join(" · ") || "—"],
    ["Duração", fmtDuration(flight.duration)],
    ["Distância percorrida", `${nf(s.distance / 1000, 2)} km`],
    ["Altura máxima (rel. decolagem)", `${nf(s.maxHeight)} m`],
    ["Velocidade horizontal máxima", `${nf(s.maxHSpeed * 3.6)} km/h`],
    ["Afastamento máximo da decolagem", `${nf(s.maxDistHome, 0)} m`],
    ["Fotos / vídeos", `${flight.photos.length} foto(s) · ${flight.videos.length} vídeo(s)${flight.videos.length ? ` (${fmtDuration(flight.videos.reduce((a, v) => a + v.duration, 0))} gravados)` : ""}`],
    s.batteryStart ? ["Bateria", `${s.batteryStart}% no início · ${s.batteryEnd}% no fim`] : null,
    ["Ponto de decolagem (lat/lon)", `${flight.home.lat.toFixed(7)}, ${flight.home.lon.toFixed(7)}`],
    flight.utm ? [`Ponto de decolagem UTM`, `E ${nf(flight.home.utmE, 2)} m · N ${nf(flight.home.utmN, 2)} m · SIRGAS 2000 / UTM ${zl}${epsg ? ` (EPSG ${epsg})` : ""}`] : null,
    an?.nPrints ? ["Área fotografada", `${nf(an.coverage.area / 1e4, 2)} ha${an.basis === "verticais" ? ` (${an.nVertical} foto(s) verticais/quase verticais)` : " (só fotos oblíquas: valor aproximado)"} · sobreposição ${nf(an.coverage.overlap2 * 100, 0)}%${an.coverageAll > an.coverage.area ? ` · incluindo oblíquas: ${nf(an.coverageAll / 1e4, 2)} ha` : ""}`] : null,
    ...(an?.areasLL || []).map((a, i) => { const c = an.coverage.areas[i]; return [`Área de referência: ${a.name}`, `${nf(c.area / 1e4, 4)} ha · fotografada ${nf(c.covered / 1e4, 4)} ha (${nf(c.pct * 100, 1)}%) · fotos dentro ${c.photosIn}, fora ${c.photosOut}`]; }),
  ].filter(Boolean);

  C.profileCaption = "Altura acima da decolagem ao longo do voo · pontos amarelos: fotos · faixas rosadas: gravação de vídeo";

  C.photos = null;
  if (an?.shots.length) {
    C.photos = {
      title: `Fotos (${an.shots.length})`,
      cols: [
        { t: "Nº", w: 7 }, { t: "Hora", w: 13 }, { t: "Arquivo", w: 24 },
        { t: `E (m) ${zl}`, w: 19, right: true }, { t: `N (m) ${zl}`, w: 21, right: true },
        { t: "Altura", w: 11, right: true }, { t: "Câmera", w: 11, right: true }, { t: "Direção", w: 13, right: true },
        { t: "Área solo", w: 15, right: true },
        ...(an.areasLL.length ? [{ t: "Na área", w: 11 }] : []),
      ],
      rows: an.shots.map((sh) => {
        const p = sh.p, fp = sh.footprint;
        return [
          sh.n ?? "—", fmtTime(p.t, tz), sh.r?.media.name || (sh.extra ? sh.label : "—"),
          p.utmE != null ? nf(p.utmE, 1) : "—", p.utmN != null ? nf(p.utmN, 1) : "—",
          `${nf(p.height, 1)} m`, fp ? `${nf(fp.pitch, 0)}°` : p.gimbalPitch != null ? `${nf(p.gimbalPitch, 0)}°` : "—",
          fp ? `${nf(fp.yaw, 0)}° ${cardinal(fp.yaw)}` : `${nf(p.heading, 0)}°`,
          fp ? `${nf(fp.area, 0)} m²${fp.truncated ? "*" : ""}` : "—",
          ...(an.areasLL.length ? [sh.inAreas?.length ? "sim" : "não"] : []),
        ].map(String);
      }),
      footnote: an.truncated ? "* Foto oblíqua: a área vista vai até perto do horizonte e foi recortada a cerca de 8 vezes a altura do voo." : "",
    };
  }

  C.videos = null;
  if (flight.videos.length) {
    const byV = new Map((flight.mediaMatches || []).filter((r) => r.videoN).map((r) => [r.videoN, r]));
    C.videos = {
      title: `Vídeos (${flight.videos.length})`,
      cols: [{ t: "Nº", w: 7 }, { t: "Início", w: 14 }, { t: "Fim", w: 14 }, { t: "Duração", w: 16 }, { t: "Arquivo", w: 26 }, { t: `Início E (m) ${zl}`, w: 22, right: true }, { t: `Início N (m) ${zl}`, w: 24, right: true }, { t: "Altura", w: 12, right: true }],
      rows: flight.videos.map((v) => { const a = v.points[0], b = v.points.at(-1); return [v.n, fmtTime(a.t, tz), fmtTime(b.t, tz), fmtDuration(v.duration), byV.get(v.n)?.media.name || "—", a.utmE != null ? nf(a.utmE, 1) : "—", a.utmN != null ? nf(a.utmN, 1) : "—", `${nf(a.height, 1)} m`].map(String); }),
    };
  }

  const fovSrc = [...new Set((an?.shots || []).map((x) => x.fov?.src).filter(Boolean))].join("; ");
  C.notes = [
    `Dados extraídos do registro de voo gravado pelo aplicativo do drone (log versão ${opt.logVersion ?? "—"}). Altura barométrica, relativa ao ponto de decolagem. Velocidades e posições conforme o GNSS da aeronave.`,
    `Coordenadas planas em SIRGAS 2000 / UTM ${zl}${epsg ? ` (EPSG ${epsg})` : ""}, zona do ponto de decolagem aplicada a todo o voo. As posições do GNSS da aeronave (WGS 84) foram tratadas como SIRGAS 2000; a diferença entre os dois referenciais é de poucos centímetros, abaixo da precisão do GNSS do drone.`,
    an?.nPrints ? `Área no solo de cada foto calculada pela altura do drone, inclinação e direção da câmera no instante do disparo e pelo ângulo de visão da câmera (${fovSrc}), supondo terreno plano no nível da decolagem. Em terreno acidentado a área real é menor nas partes mais altas e maior nas mais baixas. A área fotografada total é a união das áreas das fotos ${an.basis === "verticais" ? "verticais ou quase verticais (câmera a -45° ou mais para baixo)" : "disponíveis"}, calculada em grade de ${nf(an.coverage.cell, 2)} m.` : "",
    an?.areasLL.length ? "Áreas de referência importadas pelo usuário (KML/KMZ/GeoJSON); áreas calculadas em projeção UTM na mesma zona do voo." : "",
    (flight.mediaMatches || []).length ? "Fotos e vídeos da galeria associados aos disparos e gravações do registro de voo pelo horário de captura gravado nos arquivos." : "",
  ].filter(Boolean);

  C.author = opt.author || "";

  const withImg = (an?.shots || []).filter((sh) => sh.r?.media.photo).concat((flight.mediaMatches || []).filter((r) => r.videoN && r.media.photo).map((r) => ({ video: r, p: r.point })))
    .sort((a, b) => (a.p?.t ?? 0) - (b.p?.t ?? 0));
  C.annex = !opt.annex ? [] : withImg.map((it) => {
    const r = it.r || it.video;
    const ph = r.media.photo;
    let cap;
    if (it.video) {
      const v = flight.videos.find((x) => x.n === r.videoN), a = v.points[0];
      cap = [`Vídeo ${v.n} — ${r.media.name} — ${fmtDateTime(a.t, tz)} a ${fmtTime(v.points.at(-1).t, tz)} (${fmtDuration(v.duration)})`, `Início: E ${nf(a.utmE, 1)} · N ${nf(a.utmN, 1)} (UTM ${zl}) · altura ${nf(a.height, 1)} m · quadro do vídeo`];
    } else {
      const p = it.p, fp = it.footprint;
      cap = [`${it.n != null ? `Foto ${it.n}` : "Foto"} — ${r.media.name} — ${fmtDateTime(p.t, tz)}`,
        `E ${nf(p.utmE, 1)} · N ${nf(p.utmN, 1)} (UTM ${zl}) · altura ${nf(p.height, 1)} m${fp ? ` · câmera ${nf(fp.pitch, 0)}° · direção ${nf(fp.yaw, 0)}° (${cardinal(fp.yaw)}) · área no solo ${nf(fp.area, 0)} m²` : ""}`];
    }
    return { bytes: ph.bytes, w: ph.w, h: ph.h, cap };
  });

  C.footer = `Gerado em ${fmtDateTime(Date.now(), tz)} pelo app Voos DJI ${opt.appVersion || ""} a partir do registro de voo do drone.`;
  return C;
}

export async function buildReport(flight, opt) {
  const jsPDF = await loadJsPDF();
  const R = makeDoc(jsPDF);
  R.tz = opt.tz;
  const doc = R.doc;

  const mapW = MM.W - 2 * MM.M, mapH = 118;
  const m = await renderMap(flight, opt, 1500, Math.round(1500 * (mapH / mapW)));
  const C = reportContent(flight, opt, m.scale);

  // cabeçalho
  doc.setFillColor(15, 23, 32); doc.rect(0, 0, MM.W, 24, "F");
  doc.setTextColor(150, 190, 230); doc.setFont("helvetica", "normal"); doc.setFontSize(8);
  doc.text(C.kicker, MM.M, 8);
  doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(15);
  doc.text(C.title, MM.M, 16);
  doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(190);
  doc.text(C.subtitle, MM.M, 21);
  R.y = 28;

  // mapa
  doc.addImage(m.jpg, "JPEG", MM.M, R.y, mapW, mapH);
  doc.setDrawColor(150); doc.setLineWidth(0.2); doc.rect(MM.M, R.y, mapW, mapH);
  R.y += mapH + 2;
  // legenda
  doc.setFontSize(7); doc.setFont("helvetica", "normal"); doc.setTextColor(80);
  let lx = MM.M;
  for (const { rgb, label, kind } of C.legend) {
    if (kind === "box") { doc.setFillColor(...rgb); doc.rect(lx, R.y, 3.2, 2.2, "F"); }
    else if (kind === "circle") { doc.setFillColor(...rgb); doc.setDrawColor(0); doc.circle(lx + 1.5, R.y + 1.1, 1.2, "FD"); }
    else { doc.setDrawColor(...rgb); doc.setLineWidth(0.6); doc.setLineDashPattern([1, 0.6], 0); doc.line(lx, R.y + 1.1, lx + 3.2, R.y + 1.1); doc.setLineDashPattern([], 0); }
    doc.text(label, lx + 4.2, R.y + 2); lx += doc.getTextWidth(label) + 8;
  }
  R.y += 6;

  R.h1("Resumo do voo");
  R.kv(C.summary);

  R.h1("Perfil de altura", 52);
  profileChart(R, flight);

  if (C.photos) {
    R.h1(C.photos.title, 20);
    R.table(C.photos.cols, C.photos.rows);
    if (C.photos.footnote) R.p(C.photos.footnote, 7.5, 110);
  }
  if (C.videos) {
    R.h1(C.videos.title);
    R.table(C.videos.cols, C.videos.rows);
  }

  R.h1("Notas de método");
  R.p(C.notes.join("\n\n"), 8.5, 70);

  if (C.author) {
    R.need(26); R.y += 10;
    doc.setDrawColor(80); doc.setLineWidth(0.3); doc.line(MM.M + 40, R.y, MM.W - MM.M - 40, R.y);
    doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(40);
    doc.text(C.author, MM.W / 2, R.y + 5, { align: "center" });
    doc.setFontSize(7.5); doc.setTextColor(110); doc.text("Responsável técnico", MM.W / 2, R.y + 9, { align: "center" });
    R.y += 14;
  }

  if (C.annex.length) {
    doc.addPage(); R.y = MM.M;
    R.h1("Anexo fotográfico");
    const W = MM.W - 2 * MM.M;
    for (const a of C.annex) {
      const ar = a.w / a.h;
      const ih = Math.min(108, W / ar), iw = ih * ar; // duas fotos por página
      const capH = 12;
      R.need(ih + capH + 4);
      doc.addImage(a.bytes, "JPEG", MM.M + (W - iw) / 2, R.y, iw, ih, undefined, "FAST");
      R.y += ih + 1.5;
      doc.setFont("helvetica", "bold"); doc.setFontSize(8.5); doc.setTextColor(30); doc.text(a.cap[0], MM.M, R.y + 3);
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.8); doc.setTextColor(90); doc.text(doc.splitTextToSize(a.cap[1], W), MM.M, R.y + 7);
      R.y += capH + 4;
    }
  }

  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal"); doc.setFontSize(7); doc.setTextColor(140);
    doc.text(C.footer, MM.M, MM.H - 7);
    doc.text(`Página ${i} de ${n}`, MM.W - MM.M, MM.H - 7, { align: "right" });
  }
  return new Uint8Array(doc.output("arraybuffer"));
}
