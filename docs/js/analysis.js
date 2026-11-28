// Análise do levantamento: área fotografada, cobertura e cruzamento com áreas de referência.
import { toUTM, fromUTM, footprint, coverage, cameraFov, polyToUTM, pointInPoly, utmZoneOf } from "./geo.js";

/** Fixa a zona UTM do voo (a do ponto de decolagem) e calcula E/N de todos os pontos. */
export function applyUTM(flight) {
  const zone = utmZoneOf(flight.home.lon), south = flight.home.lat < 0;
  flight.utm = { zone, south };
  const set = (p) => { const u = toUTM(p.lat, p.lon, zone, south); p.utmE = u.e; p.utmN = u.n; };
  flight.points.forEach(set);
  flight.photos.forEach(set);
  const h = toUTM(flight.home.lat, flight.home.lon, zone, south);
  flight.home.utmE = h.e; flight.home.utmN = h.n;
  return flight;
}

const llOf = (flight, c) => fromUTM(c.e, c.n, flight.utm.zone, flight.utm.south);

function bboxOfFlight(f) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const p of f.points) { x0 = Math.min(x0, p.lon); x1 = Math.max(x1, p.lon); y0 = Math.min(y0, p.lat); y1 = Math.max(y1, p.lat); }
  return { x0, x1, y0, y1 };
}

/**
 * @param flight  voo (com mediaMatches opcional)
 * @param areasLL polígonos de referência em lat/lon
 */
export function analyze(flight, areasLL = []) {
  if (!flight.utm) applyUTM(flight);
  const { zone, south } = flight.utm;
  const matches = flight.mediaMatches || [];
  const byN = new Map(matches.filter((r) => r.photoN).map((r) => [r.photoN, r]));

  // fotos a considerar: disparos registrados + fotos posicionadas por horário/GPS
  const shots = flight.photos.map((p) => ({ p, r: byN.get(p.n), label: `Foto ${String(p.n).padStart(2, "0")}`, n: p.n }));
  matches.filter((r) => !r.photoN && r.media.kind === "photo").forEach((r, i) => {
    const pt = r.point;
    if (pt.utmE == null) { const u = toUTM(pt.lat, pt.lon, zone, south); pt.utmE = u.e; pt.utmN = u.n; }
    shots.push({ p: pt, r, label: r.media.name, n: null, extra: true });
  });

  const prints = [];
  for (const s of shots) {
    const m = s.r?.media;
    const fov = cameraFov(flight.product, m?.f35);
    const aspect = m?.aspect || 4 / 3;
    const pitch = m?.gps?.pitch ?? s.p.gimbalPitch ?? -90;
    const yaw = m?.gps?.gimbalYaw ?? s.p.heading ?? 0;
    const h = s.p.height ?? m?.gps?.relAlt ?? 0;
    const fp = footprint({ e: s.p.utmE, n: s.p.utmN }, h, pitch, yaw, fov.diag, aspect);
    s.fov = fov;
    if (fp) {
      fp.cornersLL = fp.corners.map((c) => llOf(flight, c));
      fp.pitch = pitch; fp.yaw = yaw; fp.h = h; fp.fov = fov;
      s.p.footprint = fp;
      if (s.p.src) s.p.src.footprint = fp; // ponto original da trajetória (CSV)
      s.footprint = fp;
      prints.push(fp);
    }
  }

  // áreas de referência que tocam o voo (com folga de ~500 m)
  const bb = bboxOfFlight(flight);
  const pad = 0.005;
  const near = areasLL.filter((a) => a.outer.some(([x, y]) => x >= bb.x0 - pad && x <= bb.x1 + pad && y >= bb.y0 - pad && y <= bb.y1 + pad) ||
    // voo inteiro dentro de uma área grande
    pointInPoly({ e: flight.home.lon, n: flight.home.lat }, { outer: a.outer.map(([x, y]) => ({ e: x, n: y })), holes: [] }));
  const areasUTM = near.map((a) => polyToUTM(a, zone, south));
  // Cobertura: fotos verticais/quase verticais (câmera a −45° ou mais para baixo). Oblíquas veem até o horizonte
  // (recortadas a ~8× a altura) e inflariam a área; entram só no total "incluindo oblíquas".
  const vertical = prints.filter((p) => p.pitch <= -45);
  const basis = vertical.length ? "verticais" : "todas";
  const cov = coverage(vertical.length ? vertical : prints, areasUTM);
  const covAll = vertical.length && vertical.length < prints.length ? coverage(prints, []).area : cov.area;

  // fotos dentro/fora de cada área
  for (const s of shots) s.inAreas = areasUTM.filter((a) => pointInPoly({ e: s.p.utmE, n: s.p.utmN }, a)).map((a) => a.name);
  cov.areas.forEach((a, i) => {
    a.photosIn = shots.filter((s) => s.inAreas.includes(areasUTM[i].name)).length;
    a.photosOut = shots.length - a.photosIn;
  });

  flight.analysis = { shots, coverage: cov, coverageAll: covAll, basis, nVertical: vertical.length, areasLL: near, areasUTM, nPrints: prints.length, truncated: prints.filter((p) => p.truncated).length };
  return flight.analysis;
}

export const ha = (m2) => m2 / 10000;
