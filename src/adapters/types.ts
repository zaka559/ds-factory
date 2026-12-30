export class AgentProcessError extends Error {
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

export class AgentTimeoutError extends Error {
  readonly stdout: string;
  readonly stderr: string;

  constructor(message: string, stdout = '', stderr = '') {
    super(message);
    this.name = 'AgentTimeoutError';
    this.stdout = stdout;
    this.stderr = stderr;
  }
}
