// Packages the Blender add-on as an installable extension zip in build/.
import { spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { findBlender } from './blender.mjs';

mkdirSync('build', { recursive: true });
const r = spawnSync(
  findBlender(),
  ['--factory-startup', '--command', 'extension', 'build', '--source-dir', 'blender_addon/stained_glass_export', '--output-dir', 'build'],
  { stdio: 'inherit' },
);
process.exit(r.status ?? 1);
