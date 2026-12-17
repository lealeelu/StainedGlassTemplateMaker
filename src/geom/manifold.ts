import Module from 'manifold-3d';
import type { CrossSection, ManifoldToplevel } from 'manifold-3d';
import type { Ring, Vec2 } from './polygon';

let instance: Promise<ManifoldToplevel> | null = null;

/** Loads the manifold geometry library (WebAssembly) once. */
export function loadManifold(): Promise<ManifoldToplevel> {
  instance ??= (async () => {
    let config: { locateFile: () => string } | undefined;
    if (typeof window !== 'undefined') {
      // In the browser, let Vite serve the .wasm file. Under Node (tests) the default lookup works.
      const { default: wasmUrl } = await import('manifold-3d/manifold.wasm?url');
      config = { locateFile: () => wasmUrl };
    }
    const wasm = await Module(config);
    wasm.setup();
    return wasm;
  })();
  return instance;
}

/** Rings of a cross-section as plain arrays (outer rings CCW, holes CW). */
export function rings(cs: CrossSection): Ring[] {
  return cs.toPolygons().map((poly) => poly.map(([x, y]) => [x, y] as Vec2));
}
