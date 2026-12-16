export interface MtlMaterial {
  name: string;
  /** Diffuse color (`Kd`), components 0–1. */
  color: [number, number, number];
  /** 1 = opaque. From `d`, or `1 - Tr`. */
  opacity: number;
}

export function parseMtl(text: string): Map<string, MtlMaterial> {
  const materials = new Map<string, MtlMaterial>();
  let current: MtlMaterial | null = null;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === '' || line.startsWith('#')) continue;
    const space = line.search(/\s/);
    const keyword = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    const rest = space < 0 ? '' : line.slice(space + 1).trim();

    if (keyword === 'newmtl') {
      current = { name: rest, color: [0.8, 0.8, 0.8], opacity: 1 };
      materials.set(rest, current);
      continue;
    }
    if (!current) continue;
    const nums = rest.split(/\s+/).map(Number);
    if (keyword === 'kd' && nums.length >= 3 && nums.slice(0, 3).every(Number.isFinite)) {
      current.color = [clamp01(nums[0]!), clamp01(nums[1]!), clamp01(nums[2]!)];
    } else if (keyword === 'd' && Number.isFinite(nums[0])) {
      current.opacity = clamp01(nums[0]!);
    } else if (keyword === 'tr' && Number.isFinite(nums[0])) {
      current.opacity = clamp01(1 - nums[0]!);
    }
  }
  return materials;
}

function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}
