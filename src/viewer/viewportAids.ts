import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/**
 * Helpers shared by the 3D views: a floor grid on real coordinates with X/Y axis lines, a legend
 * saying what the grid squares are, and a navigation box with keyboard shortcuts.
 *
 * "Plan" coordinates (px, py) are Blender's / the print bed's X and Y. Inside a floor group they
 * sit at (px, 0, -py), so the same group works for the Y-up model view (as is) and the Z-up mold
 * view (rotated +90° about X).
 */

const MINOR_COLOR = 0xddd7c9;
const MAJOR_COLOR = 0xb3ab99;
const X_COLOR = 0xd04040;
const Y_COLOR = 0x3f9a3f;

export interface Floor {
  group: THREE.Group;
  /** e.g. "Grid: 10 mm squares, darker lines every 100 mm". */
  legend: string;
}

/** A grid covering the plan rectangle (with some margin), lines at multiples of the grid step. */
export function makeFloor(minX: number, maxX: number, minY: number, maxY: number): Floor {
  const extent = Math.max(maxX - minX, maxY - minY, 50);
  const minor = extent > 1500 ? 100 : 10;
  const major = minor * 10;
  const pad = Math.max(extent * 0.25, minor * 2);
  const x0 = Math.floor((minX - pad) / major) * major;
  const x1 = Math.ceil((maxX + pad) / major) * major;
  const y0 = Math.floor((minY - pad) / major) * major;
  const y1 = Math.ceil((maxY + pad) / major) * major;
  const at = (px: number, py: number) => [px, 0, -py];

  const minorPts: number[] = [];
  const majorPts: number[] = [];
  const isMajor = (v: number) => Math.abs(v / major - Math.round(v / major)) < 1e-6;
  for (let x = x0; x <= x1 + 1e-6; x += minor) {
    if (Math.abs(x) < 1e-6 && y0 <= 0 && y1 >= 0) continue; // the Y axis line goes here
    (isMajor(x) ? majorPts : minorPts).push(...at(x, y0), ...at(x, y1));
  }
  for (let y = y0; y <= y1 + 1e-6; y += minor) {
    if (Math.abs(y) < 1e-6 && x0 <= 0 && x1 >= 0) continue; // the X axis line goes here
    (isMajor(y) ? majorPts : minorPts).push(...at(x0, y), ...at(x1, y));
  }

  const group = new THREE.Group();
  group.add(lines(minorPts, MINOR_COLOR), lines(majorPts, MAJOR_COLOR));

  // Axis lines through the origin, labeled at their positive ends.
  const labelSize = Math.max(8, major * 0.18);
  if (y0 <= 0 && y1 >= 0) {
    group.add(lines([...at(x0, 0), ...at(x1, 0)], X_COLOR));
    const label = textSprite('X', '#d04040', labelSize);
    // Just past the object, where it stays in view (the grid's far end is often off screen).
    label.position.set(...(at(Math.min(x1, Math.max(maxX, 0) + labelSize * 1.5), 0) as [number, number, number]));
    group.add(label);
  }
  if (x0 <= 0 && x1 >= 0) {
    group.add(lines([...at(0, y0), ...at(0, y1)], Y_COLOR));
    const label = textSprite('Y', '#3f9a3f', labelSize);
    label.position.set(...(at(0, Math.min(y1, Math.max(maxY, 0) + labelSize * 1.5)) as [number, number, number]));
    group.add(label);
  }

  const fmt = (mm: number) => (mm >= 1000 ? `${mm / 1000} m` : `${mm} mm`);
  return { group, legend: `Grid: ${fmt(minor)} squares, darker lines every ${fmt(major)}` };
}

function lines(pts: number[], color: number): THREE.LineSegments {
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color }));
}

function textSprite(text: string, color: string, size: number): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d')!;
  ctx.font = 'bold 48px system-ui, sans-serif';
  ctx.fillStyle = color;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 32, 34);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: texture, transparent: true }));
  sprite.scale.set(size, size, 1);
  return sprite;
}

/** Removes and frees everything in a group, including nested groups, lines and sprites. */
export function disposeTree(obj: THREE.Object3D): void {
  obj.traverse((o) => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Sprite) {
      o.geometry.dispose();
      const m = o.material as THREE.Material & { map?: THREE.Texture | null };
      m.map?.dispose();
      m.dispose();
    }
  });
}

export type ViewName = 'front' | 'right' | 'top' | 'home';

export interface NavOptions {
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  /** World direction of "up" in this view: Y for the model, Z for the mold. */
  up: 'y' | 'z';
  /** Frame the whole object from the default three-quarter view. */
  home: () => void;
  render: () => void;
}

/**
 * Overlays on a 3D viewport: the grid legend (lower left) and a navigation box with shortcut
 * keys (lower right). Keys work while the viewport is on screen and no text field has focus.
 */
export class ViewportAids {
  private legend: HTMLElement;

  constructor(
    private container: HTMLElement,
    private opts: NavOptions,
  ) {
    this.legend = document.createElement('div');
    this.legend.className = 'vp-legend';
    this.legend.hidden = true;

    const nav = document.createElement('details');
    nav.className = 'vp-nav';
    nav.open = true;
    nav.innerHTML = `
      <summary>Navigation</summary>
      <table>
        <tr><td>Drag</td><td>Orbit</td></tr>
        <tr><td>Right-drag</td><td>Pan</td></tr>
        <tr><td>Wheel</td><td>Zoom</td></tr>
        <tr><td><kbd>F</kbd> / <kbd>0</kbd></td><td>Frame all</td></tr>
        <tr><td><kbd>1</kbd> <kbd>3</kbd> <kbd>7</kbd></td><td>Front, right, top view</td></tr>
        <tr><td><kbd>←</kbd><kbd>→</kbd><kbd>↑</kbd><kbd>↓</kbd></td><td>Orbit 15°</td></tr>
        <tr><td><kbd>+</kbd> <kbd>−</kbd></td><td>Zoom</td></tr>
        <tr><td><kbd>H</kbd></td><td>Hide this box</td></tr>
      </table>
      <div class="vp-views">
        <button type="button" data-view="front">Front</button>
        <button type="button" data-view="right">Right</button>
        <button type="button" data-view="top">Top</button>
        <button type="button" data-view="home">Frame all</button>
      </div>`;
    nav.querySelectorAll<HTMLButtonElement>('[data-view]').forEach((b) =>
      b.addEventListener('click', () => this.view(b.dataset.view as ViewName)),
    );
    container.append(this.legend, nav);

    window.addEventListener('keydown', (e) => {
      if (!this.container.offsetParent || e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const handled = this.key(e.key, nav);
      if (handled) e.preventDefault();
    });
  }

  setLegend(text: string | null): void {
    this.legend.hidden = !text;
    this.legend.textContent = text ?? '';
  }

  private key(key: string, nav: HTMLDetailsElement): boolean {
    switch (key) {
      case 'f':
      case 'F':
      case '0':
      case 'Home':
        this.view('home');
        return true;
      case '1':
        this.view('front');
        return true;
      case '3':
        this.view('right');
        return true;
      case '7':
        this.view('top');
        return true;
      case 'ArrowLeft':
        this.orbit(-15, 0);
        return true;
      case 'ArrowRight':
        this.orbit(15, 0);
        return true;
      case 'ArrowUp':
        this.orbit(0, -15);
        return true;
      case 'ArrowDown':
        this.orbit(0, 15);
        return true;
      case '+':
      case '=':
        this.zoom(0.8);
        return true;
      case '-':
      case '_':
        this.zoom(1.25);
        return true;
      case 'h':
      case 'H':
        nav.hidden = !nav.hidden;
        return true;
    }
    return false;
  }

  /** Looks at the target from the front, right or top, keeping the current distance. */
  view(name: ViewName): void {
    if (name === 'home') {
      this.opts.home();
      return;
    }
    const { camera, controls } = this.opts;
    const dist = camera.position.distanceTo(controls.target);
    // Front looks along Blender's +Y (from -Y); in the Y-up model view Blender's Y is world -Z.
    const yUp = this.opts.up === 'y';
    const dirs: Record<Exclude<ViewName, 'home'>, THREE.Vector3> = {
      front: yUp ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, -1, 0),
      right: new THREE.Vector3(1, 0, 0),
      // Straight down is a singular view for orbit controls: tilt a hair toward the front.
      top: yUp ? new THREE.Vector3(0, 1, 1e-4) : new THREE.Vector3(0, -1e-4, 1),
    };
    camera.position.copy(controls.target).addScaledVector(dirs[name].normalize(), dist);
    controls.update();
    this.opts.render();
  }

  private orbit(yawDeg: number, pitchDeg: number): void {
    const { camera, controls } = this.opts;
    const offset = camera.position.clone().sub(controls.target);
    const up = camera.up.clone().normalize();
    offset.applyAxisAngle(up, THREE.MathUtils.degToRad(-yawDeg));
    // Pitch about the camera's horizontal axis, without going over the pole.
    const right = new THREE.Vector3().crossVectors(offset, up).normalize();
    const pitched = offset.clone().applyAxisAngle(right, THREE.MathUtils.degToRad(pitchDeg));
    if (Math.abs(pitched.clone().normalize().dot(up)) < 0.999) offset.copy(pitched);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    this.opts.render();
  }

  private zoom(factor: number): void {
    const { camera, controls } = this.opts;
    const offset = camera.position.clone().sub(controls.target).multiplyScalar(factor);
    camera.position.copy(controls.target).add(offset);
    controls.update();
    this.opts.render();
  }
}
