// Casamento de fotos e vídeos da galeria com os disparos/gravações registrados no log.
// Puro (sem DOM): testável no Node.
//
// Cada item de mídia: { id, kind: "photo"|"video", name, naiveMs?, utcMs?, duration?, gps? }
//   naiveMs = horário "de relógio" sem fuso, lido como se fosse UTC (EXIF DateTimeOriginal sem OffsetTime,
//             ou horário de vídeo cujo fuso não se conhece). A defasagem real é descoberta aqui.
//   utcMs   = horário absoluto quando o arquivo informa o fuso (EXIF OffsetTimeOriginal, com.apple.quicktime.creationdate).

const H = 3600e3;
const PHOTO_TOL = 4e3;   // ms
const VIDEO_TOL = 10e3;  // ms

function nearest(sorted, t) {
  let lo = 0, hi = sorted.length - 1, best = null;
  if (hi < 0) return null;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (!best || Math.abs(sorted[m].t - t) < Math.abs(best.t - t)) best = sorted[m];
    if (sorted[m].t < t) lo = m + 1; else hi = m - 1;
  }
  return best;
}

/** Eventos de todos os voos, em ordem cronológica. */
function collectEvents(flights) {
  const photos = [], videos = [];
  flights.forEach((f, fi) => {
    for (const p of f.photos) if (p.t) photos.push({ t: p.t, fi, n: p.n, point: p });
    for (const v of f.videos) {
      const a = v.points[0], b = v.points[v.points.length - 1];
      if (a.t && b.t) videos.push({ t: a.t, tEnd: b.t, fi, n: v.n, seg: v });
    }
  });
  photos.sort((a, b) => a.t - b.t);
  videos.sort((a, b) => a.t - b.t);
  return { photos, videos };
}

/** Procura a defasagem (fuso) que mais faz horários "de relógio" coincidirem com disparos do log. */
export function findOffset(items, events, preferMs = 0) {
  const naive = items.filter((m) => m.naiveMs != null && m.utcMs == null);
  if (!naive.length) return { offset: preferMs, score: 0 };
  const evPhotos = events.photos, evVideos = events.videos;
  const vStarts = evVideos.flatMap((v) => [{ t: v.t }, { t: v.tEnd }]).sort((a, b) => a.t - b.t);
  let best = { offset: preferMs, score: -1, err: Infinity };
  for (let q = -56; q <= 56; q++) { // -14h..+14h em passos de 15 min
    const off = q * 0.25 * H;
    let score = 0, err = 0;
    for (const m of naive) {
      const t = m.naiveMs - off;
      if (m.kind === "photo") {
        const e = nearest(evPhotos, t);
        if (e && Math.abs(e.t - t) <= PHOTO_TOL) { score++; err += Math.abs(e.t - t); }
      } else {
        const e = nearest(vStarts, t);
        if (e && Math.abs(e.t - t) <= VIDEO_TOL) { score++; err += Math.abs(e.t - t); }
      }
    }
    const better = score > best.score || (score === best.score && score > 0 && err < best.err) ||
      (score === best.score && score === 0 && Math.abs(off - preferMs) < Math.abs(best.offset - preferMs));
    if (better) best = { offset: off, score, err };
  }
  if (best.score <= 0) best.offset = preferMs;
  return best;
}

/** Ponto da trajetória mais próximo no tempo (dentro de algum voo). */
function trackPointAt(flights, t, slack = 15e3) {
  let best = null;
  flights.forEach((f, fi) => {
    if (!f.startT || !f.endT || t < f.startT - slack || t > f.endT + slack) return;
    for (const p of f.points) {
      if (!p.t) continue;
      const d = Math.abs(p.t - t);
      if (!best || d < best.d) best = { d, fi, point: p };
    }
  });
  return best && best.d <= slack ? best : null;
}

/**
 * Casa a mídia com os voos.
 * @returns {{ byFlight: Map<number, object[]>, unmatched: object[], offset: number, method: object }}
 *   Cada casamento: { media, fi, point, photoN?, videoN?, how: "disparo"|"gravação"|"trajetória"|"gps"|"ordem", dt? }
 */
export function matchMedia(flights, media, preferOffsetMs = 0) {
  const events = collectEvents(flights);
  const results = [];
  const usedPhotoEv = new Set(), usedVideoEv = new Set(), done = new Set();
  const offsets = [];

  // Rodadas: cada uma descobre a defasagem que melhor casa o que sobrou (fusos diferentes entre arquivos)
  for (let round = 0; round < 4; round++) {
    const rest = media.filter((m) => !done.has(m));
    const evLeft = { photos: events.photos.filter((e) => !usedPhotoEv.has(e)), videos: events.videos.filter((e) => !usedVideoEv.has(e)) };
    const { offset, score } = findOffset(rest, evLeft, round === 0 ? preferOffsetMs : offsets[0]);
    if (round > 0 && score <= 0) break;
    offsets.push(offset);
    const timeOf = (m) => (m.utcMs != null ? m.utcMs : m.naiveMs != null ? m.naiveMs - offset : null);
    const before = done.size;

    // 1) fotos ↔ disparos: pares mais próximos primeiro (sem repetir)
    const pairs = [];
    for (const m of rest) {
      if (m.kind !== "photo") continue;
      const t = timeOf(m);
      if (t == null) continue;
      for (const e of evLeft.photos) {
        const d = Math.abs(e.t - t);
        if (d <= PHOTO_TOL) pairs.push({ m, e, d });
      }
    }
    pairs.sort((a, b) => a.d - b.d);
    for (const { m, e, d } of pairs) {
      if (done.has(m) || usedPhotoEv.has(e)) continue;
      done.add(m); usedPhotoEv.add(e);
      results.push({ media: m, fi: e.fi, point: e.point, photoN: e.n, how: "disparo", dt: d });
    }

    // 2) vídeos ↔ trechos gravados (o horário do arquivo pode ser do início ou do fim)
    const vpairs = [];
    for (const m of rest) {
      if (m.kind !== "video") continue;
      const t = timeOf(m);
      if (t == null) continue;
      for (const e of evLeft.videos) {
        const dStart = Math.abs(e.t - t);
        const dEnd = Math.abs(e.tEnd - t);
        const dDurEnd = m.duration ? Math.abs(e.tEnd - (t + m.duration * 1000)) : Infinity;
        const d = Math.min(dStart, dEnd, dDurEnd);
        if (d <= VIDEO_TOL) vpairs.push({ m, e, d });
      }
    }
    vpairs.sort((a, b) => a.d - b.d);
    for (const { m, e, d } of vpairs) {
      if (done.has(m) || usedVideoEv.has(e)) continue;
      done.add(m); usedVideoEv.add(e);
      results.push({ media: m, fi: e.fi, point: e.seg.points[0], videoN: e.n, how: "gravação", dt: d });
    }
    if (done.size === before && round > 0) break;
  }
  const offset = offsets[0] ?? preferOffsetMs;
  const timeOf = (m) => (m.utcMs != null ? m.utcMs : m.naiveMs != null ? m.naiveMs - offset : null);

  // 3) sem horário: casa pela ordem do nome (DJI_0001, DJI_0002…) quando a quantidade bate
  const noTime = (kind) => media.filter((m) => m.kind === kind && !done.has(m) && timeOf(m) == null);
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const freePh = events.photos.filter((e) => !usedPhotoEv.has(e));
  const ntPh = noTime("photo").sort(byName);
  if (ntPh.length && ntPh.length === freePh.length) {
    ntPh.forEach((m, i) => { const e = freePh[i]; done.add(m); usedPhotoEv.add(e); results.push({ media: m, fi: e.fi, point: e.point, photoN: e.n, how: "ordem" }); });
  }
  const freeV = events.videos.filter((e) => !usedVideoEv.has(e));
  const ntV = noTime("video").sort(byName);
  if (ntV.length && ntV.length === freeV.length) {
    ntV.forEach((m, i) => { const e = freeV[i]; done.add(m); usedVideoEv.add(e); results.push({ media: m, fi: e.fi, point: e.seg.points[0], videoN: e.n, how: "ordem" }); });
  }

  // 4) restantes: ponto da trajetória no mesmo horário, ou a posição GPS gravada na própria foto
  for (const m of media) {
    if (done.has(m)) continue;
    const t = timeOf(m);
    const tp = t != null ? trackPointAt(flights, t) : null;
    if (tp) { done.add(m); results.push({ media: m, fi: tp.fi, point: tp.point, how: "trajetória", dt: tp.d }); continue; }
    if (m.gps && !m.gps.noPos && Number.isFinite(m.gps.lat)) {
      // voo mais próximo da posição
      let best = null;
      flights.forEach((f, fi) => {
        const d = Math.hypot((f.home.lat - m.gps.lat) * 111e3, (f.home.lon - m.gps.lon) * 111e3 * Math.cos((m.gps.lat * Math.PI) / 180));
        if (d < 3000 && (!best || d < best.d)) best = { d, fi };
      });
      if (best) {
        done.add(m);
        results.push({ media: m, fi: best.fi, point: { lat: m.gps.lat, lon: m.gps.lon, height: m.gps.relAlt ?? 0, t, hSpeed: 0, vSpeed: 0, course: null, heading: m.gps.yaw ?? 0, gimbalPitch: m.gps.pitch ?? null, distHome: 0, dist: 0 }, how: "gps" });
      }
    }
  }

  const byFlight = new Map();
  for (const r of results) {
    if (!byFlight.has(r.fi)) byFlight.set(r.fi, []);
    byFlight.get(r.fi).push(r);
  }
  for (const list of byFlight.values()) list.sort((a, b) => (a.point.t ?? 0) - (b.point.t ?? 0));
  return { byFlight, unmatched: media.filter((m) => !done.has(m)), offset, offsets };
}

/** Defasagem do fuso do aparelho numa data (ms), p.ex. Brasília = -3h → -10800000. */
export function tzOffsetMs(tz, atMs) {
  const d = new Date(atMs);
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" })
    .formatToParts(d).reduce((a, p) => ((a[p.type] = p.value), a), {});
  const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUTC - Math.floor(atMs / 1000) * 1000;
}
