// Finds the Blender executable: $BLENDER, then `blender` on PATH, then the newest standard install.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function findBlender() {
  if (process.env.BLENDER) return process.env.BLENDER;
  try {
    execFileSync('blender', ['--version'], { stdio: 'ignore' });
    return 'blender';
  } catch {
    /* not on PATH */
  }
  const candidates = [];
  if (process.platform === 'win32') {
    const root = 'C:/Program Files/Blender Foundation';
    if (existsSync(root)) {
      for (const dir of readdirSync(root).sort().reverse()) candidates.push(join(root, dir, 'blender.exe'));
    }
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Blender.app/Contents/MacOS/Blender');
  }
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error('Blender not found. Set the BLENDER environment variable to its path.');
  return found;
}
