import { claudeChatSize, type ChatSize } from './claudeChat.js';
import { opencodeChatSize } from './opencode.js';

/** The chat that runs this command. Both harnesses tell their commands which chat it is. */
export interface CurrentChat {
  harness: 'claude' | 'opencode';
  id: string;
}

export function currentChat(env: NodeJS.ProcessEnv = process.env): CurrentChat | undefined {
  if (env.CLAUDE_CODE_SESSION_ID) return { harness: 'claude', id: env.CLAUDE_CODE_SESSION_ID };
  if (env.OPENCODE_SESSION_ID) return { harness: 'opencode', id: env.OPENCODE_SESSION_ID };
  return undefined;
}

/** Undefined when it cannot be measured. Then the chat goes on without a limit. */
export async function chatSize(chat: CurrentChat | undefined, opencode: string, cwd: string): Promise<ChatSize | undefined> {
  if (!chat) return undefined;
  try {
    return chat.harness === 'claude' ? claudeChatSize(chat.id) : await opencodeChatSize(opencode, chat.id, cwd);
  } catch {
    return undefined;
  }
}
