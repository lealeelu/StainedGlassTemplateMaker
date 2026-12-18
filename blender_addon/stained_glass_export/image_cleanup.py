"""Turns a photo or scan of a line drawing into a clean ink mask.

Pure numpy (Blender ships numpy but not scipy or OpenCV), so it also runs outside Blender.

Steps:
1. Even out the lighting: divide by an estimate of the bare paper brightness.
2. Remove notebook ruled lines: find the evenly spaced family of long near-horizontal lines,
   follow each one, and paint it out except where a drawn stroke crosses it.
3. Threshold with hysteresis: strong ink starts a stroke, fainter ink joined to it is kept.
   Light shading and faint guide sketches never reach the strong level, so they drop out.
4. Drop specks smaller than a minimum area.
"""

from dataclasses import dataclass, field

import numpy as np


@dataclass
class CleanupSettings:
    strong: float = 0.30  # darkness (0 paper .. 1 black) that always counts as ink
    weak: float = 0.18  # darkness kept when joined to strong ink
    min_area: int = 150  # px; smaller blobs are specks
    remove_ruled: bool = True


@dataclass
class CleanupResult:
    darkness: np.ndarray  # float32, 0 paper .. 1 black, after lighting and ruled lines
    ink: np.ndarray  # bool
    ruled_lines: int = 0
    ruled_spacing: float = 0.0
    notes: list = field(default_factory=list)


# ---------------------------------------------------------------- lighting

def _block_mean(a, f):
    h, w = a.shape[0] // f * f, a.shape[1] // f * f
    return a[:h, :w].reshape(h // f, f, w // f, f).mean((1, 3))


def _max_filter(a, r):
    p = np.pad(a, r, mode='edge')
    out = a.copy()
    for dy in range(-r, r + 1):
        for dx in range(-r, r + 1):
            np.maximum(out, p[r + dy:r + dy + a.shape[0], r + dx:r + dx + a.shape[1]], out=out)
    return out


def _upsample(small, shape):
    """Bilinear resize of a small grid of block centres back to full size."""
    h, w = shape
    sh, sw = small.shape
    ys = np.clip((np.arange(h) + 0.5) * sh / h - 0.5, 0, sh - 1)
    xs = np.clip((np.arange(w) + 0.5) * sw / w - 0.5, 0, sw - 1)
    y0 = np.floor(ys).astype(int); y1 = np.minimum(y0 + 1, sh - 1); fy = (ys - y0)[:, None]
    x0 = np.floor(xs).astype(int); x1 = np.minimum(x0 + 1, sw - 1); fx = (xs - x0)[None, :]
    top = small[y0][:, x0] * (1 - fx) + small[y0][:, x1] * fx
    bot = small[y1][:, x0] * (1 - fx) + small[y1][:, x1] * fx
    return top * (1 - fy) + bot * fy


def darkness_map(gray):
    """gray: float 0..1. Returns ink darkness 0..1 relative to the local paper brightness."""
    block = max(8, min(gray.shape) // 190)
    paper = _max_filter(_block_mean(gray, block), 2)  # brightest nearby block = bare paper
    paper = _upsample(paper, gray.shape)
    return np.clip(1 - gray / np.maximum(paper, 1e-3), 0, 1).astype(np.float32)


# ---------------------------------------------------------------- ruled lines

def _strip_peaks(dark, strip):
    """Row positions of horizontal-line peaks in overlapping vertical strips."""
    xs, peaks = [], []
    box5, box61 = np.ones(5) / 5, np.ones(61) / 61
    for x0 in range(0, dark.shape[1] - strip + 1, strip // 2):
        p = np.convolve(dark[:, x0:x0 + strip].mean(1), box5, 'same')
        base = np.convolve(p, box61, 'same')
        mid = p[1:-1]
        loc = (mid >= p[:-2]) & (mid > p[2:]) & (mid > 0.12) & (mid > base[1:-1] * 2)
        xs.append(x0 + strip / 2)
        peaks.append(np.nonzero(loc)[0] + 1)
    return np.array(xs), peaks


def _chains(xs, peaks, tol=12):
    """Links peaks in neighbouring strips into chains that follow one line."""
    step = xs[1] - xs[0] if len(xs) > 1 else 1
    live, done = [], []
    for i, ys in enumerate(peaks):
        used, nxt = set(), []
        for c in live:
            slope = (c[-1][1] - c[-2][1]) / (c[-1][0] - c[-2][0]) if len(c) > 1 else 0
            pred = c[-1][1] + slope * (xs[i] - c[-1][0])
            if len(ys):
                j = int(np.argmin(np.abs(ys - pred)))
                if abs(ys[j] - pred) <= tol and j not in used:
                    used.add(j)
                    c.append((xs[i], ys[j]))
                    nxt.append(c)
                    continue
            (done if c[-1][0] < xs[i] - 2 * step else nxt).append(c)
        nxt += [[(xs[i], y)] for j, y in enumerate(ys) if j not in used]
        live = nxt
    return done + live


def _refit(f, px, py, spacing, rounds):
    n = 0
    for r in rounds:
        m = np.abs(py - np.polyval(f, px)) < max(5, r * spacing)
        if m.sum() < 6:
            break
        f, n = np.polyfit(px[m], py[m], 2), int(m.sum())
    return f, n


def find_ruled_lines(dark):
    """Returns (polynomials y(x), spacing) for the notebook's ruled lines, or ([], 0) if none."""
    h, w = dark.shape
    xs, peaks = _strip_peaks(dark, strip=max(48, w // 42))
    if not any(len(p) for p in peaks):
        return [], 0.0
    px = np.concatenate([np.full(len(p), x) for x, p in zip(xs, peaks)]).astype(float)
    py = np.concatenate(peaks).astype(float)
    long_chains = [np.array(c) for c in _chains(xs, peaks) if c[-1][0] - c[0][0] > 0.3 * w]
    if len(long_chains) < 3:
        return [], 0.0
    fits = [np.polyfit(c[:, 0], c[:, 1], 2 if len(c) > 6 else 1) for c in long_chains]
    spacing = np.median(np.diff(np.sort([np.polyval(f, w / 2) for f in fits])))
    fitted = sorted((_refit(f, px, py, spacing, (0.25, 0.12, 0.06)) for f in fits),
                    key=lambda t: np.polyval(t[0], w / 2))

    # Lines closer than half the spacing are one line, or a drawn stroke next to one: keep the
    # better supported.
    kept = []
    for f, n in fitted:
        if kept and abs(np.polyval(f, w / 2) - np.polyval(kept[-1][0], w / 2)) < 0.5 * spacing:
            if n > kept[-1][1]:
                kept[-1] = (f, n)
            continue
        kept.append((f, n))
    fits = [f for f, _ in kept]
    mids = np.array([np.polyval(f, w / 2) for f in fits])
    if len(fits) < 3:
        return [], 0.0
    spacing = float(np.median(np.diff(mids)))

    # Fill lines hidden behind dense drawing, extend to the page edges, then refit each.
    full = [fits[0]]
    for a, b, ma, mb in zip(fits, fits[1:], mids, mids[1:]):
        n = int(round((mb - ma) / spacing))
        full += [a + (b - a) * k / n for k in range(1, n)] + [b]
    while np.polyval(full[0], w / 2) > spacing / 2:
        full.insert(0, 2 * full[0] - full[1])
    while np.polyval(full[-1], w / 2) < h - spacing / 2:
        full.append(2 * full[-1] - full[-2])
    return [_refit(f, px, py, spacing, (0.12, 0.06))[0] for f in full], spacing


def _track(dark, f, win=4, half_col=6, max_drift=8):
    """Follows a ruled line near its fitted path. Returns y per column (nan where absent).

    The peak nearest the expected position wins, so a darker stroke running alongside does not
    pull the track away; with nothing found, the track eases back onto the fitted path."""
    h, w = dark.shape
    pred = np.polyval(f, np.arange(w))
    ys = np.full(w, np.nan)
    rows = np.arange(-win, win + 1)
    for cols in (range(w // 2, w), range(w // 2 - 1, -1, -1)):
        off = 0.0
        for x in cols:
            y0 = int(round(pred[x] + off))
            lo, hi = y0 - win, y0 + win + 1
            if lo < 0 or hi > h:
                continue
            prof = dark[lo:hi, max(0, x - half_col):x + half_col + 1].mean(1)
            score = prof - 0.03 * np.abs(rows + (y0 - pred[x] - off))
            j = int(np.argmax(score))
            if prof[j] < 0.06:
                off *= 0.9
                continue
            ys[x] = lo + j
            off = float(np.clip(0.8 * off + 0.2 * (lo + j - pred[x]), -max_drift, max_drift))
    return ys


def remove_ruled_lines(dark, fits, half=5, max_slant=2.0):
    """Paints each ruled line out, then redraws the strokes that cross it.

    Just above and just below the band, a crossing stroke shows as dark on both sides. For
    every pairing of a point above with a point below (up to max_slant sideways per row of
    band), the straight segment between them is redrawn at the darkness of the lighter end.
    Bare paper on either side stays bare, so the ruled line itself disappears."""
    pad = half + 12  # lets a band run off the top or bottom edge
    dark = np.pad(dark, ((pad, pad), (0, 0)))
    fits = [np.append(np.asarray(f, float)[:-1], f[-1] + pad) for f in fits]
    h, w = dark.shape
    out = dark.copy()
    rows = 2 * half + 1  # band height
    band = np.zeros(dark.shape, bool)
    reach = int(np.ceil(max_slant * (rows + 1) / 2))
    t = (np.arange(rows) + 1) / (rows + 1)  # 0 at the row above, 1 at the row below
    for f in fits:
        ys = _track(dark, f)
        xs = np.nonzero(~np.isnan(ys))[0]
        if len(xs) == 0:
            continue
        yc = ys[xs].astype(int)
        ok = (yc - half - 1 >= 0) & (yc + half + 1 < h)
        xs, yc = xs[ok], yc[ok]
        a, b = yc - half - 1, yc + half + 1
        redraw = np.zeros((rows, w), np.float32)
        for d in range(-reach, reach + 1):
            xa, xb = xs - d, xs + d
            m = (xa >= 0) & (xb < w) & (xa < w) & (xb >= 0)
            v = np.minimum(dark[a[m], xa[m]], dark[b[m], xb[m]])
            keep = v > 0.05
            if not keep.any():
                continue
            x_mid, v = xs[m][keep], v[keep]
            for r in range(rows):
                xr = np.clip(np.round(x_mid - d + 2 * d * t[r]).astype(int), 0, w - 1)
                np.maximum.at(redraw[r], xr, v)
        for r in range(rows):
            yy = yc - half + r
            out[yy, xs] = redraw[r, xs]
            band[yy, xs] = True
    return out[pad:-pad], band[pad:-pad]


# ---------------------------------------------------------------- ink mask

def label(mask):
    """8-connected component labels for a bool image (0 = background), via runs and union-find."""
    h, w = mask.shape
    padded = np.zeros((h, w + 2), np.int8)
    padded[:, 1:-1] = mask
    d = np.diff(padded, axis=1)
    rows_s, cols_s = np.nonzero(d == 1)
    _, cols_e = np.nonzero(d == -1)  # same order as the starts: row-major
    n = len(rows_s)
    parent = np.arange(n)

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    row_first = np.searchsorted(rows_s, np.arange(h + 1))
    for y in range(1, h):
        a0, a1 = row_first[y - 1], row_first[y]
        b0, b1 = row_first[y], row_first[y + 1]
        i = a0
        for j in range(b0, b1):
            s, e = cols_s[j] - 1, cols_e[j] + 1  # 8-connected: touch diagonally
            while i < a1 and cols_e[i] <= s:
                i += 1
            k = i
            while k < a1 and cols_s[k] < e:
                ri, rj = find(k), find(j)
                if ri != rj:
                    parent[max(ri, rj)] = min(ri, rj)
                k += 1
    roots = np.array([find(i) for i in range(n)])
    ids = np.unique(roots, return_inverse=True)[1] + 1
    out = np.zeros((h, w), np.int32)
    for r, s, e, lab in zip(rows_s, cols_s, cols_e, ids):
        out[r, s:e] = lab
    return out, int(ids.max()) if n else 0


def ink_mask(dark, settings, ruled_band=None, spacing=0.0):
    labels, n = label(dark > settings.weak)
    if n == 0:
        return np.zeros(dark.shape, bool)
    strong = np.zeros(n + 1, bool)
    strong[np.unique(labels[dark > settings.strong])] = True
    area = np.bincount(labels.ravel(), minlength=n + 1)
    keep = strong & (area >= settings.min_area)
    if ruled_band is not None:
        # Leftover scraps of ruled line (where the page curls at its edges): blobs lying mostly
        # in a ruled line's band, plus a little either side of it.
        near = ruled_band | np.roll(ruled_band, 3, 0) | np.roll(ruled_band, -3, 0)
        inside = np.bincount(labels[near], minlength=n + 1)
        keep &= ~(inside > 0.7 * area)
        # Scraps beyond the tracked lines: short, flat, horizontal blobs touching nothing else.
        ys, xs = np.nonzero(labels)
        lab = labels[ys, xs]
        y0 = np.full(n + 1, 1 << 30); y1 = np.full(n + 1, -1)
        x0 = np.full(n + 1, 1 << 30); x1 = np.full(n + 1, -1)
        np.minimum.at(y0, lab, ys); np.maximum.at(y1, lab, ys)
        np.minimum.at(x0, lab, xs); np.maximum.at(x1, lab, xs)
        bh, bw = y1 - y0 + 1, x1 - x0 + 1
        flat = (bh < max(12, 0.15 * spacing)) & (bw > 4 * bh) & (bw < 0.25 * dark.shape[1])
        # ... and wider-spread ruled scraps where the page curls: lying sideways like a ruled
        # line, but much thinner than the drawn strokes.
        ink = labels > 0
        edge = ink & ~(np.roll(ink, 1, 0) & np.roll(ink, -1, 0) & np.roll(ink, 1, 1) & np.roll(ink, -1, 1))
        rim = np.bincount(labels[edge], minlength=n + 1)
        thick = 2 * area / np.maximum(rim, 1)  # stroke width: area over half the outline
        typical = np.median(np.repeat(thick[1:], np.maximum(area[1:] // 50, 1)))
        # Only away from the drawing itself (outside the box round its big pieces), so a faint
        # drawn line inside the picture is never taken for one.
        big = keep & (area >= 0.05 * area[keep].sum()) if keep.any() else keep
        big[0] = False
        if big.any():
            cy, cx = (y0 + y1) / 2, (x0 + x1) / 2
            outside = ((cy < y0[big].min()) | (cy > y1[big].max()) |
                       (cx < x0[big].min()) | (cx > x1[big].max()))
            flat |= (bw > 4 * bh) & (thick < 0.6 * typical) & outside
        flat[0] = False
        keep &= ~flat
    # Smudges in the photo's margin (a fingertip, the page edge): blobs touching the edge of the
    # image that stay within a thin strip along it.
    h, w = dark.shape
    strip = max(8, int(0.03 * min(h, w)))
    edge = np.zeros(n + 1, bool)
    for side in (labels[0], labels[-1], labels[:, 0], labels[:, -1]):
        edge[np.unique(side)] = True
    inner = np.zeros(n + 1, bool)
    inner[np.unique(labels[strip:-strip, strip:-strip])] = True
    keep &= ~(edge & ~inner)
    keep[0] = False
    return keep[labels]


# ---------------------------------------------------------------- all together

def cleanup(rgb, settings=None):
    """rgb: HxWx3 (or HxW) array, uint8 or float 0..1, top row first."""
    settings = settings or CleanupSettings()
    img = np.asarray(rgb, np.float32)
    if img.max() > 1.5:
        img = img / 255.0
    gray = img.mean(2) if img.ndim == 3 else img
    dark = darkness_map(gray)
    fits, spacing = find_ruled_lines(dark) if settings.remove_ruled else ([], 0.0)
    band = None
    if fits:
        dark, band = remove_ruled_lines(dark, fits)
    return CleanupResult(dark, ink_mask(dark, settings, band, spacing), len(fits), spacing)


def apply_levels(rgb, black=0.0, white=1.0, gamma=1.0):
    """Levels, as in a photo editor: values at or below black become 0, at or above white
    become 1, and gamma above 1 lightens the midtones (below 1 darkens them)."""
    if black <= 0.0 and white >= 1.0 and gamma == 1.0:
        return rgb
    white = max(white, black + 1e-3)
    t = np.clip((rgb - black) / (white - black), 0.0, 1.0)
    return t if gamma == 1.0 else t ** (1.0 / gamma)


def histogram_image(gray, black, white, gamma, width=256, height=96):
    """A levels graph as an RGBA float image (bottom row first): the brightness histogram,
    the range clipped to black or white shaded, and markers for black, midtone and white."""
    counts, _ = np.histogram(gray, bins=width, range=(0.0, 1.0))
    peak = np.sort(counts)[-max(3, width // 50)]  # ignore the paper's spike or a few outliers
    # Square root, so the few dark pixels of the lines show next to the paper.
    bars = np.minimum(np.sqrt(counts / max(peak, 1)), 1.0) * (height - 2)
    img = np.empty((height, width, 4), np.float32)
    img[:] = (0.16, 0.16, 0.16, 1.0)
    rows = np.arange(height)[:, None]
    x = (np.arange(width) + 0.5) / width
    clipped = (x < black) | (x > white)
    img[(rows < bars[None]) & ~clipped[None]] = (0.82, 0.82, 0.82, 1.0)
    img[(rows < bars[None]) & clipped[None]] = (0.45, 0.45, 0.45, 1.0)
    img[:, clipped, :3] *= 0.7
    mid = black + (white - black) * 0.5 ** gamma

    def mark(v, colour):
        c = int(np.clip(round(v * (width - 1)), 0, width - 1))
        img[:, max(c - 1, 0):c + 1] = colour

    mark(black, (0.0, 0.0, 0.0, 1.0))
    mark(mid, (0.5, 0.5, 0.5, 1.0))
    mark(white, (1.0, 1.0, 1.0, 1.0))
    return img
