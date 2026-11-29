// Relatório do voo em Word (.docx), com o mesmo conteúdo do PDF, para ser editado livremente.
// Usa estilos do Word (Título, Título 1, Legenda…), tabelas reais e imagens substituíveis.
import { renderMap, reportContent } from "./report.js";
import { fmtTime } from "./flight.js";

function loadDocx() {
  if (window.docx?.Document) return Promise.resolve(window.docx);
  return new Promise((res, rej) => {
    const s = document.createElement("script");
    s.src = new URL("../vendor/docx.iife.js", import.meta.url).href;
    s.onload = () => (window.docx?.Document ? res(window.docx) : rej(new Error("Gerador de Word não carregou.")));
    s.onerror = () => rej(new Error("Não consegui carregar o gerador de Word."));
    document.head.appendChild(s);
  });
}

const dataUrlBytes = (u) => { const b = atob(u.split(",")[1]); const a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
const hex = (rgb) => rgb.map((v) => v.toString(16).padStart(2, "0")).join("").toUpperCase();

/** Perfil de altura desenhado em imagem (no PDF é vetorial). */
async function renderProfile(flight, tz, W = 1800, H = 480) {
  const pts = flight.points.filter((p) => p.t);
  if (pts.length < 2) return null;
  const c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
  const L = 110, R = 20, T = 20, B = 60, w = W - L - R, h = H - T - B;
  const t0 = pts[0].t, t1 = pts.at(-1).t;
  const top = Math.ceil(Math.max(5, ...pts.map((p) => p.height)) / 10) * 10;
  const X = (t) => L + ((t - t0) / (t1 - t0)) * w;
  const Y = (v) => T + h - (Math.max(0, v) / top) * h;
  g.font = "26px Arial, sans-serif"; g.fillStyle = "#777"; g.strokeStyle = "#ddd"; g.lineWidth = 2;
  g.textAlign = "right"; g.textBaseline = "middle";
  for (let i = 0; i <= 4; i++) { const v = (top / 4) * i; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(L + w, Y(v)); g.stroke(); g.fillText(`${Math.round(v)} m`, L - 12, Y(v)); }
  g.fillStyle = "#ffd2ff";
  for (const v of flight.videos) { const a = v.points[0].t, b = v.points.at(-1).t; if (a && b) g.fillRect(X(a), T, Math.max(2, X(b) - X(a)), h); }
  g.strokeStyle = "#2f7bb6"; g.lineWidth = 5; g.lineJoin = "round"; g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(X(p.t), Y(p.height)) : g.moveTo(X(p.t), Y(p.height)))); g.stroke();
  for (const p of flight.photos) if (p.t) { g.beginPath(); g.arc(X(p.t), Y(p.height), 8, 0, 2 * Math.PI); g.fillStyle = "#ffc800"; g.fill(); g.lineWidth = 2; g.strokeStyle = "#000"; g.stroke(); }
  g.fillStyle = "#777"; g.textAlign = "center"; g.textBaseline = "top";
  for (let i = 0; i <= 4; i++) { const t = t0 + ((t1 - t0) / 4) * i; g.fillText(fmtTime(t, tz).slice(0, 5), X(t), T + h + 14); }
  const u = c.toDataURL("image/png");
  c.width = c.height = 0;
  return { bytes: dataUrlBytes(u), w: W, h: H };
}

export async function buildReportDocx(flight, opt) {
  const D = await loadDocx();
  const {
    Document, Packer, Paragraph, TextRun, ImageRun, Table, TableRow, TableCell, WidthType, AlignmentType, BorderStyle,
    ShadingType, HeadingLevel, Footer, PageNumber, TabStopType, TableLayoutType, Tab,
  } = D;

  const PAGE_W = 11906, MARGIN = 1134; // A4, margens de 2 cm
  const CW = PAGE_W - 2 * MARGIN;      // largura útil (DXA)
  const PX = (dxa) => Math.round((dxa / 1440) * 96); // DXA → pixels de 96 dpi (ImageRun)

  const m = await renderMap(flight, opt, 1500, Math.round(1500 * (118 / 182)));
  const C = reportContent(flight, opt, m.scale);
  const prof = await renderProfile(flight, opt.tz);

  const P = (text, o = {}) => new Paragraph({ ...o, children: [new TextRun({ text, ...(o.run || {}) })] });
  const children = [];

  // cabeçalho
  children.push(P(C.kicker, { style: "Kicker" }));
  children.push(new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(C.title)] }));
  children.push(P(C.subtitle, { style: "Subtitle" }));

  // mapa
  const mapWpx = PX(CW), mapHpx = Math.round(mapWpx * (118 / 182));
  children.push(new Paragraph({
    alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 },
    children: [new ImageRun({ type: "jpg", data: dataUrlBytes(m.jpg), transformation: { width: mapWpx, height: mapHpx }, altText: { title: "Mapa do voo", description: "Trajetória, fotos e áreas sobre imagem de satélite", name: "mapa" } })],
  }));
  // legenda do mapa
  const legRuns = [];
  C.legend.forEach(({ rgb, label, kind }, i) => {
    if (i) legRuns.push(new TextRun({ text: "     " }));
    legRuns.push(new TextRun({ text: kind === "circle" ? "● " : kind === "dash" ? "- - " : "■ ", color: hex(rgb), bold: kind === "dash" }));
    legRuns.push(new TextRun({ text: label }));
  });
  children.push(new Paragraph({ style: "Caption", children: legRuns }));

  // resumo
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("Resumo do voo")] }));
  const kw = 3300, vw = CW - kw;
  const thin = { style: BorderStyle.SINGLE, size: 4, color: "DDDDDD" };
  const none = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  children.push(new Table({
    width: { size: CW, type: WidthType.DXA }, columnWidths: [kw, vw], layout: TableLayoutType.FIXED,
    borders: { top: none, left: none, right: none, bottom: none, insideVertical: none, insideHorizontal: thin },
    rows: C.summary.map(([k, v]) => new TableRow({
      cantSplit: true,
      children: [
        new TableCell({ width: { size: kw, type: WidthType.DXA }, margins: { top: 50, bottom: 50, left: 60, right: 120 }, children: [P(k, { style: "TableKey" })] }),
        new TableCell({ width: { size: vw, type: WidthType.DXA }, margins: { top: 50, bottom: 50, left: 60, right: 60 }, children: [P(v, { style: "TableValue" })] }),
      ],
    })),
  }));

  // perfil de altura
  if (prof) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("Perfil de altura")] }));
    const pw = PX(CW), ph = Math.round(pw * (prof.h / prof.w));
    children.push(new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, children: [new ImageRun({ type: "png", data: prof.bytes, transformation: { width: pw, height: ph }, altText: { title: "Perfil de altura", description: C.profileCaption, name: "perfil" } })] }));
    children.push(P(C.profileCaption, { style: "Caption" }));
  }

  // tabelas de dados
  const dataTable = (cols, rows) => {
    const tot = cols.reduce((a, c) => a + c.w, 0);
    const ws = cols.map((c) => Math.floor((c.w / tot) * CW));
    ws[ws.length - 1] += CW - ws.reduce((a, b) => a + b, 0);
    const cell = (text, i, head, zebra) => new TableCell({
      width: { size: ws[i], type: WidthType.DXA },
      margins: { top: 40, bottom: 40, left: 70, right: 70 },
      shading: head ? { type: ShadingType.CLEAR, fill: "243142", color: "auto" } : zebra ? { type: ShadingType.CLEAR, fill: "F3F5F8", color: "auto" } : undefined,
      children: [new Paragraph({ style: head ? "TableHead" : "TableCell", alignment: cols[i].right ? AlignmentType.RIGHT : AlignmentType.LEFT, children: [new TextRun(String(text))] })],
    });
    return new Table({
      width: { size: CW, type: WidthType.DXA }, columnWidths: ws, layout: TableLayoutType.FIXED,
      borders: { top: thin, bottom: thin, left: none, right: none, insideVertical: none, insideHorizontal: thin },
      rows: [
        new TableRow({ tableHeader: true, cantSplit: true, children: cols.map((c, i) => cell(c.t, i, true)) }),
        ...rows.map((r, ri) => new TableRow({ cantSplit: true, children: r.map((v, i) => cell(v, i, false, ri % 2 === 1)) })),
      ],
    });
  };
  if (C.photos) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(C.photos.title)] }));
    children.push(dataTable(C.photos.cols, C.photos.rows));
    if (C.photos.footnote) children.push(P(C.photos.footnote, { style: "Caption" }));
  }
  if (C.videos) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun(C.videos.title)] }));
    children.push(dataTable(C.videos.cols, C.videos.rows));
  }

  // notas
  children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, children: [new TextRun("Notas de método")] }));
  for (const n of C.notes) children.push(P(n, { style: "Notes" }));

  // responsável técnico
  if (C.author) {
    children.push(new Paragraph({ spacing: { before: 720 }, keepNext: true, alignment: AlignmentType.CENTER, indent: { left: 2000, right: 2000 }, border: { top: { style: BorderStyle.SINGLE, size: 6, color: "555555", space: 4 } }, children: [new TextRun({ text: C.author, size: 20 })] }));
    children.push(P("Responsável técnico", { alignment: AlignmentType.CENTER, run: { size: 16, color: "777777" } }));
  }

  // anexo fotográfico (2 por página)
  if (C.annex.length) {
    children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, pageBreakBefore: true, children: [new TextRun("Anexo fotográfico")] }));
    const maxW = PX(CW), maxH = PX(Math.round((105 / 25.4) * 1440)); // ~105 mm de altura
    for (const a of C.annex) {
      const ar = a.w / a.h;
      let w = maxW, h = Math.round(w / ar);
      if (h > maxH) { h = maxH; w = Math.round(h * ar); }
      children.push(new Paragraph({ alignment: AlignmentType.CENTER, keepNext: true, spacing: { before: 120 }, children: [new ImageRun({ type: "jpg", data: a.bytes, transformation: { width: w, height: h }, altText: { title: a.cap[0], description: a.cap[1], name: "foto" } })] }));
      children.push(new Paragraph({ style: "PhotoTitle", keepNext: true, children: [new TextRun(a.cap[0])] }));
      children.push(P(a.cap[1], { style: "Caption" }));
    }
  }

  const doc = new Document({
    creator: "Voos DJI",
    title: C.title,
    description: "Relatório de voo gerado a partir do registro de voo do drone",
    styles: {
      default: { document: { run: { font: "Arial", size: 20 }, paragraph: { spacing: { after: 80 } } } },
      paragraphStyles: [
        { id: "Title", name: "Title", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 34, bold: true, color: "0F1720" }, paragraph: { spacing: { before: 0, after: 40 }, keepNext: true } },
        { id: "Subtitle", name: "Subtitle", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 17, color: "666666" }, paragraph: { spacing: { before: 0, after: 120 } } },
        { id: "Kicker", name: "Kicker", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 16, color: "2F7BB6", characterSpacing: 20 }, paragraph: { spacing: { before: 0, after: 40 } } },
        { id: "Heading1", name: "Heading 1", basedOn: "Normal", next: "Normal", quickFormat: true, run: { font: "Arial", size: 26, bold: true, color: "141414" }, paragraph: { spacing: { before: 280, after: 120 }, keepNext: true, keepLines: true, border: { bottom: { style: BorderStyle.SINGLE, size: 10, color: "2F9BFF", space: 2 } } } },
        { id: "Caption", name: "Caption", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 15, color: "666666" }, paragraph: { spacing: { before: 40, after: 160 } } },
        { id: "PhotoTitle", name: "Photo Title", basedOn: "Normal", next: "Normal", run: { font: "Arial", size: 17, bold: true, color: "1E1E1E" }, paragraph: { spacing: { before: 60, after: 0 } } },
        { id: "TableKey", name: "Table Key", basedOn: "Normal", run: { font: "Arial", size: 18, color: "6E6E6E" }, paragraph: { spacing: { before: 0, after: 0 } } },
        { id: "TableValue", name: "Table Value", basedOn: "Normal", run: { font: "Arial", size: 18, bold: true, color: "191919" }, paragraph: { spacing: { before: 0, after: 0 } } },
        { id: "TableHead", name: "Table Head", basedOn: "Normal", run: { font: "Arial", size: 15, bold: true, color: "FFFFFF" }, paragraph: { spacing: { before: 0, after: 0 } } },
        { id: "TableCell", name: "Table Cell", basedOn: "Normal", run: { font: "Arial", size: 15, color: "1E1E1E" }, paragraph: { spacing: { before: 0, after: 0 } } },
        { id: "Notes", name: "Notes", basedOn: "Normal", run: { font: "Arial", size: 18, color: "464646" }, paragraph: { spacing: { before: 0, after: 120 }, alignment: AlignmentType.JUSTIFIED } },
      ],
    },
    sections: [{
      properties: { page: { size: { width: PAGE_W, height: 16838 }, margin: { top: MARGIN, bottom: MARGIN, left: MARGIN, right: MARGIN, footer: 500 } } },
      footers: {
        default: new Footer({
          children: [new Paragraph({
            tabStops: [{ type: TabStopType.RIGHT, position: CW }],
            children: [
              new TextRun({ text: C.footer, size: 14, color: "8C8C8C" }),
              new TextRun({ children: [new Tab(), "Página "], size: 14, color: "8C8C8C" }),
              new TextRun({ children: [PageNumber.CURRENT], size: 14, color: "8C8C8C" }),
              new TextRun({ text: " de ", size: 14, color: "8C8C8C" }),
              new TextRun({ children: [PageNumber.TOTAL_PAGES], size: 14, color: "8C8C8C" }),
            ],
          })],
        }),
      },
      children,
    }],
  });
  const blob = await Packer.toBlob(doc);
  return new Uint8Array(await blob.arrayBuffer());
}
