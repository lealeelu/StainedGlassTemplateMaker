import type { Drawing, Item, Page } from './drawing';

/** Font size (em) for a given cap height: capital letters are about 0.7 em tall. */
export const CAP_TO_EM = 1 / 0.7;

function esc(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}

const n = (x: number) => +x.toFixed(3);

function itemSvg(it: Item): string {
  switch (it.kind) {
    case 'shape': {
      const d = it.rings.map((r) => 'M' + r.map(([x, y]) => `${n(x)} ${n(y)}`).join('L') + 'Z').join('');
      return `<path d="${d}" fill="${it.fill ?? 'none'}" fill-rule="evenodd" stroke="${it.stroke ?? 'none'}" stroke-width="${it.strokeWidth ?? 0}" stroke-linejoin="round"/>`;
    }
    case 'line':
      return `<line x1="${n(it.from[0])}" y1="${n(it.from[1])}" x2="${n(it.to[0])}" y2="${n(it.to[1])}" stroke="${it.stroke}" stroke-width="${it.strokeWidth}"/>`;
    case 'text':
      return `<text x="${n(it.at[0])}" y="${n(it.at[1] + it.size / 2)}" font-size="${n(it.size * CAP_TO_EM)}" text-anchor="${it.anchor}" fill="${it.color}" font-family="Helvetica, Arial, sans-serif"${it.bold ? ' font-weight="bold"' : ''}>${esc(it.text)}</text>`;
  }
}

/** SVG of a whole sheet, sized in mm. Optionally outlines where the printed pages fall. */
export function drawingToSvg(d: Drawing, pages: Page[] = []): string {
  const grid = pages.length > 1
    ? pages
        .map(
          (p) =>
            `<rect x="${n(p.viewX)}" y="${n(p.viewY)}" width="${n(p.viewW)}" height="${n(p.viewH)}" fill="none" stroke="#2a8fbd" stroke-width="0.4" stroke-dasharray="3 2"/>` +
            `<text x="${n(p.viewX + 3)}" y="${n(p.viewY + 6)}" font-size="5" fill="#2a8fbd" font-family="Helvetica, Arial, sans-serif">${p.row}-${p.col}</text>`,
        )
        .join('')
    : '';
  const w = Math.max(d.width, ...pages.map((p) => p.viewX + p.viewW));
  const h = Math.max(d.height, ...pages.map((p) => p.viewY + p.viewH));
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(w)} ${n(h)}" width="${n(w)}mm" height="${n(h)}mm">` +
    `<rect width="${n(w)}" height="${n(h)}" fill="white"/>` +
    d.items.map(itemSvg).join('') +
    grid +
    '</svg>'
  );
}
