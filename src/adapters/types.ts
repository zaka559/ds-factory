import type { RunReport } from '../core/types.js';

export class AgentProcessError extends Error {
  /** What the agent did before it failed. */
  report?: RunReport;
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number | null;

  constructor(message: string, stdout = '', stderr = '', exitCode: number | null = null) {
    super(message);
    this.name = 'AgentProcessError';
    this.stdout = stdout;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

/** The provider's usage limit is reached. */
export class AgentLimitError extends AgentProcessError {
  constructor(message: string) {
    super(message);
    this.name = 'AgentLimitError';
  }
}

export class AgentTimeoutError extends Error {
  report?: RunReport;
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, stdout = '', stderr = '') {
    super(message);
    this.name = 'AgentTimeoutError';
    this.stdout = stdout;
    this.stderr = stderr;
  }
}
