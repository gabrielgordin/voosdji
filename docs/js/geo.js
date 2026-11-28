// Geometria: UTM SIRGAS 2000, área fotografada (footprint) de cada foto, polígonos e cobertura.
// Puro (sem DOM): testável no Node.

const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

// ---------- UTM (Transversa de Mercator, série de Krüger) no elipsoide GRS80 (SIRGAS 2000) ----------
const A_ = 6378137, F_ = 1 / 298.257222101, K0 = 0.9996;
const N_ = F_ / (2 - F_);
const AA = (A_ / (1 + N_)) * (1 + N_ ** 2 / 4 + N_ ** 4 / 64);
const ALPHA = [
  N_ / 2 - (2 / 3) * N_ ** 2 + (5 / 16) * N_ ** 3 + (41 / 180) * N_ ** 4,
  (13 / 48) * N_ ** 2 - (3 / 5) * N_ ** 3 + (557 / 1440) * N_ ** 4,
  (61 / 240) * N_ ** 3 - (103 / 140) * N_ ** 4,
  (49561 / 161280) * N_ ** 4,
];
const BETA = [
  N_ / 2 - (2 / 3) * N_ ** 2 + (37 / 96) * N_ ** 3 - (1 / 360) * N_ ** 4,
  (1 / 48) * N_ ** 2 + (1 / 15) * N_ ** 3 - (437 / 1440) * N_ ** 4,
  (17 / 480) * N_ ** 3 - (37 / 840) * N_ ** 4,
  (4397 / 161280) * N_ ** 4,
];
const E2N = (2 * Math.sqrt(N_)) / (1 + N_);

export const utmZoneOf = (lon) => Math.min(60, Math.max(1, Math.floor((lon + 180) / 6) + 1));

/** lat/lon (graus) → { e, n, zone, south } na zona indicada (ou na zona natural do ponto). */
export function toUTM(lat, lon, zone = utmZoneOf(lon), south = lat < 0) {
  const lon0 = toRad(zone * 6 - 183);
  const phi = toRad(lat), dl = toRad(lon) - lon0;
  const t = Math.sinh(Math.atanh(Math.sin(phi)) - E2N * Math.atanh(E2N * Math.sin(phi)));
  const xi = Math.atan2(t, Math.cos(dl));
  const eta = Math.atanh(Math.sin(dl) / Math.sqrt(1 + t * t));
  let e = eta, n = xi;
  for (let j = 1; j <= 4; j++) {
    e += ALPHA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
    n += ALPHA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
  }
  return { e: 500000 + K0 * AA * e, n: (south ? 10000000 : 0) + K0 * AA * n, zone, south };
}

/** UTM → lat/lon (graus). */
export function fromUTM(e, n, zone, south) {
  const xi = (n - (south ? 10000000 : 0)) / (K0 * AA);
  const eta = (e - 500000) / (K0 * AA);
  let xp = xi, ep = eta;
  for (let j = 1; j <= 4; j++) {
    xp -= BETA[j - 1] * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
    ep -= BETA[j - 1] * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
  }
  const chi = Math.asin(Math.sin(xp) / Math.cosh(ep));
  // inverte a latitude conforme por iteração
  let phi = chi;
  for (let i = 0; i < 8; i++) {
    const s = Math.sin(phi);
    const tc = Math.tanh(Math.atanh(Math.sin(chi)) + E2N * Math.atanh(E2N * s));
    const next = Math.asin(tc);
    if (Math.abs(next - phi) < 1e-13) { phi = next; break; }
    phi = next;
  }
  const lon0 = toRad(zone * 6 - 183);
  return { lat: toDeg(phi), lon: toDeg(lon0 + Math.atan2(Math.sinh(ep), Math.cos(xp))) };
}

/** Código EPSG de SIRGAS 2000 / UTM (zonas 17 a 25 sul usadas no Brasil). */
export function epsgSirgas(zone, south) {
  if (south && zone >= 17 && zone <= 25) return 31960 + zone;
  if (!south && zone >= 17 && zone <= 22) return 31955 + zone;
  return null;
}
export const utmLabel = (zone, south) => `${zone}${south ? "S" : "N"}`;

export function fmtUTM(u, dec = 1) {
  const f = (v) => v.toLocaleString("pt-BR", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  return `E ${f(u.e)} m · N ${f(u.n)} m (${utmLabel(u.zone, u.south)})`;
}

// ---------- câmera: ângulo de visão ----------
// FOV diagonal (graus) por modelo, quando a foto não traz a focal equivalente no EXIF.
const FOV_TABLE = [
  [/mini ?4/i, 82.1], [/mini ?3/i, 82.1], [/mini ?2|mini ?se|mavic ?mini/i, 83],
  [/air ?3/i, 82], [/air ?2s/i, 88], [/air ?2|mavicair2/i, 84], [/mavic ?air/i, 85],
  [/mavic ?3/i, 84], [/mavic ?2.*zoom|mavic2zoom/i, 83], [/mavic ?2|mavic2/i, 77], [/mavic ?pro|mavicpro/i, 78.8],
  [/spark/i, 81.9], [/phantom ?4.*(pro|adv|rtk)/i, 84], [/phantom ?4/i, 94], [/phantom ?3/i, 94], [/inspire ?1/i, 94],
  [/inspire ?2/i, 84], [/matrice|m30|m3e|m3t/i, 84],
];
export function cameraFov(product, f35) {
  if (f35 && f35 > 5 && f35 < 400) return { diag: toDeg(2 * Math.atan(21.633 / f35)), src: `focal ${Math.round(f35)} mm (EXIF)` };
  for (const [re, d] of FOV_TABLE) if (re.test(product || "")) return { diag: d, src: `modelo ${product}` };
  return { diag: 84, src: "padrão 24 mm" };
}

// ---------- área fotografada ----------
/**
 * Projeta os cantos da imagem no terreno, supondo terreno plano na altura da decolagem.
 * @param {{e:number,n:number}} c  posição do drone em UTM
 * @param {number} h       altura acima da decolagem (m)
 * @param {number} pitch   inclinação da câmera (graus; -90 = vertical para baixo)
 * @param {number} yaw     direção da câmera (graus a partir do norte)
 * @param {number} diag    FOV diagonal (graus)
 * @param {number} aspect  largura/altura da imagem (4/3 por padrão)
 */
export function footprint(c, h, pitch, yaw, diag, aspect = 4 / 3) {
  if (!(h > 2)) return null;
  const th = toRad(Math.max(-90, Math.min(0, pitch ?? -90)));
  const ps = toRad(yaw || 0);
  const td = Math.tan(toRad(diag) / 2);
  const dn = Math.hypot(aspect, 1);
  const tx = (td * aspect) / dn, ty = td / dn;
  const fwd = [Math.sin(ps) * Math.cos(th), Math.cos(ps) * Math.cos(th), Math.sin(th)];
  const right = [Math.cos(ps), -Math.sin(ps), 0];
  const up = [
    right[1] * fwd[2] - right[2] * fwd[1],
    right[2] * fwd[0] - right[0] * fwd[2],
    right[0] * fwd[1] - right[1] * fwd[0],
  ];
  const maxR = Math.min(1500, Math.max(50, 8 * h));
  let truncated = false;
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => {
    const d = [0, 1, 2].map((i) => fwd[i] + sx * tx * right[i] + sy * ty * up[i]);
    const horiz = Math.hypot(d[0], d[1]) || 1e-9;
    let r;
    if (d[2] < -1e-6) {
      r = (h / -d[2]) * horiz;
      if (r > maxR) { r = maxR; truncated = true; }
    } else { r = maxR; truncated = true; }
    return { e: c.e + (d[0] / horiz) * r, n: c.n + (d[1] / horiz) * r };
  });
  const area = polygonArea(corners);
  // GSD no centro (cm/px), supondo imagem de 4000 px de largura quando não se sabe
  return { corners, area, truncated };
}

// ---------- polígonos (coordenadas planas {e,n}) ----------
export function polygonArea(ring) {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += (ring[j].e + ring[i].e) * (ring[j].n - ring[i].n);
  return Math.abs(s / 2);
}
export function pointInRing(p, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a.n > p.n) !== (b.n > p.n) && p.e < ((b.e - a.e) * (p.n - a.n)) / (b.n - a.n) + a.e) inside = !inside;
  }
  return inside;
}
/** Polígono com buracos: { outer: ring, holes: ring[] } */
export const pointInPoly = (p, poly) => pointInRing(p, poly.outer) && !poly.holes.some((h) => pointInRing(p, h));
export const polyArea = (poly) => polygonArea(poly.outer) - poly.holes.reduce((a, h) => a + polygonArea(h), 0);

function ringBounds(rings) {
  let e0 = Infinity, e1 = -Infinity, n0 = Infinity, n1 = -Infinity;
  for (const r of rings) for (const p of r) { e0 = Math.min(e0, p.e); e1 = Math.max(e1, p.e); n0 = Math.min(n0, p.n); n1 = Math.max(n1, p.n); }
  return { e0, e1, n0, n1 };
}

/** Preenche um anel numa grade (scanline). */
function fillRing(grid, W, H, b, cell, ring, fn) {
  for (let y = 0; y < H; y++) {
    const yn = b.n0 + (y + 0.5) * cell;
    const xs = [];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], c = ring[j];
      if ((a.n > yn) !== (c.n > yn)) xs.push(a.e + ((yn - a.n) * (c.e - a.e)) / (c.n - a.n));
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const x0 = Math.max(0, Math.ceil((xs[k] - b.e0) / cell - 0.5));
      const x1 = Math.min(W - 1, Math.floor((xs[k + 1] - b.e0) / cell - 0.5));
      for (let x = x0; x <= x1; x++) fn(y * W + x);
    }
  }
}

/**
 * Área coberta pelas fotos (união), sobreposição e, se houver, cobertura dos polígonos de referência.
 * @param {{corners:{e,n}[]}[]} prints
 * @param {{outer, holes, name}[]} areas  polígonos em UTM (mesma zona)
 */
export function coverage(prints, areas = []) {
  const rings = prints.map((p) => p.corners);
  const all = [...rings, ...areas.map((a) => a.outer)];
  if (!rings.length) return { area: 0, overlap2: 0, areas: areas.map((a) => ({ name: a.name, area: polyArea(a), covered: 0, pct: 0 })) };
  const b = ringBounds(all);
  const span = (b.e1 - b.e0) * (b.n1 - b.n0);
  const cell = Math.max(0.25, Math.sqrt(span / 3e6));
  const W = Math.max(1, Math.ceil((b.e1 - b.e0) / cell)), H = Math.max(1, Math.ceil((b.n1 - b.n0) / cell));
  const cnt = new Uint16Array(W * H);
  for (const r of rings) {
    fillRing(cnt, W, H, b, cell, r, (i) => { if (cnt[i] < 65535) cnt[i]++; });
  }
  let cov = 0, ov = 0;
  for (let i = 0; i < cnt.length; i++) { if (cnt[i]) cov++; if (cnt[i] > 1) ov++; }
  const ca = cell * cell;
  const res = { area: cov * ca, overlap2: cov ? ov / cov : 0, cell, areas: [] };
  for (const a of areas) {
    const mask = new Uint8Array(W * H);
    fillRing(mask, W, H, b, cell, a.outer, (i) => (mask[i] = 1));
    for (const h of a.holes) fillRing(mask, W, H, b, cell, h, (i) => (mask[i] = 0));
    let inA = 0, inCov = 0;
    for (let i = 0; i < mask.length; i++) if (mask[i]) { inA++; if (cnt[i]) inCov++; }
    const area = polyArea(a);
    res.areas.push({ name: a.name, area, covered: inCov * ca, pct: inA ? inCov / inA : 0 });
  }
  return res;
}

/** Converte um polígono lat/lon ({outer:[[lon,lat]...], holes}) para UTM numa zona fixa. */
export function polyToUTM(poly, zone, south) {
  const conv = (ring) => ring.map(([lon, lat]) => { const u = toUTM(lat, lon, zone, south); return { e: u.e, n: u.n }; });
  return { name: poly.name, outer: conv(poly.outer), holes: (poly.holes || []).map(conv) };
}
