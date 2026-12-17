import { jsPDF } from 'jspdf';
import { round, type CutList } from '../bom/cutList';
import type { Ring } from '../geom/polygon';
import { PAPER, type GlassSettings } from '../settings';
import { hex, type Drawing, type Item } from './drawing';
import { CAP_TO_EM } from './svg';
import { bestGeometry, pageGeometry, tile, type PageGeometry } from './tile';

const MM_PER_PT = 25.4 / 72;

/** Blender writes spaces in material names as underscores; show them as spaces. */
export function displayName(material: string): string {
  return material.replace(/_/g, ' ');
}
const INK = '#1d1d1b';
const MUTED = '#6f6b63';

export interface PatternSection {
  /** Shown in each page header, e.g. "Full-size pattern". */
  title: string;
  /** One line under the title on the first page of the section. */
  note: string;
  sheets: Drawing[];
}

export interface PatternDocument {
  name: string;
  sizeText: string;
  cutList: CutList;
  settings: GlassSettings;
  sections: PatternSection[];
  warnings: string[];
}

/** Builds the printable pattern PDF: a cover page with the cut list, then each section's pages. */
export function buildPatternPdf(docInfo: PatternDocument): jsPDF {
  const g = pageGeometry(docInfo.settings.paper);
  const doc = new jsPDF({ unit: 'mm', format: [g.width, g.height], orientation: 'portrait' });
  doc.setProperties({ title: `${docInfo.name} – stained glass pattern`, creator: 'Stained Glass Template Maker' });

  coverPage(doc, g, docInfo);

  for (const section of docInfo.sections) {
    section.sheets.forEach((sheet, si) => {
      const label = section.sheets.length > 1 ? `${section.title} ${si + 1}/${section.sheets.length}` : section.title;
      const sg = bestGeometry(docInfo.settings.paper, sheet);
      const { pages, marks } = tile(sheet, sg, label);
      for (const page of pages) {
        doc.addPage([sg.width, sg.height], sg.landscape ? 'landscape' : 'portrait');
        header(doc, sg, page.title, docInfo.name);
        doc.saveGraphicsState();
        doc.rect(sg.contentX, sg.contentY, sg.contentW, sg.contentH, null);
        doc.clip();
        doc.discardPath();
        const dx = sg.contentX - page.viewX;
        const dy = sg.contentY - page.viewY;
        for (const it of [...sheet.items, ...marks]) drawItem(doc, it, dx, dy);
        doc.restoreGraphicsState();
        footer(doc, sg, page.rows * page.cols > 1 ? 'Line up the + marks with the neighboring pages, then tape.' : '');
      }
    });
  }
  return doc;
}

function setColor(doc: jsPDF, kind: 'draw' | 'fill' | 'text', color: string) {
  const n = parseInt(color.slice(1), 16);
  const [r, gg, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  if (kind === 'draw') doc.setDrawColor(r, gg, b);
  else if (kind === 'fill') doc.setFillColor(r, gg, b);
  else doc.setTextColor(r, gg, b);
}

function path(doc: jsPDF, rings: Ring[], dx: number, dy: number) {
  for (const r of rings) {
    r.forEach(([x, y], i) => (i === 0 ? doc.moveTo(x + dx, y + dy) : doc.lineTo(x + dx, y + dy)));
    doc.close();
  }
}

function text(doc: jsPDF, s: string, x: number, y: number, cap: number, opts: { anchor?: 'start' | 'middle' | 'end'; bold?: boolean; color?: string } = {}) {
  doc.setFont('helvetica', opts.bold ? 'bold' : 'normal');
  doc.setFontSize((cap * CAP_TO_EM) / MM_PER_PT);
  setColor(doc, 'text', opts.color ?? INK);
  const align = opts.anchor === 'middle' ? 'center' : opts.anchor === 'end' ? 'right' : 'left';
  doc.text(s, x, y, { align, baseline: 'alphabetic' });
}

function drawItem(doc: jsPDF, it: Item, dx: number, dy: number) {
  switch (it.kind) {
    case 'shape': {
      if (it.fill) setColor(doc, 'fill', it.fill);
      if (it.stroke) {
        setColor(doc, 'draw', it.stroke);
        doc.setLineWidth(it.strokeWidth ?? 0.2);
        doc.setLineJoin('round');
      }
      path(doc, it.rings, dx, dy);
      if (it.fill && it.stroke) doc.fillStrokeEvenOdd();
      else if (it.fill) doc.fillEvenOdd();
      else if (it.stroke) doc.stroke();
      else doc.discardPath();
      break;
    }
    case 'line':
      setColor(doc, 'draw', it.stroke);
      doc.setLineWidth(it.strokeWidth);
      doc.line(it.from[0] + dx, it.from[1] + dy, it.to[0] + dx, it.to[1] + dy);
      break;
    case 'text':
      text(doc, it.text, it.at[0] + dx, it.at[1] + dy + it.size / 2, it.size, {
        anchor: it.anchor,
        bold: it.bold,
        color: it.color,
      });
      break;
  }
}

function header(doc: jsPDF, g: PageGeometry, title: string, name: string) {
  text(doc, title, g.margin, g.margin + 3, 2.4, { bold: true });
  text(doc, name, g.width - g.margin, g.margin + 3, 2.4, { anchor: 'end', color: MUTED });
}

/** Scale bar (0–100 mm) and a reminder to print at actual size, on every page. */
function footer(doc: jsPDF, g: PageGeometry, extra: string) {
  const x0 = g.margin;
  const y = g.height - g.margin - 6;
  setColor(doc, 'draw', INK);
  doc.setLineWidth(0.3);
  doc.line(x0, y, x0 + 100, y);
  for (let mm = 0; mm <= 100; mm += 10) {
    const tall = mm % 50 === 0;
    doc.line(x0 + mm, y, x0 + mm, y - (tall ? 3 : 1.8));
    if (tall) text(doc, String(mm), x0 + mm, y + 3.6, 1.8, { anchor: 'middle' });
  }
  text(doc, 'mm', x0 + 104, y + 0.8, 1.8);
  // A matching vertical bar up the right side: together they check the scale both ways.
  const x = g.width - g.margin - 2;
  const yb = y;
  doc.line(x, yb, x, yb - 100);
  for (let mm = 0; mm <= 100; mm += 10) {
    const tall = mm % 50 === 0;
    doc.line(x, yb - mm, x - (tall ? 3 : 1.8), yb - mm);
    if (tall && mm > 0) text(doc, String(mm), x - 3.6, yb - mm + 0.7, 1.8, { anchor: 'end' });
  }
  text(doc, 'Print at 100% (Actual size). Both bars must measure 100 mm.', x0 + 116, y - 1.2, 1.7, { color: MUTED });
  if (extra) text(doc, extra, x0 + 116, y + 2.6, 1.7, { color: MUTED });
}

function coverPage(doc: jsPDF, g: PageGeometry, info: PatternDocument) {
  const x = g.margin + 4;
  let y = g.margin + 10;
  text(doc, info.name, x, y, 6, { bold: true });
  y += 7;
  text(doc, `Stained glass pattern · ${info.sizeText} · ${info.cutList.pieceCount} pieces`, x, y, 2.6, { color: MUTED });
  y += 10;

  // Scale check
  text(doc, 'Check the scale first', x, y, 3, { bold: true });
  y += 4;
  setColor(doc, 'draw', INK);
  doc.setLineWidth(0.3);
  doc.rect(x, y, 50, 50, 'S');
  text(doc, '50 × 50 mm', x + 25, y + 26, 2.4, { anchor: 'middle' });
  const inch = 25.4;
  doc.rect(x + 60, y + 50 - inch, inch, inch, 'S');
  text(doc, '1 × 1 in', x + 60 + inch / 2, y + 50 - inch / 2 + 1.2, 2.4, { anchor: 'middle' });
  text(doc, `Paper: ${PAPER[info.settings.paper].label}. Print at 100% / Actual size,`, x + 95, y + 18, 2.2);
  text(doc, 'never "Fit to page". Measure both squares before cutting.', x + 95, y + 22, 2.2);
  y += 60;

  // Cut list
  text(doc, 'Cut list', x, y, 3, { bold: true });
  y += 6;
  const cols = [x, x + 8, x + 62, x + 80, x + 112];
  const headers = ['', 'Glass', 'Pieces', 'Area', `Buy (+${info.settings.wastePercent}%)`];
  headers.forEach((h, i) => text(doc, h, cols[i]!, y, 2.1, { bold: true, color: MUTED }));
  y += 5;
  const area = (mm2: number) => `${round(mm2 / 100, 0)} cm² / ${round(mm2 / 645.16, 1)} in²`;
  for (const c of info.cutList.colors) {
    if (y > g.height - g.margin - 40) {
      doc.addPage([g.width, g.height], 'portrait');
      y = g.margin + 10;
    }
    setColor(doc, 'fill', hex(c.color));
    setColor(doc, 'draw', MUTED);
    doc.setLineWidth(0.15);
    doc.rect(cols[0]!, y - 3, 5, 3.6, 'FD');
    text(doc, displayName(c.material), cols[1]!, y, 2.2);
    text(doc, String(c.pieces), cols[2]!, y, 2.2);
    text(doc, area(c.areaMm2), cols[3]!, y, 2.2);
    text(doc, area(c.buyMm2), cols[4]!, y, 2.2);
    y += 4.2;
    const labels = c.labels.join(' ');
    const lines = doc.splitTextToSize(labels, g.contentW - 12) as string[];
    for (const line of lines) {
      text(doc, line, cols[1]!, y, 1.8, { color: MUTED });
      y += 3.2;
    }
    y += 1.5;
  }
  y += 3;
  const cl = info.cutList;
  const totals = [
    `Copper foil: ${round(cl.foilMm / 1000, 2)} m (${round(cl.foilMm / 304.8, 1)} ft), including 5% for overlaps`,
    `Solder: about ${Math.round(cl.solderG)} g (${round(cl.solderG / 453.6, 2)} lb) for ${round(cl.seamMm / 1000, 2)} m of seams, both sides (rough estimate)`,
    `Foil gap ${info.settings.foilGapMm} mm: the cut-pieces pages are already shrunk by ${info.settings.foilGapMm / 2} mm on every side.`,
  ];
  for (const t of totals) {
    text(doc, t, x, y, 2.2);
    y += 4.5;
  }
  if (info.warnings.length) {
    y += 3;
    text(doc, 'Check before cutting', x, y, 3, { bold: true });
    y += 5;
    for (const w of info.warnings) {
      for (const line of doc.splitTextToSize(`• ${w}`, g.contentW - 8) as string[]) {
        text(doc, line, x, y, 2.1);
        y += 3.8;
      }
    }
  }
  footer(doc, g, '');
}
