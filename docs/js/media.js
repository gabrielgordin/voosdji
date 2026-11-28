// Leitura de fotos e vídeos escolhidos na galeria (só navegador).
import { parse as exifrParse } from "../vendor/exifr.mjs";

const PHOTO_MAX = 1600; // lado maior da foto embutida no KMZ
const THUMB_MAX = 160;  // miniatura usada como ícone no mapa

/** "2024:09:01 14:56:03" (+ subsegundos) → ms tratando como UTC (horário "de relógio"). */
function naiveFromExif(s, sub) {
  if (!s || typeof s !== "string") return null;
  const m = s.match(/(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/);
  if (!m) return null;
  const ms = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  const frac = sub ? parseFloat("0." + String(sub).replace(/\D/g, "")) * 1000 : 0;
  return ms + (Number.isFinite(frac) ? frac : 0);
}
function offsetMs(s) {
  const m = typeof s === "string" && s.match(/^([+-])(\d{2}):?(\d{2})$/);
  return m ? (m[1] === "-" ? -1 : 1) * (+m[2] * 60 + +m[3]) * 60e3 : null;
}

async function imageFromBlob(blob) {
  if (typeof createImageBitmap === "function") {
    try { return await createImageBitmap(blob); } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

async function resizeToJpeg(src, max, quality = 0.82) {
  const w0 = src.width || src.videoWidth, h0 = src.height || src.videoHeight;
  if (!w0 || !h0) return null;
  const k = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w0 * k));
  c.height = Math.max(1, Math.round(h0 * k));
  c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
  const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", quality));
  c.width = c.height = 0; // libera memória no iOS
  return blob ? { bytes: new Uint8Array(await blob.arrayBuffer()), w: Math.round(w0 * k), h: Math.round(h0 * k) } : null;
}

export async function readPhoto(file, id) {
  const item = { id, kind: "photo", name: file.name, size: file.size };
  try {
    const x = await exifrParse(file, { tiff: true, exif: true, gps: true, xmp: true, reviveValues: false, translateValues: false, mergeOutput: true });
    if (x) {
      item.naiveMs = naiveFromExif(x.DateTimeOriginal || x.CreateDate || x.DateTime, x.SubSecTimeOriginal);
      const off = offsetMs(x.OffsetTimeOriginal || x.OffsetTime);
      if (item.naiveMs != null && off != null) item.utcMs = item.naiveMs - off;
      item.camera = [x.Make, x.Model].filter(Boolean).join(" ");
      const f35 = parseFloat(x.FocalLengthIn35mmFormat);
      if (f35 > 0) item.f35 = f35;
      const iw = +(x.ExifImageWidth || x.PixelXDimension || x.ImageWidth || 0), ih = +(x.ExifImageHeight || x.PixelYDimension || x.ImageHeight || 0);
      if (iw && ih) item.aspect = Math.max(iw, ih) / Math.min(iw, ih);
      const dms = (v, ref) => {
        if (typeof v === "number") return v;
        if (Array.isArray(v) && v.length) { const d = v[0] + (v[1] || 0) / 60 + (v[2] || 0) / 3600; return /[SW]/i.test(ref || "") ? -d : d; }
        return null;
      };
      const lat = typeof x.latitude === "number" ? x.latitude : dms(x.GPSLatitude, x.GPSLatitudeRef);
      const lon = typeof x.longitude === "number" ? x.longitude : dms(x.GPSLongitude, x.GPSLongitudeRef);
      if (typeof lat === "number" && typeof lon === "number" && (lat || lon)) {
        item.gps = {
          lat, lon,
          relAlt: x.RelativeAltitude != null ? parseFloat(x.RelativeAltitude) : null, // XMP DJI
          yaw: x.FlightYawDegree != null ? parseFloat(x.FlightYawDegree) : null,
          gimbalYaw: x.GimbalYawDegree != null ? parseFloat(x.GimbalYawDegree) : null,
          pitch: x.GimbalPitchDegree != null ? parseFloat(x.GimbalPitchDegree) : null,
        };
      }
    }
    if (x && !item.gps && (x.GimbalPitchDegree != null || x.GimbalYawDegree != null))
      item.gps = { pitch: x.GimbalPitchDegree != null ? parseFloat(x.GimbalPitchDegree) : null, gimbalYaw: x.GimbalYawDegree != null ? parseFloat(x.GimbalYawDegree) : null, noPos: true };
  } catch { /* sem EXIF: segue só com a imagem */ }
  if (item.naiveMs == null && item.utcMs == null) item.noTime = true;
  const img = await imageFromBlob(file);
  item.photo = await resizeToJpeg(img, PHOTO_MAX, 0.82);
  item.thumb = await resizeToJpeg(img, THUMB_MAX, 0.75);
  if (!item.aspect && item.photo) item.aspect = Math.max(item.photo.w, item.photo.h) / Math.min(item.photo.w, item.photo.h);
  if (img.close) img.close();
  return item;
}

// ---------- vídeo: horário na caixa mvhd (MP4/MOV) ----------
async function readSlice(file, start, len) {
  return new DataView(await file.slice(start, start + len).arrayBuffer());
}
async function findBox(file, start, end, type) {
  let pos = start;
  while (pos + 8 <= end) {
    const h = await readSlice(file, pos, 16);
    let size = h.getUint32(0);
    const t = String.fromCharCode(h.getUint8(4), h.getUint8(5), h.getUint8(6), h.getUint8(7));
    let hdr = 8;
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; }
    else if (size === 0) size = end - pos;
    if (size < hdr) return null;
    if (t === type) return { start: pos, size, hdr };
    pos += size;
  }
  return null;
}
const MAC_EPOCH = Date.UTC(1904, 0, 1);

export async function readVideoTimes(file) {
  const out = {};
  try {
    const moov = await findBox(file, 0, file.size, "moov");
    if (!moov) return out;
    const len = Math.min(moov.size, 8 * 1024 * 1024);
    const buf = new Uint8Array(await file.slice(moov.start, moov.start + len).arrayBuffer());
    const dv = new DataView(buf.buffer);
    // mvhd
    for (let i = 8; i + 32 < buf.length; i++) {
      if (buf[i] === 0x6d && buf[i + 1] === 0x76 && buf[i + 2] === 0x68 && buf[i + 3] === 0x64) { // "mvhd"
        const v = buf[i + 4];
        let created, timescale, duration;
        if (v === 1) {
          created = Number(dv.getBigUint64(i + 8));
          timescale = dv.getUint32(i + 24);
          duration = Number(dv.getBigUint64(i + 28));
        } else {
          created = dv.getUint32(i + 8);
          timescale = dv.getUint32(i + 16);
          duration = dv.getUint32(i + 20);
        }
        if (created > 0) out.mvhdMs = MAC_EPOCH + created * 1000;
        if (timescale) out.duration = duration / timescale;
        break;
      }
    }
    // Data com fuso gravada pela Apple (com.apple.quicktime.creationdate) ou pela DJI em texto
    const txt = new TextDecoder("latin1").decode(buf);
    const m = txt.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})([+-]\d{2}:?\d{2}|Z)/);
    if (m) {
      const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      const off = m[7] === "Z" ? 0 : offsetMs(m[7].length === 5 ? m[7].slice(0, 3) + ":" + m[7].slice(3) : m[7]);
      if (off != null) out.isoUtcMs = naive - off;
    }
  } catch {}
  return out;
}

function videoFrame(file, timeoutMs = 8000) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    let done = false;
    const finish = async (ok) => {
      if (done) return;
      done = true;
      let res = null;
      if (ok) { try { res = await resizeToJpeg(v, 640, 0.8); } catch {} }
      const dur = Number.isFinite(v.duration) ? v.duration : null;
      v.removeAttribute("src"); v.load();
      URL.revokeObjectURL(url);
      resolve({ frame: res, duration: dur });
    };
    v.muted = true; v.playsInline = true; v.preload = "auto";
    v.setAttribute("playsinline", ""); v.setAttribute("muted", "");
    v.onloadeddata = () => { try { v.currentTime = Math.min(1, (v.duration || 2) / 2); } catch { finish(true); } };
    v.onseeked = () => finish(true);
    v.onerror = () => finish(false);
    setTimeout(() => finish(v.readyState >= 2), timeoutMs);
    v.src = url;
  });
}

export async function readVideo(file, id) {
  const item = { id, kind: "video", name: file.name, size: file.size };
  const t = await readVideoTimes(file);
  if (t.isoUtcMs != null) item.utcMs = t.isoUtcMs;
  else if (t.mvhdMs != null) item.naiveMs = t.mvhdMs; // DJI pode gravar UTC ou hora local: a defasagem é descoberta no casamento
  item.duration = t.duration ?? null;
  const fr = await videoFrame(file);
  item.photo = fr.frame;
  item.thumb = fr.frame ? await (async () => {
    const img = await imageFromBlob(new Blob([fr.frame.bytes], { type: "image/jpeg" }));
    const th = await resizeToJpeg(img, THUMB_MAX, 0.75);
    if (img.close) img.close();
    return th;
  })() : null;
  if (item.duration == null) item.duration = fr.duration;
  if (item.naiveMs == null && item.utcMs == null) item.noTime = true;
  return item;
}

export async function readMedia(file, id) {
  const isVideo = /^video\//.test(file.type) || /\.(mp4|mov|m4v)$/i.test(file.name);
  return isVideo ? readVideo(file, id) : readPhoto(file, id);
}
