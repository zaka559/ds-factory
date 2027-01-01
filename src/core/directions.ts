import path from 'node:path';
import type { CriticState, PlanTask } from './types.js';

/** Three rough layouts of the first screen, made before the first design task. The person picks one. */
export const DIRECTIONS = 'directions';

/** The designer gets this like a design task, so progress, pictures and limits work in the same way. */
export function directionsTask(first: PlanTask, html = false): PlanTask {
  return {
    id: DIRECTIONS,
    title: `Three directions for "${first.title}"`,
    goal: 'Let the human compare three different ideas before one of them is finished',
    deliverable: html ? 'Three rough pages of the same screen: A.html, B.html and C.html' : 'Three rough boards of the same screen, named "Direction A", "Direction B" and "Direction C"',
    tool: first.tool,
    done_when: 'A person who sees the three pictures side by side can say what makes each one different, without reading the notes',
    app_routes: [],
  };
}

/** Pictures of some moments of a moving effect, for the critic. In logs, because they are no part of the design. */
export const movementDir = (jobDir: string, taskId: string): string => path.join(jobDir, 'logs', 'motion', taskId);

/** What the person should know about the movement before judging a design. */
export function movementText({ movement, passed, open }: CriticState): string | undefined {
  if (!movement) return undefined;
  if (movement === 'still') return 'The plan has a moving effect, but nothing moves in these pages. That is right only when its place is not in this task.';
  // Corrections after the last look of the critic may have changed it.
  if (movement === 'unseen' || !(passed || open)) return 'Nobody has checked the movement. Watch it in the live page before you approve.';
  return 'The critic saw the movement only in pictures of single moments. Watch it in the live page before you approve.';
}

/** What the person should know about the critic before judging a design. */
export function criticText(critic: CriticState): string {
  if (critic.next !== 'human') return 'has not checked this design';
  const times = critic.sent === 1 ? 'once' : `${critic.sent} times`;
  if (critic.problem) return `could not check this design: ${critic.problem}`;
  if (critic.open) return `sent it back ${times}. The last findings are still open, because the token limit was reached`;
  if (critic.passed) return critic.sent ? `sent it back ${times}, then passed it` : 'passed this design';
  return critic.sent ? `sent it back ${times}. The last corrections were not checked again` : 'is switched off';
}
