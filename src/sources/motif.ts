import { imageExt } from '../core/contracts.js';
import { BOARD_TEXT } from '../core/references.js';
import { launchBrowser } from '../quality/motion.js';

/**
 * A board in Motif, the library of design references of the person: pages and sections in order, with pictures and notes.
 * It is used only when the brief has the line "Motif board: <name>". ds-factory reads it once and keeps a copy with the
 * job, so that every agent sees the same, also when the board changes later.
 */
export interface Board {
  name: string;
  /** Names of the references, such as "hero-1". */
  references: string[];
  files: Array<{ name: string; data: string | Buffer }>;
}

/** As many as Motif gives in one answer. More would also be too much for an agent. */
const MAX_PICKS = 30;
const MAX_PICTURES = 12;
const TIMEOUT_MS = 30_000;
const AT_ONCE = 4;
/** An agent sees a picture that is taller than this only shrunk, and then no detail can be read. */
const TALL = 2.5;
const PART = 1.25;

interface OwnPicture { kind?: string; take?: string[]; owner_note?: string; url?: string; stills?: string[] }
interface Pick extends OwnPicture { reference_type: string; id?: string; title?: string; name?: string; website?: string; attached?: OwnPicture[] }
interface Group { name?: string; note?: string; notes?: string[]; colours?: Array<{ name?: string; hex: string }>; sections?: Group[]; picks?: Pick[] }
interface Collection extends Group { name: string; description?: string; total?: number; next_offset?: number; note?: string; groups?: Group[] }
interface MotifFile { role?: string; type?: string; url: string; width?: number; height?: number }
interface Details { description?: string; website?: string; page_url?: string; url?: string; colour_roles?: Record<string, string>; motion?: string; files?: MotifFile[]; poster_url?: string; pages?: Array<{ page_type?: string; screens?: Array<{ id: string }> }> }

/** The board that the brief names. undefined = no such line, and then nothing of Motif is used. */
export function boardName(brief: string): string | undefined {
  const names = [...brief.matchAll(/^[ \t>*-]*motif board[ \t*]*:[ \t*]*(.*?)[ \t*]*$/gim)].map((m) => m[1].replace(/^(["'`])(.*)\1$/, '$2').trim());
  if (names.length === 0) return undefined;
  if (new Set(names).size > 1) throw new Error(`The brief names ${names.length} Motif boards: ${names.join(', ')}. One job uses one board.`);
  if (!names[0]) throw new Error('The line "Motif board:" in the brief has no name. Write the name of the board, or remove the line.');
  return names[0];
}

/** Text from a website must not look like a line of its own, for example like a note of the person. */
const line = (text: string): string => text.replace(/\s+/g, ' ').trim();
const slug = (text: string): string => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

async function inTurns<T, R>(items: T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += AT_ONCE) out.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(work))));
  return out;
}

class Motif {
  private readonly base: URL;
  private readonly key: string;
  private browser?: ReturnType<typeof launchBrowser>;

  constructor(env: NodeJS.ProcessEnv) {
    if (!env.MOTIF_URL || !env.MOTIF_AGENT_KEY) {
      const missing = ['MOTIF_URL', 'MOTIF_AGENT_KEY'].filter((name) => !env[name]).join(' and ');
      throw new Error(`${missing} is not set on this computer. MOTIF_URL is the address of Motif, and the key is in Motif under Settings, Agent access. Set them, and then open a new terminal.`);
    }
    this.base = new URL(env.MOTIF_URL);
    // The key must not cross a network that others can read.
    if (this.base.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(this.base.hostname)) throw new Error('MOTIF_URL must start with https://');
    this.key = env.MOTIF_AGENT_KEY;
  }

  /** One tool of the address that can only read. */
  async ask(tool: string, args: object): Promise<string> {
    const res = await fetch(new URL('/mcp/read', this.base), {
      method: 'POST',
      headers: { authorization: `Bearer ${this.key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: args } }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401) throw new Error('Motif refused the key in MOTIF_AGENT_KEY. Copy it again in Motif under Settings, Agent access.');
    if (!res.ok) throw new Error(`Motif answered with an error (${res.status}).`);
    const { result, error } = (await res.json()) as { result?: { isError?: boolean; content?: Array<{ type: string; text?: string }> }; error?: { message?: string } };
    const text = result?.content?.find((c) => c.type === 'text')?.text;
    if (error || result?.isError || text === undefined) throw new Error(line(error?.message ?? text ?? 'Motif gave no answer.'));
    return text;
  }

  async details(pick: Pick): Promise<Details> {
    if (pick.reference_type === 'own_picture' || !pick.id) return {};
    if (pick.reference_type !== 'website') return JSON.parse(await this.ask(pick.reference_type === 'pattern' ? 'get_pattern_details' : 'get_screen_details', { id: pick.id })) as Details;
    // A website stands for its home page.
    const site = JSON.parse(await this.ask('get_website', { website: pick.id })) as Details;
    const home = (site.pages?.find((p) => p.page_type === 'Home page') ?? site.pages?.[0])?.screens?.[0];
    const page = home ? (JSON.parse(await this.ask('get_screen_details', { id: home.id })) as Details) : {};
    return { ...page, description: site.description ?? page.description, page_url: site.url, files: page.files ?? (site.poster_url ? [{ url: site.poster_url }] : []) };
  }

  /** One picture, or the parts of a tall one from the top. */
  async picture(file: MotifFile): Promise<Buffer[]> {
    const url = new URL(file.url);
    if (url.origin !== this.base.origin) throw new Error('a picture is not stored in Motif');
    const res = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`a picture could not be loaded (${res.status}). Try again.`);
    const data = Buffer.from(await res.arrayBuffer());
    if (imageExt(data) && file.width && file.height && file.height <= file.width * TALL) return [data];
    const page = await (await (this.browser ??= launchBrowser())).newPage();
    try {
      await page.setContent('<body style="margin:0"><img style="display:block">');
      const size = await page.evaluate(async (src) => {
        const img = document.querySelector('img')!;
        img.src = src;
        await img.decode();
        return { width: img.naturalWidth, height: img.naturalHeight };
      }, `data:${res.headers.get('content-type') ?? 'image/png'};base64,${data.toString('base64')}`);
      const tall = size.height > size.width * TALL;
      if (imageExt(data) && !tall) return [data];
      const height = tall ? Math.round(size.width * PART) : size.height;
      await page.setViewportSize({ width: size.width, height });
      const parts: Buffer[] = [];
      for (let y = 0; y < size.height && parts.length < MAX_PICTURES; y += height) {
        parts.push(await page.screenshot({ type: 'jpeg', quality: 90, fullPage: true, clip: { x: 0, y, width: size.width, height: Math.min(height, size.height - y) } }));
      }
      return parts;
    } finally {
      await page.close();
    }
  }

  async close(): Promise<void> {
    await (await this.browser?.catch(() => undefined))?.close();
  }
}

/** Reads the board and its pictures. Every problem is an error, because the person asked for this board. */
export async function loadBoard(name: string, env: NodeJS.ProcessEnv = process.env): Promise<Board> {
  let motif: Motif | undefined;
  try {
    motif = new Motif(env);
    return await readBoard(motif, name);
  } catch (err) {
    const cause = (err as Error).name === 'TimeoutError' || (err as Error).message === 'fetch failed' ? 'Motif could not be reached. Check the connection and try again.' : (err as Error).message;
    throw new Error(`Motif board "${name}": ${cause}\nNo job was created. Without the line "Motif board:" in the brief, Motif is not used.`);
  } finally {
    await motif?.close();
  }
}

async function readBoard(motif: Motif, name: string): Promise<Board> {
  const col = JSON.parse(await motif.ask('get_collection', { collection: name, limit: MAX_PICKS })) as Collection;
  if (col.note) throw new Error('This board has nothing to use yet. Drag what the job should use out of "Unsorted" and into a section.');
  if (col.next_offset) throw new Error(`This board has ${col.total} references, and at most ${MAX_PICKS} are possible. Take some off, or make a smaller copy.`);

  const files: Board['files'] = [];
  const references: string[] = [];
  const styles = new Map<string, Promise<string | undefined>>();
  const used = new Map<string, number>();
  const nameFor = (section: string): string => {
    const base = slug(section) || 'design';
    used.set(base, (used.get(base) ?? 0) + 1);
    return `${base}-${used.get(base)}`;
  };
  /** Exact type and components of a website, once for each. Most of them have none saved. */
  const styleOf = (site: string): Promise<string | undefined> => {
    if (!styles.has(site)) {
      styles.set(site, motif.ask('get_style', { brand: site, parts: ['type', 'components'] }).then(
        (text) => {
          if (/^No Style\b/.test(text)) return undefined;
          const file = `style-${slug(site) || 'site'}.md`;
          files.push({ name: file, data: text });
          return file;
        },
      ));
    }
    return styles.get(site)!;
  };
  /** Saves pictures as "hero-1.jpg", or "hero-1.1.jpg" and so on when there are several. */
  const save = async (as: string, pictures: MotifFile[]): Promise<string[]> => {
    const parts: Buffer[] = [];
    for (const picture of pictures) if (parts.length < MAX_PICTURES) parts.push(...(await motif.picture(picture)));
    return parts.slice(0, MAX_PICTURES).map((data, i, all) => {
      const file = `${as}${all.length > 1 ? `.${i + 1}` : ''}${imageExt(data)}`;
      files.push({ name: file, data });
      return file;
    });
  };
  /** Of a video, Motif has some still pictures. */
  const own = async (as: string, p: OwnPicture): Promise<string> => {
    const shown = await save(as, (p.kind === 'video' ? p.stills ?? [] : p.url ? [p.url] : []).map((url) => ({ url })));
    return `${p.kind === 'video' ? 'stills of a video: ' : ''}${shown.join(', ') || 'nothing to see'}`;
  };
  const wishes = (p: OwnPicture): string[] => [
    ...(p.take?.length ? [`Take from it: ${p.take.join(', ')}`] : []),
    ...(p.owner_note ? [`Note of the person: ${line(p.owner_note)}`] : []),
  ];

  const describe = async ({ pick, as }: { pick: Pick; as: string }): Promise<string[]> => {
    const d = await motif.details(pick);
    const images = (d.files ?? []).filter((f) => (f.type ?? 'image') === 'image');
    const whole = images.filter((f) => f.role === 'fullpage');
    const shown = pick.reference_type === 'own_picture' ? await own(as, pick) : (await save(as, whole.length ? whole : images)).join(', ');
    const site = pick.website ?? (pick.reference_type === 'website' ? pick.name : undefined) ?? d.website;
    const style = site ? await styleOf(site) : undefined;
    const attached: string[] = [];
    for (const [i, p] of (pick.attached ?? []).entries()) attached.push(`Own picture of the person, which wins over this one: ${await own(`${as}.own${i + 1}`, p)}${wishes(p).map((w) => `. ${w}`).join('')}`);
    return [
      `- **${as}**${pick.reference_type === 'own_picture' ? ' (own picture of the person)' : ` (${line([site, pick.title].filter(Boolean).join(': '))})`}`,
      ...[
        `Pictures: ${shown || 'none'}`,
        ...wishes(pick),
        ...attached,
        ...(d.description ? [`What it shows: ${line(d.description)}`] : []),
        ...(d.colour_roles ? [`Colors in the code of the page: ${Object.entries(d.colour_roles).map(([role, hex]) => `${role.replaceAll('_', ' ')} ${hex}`).join(', ')}`] : []),
        ...(d.motion ? [`Motion: ${line(d.motion)}`] : []),
        ...(style ? [`Exact type and components: ${style}`] : []),
      ].map((text) => `  - ${text}`),
    ];
  };

  // Names first and in the order of the board, because the answers come in any order.
  const todo: Array<{ pick: Pick; as: string }> = [];
  const named = new Map<Pick, string>();
  const collect = (group: Group, section: string): void => {
    for (const pick of group.picks ?? []) {
      const as = nameFor(section);
      named.set(pick, as);
      references.push(as);
      todo.push({ pick, as });
    }
    for (const s of group.sections ?? []) collect(s, s.name ?? '');
  };
  for (const g of col.groups ?? []) collect(g, g.name ?? '');
  collect({ picks: col.picks }, 'design');
  const text = new Map((await inTurns(todo, async (t) => [t.as, await describe(t)] as const)).map(([as, lines]) => [as, lines]));

  const words = (g: Group): string[] => [
    ...(g.note ? [`Note of the person: ${line(g.note)}`, ''] : []),
    ...(g.notes?.length ? [...g.notes.map((n) => `Note of the person: ${line(n)}`), ''] : []),
    ...(g.colours?.length ? [`Colors of the person: ${g.colours.map((c) => line(`${c.name ?? ''} ${c.hex}`)).join(', ')}`, ''] : []),
    ...(g.picks ?? []).flatMap((p) => [...text.get(named.get(p)!)!, '']),
  ];
  const section = (g: Group, level: string): string[] => [`${level} ${line(g.name ?? 'Section')}`, '', ...words(g), ...(g.sections ?? []).flatMap((s) => section(s, `${level}#`))];
  const whole = words({ notes: col.notes, colours: col.colours, picks: col.picks });
  const board = [
    `# Motif board: ${line(col.name)}`,
    '',
    ...(col.description ? [`Note of the person: ${line(col.description)}`, ''] : []),
    ...(col.groups ?? []).flatMap((g) => section(g, '##')),
    ...(whole.length ? [...(col.groups?.length ? ['## For the whole design', ''] : []), ...whole] : []),
  ];
  return { name: col.name, references, files: [{ name: BOARD_TEXT, data: `${board.join('\n').trimEnd()}\n` }, ...files] };
}
