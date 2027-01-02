/**
 * The words of a running call for the call bar: one entry per turn, the newest last. The text
 * of a turn grows in place; the bar shows the newest turn only.
 */
export interface Said {
	id: string;
	ai: boolean;
	text: string;
}

/** A late change to one of these is still a change of that turn, never a new one. */
const KEEP = 6;

/** Adds the turn or replaces its text. Returns the same list when nothing changed. */
export function withSaid(list: Said[], id: string, ai: boolean, text: string): Said[] {
	const words = text.replace(/\s+/g, ' ').trim();
	if (!words) return list;
	const at = list.findIndex((s) => s.id === id);
	if (at < 0) return [...list, { id, ai, text: words }].slice(-KEEP);
	if (list[at].text === words) return list;
	return list.map((s, i) => (i === at ? { ...s, text: words } : s));
}

/** What the glow shows. Between two words the user's turn goes on, so it stays theirs. */
export function moodOf(state: { userSpeaking: boolean; assistantSpeaking: boolean; liveTranscript?: unknown }): 'mine' | 'its' | 'calm' {
	if (state.userSpeaking) return 'mine';
	if (state.assistantSpeaking) return 'its';
	return state.liveTranscript ? 'mine' : 'calm';
}

/** The part of an answer that has been spoken; all of it when the engine counts no words. */
export function spokenPart(text: string, words: number | null): string {
	if (words === null) return text;
	return text.split(/\s+/).filter(Boolean).slice(0, words).join(' ');
}

/**
 * The answers given in the running call. The engine names the last answer of the chat as soon as
 * a call is live, also one that was spoken in an earlier call. An answer belongs to this call
 * once it is written or spoken while the call runs, and stays part of it after that.
 */
export function answersOfThisCall(): {
	has(state: { assistantMessageId?: string | null; assistantSpeaking: boolean; assistantGenerating?: boolean }): boolean;
	clear(): void;
} {
	const ids = new Set<string>();
	return {
		has(state) {
			const id = state.assistantMessageId;
			if (!id) return false;
			if (state.assistantSpeaking || state.assistantGenerating) ids.add(id);
			return ids.has(id);
		},
		clear: () => ids.clear()
	};
}
