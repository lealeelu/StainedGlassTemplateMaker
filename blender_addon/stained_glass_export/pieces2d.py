"""Turns a network of 2D lines into the glass pieces they enclose.

Pure numpy, so it also runs outside Blender. Units are whatever the lines are in (mm from the
add-on); tolerances are in the same units.

Steps:
1. Split every line where it crosses another, and where an end stops on (or just short of)
   another line.
2. Weld points closer than `snap`.
3. Remove dangling lines (one end touching nothing), which cannot bound a piece.
4. Bridge islands: a closed shape floating inside a piece (an eye, a dot) is joined to the
   nearest line, because glass cannot be cut with a hole in it.
5. Walk the faces of the planar graph. Each bounded face is a piece; the outside is dropped.
6. Merge slivers smaller than `min_area` into the neighbour they share most edge with.
"""

from dataclasses import dataclass, field

import numpy as np


@dataclass
class PiecesResult:
    vertices: np.ndarray  # (n, 2)
    faces: list  # lists of vertex indices, counter-clockwise
    bridges: int = 0  # islands joined to their surroundings (each by two lines)
    dangling: int = 0  # dangling lines removed
    merged: int = 0  # slivers merged into a neighbour
    notes: list = field(default_factory=list)


# ---------------------------------------------------------------- splitting

def _segments(lines):
    s, t = [], []
    for l in lines:
        l = np.asarray(l, float)
        if len(l) < 2:
            continue
        keep = np.r_[True, np.hypot(*np.diff(l, axis=0).T) > 1e-9]
        l = l[keep]
        s.append(l[:-1])
        t.append(l[1:])
    if not s:
        return np.zeros((0, 2)), np.zeros((0, 2))
    return np.vstack(s), np.vstack(t)


def _split_points(s, t, snap):
    """For every segment, the parameters (0..1) where it must be split."""
    n = len(s)
    cuts = [[0.0, 1.0] for _ in range(n)]
    lo = np.minimum(s, t) - snap
    hi = np.maximum(s, t) + snap
    d = t - s
    L2 = np.maximum((d ** 2).sum(1), 1e-18)
    for i in range(n):
        # Candidates whose boxes overlap this one, later in the list (each pair once).
        j = np.arange(i + 1, n)
        ok = ((lo[j] <= hi[i]).all(1) & (hi[j] >= lo[i]).all(1))
        j = j[ok]
        if len(j) == 0:
            continue
        p, r = s[i], d[i]
        q, u = s[j], d[j]
        denom = r[0] * u[:, 1] - r[1] * u[:, 0]
        qp = q - p
        with np.errstate(divide='ignore', invalid='ignore'):
            ta = (qp[:, 0] * u[:, 1] - qp[:, 1] * u[:, 0]) / denom
            tb = (qp[:, 0] * r[1] - qp[:, 1] * r[0]) / denom
        cross = (np.abs(denom) > 1e-12) & (ta > 1e-9) & (ta < 1 - 1e-9) & (tb > 1e-9) & (tb < 1 - 1e-9)
        for k in np.nonzero(cross)[0]:
            cuts[i].append(float(ta[k]))
            cuts[j[k]].append(float(tb[k]))
        # An end of one segment lying on (or within snap of) the middle of the other.
        for end in (s[i], t[i]):
            w = end - q
            tt = np.clip((w * u).sum(1) / L2[j], 0, 1)
            dist = np.hypot(*(q + u * tt[:, None] - end).T)
            hit = (dist < snap) & (tt > 1e-9) & (tt < 1 - 1e-9)
            for k in np.nonzero(hit)[0]:
                cuts[j[k]].append(float(tt[k]))
        for jj in j:
            for end in (s[jj], t[jj]):
                w = end - p
                tt = float(np.clip(w @ r / L2[i], 0, 1))
                if 1e-9 < tt < 1 - 1e-9 and np.hypot(*(p + r * tt - end)) < snap:
                    cuts[i].append(tt)
    return cuts


class _Welder:
    """Gives nearby points the same index (grid hashing)."""

    def __init__(self, snap):
        self.snap = max(snap, 1e-9)
        self.pts = []
        self.grid = {}
        self.merged = 0  # points moved onto a different, nearby point

    def add(self, p):
        cx, cy = int(np.floor(p[0] / self.snap)), int(np.floor(p[1] / self.snap))
        for gx in (cx - 1, cx, cx + 1):
            for gy in (cy - 1, cy, cy + 1):
                for k in self.grid.get((gx, gy), ()):
                    d = np.hypot(*(self.pts[k] - p))
                    if d < self.snap:
                        self.merged += d > 1e-9
                        return k
        self.pts.append(np.asarray(p, float))
        self.grid.setdefault((cx, cy), []).append(len(self.pts) - 1)
        return len(self.pts) - 1


def planar_graph(lines, snap):
    """Points and undirected edges (i, j) with every crossing split and near points welded."""
    s, t = _segments(lines)
    cuts = _split_points(s, t, snap)
    weld = _Welder(snap)
    edges = set()
    for i in range(len(s)):
        ts = sorted(set(round(c, 12) for c in cuts[i]))
        idx = [weld.add(s[i] + (t[i] - s[i]) * c) for c in ts]
        for a, b in zip(idx, idx[1:]):
            if a != b:
                edges.add((min(a, b), max(a, b)))
    planar_graph.merged = weld.merged
    return np.array(weld.pts) if weld.pts else np.zeros((0, 2)), edges


def clean_lines(lines, snap):
    """Merges points closer than snap, splits lines where they cross, and deletes loose
    geometry (lines with a free end, repeatedly). Returns (lines, points merged, loose ends
    removed): the lines run between junctions, closed loops end where they start."""
    pts, edges = planar_graph(lines, snap)
    merged = planar_graph.merged
    adj = _adjacency(len(pts), edges)
    loose = sum(1 for nb in adj if len(nb) == 1)
    remove_dangling(len(pts), edges)
    adj = _adjacency(len(pts), edges)
    used = set()
    out = []

    def walk(a, b):
        path = [a, b]
        used.add((min(a, b), max(a, b)))
        while len(adj[path[-1]]) == 2 and path[-1] != path[0]:
            nxt = next(iter(adj[path[-1]] - {path[-2]}))
            e = (min(path[-1], nxt), max(path[-1], nxt))
            if e in used:
                break
            used.add(e)
            path.append(nxt)
        out.append(pts[path])

    for v in range(len(pts)):
        if len(adj[v]) not in (0, 2):
            for u in sorted(adj[v]):
                if (min(u, v), max(u, v)) not in used:
                    walk(v, u)
    for a, b in sorted(edges):  # loops with no junction on them
        if (a, b) not in used:
            walk(a, b)
    return out, merged, loose


# ---------------------------------------------------------------- tidying

def _adjacency(n, edges):
    adj = [set() for _ in range(n)]
    for a, b in edges:
        adj[a].add(b)
        adj[b].add(a)
    return adj


def remove_dangling(n, edges):
    """Strips edges with a free end, repeatedly. Returns the number of edges removed."""
    adj = _adjacency(n, edges)
    stack = [v for v in range(n) if len(adj[v]) == 1]
    removed = 0
    while stack:
        v = stack.pop()
        if len(adj[v]) != 1:
            continue
        (u,) = adj[v]
        adj[v].discard(u)
        adj[u].discard(v)
        edges.discard((min(u, v), max(u, v)))
        removed += 1
        if len(adj[u]) == 1:
            stack.append(u)
    return removed


def _components(n, edges):
    adj = _adjacency(n, edges)
    comp = np.full(n, -1)
    c = 0
    for v in range(n):
        if comp[v] >= 0 or not adj[v]:
            continue
        stack = [v]
        comp[v] = c
        while stack:
            x = stack.pop()
            for y in adj[x]:
                if comp[y] < 0:
                    comp[y] = c
                    stack.append(y)
        c += 1
    return comp, c


def _attach(pts, edges, v, ea, eb, tt, foot):
    """Adds a line from vertex v to the point at tt along edge (ea, eb), splitting that edge."""
    if tt < 1e-6:
        w = ea
    elif tt > 1 - 1e-6:
        w = eb
    else:
        w = len(pts)
        pts.append(np.asarray(foot, float))
        edges.discard((min(ea, eb), max(ea, eb)))
        edges.add((min(ea, w), max(ea, w)))
        edges.add((min(eb, w), max(eb, w)))
    if v != w:
        edges.add((min(v, w), max(v, w)))


def bridge_islands(pts, edges):
    """Joins every separate group of lines to the rest, until all are one network.

    A closed shape floating inside a piece would leave that piece with a hole, which glass
    cannot have. So each island gets two lines: one to the nearest line, and one straight out
    the far side, splitting the surrounding piece in two. Returns (points, number of islands)."""
    pts = [p for p in pts]
    islands = 0
    while True:
        P = np.array(pts)
        comp, nc = _components(len(P), edges)
        if nc <= 1:
            return np.array(pts), islands
        # The group spreading widest is the main one (it holds the border).
        spans = []
        for c in range(nc):
            q = P[comp == c]
            spans.append(np.ptp(q[:, 0]) + np.ptp(q[:, 1]))
        main = int(np.argmax(spans))
        E = np.array(sorted(edges))
        best = None
        for c in range(nc):
            if c == main:
                continue
            vs = np.nonzero(comp == c)[0]
            others = E[comp[E[:, 0]] != c]
            a, b = P[others[:, 0]], P[others[:, 1]]
            d = b - a
            L2 = np.maximum((d ** 2).sum(1), 1e-18)
            for v in vs:
                tt = np.clip(((P[v] - a) * d).sum(1) / L2, 0, 1)
                foot = a + d * tt[:, None]
                dist = np.hypot(*(foot - P[v]).T)
                k = int(np.argmin(dist))
                if best is None or dist[k] < best[0]:
                    best = (dist[k], c, v, tuple(others[k]), float(tt[k]), foot[k])
        _, c, v, (ea, eb), tt, foot = best
        out = foot - P[v]
        n = np.hypot(*out)
        _attach(pts, edges, v, ea, eb, tt, foot)
        islands += 1
        if n > 1e-9:
            _far_side_line(pts, edges, P, comp, c, -out / n)


def _far_side_line(pts, edges, P, comp, c, d):
    """Draws a line from the far side of island c (component labels comp, points P as they were)
    straight on in direction d to the first line of another group. Returns True if it found one."""
    vs = np.nonzero(comp == c)[0]
    u = vs[int(np.argmax(P[vs] @ d))]
    E = np.array(sorted(e for e in edges if e[0] < len(P) and e[1] < len(P)
                        and comp[e[0]] != c and comp[e[1]] != c))
    if len(E) == 0:
        return False
    a, b = P[E[:, 0]], P[E[:, 1]]
    e = b - a
    denom = d[0] * e[:, 1] - d[1] * e[:, 0]
    q = a - P[u]
    with np.errstate(divide='ignore', invalid='ignore'):
        ray = (q[:, 0] * e[:, 1] - q[:, 1] * e[:, 0]) / denom
        along = (q[:, 0] * d[1] - q[:, 1] * d[0]) / denom
    hit = (np.abs(denom) > 1e-12) & (ray > 1e-9) & (along >= 0) & (along <= 1)
    if not hit.any():
        return False
    k = int(np.argmin(np.where(hit, ray, np.inf)))
    _attach(pts, edges, u, E[k, 0], E[k, 1], float(along[k]), P[u] + ray[k] * d)
    return True


def brace_single_links(pts, edges):
    """A closed shape joined to the rest by one line only still leaves the piece round it with
    a hole (the line just cuts into it). Adds a second line from the shape's far side.
    Returns (points, number braced)."""
    pts = [p for p in pts]
    braced = 0
    tried = set()
    while True:
        P = np.array(pts)
        link = next((e for e in _cut_edges(P, edges) if e not in tried), None)
        if link is None:
            return np.array(pts), braced
        tried.add(link)
        edges.discard(link)
        comp, nc = _components(len(P), edges)
        edges.add(link)
        u, v = link
        cu, cv = comp[u], comp[v]
        if cu < 0 or cv < 0 or cu == cv:
            continue
        span = [np.ptp(P[comp == k], axis=0).sum() for k in (cu, cv)]
        island, inner, outer = (cu, u, v) if span[0] < span[1] else (cv, v, u)
        d = P[inner] - P[outer]
        n = np.hypot(*d)
        if n > 1e-9 and _far_side_line(pts, edges, P, comp, island, d / n):
            braced += 1


def brace_point_contacts(pts, edges):
    """A shape touching the rest at a single point (a corner resting on a line) leaves the piece
    round it wrapping it, which glass cannot do. Adds a line from the shape's far side.
    Returns (points, number braced)."""
    pts = [p for p in pts]
    braced = 0
    tried = set()
    while True:
        P = np.array(pts)
        found = None
        for f in _raw_faces(P, edges):
            sign = np.sign(_signed_area(P[f]))
            for g in _split_pinches(f):
                if len(g) >= 3 and np.sign(_signed_area(P[g])) != sign:
                    key = frozenset(g)
                    if key not in tried:
                        found = (f, g, key)
                        break
            if found:
                break
        if found is None:
            return np.array(pts), braced
        f, g, key = found
        tried.add(key)
        # The touching point is where the loop g leaves the rest of f.
        counts = {}
        for v in f:
            counts[v] = counts.get(v, 0) + 1
        touch = [v for v in g if counts[v] > 1]
        shape = [v for v in g if counts[v] == 1]
        if not touch or not shape:
            continue
        comp = np.zeros(len(P), int)
        comp[shape] = 1
        d = P[shape].mean(0) - P[touch[0]]
        n = np.hypot(*d)
        if n > 1e-9 and _far_side_line(pts, edges, P, comp, 1, d / n):
            braced += 1


def _raw_faces(pts, edges):
    succ = _successors(pts, edges)
    seen, faces = set(), []
    for start in succ:
        if start in seen:
            continue
        face, he = [], start
        while he not in seen:
            seen.add(he)
            face.append(he[0])
            he = succ[he]
        faces.append(face)
    return faces


def _cut_edges(pts, edges):
    """Edges with the same face on both sides: removing one splits the network."""
    face_of = _half_edge_faces(pts, edges)
    return sorted((a, b) for a, b in edges if face_of[(a, b)] == face_of[(b, a)])


# ---------------------------------------------------------------- faces

def _signed_area(poly):
    x, y = poly[:, 0], poly[:, 1]
    return 0.5 * float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))


def _successors(pts, edges):
    """Next half-edge round each face: from (x, y), turn to the neighbour of y just before x."""
    adj = _adjacency(len(pts), edges)
    succ = {}
    for y, nb in enumerate(adj):
        if not nb:
            continue
        nb = list(nb)
        ang = [np.arctan2(pts[u][1] - pts[y][1], pts[u][0] - pts[y][0]) for u in nb]
        o = [u for _, u in sorted(zip(ang, nb))]
        for i, x in enumerate(o):
            succ[(x, y)] = (y, o[i - 1])
    return succ


def _half_edge_faces(pts, edges):
    """{(u, v): face number} for every half-edge."""
    succ = _successors(pts, edges)
    face_of = {}
    n = 0
    for he in succ:
        if he in face_of:
            continue
        while he not in face_of:
            face_of[he] = n
            he = succ[he]
        n += 1
    return face_of


def walk_faces(pts, edges):
    """Bounded faces of a planar graph as counter-clockwise vertex lists."""
    faces = [f for f in _raw_faces(pts, edges) if len(f) >= 3]
    if not faces:
        return []
    # Each face is walked keeping the same side on its left, so the pieces all wind one way and
    # the outside of each network the other way. The largest face by size is an outside, which
    # tells which way is which, whichever way the y axis points.
    areas = np.array([_signed_area(pts[f]) for f in faces])
    outside_sign = np.sign(areas[np.argmax(np.abs(areas))])
    inner = [f for f, a in zip(faces, areas) if np.sign(a) == -outside_sign and abs(a) > 1e-12]
    out = []
    for f in inner:
        sign = np.sign(_signed_area(pts[f]))
        for g in _split_pinches(f):
            # A part winding the other way is a shape the piece wraps round while touching it
            # at a point: that shape is a face of its own already.
            if len(g) >= 3 and np.sign(_signed_area(pts[g])) == sign:
                out.append(g if sign > 0 else g[::-1])
    return out


def _split_pinches(face):
    """A face that passes through one point twice (two parts touching at a corner) becomes
    separate faces. Parts that double back on themselves (no area) fall away."""
    stack, done = [list(face)], []
    while stack:
        f = stack.pop()
        seen = {}
        for i, v in enumerate(f):
            if v in seen:
                j = seen[v]
                stack.append(f[j:i])
                stack.append(f[:j] + f[i:])
                break
            seen[v] = i
        else:
            done.append(f)
    return done


def merge_slivers(pts, edges, min_area):
    """Removes the longest shared edge run of every piece smaller than min_area, merging it
    into that neighbour. Returns the number merged."""
    merged = 0
    for _ in range(50):
        faces = walk_faces(pts, edges)
        small = [(abs(_signed_area(pts[f])), f) for f in faces if abs(_signed_area(pts[f])) < min_area]
        if not small:
            break
        owner = {}
        for fi, f in enumerate(faces):
            for a, b in zip(f, f[1:] + f[:1]):
                owner[(a, b)] = fi
        changed = False
        for _, f in sorted(small, key=lambda t: t[0]):
            shared = {}
            for a, b in zip(f, f[1:] + f[:1]):
                other = owner.get((b, a))
                if other is not None:
                    shared.setdefault(other, []).append((a, b))
            if not shared:
                # Touches the rest at a point only: just remove it.
                for a, b in zip(f, f[1:] + f[:1]):
                    edges.discard((min(a, b), max(a, b)))
                changed = True
                merged += 1
                break
            best = max(shared.values(), key=lambda es: sum(np.hypot(*(pts[a] - pts[b])) for a, b in es))
            for a, b in best:
                edges.discard((min(a, b), max(a, b)))
            changed = True
            merged += 1
            break  # faces changed; walk again
        if not changed:
            break
        remove_dangling(len(pts), edges)
    return merged


def _drop_straight_points(pts, face, tol):
    """Removes points that sit on a straight run between their neighbours."""
    out = list(face)
    i = 0
    while len(out) > 3 and i < len(out):
        a, b, c = pts[out[i - 1]], pts[out[i]], pts[out[(i + 1) % len(out)]]
        ab, ac = b - a, c - a
        L = np.hypot(*ac)
        if L > 1e-12 and abs(ab[0] * ac[1] - ab[1] * ac[0]) / L < tol and 0 < ab @ ac < L * L:
            out.pop(i)
        else:
            i += 1
    return out


def make_pieces(lines, snap=0.2, min_area=4.0):
    """lines: list of (k, 2) arrays. Returns a PiecesResult."""
    pts, edges = planar_graph(lines, snap)
    res = PiecesResult(np.zeros((0, 2)), [])
    if not edges:
        res.notes.append('No lines to make pieces from')
        return res
    res.dangling = remove_dangling(len(pts), edges)
    pts, res.bridges = bridge_islands(pts, edges)
    pts, braced = brace_single_links(pts, edges)
    res.bridges += braced
    pts, braced = brace_point_contacts(pts, edges)
    res.bridges += braced
    if min_area > 0:
        res.merged = merge_slivers(pts, edges, min_area)
    faces = walk_faces(pts, edges)
    # The face round the outside has been dropped (it winds clockwise). Keep only used points.
    faces = [_drop_straight_points(pts, f, snap * 0.05) for f in faces]
    used = sorted({v for f in faces for v in f})
    remap = {v: i for i, v in enumerate(used)}
    res.vertices = pts[used] if used else np.zeros((0, 2))
    res.faces = [[remap[v] for v in f] for f in faces]
    if not faces:
        res.notes.append('The lines do not enclose any pieces')
    return res
