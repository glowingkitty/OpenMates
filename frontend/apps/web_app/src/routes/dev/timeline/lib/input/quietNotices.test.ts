// contract-test-file: tooling
import { get } from 'svelte/store';
import { afterEach, expect, test, vi } from 'vitest';
import { notificationStore } from '../../../../../../../../packages/ui/src/stores/notificationStore';
import { keepQuiet, LONGEST_MS, quietly } from './quietNotices';

// The app's real store: the unit tests do not know the package's own name.
vi.mock('@openmates/ui/src/stores/notificationStore', () =>
	import('../../../../../../../../packages/ui/src/stores/notificationStore')
);

const playEventCue = vi.hoisted(() => vi.fn());
vi.mock('../../../../../../../../packages/ui/src/services/eventSounds', () => ({ playEventCue }));

// Names of mentions belong to chat notices, which are not used here, and need the whole app.
vi.mock('../../../../../../../../packages/ui/src/utils/mentionDisplay', () => ({
	convertMentionSyntaxToDisplayName: (words: string) => words
}));

const WORDS = 'Your message was not sent.';
const messages = (): (string | undefined)[] => get(notificationStore).notifications.map((n) => n.message);

afterEach(() => {
	playEventCue.mockClear();
	notificationStore.clearAllNotifications();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

test('a notice is gone in the same step in which it came', () => {
	const quiet = keepQuiet([WORDS]);
	notificationStore.error(WORDS);
	expect(messages()).toEqual([]);
	notificationStore.error(WORDS);
	expect(messages()).toEqual([]);
	expect(quiet.taken()).toEqual([WORDS, WORDS]);
	quiet.end();
});

test('other notices stay, and afterwards everything is shown again', () => {
	const quiet = keepQuiet([WORDS]);
	notificationStore.error('No connection');
	notificationStore.error(WORDS);
	expect(messages()).toEqual(['No connection']);
	quiet.end();
	notificationStore.error(WORDS);
	expect(messages()).toEqual(['No connection', WORDS]);
});

test('one of an earlier message is taken away but not counted', () => {
	notificationStore.error(WORDS);
	const quiet = keepQuiet([WORDS]);
	expect(messages()).toEqual([]);
	expect(quiet.taken()).toEqual([]);
	quiet.end();
});

test('nothing comes back later', () => {
	vi.useFakeTimers();
	const quiet = keepQuiet([WORDS]);
	notificationStore.error(WORDS);
	quiet.end();
	vi.advanceTimersByTime(60_000);
	expect(messages()).toEqual([]);
});

test('it makes no sound while it is kept away, and sounds again afterwards', () => {
	const quiet = keepQuiet([WORDS]);
	notificationStore.error(WORDS);
	expect(playEventCue).not.toHaveBeenCalled();
	notificationStore.error('No connection');
	expect(playEventCue).toHaveBeenCalledTimes(1);
	quiet.end();
	notificationStore.error(WORDS);
	expect(playEventCue).toHaveBeenCalledTimes(2);
});

test('a send that never settles does not keep later errors quiet', () => {
	vi.useFakeTimers();
	const quiet = keepQuiet([WORDS]);
	vi.advanceTimersByTime(LONGEST_MS);
	notificationStore.error(WORDS);
	expect(messages()).toEqual([WORDS]);
	expect(playEventCue).toHaveBeenCalledTimes(1);
	quiet.end();
});

test('on another page the same error is seen and heard', () => {
	vi.stubGlobal('location', { pathname: '/dev/timeline' });
	const quiet = keepQuiet([WORDS]);
	vi.stubGlobal('location', { pathname: '/' });
	notificationStore.error(WORDS);
	expect(messages()).toEqual([WORDS]);
	expect(playEventCue).toHaveBeenCalledTimes(1);
	quiet.end();
});

test('after a send that ends with an error, the next notice is seen and heard', async () => {
	await expect(
		quietly([WORDS], async () => {
			notificationStore.error(WORDS);
			throw new Error('offline');
		})
	).rejects.toThrow('offline');
	expect(messages()).toEqual([]);
	expect(playEventCue).not.toHaveBeenCalled();
	notificationStore.error(WORDS);
	expect(messages()).toEqual([WORDS]);
	expect(playEventCue).toHaveBeenCalledTimes(1);
});

test('sentences nobody should read on this page stay away for as long as it is open', () => {
	vi.useFakeTimers();
	const quiet = keepQuiet([WORDS], null);
	vi.advanceTimersByTime(LONGEST_MS * 10);
	notificationStore.error(WORDS);
	expect(messages()).toEqual([]);
	expect(playEventCue).not.toHaveBeenCalled();
	quiet.end();
	notificationStore.error(WORDS);
	expect(messages()).toEqual([WORDS]);
});
