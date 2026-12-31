export type Role =
  | 'intake'
  | 'planner'
  | 'designer'
  | 'spec-writer'
  | 'builder'
  | 'reviewer-code'
  | 'reviewer-design'
  | 'approver';

export const ROLES: Role[] = [
  'intake',
  'planner',
  'designer',
  'spec-writer',
  'builder',
  'reviewer-code',
  'reviewer-design',
  'approver',
];

export type Stage =
  | 'intake'
  | 'needs-info'
  | 'plan'
  | 'plan-review'
  | 'design'
  | 'direction-review'
  | 'design-review'
  | 'spec'
  | 'build'
  | 'gate'
  | 'review'
  | 'approve'
  | 'delivering'
  | 'needs-human'
  | 'rejected'
  | 'done';

export const RUNNABLE_STAGES: Stage[] = [
  'intake',
  'plan',
  'design',
  'spec',
  'build',
  'gate',
  'review',
  'approve',
  'delivering',
];

export const WAITING_STAGES: Stage[] = [
  'needs-info',
  'plan-review',
  'direction-review',
  'design-review',
  'needs-human',
];

export const TERMINAL_STAGES: Stage[] = ['rejected', 'done'];

export interface HarnessSessionConfig {
  /** false = only print what to paste. Default: open the chat that leads the job in a new window. */
  open?: boolean;
  /** Tokens in the chat that leads the job after which the person is asked for a new one. */
  limit?: number;
  command?: string; // each role gets a window with this command instead of a helper. It runs instead of the harness command; placeholders: {prompt} {output} {role} {model} {job} {cwd}
}

export interface HarnessConfig {
  command: string;
  mode?: 'cli' | 'session';
  session?: HarnessSessionConfig;
  extra_args?: string[];
  models: Record<string, string>;
}

export interface RoleConfig {
  model: string;
  harness?: string;
}

interface DevConfig {
  command: string;
  url: string;
}

export interface ProjectSection {
  root: string;
  setup: string[];
  checks: string[];
  dev?: DevConfig;
}

export interface DesignSection {
  tool: string;
  notes: string;
  /** Tokens for one design task before ds-factory asks how to go on. Default: MAX_TASK_TOKENS in engine.ts. */
  max_tokens?: number;
  /** false = design at once, without three rough directions to choose from. */
  directions?: boolean;
  /** How often the critic may send a design back before the person sees it. 0 = no critic. Default: CRITIC_ROUNDS in engine.ts. */
  critic_rounds?: number;
}

export interface ProjectConfig {
  project: ProjectSection;
  design: DesignSection;
  base_branch: string;
  default_harness: string;
  harnesses: Record<string, HarnessConfig>;
  roles: Partial<Record<Role, RoleConfig>>;
  delivery: 'auto' | 'github' | 'local';
  merge_method: 'squash' | 'merge' | 'rebase';
  max_rounds: number;
}

export interface PlanTask {
  id: string;
  title: string;
  goal: string;
  deliverable: string;
  /** Empty in develop jobs. */
  tool: string;
  done_when: string;
  app_routes: string[];
}

/** "design" jobs have design tasks that a human approves. "develop" jobs go from the approved plan to the spec. */
export type JobType = 'design' | 'develop';
export const JOB_TYPES: JobType[] = ['design', 'develop'];

export interface IntakeResult {
  decision: 'ACCEPT' | 'NEEDS-INFO' | 'REJECT';
  risk: 'low' | 'medium' | 'high';
  surfaces: Array<'ui' | 'security'>;
  scope: string;
  design_kind: 'new' | 'extend' | 'redesign';
  type?: JobType;
  type_reason?: string;
  questions?: string[];
  reason?: string;
}

interface UsageRecord {
  role: Role;
  stage: Stage;
  startedAt: string;
  seconds: number;
  tokens?: number;
  costUsd?: number;
}

/** One of the rough layouts that the person chooses from. */
export interface Direction {
  id: 'A' | 'B' | 'C';
  name: string;
  idea: string;
}

/** Where the check of the current design task stands, so that a stopped run goes on in the right place. */
export interface CriticState {
  task: string;
  /** How often the design went back. */
  sent: number;
  next: 'critic' | 'designer' | 'human';
  passed?: boolean;
  /** The last findings were not corrected, because the token limit was reached. */
  open?: boolean;
  /** Why the critic could not check the design. */
  problem?: string;
}

export interface Job {
  id: string;
  title: string;
  source: 'github' | 'local';
  issue?: number;
  issueUrl?: string;
  stage: Stage;
  createdAt: string;
  updatedAt: string;
  baseBranch: string;
  baseSha: string;
  branch: string;
  worktree: string;
  config: ProjectConfig;
  deliveryMode: 'github' | 'local';
  risk?: 'low' | 'medium' | 'high';
  surfaces?: Array<'ui' | 'security'>;
  scope?: string;
  designKind?: 'new' | 'extend' | 'redesign';
  /** Not set before intake, and in jobs of older versions. Read it with jobType(). */
  type?: JobType;
  typeBy?: 'you' | 'intake';
  typeReason?: string;
  planHash?: string;
  /** The direction that the person picked. */
  direction?: Direction & { note?: string };
  critic?: CriticState;
  /** Pictures that the person added. The others were made by the designer. */
  ownArtwork?: string[];
  taskIndex: number;
  taskApprovals: Record<string, string>;
  designHash?: string;
  round: number;
  feedbackCount: number;
  redesignCount: number;
  resumeStage?: Stage;
  reason?: string;
  question?: string;
  error?: string;
  prUrl?: string;
  prNumber?: number;
  builderSessionId?: string;
  /** Job-branch commit that last passed the gate. Only this commit may be reviewed or delivered. */
  gatedSha?: string;
  /** Commit the runtime created by merging a moved base into the job branch; needs a re-gate before delivery. */
  syncedSha?: string;
  /** Review files written by a reviewer run, keyed by path, with the file hash and the commit reviewed. */
  reviews?: Record<string, { hash: string; head: string }>;
  questionAt?: string;
  questionMarker?: string;
  metrics: UsageRecord[];
}

export interface AgentUsage {
  tokens?: number;
  costUsd?: number;
}

/** A picture that the agent exported from the design tool. */
export interface Picture {
  shape: string;
  data: Buffer;
}

/** What happened in a run, for harnesses that report every step. */
export interface RunReport {
  steps: number;
  tokens: number;
  costUsd: number;
  /** Messages of the agent, in order. */
  texts: string[];
  pictures: Picture[];
  error?: string;
  /** The provider refuses more work for now, so trying again at once is useless. */
  limited?: boolean;
}

export interface AgentResult {
  text: string;
  sessionId?: string;
  usage?: AgentUsage;
  report?: RunReport;
}

export interface LeadRequest {
  jobId: string;
  /** The chat that leads works in the project folder, not in the worktree. */
  cwd: string;
  extraArgs: string[];
  /** Where a helper leaves its notes when the task is too long for one memory. */
  progress?: string;
}

export interface AgentRequest {
  role: Role;
  /** Design task, for the name of the log. */
  taskId?: string;
  prompt: string;
  cwd: string;
  harness: string;
  mode?: 'cli' | 'session';
  command: string;
  extraArgs: string[];
  /** Only for runs that ds-factory starts itself. In chat mode the chat has its own model. */
  modelId: string;
  sessionCommand?: string;
  /** Chat mode: open a new window, for the chat that leads the job or with `sessionCommand` for this role. */
  openChat?: boolean;
  /** Chat mode: a helper of the chat that leads the job does the work. */
  lead?: LeadRequest;
  /** First message of a chat window, instead of the one that points to the instruction file. */
  firstMessage?: string;
  /** Chat mode: writes the handoff with this next step, and returns its path. */
  handoff?: (next: string) => string;
  sessionId?: string;
  timeoutMs: number;
  logDir: string;
  outputPath?: string;
}
