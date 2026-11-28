/**
 * Display-only merge of a focus-mode activation and its continuation.
 *
 * The backend answers a turn that activates a focus mode with two assistant rows:
 * the activation (a focus_mode_activation embed reference) and a continuation
 * with the answer (focus_mode_auto_confirm_task.py). Chat history shows them as
 * one bubble so the activation stays inside the answer that triggered it, during
 * streaming and after reload or sync (feature.video-call, TASK-5052).
 */
import type { Message } from '../types/chat';

const RAW_CHAT_ERROR_KEYS = new Set(['chat.an_error_occured', 'chat.an_error_occurred']);

/** True for the untranslated generic chat error key stored as message content. */
export function isRawChatErrorMessage(content: unknown): boolean {
  return typeof content === 'string' && RAW_CHAT_ERROR_KEYS.has(content.trim());
}

/** True when the markdown content contains a focus_mode_activation embed reference. */
export function hasFocusModeActivationEmbed(content: unknown): boolean {
  if (typeof content !== 'string') return false;
  return content.includes('"type":"focus_mode_activation"') || content.includes('"type": "focus_mode_activation"');
}

/** True when the message holds only its focus_mode_activation embed reference. */
function isFocusActivationOnly(content: unknown): boolean {
  if (!hasFocusModeActivationEmbed(content)) return false;
  return (content as string).replace(/```json[\s\S]*?```/g, '').trim() === '';
}

// On an epoch-1 turn the continuation's stored row already leads with the
// activation embed (the turn seals one row), while the live activation row may
// still be shown: the activation then appears once, not twice.
const joined = (first: unknown, second: unknown): string => {
  const a = typeof first === 'string' ? first : '';
  const b = typeof second === 'string' ? second : '';
  if (a.trim() && b.includes(a.trim())) return b;
  if (b.trim() && a.includes(b.trim())) return a;
  return a + (a && b ? '\n\n' : '') + b;
};

/** Merge only explicit focus-mode assistant continuations for display. */
export function mergeAssistantContinuationsForDisplay<T extends Message>(incoming: T[]): T[] {
  const result: T[] = [];
  for (const curr of incoming) {
    const prev = result[result.length - 1];
    const bothAssistant = prev?.role === 'assistant' && curr.role === 'assistant';
    if (bothAssistant && !isRawChatErrorMessage(curr.content) && hasFocusModeActivationEmbed(prev.content)) {
      result[result.length - 1] = { ...curr, message_id: prev.message_id, content: joined(prev.content, curr.content) };
      continue;
    }
    // Rows stored before TASK-5052 can share one created_at second, and the
    // message-id tie-break may then order the continuation first. An
    // activation-only row right after an answer of the same user turn still
    // belongs in front of that answer.
    if (bothAssistant && !isRawChatErrorMessage(prev.content) && isFocusActivationOnly(curr.content)
      && prev.created_at === curr.created_at
      && (prev.user_message_id ?? null) === (curr.user_message_id ?? null)) {
      result[result.length - 1] = { ...prev, message_id: curr.message_id, content: joined(curr.content, prev.content) };
      continue;
    }
    result.push(curr);
  }
  return result;
}
