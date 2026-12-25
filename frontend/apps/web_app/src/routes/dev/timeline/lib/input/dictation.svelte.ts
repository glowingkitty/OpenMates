/**
 * Dictation into the text field through the existing service
 * (services/audioRealtimeTranscription.ts). That service already transcribes on the phone in
 * the Apple app (onDeviceTranscription.ts) and falls back to the server there, so nothing
 * here decides between the two. The text streams into the field and waits there; it is
 * never sent by letting go. Errors are shown, never swallowed.
 */
import {
	startAudioRealtimeTranscription,
	type AudioRealtimeTranscriptionHandle
} from '@openmates/ui/src/services/audioRealtimeTranscription';
import { signInConfirmed } from '../shell/confirmed';
import { input, showToast } from './inputState.svelte';
import { S } from './strings';

let handle: AudioRealtimeTranscriptionHandle | null = null;
let stream: MediaStream | null = null;
/** Text that was in the field before dictation started; dictated words go after it. */
let before = '';
let starting: Promise<void> | null = null;

function stopStream(): void {
	for (const t of stream?.getTracks() ?? []) t.stop();
	stream = null;
}

export const dictation = $state({
	active: false,
	text: '',
	status: 'idle' as 'idle' | 'connecting' | 'listening' | 'correcting' | 'failed',

	async start(): Promise<void> {
		if (this.active || starting) return;
		this.active = true;
		this.text = '';
		this.status = 'connecting';
		before = '';
		starting = (async () => {
			try {
				stream = await navigator.mediaDevices.getUserMedia({ audio: true });
				// No sound leaves the device before the server has confirmed the sign-in.
				if (!(await signInConfirmed())) this.active = false;
				if (!this.active) {
					stopStream();
					return;
				}
				const h = startAudioRealtimeTranscription(stream, {
					correctionContext: 'dictation',
					onTranscript: (t) => (this.text = t),
					onStatus: (s) => (this.status = s),
					onLimitReached: () => void this.stop()
				});
				handle = h;
				// Breaking off while listening is shown at once. After stop() took the handle over,
				// stop() reports the error itself.
				const brokeOff = (err: unknown): void => {
					if (handle === h) this.fail(err);
				};
				h.transcription.catch(brokeOff);
				h.correction.catch(brokeOff);
			} catch (err) {
				this.fail(err);
			} finally {
				starting = null;
			}
		})();
		await starting;
	},

	/** Ends listening; the corrected text replaces the live text when it arrives. */
	async stop(): Promise<void> {
		if (starting) await starting;
		const h = handle;
		handle = null;
		input.dictation = 0;
		if (!h) {
			this.active = false;
			stopStream();
			return;
		}
		h.finish();
		try {
			const done = await h.transcription;
			if (done.transcript) this.text = done.transcript;
			const c = await h.correction;
			if (c.useCorrected && c.transcriptCorrected) this.text = c.transcriptCorrected;
		} catch (err) {
			this.fail(err);
		} finally {
			stopStream();
			this.status = 'idle';
			this.active = false;
		}
	},

	/** Ends listening and keeps nothing: it was not meant as dictation. */
	drop(): void {
		const h = handle;
		handle = null;
		h?.cancel();
		stopStream();
		this.active = false;
		this.text = '';
		this.status = 'idle';
		input.dictation = 0;
	},

	fail(err: unknown): void {
		// Cleared first: cancelling rejects the promises, which must not report a second time.
		const h = handle;
		handle = null;
		h?.cancel();
		stopStream();
		this.active = false;
		this.status = 'failed';
		input.dictation = 0;
		showToast(`${S.dictationFailed}: ${err instanceof Error ? err.message : String(err)}`, true);
	},

	/** Words dictated before the field was closed become ordinary text of the draft. */
	settle(ed: HTMLElement): void {
		const node = ed.querySelector<HTMLSpanElement>('span[data-dictation]');
		if (!node) return;
		if (this.text) node.textContent = this.text;
		node.removeAttribute('data-dictation');
	},

	/** Writes the dictated words into the field after what was typed before. */
	render(ed: HTMLElement, text: string): void {
		let node = ed.querySelector<HTMLSpanElement>('span[data-dictation]');
		if (!node) {
			before = ed.innerText;
			node = document.createElement('span');
			node.dataset.dictation = '1';
			if (before && !/\s$/.test(before)) ed.append(document.createTextNode(' '));
			ed.append(node);
		}
		node.textContent = text;
		if (!this.active) node.removeAttribute('data-dictation');
	}
});
