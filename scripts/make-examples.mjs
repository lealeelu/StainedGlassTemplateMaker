// Builds the example models in Blender and exports them with the add-on into public/examples/.
import { spawnSync } from 'node:child_process';
import { findBlender } from './blender.mjs';

const r = spawnSync(findBlender(), ['-b', '--factory-startup', '--python-exit-code', '1', '--python', 'scripts/make_examples.py'], {
  stdio: 'inherit',
});
process.exit(r.status ?? 1);
