/**
 * The answers this device sent for a picture (newAnswerPicture.ts), so that no picture is paid for
 * twice without need. Kept across a reload: only the device that sent an answer and never got the
 * result may ask for the same picture anew, and only once per answer. Holds nothing but ids of
 * answers; goes with the kept pictures (pictureStore.ts).
 */
const KEY = 'timeline_sent_answers';
/** Older ones are of answers that are long done. */
const MOST = 40;
/** `sent`: no result came back so far. `again`: it was asked for anew, which happens once. */
export type Sent = 'sent' | 'again';

function all(): Map<string, Sent> {
	const stored = localStorage.getItem(KEY);
	return new Map((stored ? stored.split(',') : []).map((entry) => (entry.endsWith('+') ? [entry.slice(0, -1), 'again'] : [entry, 'sent'])));
}

function write(answers: Map<string, Sent>): void {
	const entries = [...answers].slice(-MOST).map(([id, state]) => (state === 'again' ? `${id}+` : id));
	if (entries.length) localStorage.setItem(KEY, entries.join(','));
	else localStorage.removeItem(KEY);
}

export const sentState = (answerId: string): Sent | undefined => all().get(answerId);

/** What was asked for anew stays remembered as that. */
export function markSent(answerId: string, state: Sent): void {
	const answers = all();
	if (answers.get(answerId) !== 'again') write(answers.set(answerId, state));
}

/** The server's last word on an answer is here. */
export function markDone(answerId: string): void {
	const answers = all();
	if (answers.get(answerId) === 'sent' && answers.delete(answerId)) write(answers);
}

export const forgetSent = (): void => localStorage.removeItem(KEY);
