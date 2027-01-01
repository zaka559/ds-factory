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

/** What the person should know about the critic before judging a design. */
export function criticText(critic: CriticState): string {
  if (critic.next !== 'human') return 'has not checked this design';
  const times = critic.sent === 1 ? 'once' : `${critic.sent} times`;
  if (critic.problem) return `could not check this design: ${critic.problem}`;
  if (critic.open) return `sent it back ${times}. The last findings are still open, because the token limit was reached`;
  if (critic.passed) return critic.sent ? `sent it back ${times}, then passed it` : 'passed this design';
  return critic.sent ? `sent it back ${times}. The last corrections were not checked again` : 'is switched off';
}
