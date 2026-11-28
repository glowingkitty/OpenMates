import { describe, expect, it } from 'vitest';
import type { Message } from '../../types/chat';
import { mergeAssistantContinuationsForDisplay } from '../chatHistoryFocusMerge';

const activation = '```json\n{"type": "focus_mode_activation", "embed_id": "f1", "focus_id": "study-learn_topic", "focus_mode_name": "Learn topic"}\n```';
const row = (message_id: string, role: Message['role'], content: string, created_at = 100, user_message_id?: string): Message =>
  ({ message_id, chat_id: 'chat', role, content, created_at, status: 'synced', ...(user_message_id ? { user_message_id } : {}) }) as Message;

describe('focus activation stays inside the answer that triggered it', () => {
  // contract-test: direct surface=gui.web assertions=video-call.chat.memories-and-focus
  it('merges a continuation that follows its activation', () => {
    const merged = mergeAssistantContinuationsForDisplay([
      row('user', 'user', 'Learn Japanese', 99),
      row('a-activation', 'assistant', activation, 100, 'user'),
      row('b-answer', 'assistant', 'Gerne! Ich helfe dir.', 101, 'user'),
    ]);
    expect(merged.map(m => m.message_id)).toEqual(['user', 'a-activation']);
    expect(merged[1].content).toBe(`${activation}\n\nGerne! Ich helfe dir.`);
  });

  // contract-test: direct surface=gui.web assertions=video-call.chat.memories-and-focus
  it('keeps the activation in front when same-second rows were ordered continuation first', () => {
    const merged = mergeAssistantContinuationsForDisplay([
      row('user', 'user', 'Learn Japanese', 99),
      row('08576c72', 'assistant', 'Gerne! Ich helfe dir.', 100, 'user'),
      row('8c30614f', 'assistant', activation, 100, 'user'),
    ]);
    expect(merged.map(m => m.message_id)).toEqual(['user', '8c30614f']);
    expect(merged[1].content).toBe(`${activation}\n\nGerne! Ich helfe dir.`);
  });

  // contract-test: direct surface=gui.web assertions=video-call.chat.memories-and-focus
  it('never joins an activation onto the answer of an earlier turn', () => {
    const merged = mergeAssistantContinuationsForDisplay([
      row('earlier', 'assistant', 'Earlier answer', 90, 'u1'),
      row('activation', 'assistant', activation, 100, 'u2'),
    ]);
    expect(merged.map(m => m.message_id)).toEqual(['earlier', 'activation']);
  });
  // contract-test: direct surface=gui.web assertions=video-call.chat.memories-and-focus
  it('shows the activation once when the stored answer already leads with it', () => {
    const merged = mergeAssistantContinuationsForDisplay([
      row('user', 'user', 'Learn Japanese', 99),
      row('a-activation', 'assistant', activation, 101, 'user'),
      row('b-answer', 'assistant', `${activation}\n\nGerne! Ich helfe dir.`, 102, 'user'),
    ]);
    expect(merged).toHaveLength(2);
    expect(merged[1].content).toBe(`${activation}\n\nGerne! Ich helfe dir.`);
  });
});
