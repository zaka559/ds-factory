import type { AgentRequest, AgentResult } from '../core/types.js';
import { runOpencode } from './opencode.js';
import { runClaude } from './claude.js';
import { runSessionAgent } from './session.js';

export async function runAgent(req: AgentRequest): Promise<AgentResult> {
  if (req.mode === 'session') return runSessionAgent(req);
  const harness = req.harness.toLowerCase();
  if (harness.includes('claude')) return runClaude(req);
  if (harness.includes('opencode') || harness === 'open') return runOpencode(req);
  throw new Error(`Unsupported harness "${req.harness}". Supported: opencode, claude-code.`);
}

export { AgentLimitError, AgentProcessError, AgentTimeoutError } from './types.js';
