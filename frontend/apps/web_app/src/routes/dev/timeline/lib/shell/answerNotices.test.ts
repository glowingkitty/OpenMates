// contract-test-file: tooling
/** An answer in a chat the person looks at raises no notice; everything else is always shown. */
import { get } from 'svelte/store';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { notificationStore } from '../../../../../../../../packages/ui/src/stores/notificationStore';
import { watchAnswerNotices } from './answerNotices';

// The app's real store: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/stores/notificationStore', () => import('../../../../../../../../packages/ui/src/stores/notificationStore'));
const playEventCue = vi.hoisted(() => vi.fn());
vi.mock('../../../../../../../../packages/ui/src/services/eventSounds', () => ({ playEventCue }));
vi.mock('../../../../../../../../packages/ui/src/utils/mentionDisplay', () => ({ convertMentionSyntaxToDisplayName: (words: string) => words }));
const sync = vi.hoisted(() => new EventTarget());
vi.mock('@openmates/ui/src/services/chatSyncService', () => ({ chatSyncService: sync }));
vi.mock('../conversation/api.svelte', () => ({ conversation: { chatId: null } }));
vi.mock('../core/nav.svelte', () => ({ nav: {} }));
vi.mock('../data/cards.svelte', () => ({ cardById: () => undefined }));

const seen = new Set<string>();
const asking = new Set<string>();
let stop: () => void;
const answer = (chatId: string, words = `Answer in ${chatId}`): void => void notificationStore.chatMessage(chatId, `Chat ${chatId}`, words);
const shown = (): string[] => get(notificationStore).notifications.filter((n) => !n.isExiting).map((n) => n.message);
const tell = (chat_id: string, type: string): boolean => sync.dispatchEvent(new CustomEvent('chatUpdated', { detail: { chat_id, type } }));

beforeEach(() => {
	vi.useFakeTimers();
	seen.clear();
	asking.clear();
	seen.add('here');
	stop = watchAnswerNotices((id) => seen.has(id), (id) => asking.has(id));
});
afterEach(() => {
	stop();
	notificationStore.clearAllNotifications();
	playEventCue.mockClear();
	vi.useRealTimers();
});

it('shows no answer of a chat in view, not even while leaving, and plays no sound', async () => {
	answer('here');
	answer('here', 'A second answer');
	expect(get(notificationStore).notifications).toEqual([]);
	expect(playEventCue).not.toHaveBeenCalled();
	await Promise.resolve();
	answer('elsewhere', 'A second answer');
	expect(playEventCue, 'the same words from another chat are heard').toHaveBeenCalledTimes(1);
});

it('leaves an answer of any other chat as it is', () => {
	answer('elsewhere');
	answer('here');
	expect(shown()).toEqual(['Answer in elsewhere']);
	expect(get(notificationStore).notifications[0]).toMatchObject({ count: 1, duration: 10_000, chatId: 'elsewhere' });
	expect(playEventCue).toHaveBeenCalledTimes(1);
});

it('takes a notice away when its chat comes into view', () => {
	answer('elsewhere');
	vi.advanceTimersByTime(1_000);
	expect(shown(), 'it stays as long as its chat is out of view').toHaveLength(1);
	seen.add('elsewhere');
	vi.advanceTimersByTime(300);
	expect(shown()).toEqual([]);
	vi.advanceTimersByTime(1_000);
	expect(vi.getTimerCount(), 'without a notice nothing keeps looking').toBe(0);
});

it('never holds back faults, credits, privacy or a call, also about a chat in view', () => {
	const about = { chatId: 'here', duration: 0 };
	notificationStore.addNotificationWithOptions('error', { ...about, message: 'The answer failed' });
	notificationStore.addNotificationWithOptions('warning', { ...about, message: 'Not enough credits' });
	notificationStore.addNotificationWithOptions('info', { ...about, message: 'Private details were hidden' });
	notificationStore.addNotificationWithOptions('info', { ...about, message: 'May this call be stored?', dedupeKey: 'voice-call-privacy' });
	vi.advanceTimersByTime(300);
	expect(shown()).toEqual(['The answer failed', 'Not enough credits', 'Private details were hidden', 'May this call be stored?']);
});

it.each(['awaiting_user_input', 'webhook_system_message_added', 'reminder_system_message_added', 'workflow_chat_delivery'])(
	'never holds back what follows on %s, and the next answer is one again',
	(type) => {
		tell('here', type);
		answer('here', 'Which one do you want?');
		vi.advanceTimersByTime(300);
		expect(shown()).toEqual(['Which one do you want?']);
		answer('here', 'Done');
		expect(shown()).toEqual(['Which one do you want?']);
	}
);

it('never holds back a chat whose card asks the person', () => {
	asking.add('here');
	answer('here', 'Which day?');
	expect(shown()).toEqual(['Which day?']);
});

it('does not take an ordinary change or old news for a question', () => {
	tell('here', 'message_updated');
	answer('here');
	tell('here', 'awaiting_user_input');
	vi.advanceTimersByTime(11_000);
	answer('here');
	expect(shown()).toEqual([]);
});
