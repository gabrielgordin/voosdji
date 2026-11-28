// Importa polígonos de referência (propriedade, talhão, área de supressão) de KML, KMZ ou GeoJSON.
// Resultado: [{ name, outer: [[lon, lat], ...], holes: [[[lon, lat], ...]] }]

function parseCoords(text) {
  return text.trim().split(/\s+/).map((t) => t.split(",").map(Number)).filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])).map((c) => [c[0], c[1]]);
}

export function parseKML(text, fallbackName = "Área") {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("KML inválido.");
  const out = [];
  const byTag = (el, tag) => [...el.getElementsByTagName(tag)];
  for (const pm of byTag(doc, "Placemark")) {
    const nameEl = byTag(pm, "name")[0];
    const name = (nameEl?.textContent || "").trim() || fallbackName;
    const polys = byTag(pm, "Polygon");
    polys.forEach((pg, i) => {
      const ob = byTag(pg, "outerBoundaryIs")[0];
      const oc = ob && byTag(ob, "coordinates")[0];
      if (!oc) return;
      const outer = parseCoords(oc.textContent);
      if (outer.length < 3) return;
      const holes = byTag(pg, "innerBoundaryIs").map((ib) => parseCoords(byTag(ib, "coordinates")[0]?.textContent || "")).filter((r) => r.length >= 3);
      out.push({ name: polys.length > 1 ? `${name} (${i + 1})` : name, outer, holes });
    });
  }
  return out;
}

export function parseGeoJSON(text, fallbackName = "Área") {
  const j = JSON.parse(text);
  const feats = j.type === "FeatureCollection" ? j.features : j.type === "Feature" ? [j] : [{ type: "Feature", properties: {}, geometry: j }];
  const out = [];
  for (const f of feats) {
    const g = f.geometry;
    if (!g) continue;
    const name = f.properties?.name || f.properties?.nome || f.properties?.NOME || f.properties?.Name || fallbackName;
    const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    polys.forEach((rings, i) => {
      if (!rings?.[0] || rings[0].length < 3) return;
      out.push({ name: polys.length > 1 ? `${name} (${i + 1})` : name, outer: rings[0].map((c) => [c[0], c[1]]), holes: rings.slice(1).map((r) => r.map((c) => [c[0], c[1]])) });
    });
  }
  return out;
}

/** Lê os arquivos de um ZIP (KMZ); usa DecompressionStream para o método deflate. */
export async function unzip(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("KMZ inválido.");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = [];
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (dv.getUint32(p, true) !== 0x02014b50) break;
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    files.push({ name, method, csize, off });
    p += 46 + nlen + xlen + clen;
  }
  const read = async (f) => {
    const lnl = dv.getUint16(f.off + 26, true), lxl = dv.getUint16(f.off + 28, true);
    const start = f.off + 30 + lnl + lxl;
    const raw = buf.subarray(start, start + f.csize);
    if (f.method === 0) return raw;
    if (f.method !== 8) throw new Error("Compressão do KMZ não suportada.");
    if (typeof DecompressionStream !== "function") throw new Error("Este iPhone não descompacta KMZ; exporte como KML.");
    const ds = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(ds).arrayBuffer());
  };
  return { files, read };
}

export async function readAreaFile(file) {
  const base = file.name.replace(/\.[^.]+$/, "");
  if (/\.kmz$/i.test(file.name)) {
    const z = await unzip(new Uint8Array(await file.arrayBuffer()));
    const kmls = z.files.filter((f) => /\.kml$/i.test(f.name));
    const out = [];
    for (const f of kmls) out.push(...parseKML(new TextDecoder().decode(await z.read(f)), base));
    return out;
  }
  const text = await file.text();
  if (/\.(geo)?json$/i.test(file.name) || /^\s*[{[]/.test(text)) return parseGeoJSON(text, base);
  return parseKML(text, base);
}

/** Caixa envolvente em graus. */
export function bboxLL(rings) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const r of rings) for (const [x, y] of r) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return { x0, x1, y0, y1 };
}
