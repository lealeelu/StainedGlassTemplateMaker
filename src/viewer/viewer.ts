import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { Model } from '../model';
import type { Vec3 } from '../mesh/types';
import { disposeTree, makeFloor, ViewportAids } from './viewportAids';

const LEAD_COLOR = 0x3a3a3a;
const HIGHLIGHT_COLOR = new THREE.Color(0xff2d55);
const NO_MATERIAL_COLOR = new THREE.Color(0xd8d8d8);

/** 3D preview: glass-colored faces with dark "lead" lines along every face edge. */
export class Viewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(40, 1, 1, 100000);
  private controls: OrbitControls;
  private content = new THREE.Group();
  private grid: THREE.Group | null = null;
  private aids: ViewportAids;
  private model: Model | null = null;
  private highlighted = new Set<number>();
  private resizeObserver: ResizeObserver;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(0xf4f1ea);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0xb0a890, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 2, 1.5);
    this.scene.add(sun);
    this.scene.add(this.content);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.render());
    this.aids = new ViewportAids(container, {
      camera: this.camera,
      controls: this.controls,
      up: 'y',
      home: () => this.frame(),
      render: () => this.render(),
    });

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
    this.loop();
  }

  setModel(model: Model, keepCamera = false): void {
    this.model = model;
    this.highlighted.clear();
    this.rebuild();
    if (!keepCamera) this.frame();
  }

  /** Paint these faces in a bright color (e.g. the faces a warning is about). */
  highlight(faces: number[]): void {
    this.highlighted = new Set(faces);
    this.rebuild();
  }

  private rebuild(): void {
    disposeChildren(this.content);
    if (this.grid) {
      this.scene.remove(this.grid);
      disposeTree(this.grid);
      this.grid = null;
    }
    const model = this.model;
    if (!model) {
      this.aids.setLegend(null);
      return;
    }

    this.content.add(this.buildFaces(model), this.buildLeadLines(model));

    // Floor grid on real coordinates, under the model. Its X and Y are Blender's: world X and -Z.
    const { min, max } = model.bounds;
    const floor = makeFloor(min[0], max[0], -max[2], -min[2]);
    this.grid = floor.group;
    const span = Math.max(max[0] - min[0], max[2] - min[2]);
    // Far enough below the model that a flat panel lying on it doesn't flicker through.
    this.grid.position.y = min[1] - Math.max(0.5, span * 0.006);
    this.aids.setLegend(floor.legend);
    this.scene.add(this.grid);
    this.render();
  }

  private buildFaces(model: Model): THREE.Mesh {
    const colorByMaterial = new Map(
      model.materials.map((m) => [m.name, new THREE.Color().setRGB(...m.color, THREE.SRGBColorSpace)]),
    );
    const pos: number[] = [];
    const col: number[] = [];
    model.mesh.faces.forEach((face, fi) => {
      const g = model.faceGeo[fi]!;
      if (g.area === 0) return;
      const pts = face.verts.map((v) => model.mesh.positions[v]!);
      const color = this.highlighted.has(fi)
        ? HIGHLIGHT_COLOR
        : (face.material && colorByMaterial.get(face.material)) || NO_MATERIAL_COLOR;
      for (const tri of triangulate(pts, g.normal)) {
        for (const i of tri) {
          const p = pts[i]!;
          pos.push(p[0], p[1], p[2]);
          col.push(color.r, color.g, color.b);
        }
      }
    });
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geom.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geom.computeVertexNormals(); // non-indexed, so this gives flat shading per triangle
    const mat = new THREE.MeshStandardMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      roughness: 0.35,
      metalness: 0,
      polygonOffset: true, // keep lead lines visible on top of faces
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
    });
    return new THREE.Mesh(geom, mat);
  }

  private buildLeadLines(model: Model): THREE.LineSegments {
    const { he } = model;
    const pos: number[] = [];
    for (let h = 0; h < he.origin.length; h++) {
      const t = he.twin[h]!;
      if (t >= 0 && t < h) continue; // draw each shared edge once
      const a = model.mesh.positions[he.origin[h]!]!;
      const b = model.mesh.positions[he.origin[he.next[h]!]!]!;
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: LEAD_COLOR }));
  }

  /** Point the camera at the whole model from a three-quarter view. */
  frame(): void {
    if (!this.model) return;
    const { min, max } = this.model.bounds;
    const center = new THREE.Vector3((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2);
    const radius = Math.max(1, Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2);
    const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const dir = new THREE.Vector3(0.6, 0.55, 1).normalize();
    this.camera.position.copy(center).addScaledVector(dir, dist);
    this.camera.near = dist / 100;
    this.camera.far = dist * 100;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(center);
    this.controls.update();
    this.render();
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    this.controls.update(); // needed for damping; fires 'change' only while moving
  };

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

/** Triangulates a (possibly concave) planar polygon by projecting it onto its own plane. */
function triangulate(pts: Vec3[], normal: Vec3): number[][] {
  if (pts.length === 3) return [[0, 1, 2]];
  const n = new THREE.Vector3(...normal);
  const u = new THREE.Vector3(1, 0, 0);
  if (Math.abs(n.dot(u)) > 0.9) u.set(0, 1, 0);
  u.sub(n.clone().multiplyScalar(n.dot(u))).normalize();
  const v = new THREE.Vector3().crossVectors(n, u);
  const contour = pts.map((p) => {
    const q = new THREE.Vector3(...p);
    return new THREE.Vector2(q.dot(u), q.dot(v));
  });
  return THREE.ShapeUtils.triangulateShape(contour, []);
}

function disposeChildren(group: THREE.Group): void {
  for (const child of [...group.children]) {
    group.remove(child);
    if (child instanceof THREE.Mesh || child instanceof THREE.LineSegments) {
      child.geometry.dispose();
      (child.material as THREE.Material).dispose();
    }
  }
}
