export type HarnessName = 'opencode' | 'claude-code';
export type HarnessMode = 'cli' | 'session';
export type PresetName = 'free' | 'low' | 'premium';

export interface ModelInfo {
  /** `provider/model`, as the harness expects it. */
  id: string;
  provider: string;
  /** Found in the model catalogue. */
  known: boolean;
  /** undefined = unknown */
  vision?: boolean;
  /** May be used by presets. */
  eligible: boolean;
  /** USD per million tokens. */
  inputPrice?: number;
  outputPrice?: number;
  released?: string;
}

export interface ModelChoice {
  fast: string;
  smart: string;
  vision: string;
}
