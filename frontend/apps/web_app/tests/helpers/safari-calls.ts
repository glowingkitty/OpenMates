/**
 * Calls in a row on a phone in Safari's engine against the real models, in German and English, with the
 * loudspeaker's echo in the microphone (what a real phone does). A call is good only when its answer is
 * heard to its end, names what was asked, and its own picture stands on its own card (safari-call-run.ts).
 * One bad call fails the run. The record (voice-conversations.json) is written after every call.
 */
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { loadClip, openPhone } from './safari-call';
import { oneCall, openCallPage } from './safari-call-run';

const CALLS = 10;
const ECHO = { delayMs: 150, gain: 0.35 };
const ROOT = path.resolve(__dirname, '../../../../..');
/** Synthetic recordings of scripts/fixtures, and what the answer must name. */
const QUESTIONS = [
	{ clip: 'quality-questions/en_explain', text: 'Why is the sky blue?', names: /sky|blue|light|scatter/i },
	{ clip: 'conversation-turns/de_lisbon_people', text: 'Wie viele Menschen leben in Lissabon?', names: /lissabon|lisboa/i },
	{ clip: 'conversation-turns/en_lisbon_people', text: 'How many people live in Lisbon?', names: /lisbon/i },
	{ clip: 'quality-questions/de_explain', text: 'Warum gibt es eigentlich Jahreszeiten?', names: /jahreszeit|erd|sonne|achse/i }
] as const;

const ms = (seconds: number | null): number => (seconds === null ? -1 : Math.round(seconds * 1000));

/** What kind of error stopped a step, from a closed list, never its text. */
function kindOf(error: unknown): string {
	const text = String(error);
	if (/Executable doesn't exist|missing dependencies|launch/i.test(text)) return 'launch';
	if (/has been closed|crash/i.test(text)) return 'closed';
	if (/call (ended|did not|is not)|data-status/i.test(text)) return 'not_live';
	if (/left a chat card/i.test(text)) return 'no_card';
	if (/Timeout|timed out/i.test(text)) return 'timeout';
	return 'other';
}

export async function runSafariCalls(testInfo: TestInfo, env: {
	saveModel: (page: Page) => Promise<void>;
	/** Names and numbers only: a failed run releases nothing else. */
	step: (name: 'sign_in_started' | 'signed_in' | 'model_saved' | 'chat_ready' | 'microphone_adapter_ready') => void;
	record: (name: string, value: number | null) => void;
}): Promise<void> {
	env.step('sign_in_started');
	const { browser, context, page } = await openPhone('webkit', ECHO, testInfo.outputPath('calls')).catch((error) => {
		env.record(`voice_s00_start_${kindOf(error)}`, 1);
		throw error;
	});
	env.step('signed_in');
	const turns: object[] = [];
	const failures: string[] = [];
	const seen = new Set<string>();
	const save = () => writeFileSync(testInfo.outputPath('voice-conversations.json'), JSON.stringify({ schemaVersion: 1, turns, failures: failures.slice(0, 16) }));
	try {
		await env.saveModel(page);
		env.step('model_saved');
		await openCallPage(page);
		env.step('chat_ready');
		for (const { clip } of QUESTIONS) await loadClip(page, clip, readFileSync(path.join(ROOT, `scripts/fixtures/${clip}.flac`)));
		env.step('microphone_adapter_ready');
		for (let index = 0; index < CALLS; index++) {
			const question = QUESTIONS[index % QUESTIONS.length];
			const label = `call ${index + 1}`;
			const mark = `voice_s${String(index + 1).padStart(2, '0')}_`;
			try {
				const result = await oneCall(page, label, question.clip);
				const why = [...result.why];
				if (!question.names.test(result.cardText)) why.push('the card is not about the question');
				if (result.pictureChatId && seen.has(result.pictureChatId)) why.push('the picture stands on the card of an earlier call');
				if (result.pictureChatId) seen.add(result.pictureChatId);
				turns.push({ scene: label, turn: 1, question: question.text, heard: '', answer: result.cardText.slice(0, 600), firstSoundMs: ms(result.firstSoundSeconds), substantiveMs: null,
					stored: -1, charges: -1, ok: why.length ? 0 : 1, path: '', left: '', answerMs: null,
					marks: { heard: ms(result.heardSeconds), longest_gap: ms(result.longestGapSeconds), letters: result.spokenLetters,
						picture: result.pictureThere ? 1 : 0, detector_ready: result.detectorReady, detector_failed: result.detectorFailed } });
				env.record(`${mark}heard`, ms(result.heardSeconds));
				env.record(`${mark}longest_gap`, ms(result.longestGapSeconds));
				env.record(`${mark}first_sound`, ms(result.firstSoundSeconds));
				env.record(`${mark}letters`, result.spokenLetters);
				env.record(`${mark}picture`, result.pictureThere ? 1 : 0);
				env.record(`${mark}questions`, result.questions);
				env.record(`${mark}answers`, result.answers);
				env.record(`${mark}ok`, why.length ? 0 : 1);
				if (why.length) failures.push(`${label}: ${why.join(', ')}`.slice(0, 600));
			} catch (error) {
				env.record(`${mark}broke_${kindOf(error)}`, 1);
				failures.push(`${label}: ${String(error).split('\n')[0]}`.slice(0, 300));
				save();
				// The state after a broken call is unknown: start the next one on a fresh page.
				await openCallPage(page);
				for (const { clip } of QUESTIONS) await loadClip(page, clip, readFileSync(path.join(ROOT, `scripts/fixtures/${clip}.flac`)));
			}
			save();
			await testInfo.attach(`phone-${label.replace(' ', '-')}`, { body: await page.screenshot(), contentType: 'image/png' });
		}
	} finally {
		save();
		const video = page.video();
		await context.close();
		if (video) renameSync(await video.path(), testInfo.outputPath('safari-calls.webm'));
		await browser.close();
	}
	if (failures.length || turns.length !== CALLS) throw new Error(`${failures.length} of ${CALLS} calls failed: ${failures.join(' | ')}`);
}
