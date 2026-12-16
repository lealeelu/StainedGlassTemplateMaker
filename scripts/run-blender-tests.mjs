// Runs the Blender add-on tests headless.
import { spawnSync } from 'node:child_process';
import { findBlender } from './blender.mjs';

const r = spawnSync(findBlender(), ['-b', '--factory-startup', '--python-exit-code', '1', '--python', 'blender_addon/tests/run.py'], {
  stdio: 'inherit',
});
process.exit(r.status ?? 1);
