import type { ModelInfo, PresetName } from './types.js';

/** The models.dev format, which OpenCode also caches locally. Entries are untrusted, so every field is checked. */
export type Catalogue = Record<string, { models?: Record<string, unknown> }>;

const MIN_CONTEXT = 128_000;
const LOW_COST_MAX = 5;

/** Harness commands run through a shell on Windows, so ids are limited to characters that are safe there. */
export function isModelId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:/@#-]*$/.test(value);
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function joinCatalogue(ids: string[], catalogue: Catalogue): ModelInfo[] {
  return ids.map((id) => {
    const slash = id.indexOf('/');
    const provider = slash > 0 ? id.slice(0, slash) : '';
    const name = id.slice(slash + 1).split('#')[0];
    const models = asObject(asObject(catalogue[provider])?.models);
    const entry = models && Object.hasOwn(models, name) ? asObject(models[name]) : undefined;
    if (!entry) return { id, provider, known: false, eligible: false };

    const modalities = asObject(entry.modalities);
    const input = modalities?.input;
    const output = modalities?.output;
    const cost = asObject(entry.cost);
    const inputPrice = asNumber(cost?.input);
    const outputPrice = asNumber(cost?.output);
    const context = asNumber(asObject(entry.limit)?.context) ?? 0;
    return {
      id,
      provider,
      known: true,
      eligible:
        entry.tool_call === true &&
        entry.status !== 'deprecated' &&
        Array.isArray(output) &&
        output.includes('text') &&
        context >= MIN_CONTEXT,
      ...(Array.isArray(input) ? { vision: input.includes('image') } : {}),
      ...(inputPrice !== undefined ? { inputPrice } : {}),
      ...(outputPrice !== undefined ? { outputPrice } : {}),
      ...(typeof entry.release_date === 'string' ? { released: entry.release_date } : {}),
    };
  });
}

const PRESET_RANGE: Record<PresetName, (price: number) => boolean> = {
  free: (price) => price === 0,
  low: (price) => price > 0 && price <= LOW_COST_MAX,
  premium: (price) => price > LOW_COST_MAX,
};

/** Models a preset may use, newest first. */
export function presetCandidates(models: ModelInfo[], preset: PresetName): ModelInfo[] {
  return models
    .filter((m) => m.eligible && m.outputPrice !== undefined && PRESET_RANGE[preset](m.outputPrice))
    .sort((a, b) => (b.released ?? '').localeCompare(a.released ?? '') || (a.id < b.id ? -1 : 1));
}

export function presetModels(
  models: ModelInfo[],
  provider: string,
  preset: PresetName,
): { fast: string; smart: string; vision?: string } | undefined {
  const candidates = presetCandidates(models, preset).filter((m) => m.provider === provider);
  if (candidates.length === 0) return undefined;
  const newest = candidates[0].id;
  const vision = candidates.find((m) => m.vision)?.id;
  return { fast: newest, smart: newest, ...(vision ? { vision } : {}) };
}

export function visionCandidates(models: ModelInfo[]): ModelInfo[] {
  return models.filter((m) => m.vision !== false);
}
