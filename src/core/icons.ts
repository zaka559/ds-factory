import fs from 'node:fs';
import path from 'node:path';

/**
 * Icons that an agent draws from shapes come out uneven, so a design takes them from one real set. All of these are free
 * for commercial use (ISC, MIT or Apache 2.0). `prefix` is their name at Iconify, which has the SVG of every icon.
 */
export const ICON_SETS = {
  lucide: { title: 'Lucide', prefix: 'lucide', packages: /^(lucide(-.+)?|@lucide\/.+)$/ },
  phosphor: { title: 'Phosphor', prefix: 'ph', packages: /^(@phosphor-icons\/.+|phosphor-.+)$/ },
  tabler: { title: 'Tabler', prefix: 'tabler', packages: /^@tabler\/icons/ },
  heroicons: { title: 'Heroicons', prefix: 'heroicons', packages: /^@heroicons\// },
  'material-symbols': { title: 'Material Symbols', prefix: 'material-symbols', packages: /^(material-symbols|material-icons|@material-symbols\/.+|@mui\/icons-material)$/ },
} as const;

export type KnownIconSet = keyof typeof ICON_SETS;
/** "project" = the project has icons of its own, or a set that is not in the list. */
export type IconSet = KnownIconSet | 'project';
export const isKnownSet = (value: unknown): value is KnownIconSet => typeof value === 'string' && Object.hasOwn(ICON_SETS, value);
export const iconTitle = (set: IconSet): string => (isKnownSet(set) ? ICON_SETS[set].title : 'The icons of the project');

const OTHER_SETS = /^(@fortawesome\/.+|react-icons|bootstrap-icons|@radix-ui\/react-icons|@iconify\/.+|iconoir(-.+)?|remixicon|feather-icons|react-feather)$/;

/** The set that the project already uses, by its packages. */
export function detectIconSet(root: string, projectRoot = '.'): IconSet | undefined {
  let packages: string[];
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, projectRoot, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    packages = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  } catch {
    return undefined;
  }
  const known = (Object.keys(ICON_SETS) as KnownIconSet[]).find((set) => packages.some((p) => ICON_SETS[set].packages.test(p)));
  return known ?? (packages.some((p) => OTHER_SETS.test(p)) ? 'project' : undefined);
}

interface IconifyIcon { body: string; width?: number; height?: number; left?: number; top?: number }
interface IconifyAnswer {
  icons?: Record<string, IconifyIcon>;
  aliases?: Record<string, { parent: string; rotate?: number; hFlip?: boolean; vFlip?: boolean }>;
  width?: number;
  height?: number;
}

const MAX_ICONS = 60;

/** The SVG of each icon. A name that the set does not have is left out. */
export async function loadIcons(set: KnownIconSet, names: string[], get: typeof fetch = fetch): Promise<Record<string, string>> {
  const wanted = [...new Set(names)].filter((n) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(n)).slice(0, MAX_ICONS);
  if (wanted.length === 0) return {};
  const res = await get(`https://api.iconify.design/${ICON_SETS[set].prefix}.json?icons=${wanted.join(',')}`, { signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`the icon service answered ${res.status}`);
  const data = (await res.json()) as IconifyAnswer;
  const found: Record<string, string> = {};
  for (const name of wanted) {
    let key = name;
    for (let i = 0; i < 5 && !data.icons?.[key] && data.aliases?.[key]; i++) {
      const alias = data.aliases[key];
      if (alias.rotate || alias.hFlip || alias.vFlip) break; // a turned icon would come out wrong
      key = alias.parent;
    }
    const icon = data.icons?.[key];
    if (!icon || /<(script|foreignObject|image)\b|\son\w+\s*=/i.test(icon.body)) continue;
    const width = icon.width ?? data.width ?? 16, height = icon.height ?? data.height ?? 16;
    found[name] = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${icon.left ?? 0} ${icon.top ?? 0} ${width} ${height}">${icon.body}</svg>`;
  }
  return found;
}
