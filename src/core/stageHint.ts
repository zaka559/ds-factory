import type { Job } from './types.js';

/** What the person can do now. */
export function stageHint(job: Job): string[] {
  const lines: string[] = [];
  switch (job.stage) {
    case 'direction-review':
      lines.push(`Compare the three directions: .ds-factory/jobs/${job.id}/design/directions/`);
      lines.push(`Next: ds-factory approve ${job.id} --pick A  (or B, C)  OR  ds-factory request-changes ${job.id} -m "..."`);
      break;
    case 'plan-review':
      lines.push(`Review plan: .ds-factory/jobs/${job.id}/plan.md`);
      lines.push(`Next: ds-factory approve ${job.id}  OR  ds-factory request-changes ${job.id} -m "..."`);
      break;
    case 'design-review':
      lines.push(`Review design for current task ${job.taskIndex + 1}: .ds-factory/jobs/${job.id}/design/`);
      lines.push(`Next: ds-factory approve ${job.id}  OR  ds-factory request-changes ${job.id} -m "..."`);
      break;
    case 'needs-info':
      if (job.source === 'local') lines.push(`Next: ds-factory reply ${job.id} -m "..."`);
      else lines.push(`Waiting for a trusted reply on GitHub issue #${job.issue}.`);
      break;
    case 'needs-human':
      lines.push(`Reason: ${job.reason ?? 'unknown'}`);
      if (job.question) lines.push(`Question: ${job.question}`);
      if (job.error) lines.push(`Detail: ${job.error.split('\n').slice(0, 4).join(' | ')}`);
      if (job.resumeStage) lines.push(`Next: ds-factory retry ${job.id}  (resumes at ${job.resumeStage}, no round spent)`);
      lines.push(`Or: ds-factory feedback ${job.id} -m "..."  |  ds-factory redesign ${job.id} -m "..."  |  ds-factory reject ${job.id} -m "..."`);
      break;
    case 'rejected':
      lines.push(`Rejected: ${job.reason ?? ''}`);
      break;
    case 'done':
      lines.push(`Delivered.${job.prUrl ? ` PR: ${job.prUrl}` : ''}`);
      break;
    default:
      lines.push(`Run "ds-factory run ${job.id}" to continue.`);
  }
  return lines;
}
