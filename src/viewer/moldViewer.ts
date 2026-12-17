import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { MoldMesh } from '../mold/flatMold';
import { disposeTree, makeFloor, ViewportAids } from './viewportAids';

/** 3D preview of a mold, Z up, sitting on a print bed. */
export class MoldViewer {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 1, 100000);
  private controls: OrbitControls;
  private content = new THREE.Group();
  private aids: ViewportAids;
  private home: (() => void) | null = null;

  constructor(private container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    container.appendChild(this.renderer.domElement);
    this.camera.up.set(0, 0, 1);

    this.scene.background = new THREE.Color(0xf4f1ea);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x9a9488, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 2.2);
    sun.position.set(-1, -2, 3);
    this.scene.add(sun);
    this.scene.add(this.content);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.render());
    this.aids = new ViewportAids(container, {
      camera: this.camera,
      controls: this.controls,
      up: 'z',
      home: () => this.home?.(),
      render: () => this.render(),
    });
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    const loop = () => {
      requestAnimationFrame(loop);
      this.controls.update();
    };
    loop();
  }

  /** Shows a mold. With `keepCamera`, the view stays where it is (e.g. after a settings change). */
  setMold(mold: MoldMesh | null, keepCamera = false): void {
    for (const child of [...this.content.children]) {
      this.content.remove(child);
      disposeTree(child);
    }
    if (!mold) {
      this.home = null;
      this.aids.setLegend(null);
      this.render();
      return;
    }
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(mold.positions, 3));
    geom.setIndex(new THREE.BufferAttribute(mold.indices, 1));
    const flat = geom.toNonIndexed(); // crisp edges on ribs and engraving
    flat.computeVertexNormals();
    geom.dispose();
    this.content.add(
      new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color: 0xd9d4c7, roughness: 0.75, metalness: 0 })),
    );

    // The print bed: grid on real coordinates, the mold's corner at the origin.
    const [sx, sy, sz] = mold.size;
    const floor = makeFloor(0, sx, 0, sy);
    floor.group.rotation.x = Math.PI / 2; // plan (x, 0, -y) → bed (x, y, 0)
    floor.group.position.z = -0.05;
    this.content.add(floor.group);
    this.aids.setLegend(floor.legend);

    this.home = () => {
      const center = new THREE.Vector3(sx / 2, sy / 2, sz / 2);
      const radius = Math.hypot(sx, sy, sz) / 2;
      const dist = radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2));
      this.camera.position.copy(center).add(new THREE.Vector3(0.15, -0.75, 0.75).normalize().multiplyScalar(dist));
      this.camera.near = dist / 100;
      this.camera.far = dist * 100;
      this.camera.updateProjectionMatrix();
      this.controls.target.copy(center);
      this.controls.update();
      this.render();
    };
    if (keepCamera) this.render();
    else this.home();
  }

  private resize(): void {
    const { clientWidth: w, clientHeight: h } = this.container;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.render();
  }

  private render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}
