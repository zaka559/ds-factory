import fs from 'node:fs';
import path from 'node:path';
import { computeDesignHash, hashTaskDir, sha256File } from './hash.js';
import { parsePlan } from './contracts.js';
import { usesDsDesigner } from './dsDesigner.js';
import { jobType } from './jobs.js';
import type { Job, PlanTask } from './types.js';

interface PlanCheck {
  ok: boolean;
  errors: string[];
  tasks?: PlanTask[];
}

/** Verify the current plan.md matches the approved plan hash. */
export function verifyPlanApproval(jobDir: string, job: Job): PlanCheck {
  const errors: string[] = [];
  const planFile = path.join(jobDir, 'plan.md');
  if (!fs.existsSync(planFile)) {
    return { ok: false, errors: ['plan.md is missing'] };
  }
  if (!job.planHash) {
    return { ok: false, errors: ['plan has not been approved'] };
  }
  const actual = sha256File(planFile);
  if (actual !== job.planHash) errors.push('plan.md changed since approval');
  let tasks: PlanTask[] | undefined;
  try {
    tasks = parsePlan(fs.readFileSync(planFile, 'utf8'), usesDsDesigner(job));
  } catch (err) {
    errors.push((err as Error).message);
  }
  return { ok: errors.length === 0, errors, ...(tasks ? { tasks } : {}) };
}

function verifyTaskHash(jobDir: string, taskId: string, expected: string): { ok: boolean; errors: string[]; hash: string } {
  const dir = path.join(jobDir, 'design', taskId);
  if (!fs.existsSync(dir)) return { ok: false, errors: [`design/${taskId} is missing`], hash: '' };
  const { hash } = hashTaskDir(dir);
  if (hash !== expected) return { ok: false, errors: [`design/${taskId} files changed since approval`], hash };
  return { ok: true, errors: [], hash };
}

interface DesignCheck {
  ok: boolean;
  errors: string[];
  tasks: PlanTask[];
}

/** Verify plan hash, every task approval hash and the full design hash. A develop job has only a plan. */
export function verifyDesignApprovals(jobDir: string, job: Job): DesignCheck {
  const plan = verifyPlanApproval(jobDir, job);
  const errors = [...plan.errors];
  const tasks = plan.tasks ?? [];
  if (plan.ok && jobType(job) === 'design') {
    for (const task of tasks) {
      const expected = job.taskApprovals[task.id];
      if (!expected) {
        errors.push(`task ${task.id} has not been approved`);
        continue;
      }
      errors.push(...verifyTaskHash(jobDir, task.id, expected).errors);
    }
    if (!job.designHash) {
      errors.push('design has not been signed off');
    } else if (job.planHash && Object.keys(job.taskApprovals).length > 0) {
      const computed = computeDesignHash(job.planHash, job.taskApprovals);
      if (computed !== job.designHash) errors.push('design hash does not match task approvals');
    }
  }
  return { ok: errors.length === 0, errors, tasks };
}
