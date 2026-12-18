"""Traces a clean ink mask into smooth centre lines that meet each other.

Pure numpy, like image_cleanup, so it also runs outside Blender.

Steps:
1. Thin the ink to one-pixel centre lines (Zhang-Suen).
2. Walk the centre lines into a graph: strokes between ends and junctions.
3. Prune short spurs (hatching stubs, the tick a crossing leaves) and lone scraps.
4. Close gaps: a loose end that points at a nearby line is joined to it.
5. Optionally extend the remaining loose ends straight on until they meet a line or the border,
   so every glass piece is closed.
6. Smooth each stroke and thin out its points.

Coordinates are pixels, x right and y down, in the full image.
"""

from dataclasses import dataclass, field

import numpy as np

try:
    from .image_cleanup import label
except ImportError:  # run outside the add-on package
    from image_cleanup import label

N8 = [(-1, -1), (-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1)]  # clockwise


@dataclass
class TraceSettings:
    spur_length: float = 0.0  # px; 0 = automatic from the stroke width
    min_stroke: float = 0.0  # px; lone scraps shorter than this go. 0 = automatic
    gap: float = 0.0  # px; loose ends this close to a line join it. 0 = automatic
    extend_ends: bool = True  # carry remaining loose ends on to a line or the border
    max_extend: float = 0.0  # px; 0 = a quarter of the drawing's size
    border: bool = True  # add a rectangle round the drawing
    border_margin: float = 0.0  # px beyond the ink; 0 = automatic
    smooth: float = 2.0  # px, how much wobble to smooth out
    tolerance: float = 0.6  # px, how far the simplified line may stray from the smooth one


@dataclass
class TraceResult:
    lines: list  # list of (N, 2) float arrays, x right, y down
    border: tuple = None  # (x0, y0, x1, y1) when a border was added
    stroke_width: float = 0.0
    joined: int = 0  # gaps closed
    extended: int = 0  # loose ends carried to a line or the border
    loose: int = 0  # loose ends left open
    notes: list = field(default_factory=list)


# ---------------------------------------------------------------- thinning

def _neighbours(img):
    """The 8 neighbours of every pixel, clockwise from top-left, as a list of arrays."""
    p = np.pad(img, 1)
    h, w = img.shape
    return [p[1 + dy:1 + dy + h, 1 + dx:1 + dx + w] for dy, dx in N8]


def thin(mask):
    """Zhang-Suen thinning to one-pixel centre lines."""
    img = mask.astype(np.uint8).copy()
    while True:
        changed = False
        for step in (0, 1):
            nb = _neighbours(img)
            p2, p3, p4, p5, p6, p7, p8, p9 = nb[1], nb[2], nb[3], nb[4], nb[5], nb[6], nb[7], nb[0]
            b = sum(nb)
            ring = [p2, p3, p4, p5, p6, p7, p8, p9, p2]
            a = sum(((ring[i] == 0) & (ring[i + 1] == 1)).astype(np.uint8) for i in range(8))
            if step == 0:
                c = (p2 * p4 * p6 == 0) & (p4 * p6 * p8 == 0)
            else:
                c = (p2 * p4 * p8 == 0) & (p2 * p6 * p8 == 0)
            kill = (img == 1) & (b >= 2) & (b <= 6) & (a == 1) & c
            if kill.any():
                img[kill] = 0
                changed = True
        if not changed:
            return img.astype(bool)


def stroke_width(mask, skeleton):
    """Typical stroke width: ink area over centre-line length."""
    n = skeleton.sum()
    return float(mask.sum() / n) if n else 1.0


def _box_sum(a, r):
    """Sum over a (2r+1)^2 square round every pixel."""
    c = np.pad(a, ((r + 1, r), (r + 1, r))).cumsum(0).cumsum(1)
    k = 2 * r + 1
    return c[k:, k:] - c[:-k, k:] - c[k:, :-k] + c[:-k, :-k]


def tidy_mask(ink):
    """Smooths ragged edges and fills pinholes, which would otherwise thin into loops and spurs."""
    sk = thin(ink)
    width = stroke_width(ink, sk)
    r = max(1, int(round(width / 4)))
    smooth = _box_sum(ink.astype(np.int32), r) * 2 > (2 * r + 1) ** 2  # majority vote
    smooth |= ink & (_box_sum(ink.astype(np.int32), 1) >= 5)  # keep thin faint lines
    holes, n = label(~smooth)
    if n:
        area = np.bincount(holes.ravel(), minlength=n + 1)
        small = area < max(20, 1.5 * width * width)
        small[0] = False
        smooth |= small[holes]
    return smooth


# ---------------------------------------------------------------- graph

class Graph:
    """Nodes are points; edges are pixel paths (lists of (y, x)) between two nodes."""

    def __init__(self):
        self.pos = []  # node id -> (y, x) float
        self.edges = {}  # edge id -> [a, b, path ndarray (k, 2) of y, x]
        self._next = 0

    def add_node(self, p):
        self.pos.append(np.asarray(p, float))
        return len(self.pos) - 1

    def add_edge(self, a, b, path):
        self.edges[self._next] = [a, b, np.asarray(path, float)]
        self._next += 1
        return self._next - 1

    def degree(self):
        d = np.zeros(len(self.pos), int)
        for a, b, _ in self.edges.values():
            d[a] += 1
            d[b] += 1
        return d

    def incident(self):
        inc = [[] for _ in self.pos]
        for e, (a, b, _) in self.edges.items():
            inc[a].append(e)
            inc[b].append(e)
        return inc


def _length(path):
    return float(np.hypot(*np.diff(path, axis=0).T).sum()) if len(path) > 1 else 0.0


def build_graph(sk):
    """Walks a one-pixel skeleton into a Graph."""
    h, w = sk.shape
    nb = _neighbours(sk.astype(np.uint8))
    count = sum(nb)
    ring = nb + [nb[0]]
    crossings = sum(((ring[i] == 0) & (ring[i + 1] == 1)).astype(np.uint8) for i in range(8))
    is_node = sk & ((count == 1) | (crossings >= 3) | (count == 0))
    node_lab, n_nodes = label(is_node)

    g = Graph()
    ys, xs = np.nonzero(node_lab)
    labs = node_lab[ys, xs]
    cnt = np.maximum(np.bincount(labs, minlength=n_nodes + 1), 1)
    cy = np.bincount(labs, ys, n_nodes + 1) / cnt
    cx = np.bincount(labs, xs, n_nodes + 1) / cnt
    for i in range(1, n_nodes + 1):
        g.add_node((cy[i], cx[i]))

    visited = np.zeros((h, w), bool)

    def step_options(y, x):
        out = []
        for dy, dx in N8:
            yy, xx = y + dy, x + dx
            if 0 <= yy < h and 0 <= xx < w and sk[yy, xx]:
                out.append((yy, xx, dy == 0 or dx == 0))
        return out

    def walk(start_node, y, x, py, px):
        """From node pixel (py, px) step onto (y, x) and follow to the next node."""
        path = [g.pos[start_node], (y, x)]
        visited[y, x] = True
        while True:
            if node_lab[y, x]:
                return node_lab[y, x] - 1, path
            opts = [(yy, xx, ortho) for yy, xx, ortho in step_options(y, x)
                    if (yy, xx) != (py, px) and (node_lab[yy, xx] or not visited[yy, xx])]
            # Not straight back into the cluster we started from.
            nodes = [o for o in opts if node_lab[o[0], o[1]] and (o[0], o[1]) != (py, px)
                     and (len(path) > 3 or node_lab[o[0], o[1]] - 1 != start_node)]
            if nodes:
                yy, xx, _ = nodes[0]
            elif opts:
                opts.sort(key=lambda o: not o[2])  # straight steps first, so corners aren't skipped
                yy, xx, _ = opts[0]
            else:
                return None, path  # dead end (shouldn't happen on a clean skeleton)
            py, px, y, x = y, x, yy, xx
            if not node_lab[y, x]:
                visited[y, x] = True
            path.append((y, x))

    ys, xs = np.nonzero(is_node)
    for y, x in zip(ys, xs):
        a = node_lab[y, x] - 1
        for yy, xx, _ in step_options(y, x):
            if node_lab[yy, xx] or visited[yy, xx]:
                continue
            b, path = walk(a, yy, xx, y, x)
            if b is None:
                b = g.add_node(path[-1])
            path[-1] = g.pos[b] if node_lab[int(path[-1][0]), int(path[-1][1])] else path[-1]
            g.add_edge(a, b, path)

    # Closed loops with no node on them (an eye, a dot): start anywhere.
    rest = sk & ~visited & ~is_node
    while rest.any():
        y, x = map(int, np.argwhere(rest)[0])
        n = g.add_node((y, x))
        visited[y, x] = True
        opts = [(yy, xx) for yy, xx, _ in step_options(y, x) if not visited[yy, xx]]
        if not opts:
            rest[y, x] = False
            continue
        path = [(y, x)]
        cy, cx, py, px = opts[0][0], opts[0][1], y, x
        while True:
            visited[cy, cx] = True
            path.append((cy, cx))
            nxt = [(yy, xx, o) for yy, xx, o in step_options(cy, cx) if not visited[yy, xx]]
            if not nxt:
                break
            nxt.sort(key=lambda o: not o[2])
            py, px, cy, cx = cy, cx, nxt[0][0], nxt[0][1]
        path.append((y, x))
        g.add_edge(n, n, path)
        rest &= ~visited
    return g


# ---------------------------------------------------------------- tidying

def merge_degree_two(g):
    """Joins the two strokes at every node where exactly two meet."""
    changed = True
    while changed:
        changed = False
        inc = g.incident()
        for n, es in enumerate(inc):
            if len(es) != 2 or es[0] == es[1]:
                continue
            e1, e2 = es
            a1, b1, p1 = g.edges[e1]
            a2, b2, p2 = g.edges[e2]
            if b1 != n:
                a1, b1, p1 = b1, a1, p1[::-1]
            if a2 != n:
                a2, b2, p2 = b2, a2, p2[::-1]
            del g.edges[e1], g.edges[e2]
            g.add_edge(a1, b2, np.vstack([p1, p2[1:]]))
            changed = True
            break


def prune(g, spur_length, min_stroke):
    """Removes short spurs (stubs off a line), tiny loops hanging off a junction (a pinhole in
    a blob of ink) and short lone scraps."""
    for _ in range(3):
        deg = g.degree()
        drop = []
        for e, (a, b, p) in g.edges.items():
            length = _length(p)
            if a == b:
                if deg[a] > 2 and length < 2 * spur_length:
                    drop.append(e)
            elif deg[a] == 1 and deg[b] == 1:
                if length < min_stroke:
                    drop.append(e)
            elif (deg[a] == 1 or deg[b] == 1) and length < spur_length:
                drop.append(e)
        if not drop:
            break
        for e in drop:
            del g.edges[e]
        merge_degree_two(g)


def _end_direction(path, at_start, span):
    """Unit vector pointing out of the path at one end (y, x)."""
    p = path if at_start else path[::-1]
    end = p[0]
    k = 1
    while k < len(p) - 1 and np.hypot(*(p[k] - end)) < span:
        k += 1
    d = end - p[k]
    n = np.hypot(*d)
    return d / n if n else d


def _segments(g):
    """All edge segments as (start, end, edge id, index) arrays for distance queries."""
    s, t, eid, idx = [], [], [], []
    for e, (_, _, p) in g.edges.items():
        if len(p) < 2:
            continue
        s.append(p[:-1]); t.append(p[1:])
        eid.append(np.full(len(p) - 1, e)); idx.append(np.arange(len(p) - 1))
    if not s:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros(0, int), np.zeros(0, int)
    return np.vstack(s), np.vstack(t), np.concatenate(eid), np.concatenate(idx)


def _split(g, e, i, point):
    """Splits edge e at segment i, at point. Returns the new node."""
    a, b, p = g.edges.pop(e)
    n = g.add_node(point)
    g.add_edge(a, n, np.vstack([p[:i + 1], [point]]))
    g.add_edge(n, b, np.vstack([[point], p[i + 1:]]))
    return n


def _ray_hit(origin, d, s, t, skip):
    """First crossing of the ray origin + u*d (u > 0) with segments s->t. Returns (u, k) or None."""
    if len(s) == 0:
        return None
    e = t - s
    denom = d[0] * e[:, 1] - d[1] * e[:, 0]
    ok = np.abs(denom) > 1e-9
    q = s - origin
    with np.errstate(divide='ignore', invalid='ignore'):
        u = (q[:, 0] * e[:, 1] - q[:, 1] * e[:, 0]) / denom
        v = (q[:, 0] * d[1] - q[:, 1] * d[0]) / denom
    hit = ok & (u > 1e-6) & (v >= 0) & (v <= 1) & ~skip
    if not hit.any():
        return None
    k = int(np.argmin(np.where(hit, u, np.inf)))
    return float(u[k]), k


def _loose_ends(g):
    """[(node, edge, outward direction)] for every loose end not on the border."""
    deg, inc = g.degree(), g.incident()
    on_box = set(g.box_nodes)
    out = []
    for n in range(len(g.pos)):
        if deg[n] != 1 or n in on_box:
            continue
        e = inc[n][0]
        a, _, p = g.edges[e]
        out.append((n, e, a == n))
    return out


def _join(g, n, q, e2, i2):
    """Connects node n with a straight line to point q on edge e2 (segment i2)."""
    a2, b2, _ = g.edges[e2]
    m = next((m for m in (a2, b2) if np.hypot(*(g.pos[m] - q)) < 1.5), None)
    if m is None:
        m = _split(g, e2, i2, q)
    if m != n:
        g.add_edge(n, m, np.array([g.pos[n], g.pos[m]]))


def close_gaps(g, gap, extend, box, width, max_extend):
    """Joins loose ends across small gaps; with extend, carries the rest straight on to a line or
    the box (when there is one), up to max_extend. Returns (joined, extended)."""
    joined = extended = 0
    span = max(6.0, 3 * width)

    def direction(n, e, at_start):
        return _end_direction(g.edges[e][2], at_start, span)

    # 1. Two loose ends facing each other: the commonest break in a pencil line.
    while True:
        ends = _loose_ends(g)
        best = None
        for i, (n1, e1, s1) in enumerate(ends):
            p1, d1 = g.pos[n1], direction(n1, e1, s1)
            for n2, e2, s2 in ends[i + 1:]:
                v = g.pos[n2] - p1
                dist = np.hypot(*v)
                if dist > gap or dist < 1e-9 or (e1 == e2 and _length(g.edges[e1][2]) < 4 * gap):
                    continue
                d2 = direction(n2, e2, s2)
                c1, c2 = v @ d1 / dist, -(v @ d2) / dist
                if c1 < 0.5 or c2 < 0.5:
                    continue
                score = dist * (3 - c1 - c2)
                if best is None or score < best[0]:
                    best = (score, n1, n2)
        if best is None:
            break
        _, n1, n2 = best
        g.add_edge(n1, n2, np.array([g.pos[n1], g.pos[n2]]))
        joined += 1

    # 2. A loose end that stops just short of another line.
    while True:
        s, t, eid, idx = _segments(g)
        done = True
        for n, e, at_start in _loose_ends(g):
            pt, d = g.pos[n], direction(n, e, at_start)
            plen = len(g.edges[e][2])
            near_own = (eid == e) & ((idx < 4 * span) if at_start else (idx > plen - 2 - 4 * span))
            seg = t - s
            tt = np.clip(((pt - s) * seg).sum(1) / np.maximum((seg ** 2).sum(1), 1e-9), 0, 1)
            close = s + seg * tt[:, None]
            vec = close - pt
            dist = np.hypot(vec[:, 0], vec[:, 1])
            cos = (vec @ d) / np.maximum(dist, 1e-9)
            ok = (dist < gap) & (cos > 0.5) & ~near_own
            if not ok.any():
                continue
            k = int(np.argmin(np.where(ok, dist * (2 - cos), np.inf)))
            _join(g, n, close[k], int(eid[k]), int(idx[k]))
            joined += 1
            done = False
            break
        if done:
            break

    # 3. Carry the rest straight on to the first line or the border.
    if extend:
        y0, x0, y1, x1 = box if box is not None else (-np.inf, -np.inf, np.inf, np.inf)
        tried = set()
        while True:
            s, t, eid, idx = _segments(g)
            done = True
            for n, e, at_start in _loose_ends(g):
                if n in tried:
                    continue
                tried.add(n)
                pt, d = g.pos[n], direction(n, e, at_start)
                plen = len(g.edges[e][2])
                near_own = (eid == e) & ((idx < 4 * span) if at_start else (idx > plen - 2 - 4 * span))
                hit = _ray_hit(pt, d, s, t, near_own)
                us = [(lim - pt[c]) / d[c] for lim, c in ((y0, 0), (y1, 0), (x0, 1), (x1, 1))
                      if np.isfinite(lim) and abs(d[c]) > 1e-9 and (lim - pt[c]) / d[c] > 0]
                u_box = min(us) if us else np.inf
                if hit is not None and hit[0] <= min(u_box, max_extend):
                    u, k = hit
                    q = pt + u * d
                    _split_and_join(g, n, q, int(eid[k]), int(idx[k]))
                elif u_box <= max_extend:
                    m = g.add_node(pt + u_box * d)
                    g.add_edge(n, m, np.array([pt, g.pos[m]]))
                    g.box_nodes.append(m)
                else:
                    continue
                extended += 1
                done = False
                break
            if done:
                break
    merge_degree_two(g)
    return joined, extended


def _split_and_join(g, n, q, e2, i2):
    m = _split(g, e2, i2, q)
    g.add_edge(n, m, np.array([g.pos[n], q]))


def add_border(g, box):
    """A rectangle through every point where a line was carried onto the box."""
    y0, x0, y1, x1 = box
    corners = [(y0, x0), (y0, x1), (y1, x1), (y1, x0)]
    side_pts = [[] for _ in range(4)]
    for m in g.box_nodes:
        y, x = g.pos[m]
        dists = [abs(y - y0), abs(x - x1), abs(y - y1), abs(x - x0)]
        side_pts[int(np.argmin(dists))].append(m)
    cn = [g.add_node(c) for c in corners]
    for i in range(4):
        a, b = cn[i], cn[(i + 1) % 4]
        pa, pb = g.pos[a], g.pos[b]
        L = np.hypot(*(pb - pa))
        along = sorted(side_pts[i], key=lambda m: np.hypot(*(g.pos[m] - pa)) / L)
        chain = [a] + along + [b]
        for u, v in zip(chain, chain[1:]):
            g.add_edge(u, v, np.array([g.pos[u], g.pos[v]]))


# ---------------------------------------------------------------- smoothing

def resample(p, step=1.0):
    """Points every `step` px along the path, keeping every original corner's position."""
    seg = np.hypot(*np.diff(p, axis=0).T)
    out = [p[:1]]
    for a, b, L in zip(p[:-1], p[1:], seg):
        n = max(1, int(np.ceil(L / step)))
        t = np.arange(1, n + 1)[:, None] / n
        out.append(a + (b - a) * t)
    return np.vstack(out)


def smooth_path(p, sigma, closed=False):
    """Gaussian smoothing that keeps both ends where they are."""
    p = resample(p)
    r = int(3 * sigma)
    if sigma <= 0 or len(p) < 2 * r + 3:
        return p
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    k /= k.sum()
    if closed:
        q = np.vstack([p[-r - 1:-1], p, p[1:r + 1]])
        out = np.stack([np.convolve(q[:, i], k, 'valid') for i in range(2)], 1)
        out[-1] = out[0]
        return out
    q = np.vstack([2 * p[0] - p[r:0:-1], p, 2 * p[-1] - p[-2:-r - 2:-1]])  # mirror past the ends
    out = np.stack([np.convolve(q[:, i], k, 'valid') for i in range(2)], 1)
    out[0], out[-1] = p[0], p[-1]
    return out


def simplify(p, tol):
    """Douglas-Peucker."""
    if len(p) < 3:
        return p
    keep = np.zeros(len(p), bool)
    keep[0] = keep[-1] = True
    stack = [(0, len(p) - 1)]
    while stack:
        i, j = stack.pop()
        if j <= i + 1:
            continue
        a, b = p[i], p[j]
        ab = b - a
        L = np.hypot(*ab)
        q = p[i + 1:j] - a
        if L < 1e-9:
            d = np.hypot(q[:, 0], q[:, 1])
        else:
            d = np.abs(q[:, 0] * ab[1] - q[:, 1] * ab[0]) / L
        k = int(np.argmax(d))
        if d[k] > tol:
            keep[i + 1 + k] = True
            stack += [(i, i + 1 + k), (i + 1 + k, j)]
    return p[keep]


# ---------------------------------------------------------------- all together

def trace(ink, settings=None):
    """ink: bool mask, top row first. Returns a TraceResult."""
    settings = settings or TraceSettings()
    res = TraceResult(lines=[])
    if not ink.any():
        res.notes.append('No lines found in the image')
        return res

    # Work on the inked area only, with room for the border.
    ink = tidy_mask(ink)
    ys, xs = np.nonzero(ink)
    sk = thin(ink)
    width = stroke_width(ink, sk)
    res.stroke_width = width
    margin = settings.border_margin or max(10.0, 0.02 * max(np.ptp(ys), np.ptp(xs)))
    box = (ys.min() - margin, xs.min() - margin, ys.max() + margin, xs.max() + margin)

    g = build_graph(sk)
    g.box_nodes = []
    merge_degree_two(g)
    spur = settings.spur_length or max(8.0, 4 * width)
    scrap = settings.min_stroke or max(20.0, 12 * width)
    prune(g, spur, scrap)

    size = max(np.ptp(ys), np.ptp(xs))
    gap = settings.gap or max(15.0, 0.025 * size, 4 * width)
    res.joined, res.extended = close_gaps(
        g, gap, settings.extend_ends, box if settings.border else None, width,
        settings.max_extend or 0.25 * size)
    if settings.border:
        add_border(g, box)
        res.border = (box[1], box[0], box[3], box[2])
    merge_degree_two(g)
    res.loose = int((g.degree() == 1).sum())

    for a, b, p in g.edges.values():
        if len(p) < 2:
            continue
        closed = a == b and len(p) > 3
        # Straight joins and the border keep their exact corners.
        on_box = settings.border and bool(np.all(
            (np.abs(p[:, 0] - box[0]) < 0.5) | (np.abs(p[:, 0] - box[2]) < 0.5) |
            (np.abs(p[:, 1] - box[1]) < 0.5) | (np.abs(p[:, 1] - box[3]) < 0.5)))
        straight = len(p) == 2 or on_box
        q = simplify(p, 0.01) if on_box else p if straight else simplify(smooth_path(p, settings.smooth, closed), settings.tolerance)
        res.lines.append(q[:, ::-1].copy())  # (y, x) -> (x, y)
    return res
