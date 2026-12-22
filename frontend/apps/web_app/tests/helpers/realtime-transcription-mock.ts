/**
 * Browser-side mock of the realtime transcription WebSocket.
 *
 * Why: the isolated CI stack has no speech-to-text provider key, so the real
 * /v1/apps/audio/realtime-transcription route answers with `session.error` and
 * the recording overlay closes. The recording specs cover the UI lifecycle
 * (overlay, focus, waveform, cancel), not transcription quality, so they run
 * against this mock. It mirrors the server protocol of
 * backend/core/api/app/routes/audio_realtime.py:
 *   server -> client: session.ready, transcription.text.delta,
 *     transcription.done, correction.started, correction.done,
 *     correction.skipped
 *   client -> server: input_audio.append, input_audio.end, session.metadata,
 *     session.cancel
 * Specs that register their own page.routeWebSocket after installing this mock
 * take precedence (Playwright uses the most recently registered route).
 */

import type { Page, WebSocketRoute } from '@playwright/test';

export interface RealtimeTranscriptionMockOptions {
	/** Raw transcript sent on input_audio.end. */
	transcript?: string;
	/** Corrected transcript; omit to send correction.skipped instead. */
	correctedTranscript?: string;
	/** Keep the correction pending (never sent) until releaseCorrection() runs. */
	holdCorrection?: boolean;
	/** Live words sent as transcription.text.delta after the first input_audio.append. */
	liveDelta?: string;
}

export interface RealtimeTranscriptionMockHandle {
	/** Sends the held correction result to every open mock socket. */
	releaseCorrection(): void;
	/** Number of input_audio.end messages seen. */
	readonly endedRecordings: number;
}

export async function installRealtimeTranscriptionMock(
	page: Page,
	options: RealtimeTranscriptionMockOptions = {}
): Promise<RealtimeTranscriptionMockHandle> {
	const transcript = options.transcript ?? 'mock transcript';
	const sockets: WebSocketRoute[] = [];
	const deltaSent = new Set<WebSocketRoute>();
	let endedRecordings = 0;

	const sendCorrection = (socket: WebSocketRoute) => {
		if (options.correctedTranscript === undefined) {
			socket.send(JSON.stringify({ type: 'correction.skipped', transcript }));
		} else {
			socket.send(JSON.stringify({ type: 'correction.done', transcript: options.correctedTranscript }));
		}
	};

	await page.routeWebSocket('**/v1/apps/audio/realtime-transcription*', (socket: WebSocketRoute) => {
		sockets.push(socket);
		socket.send(
			JSON.stringify({ type: 'session.ready', model: 'test-realtime', sample_rate: 16000 })
		);
		socket.onMessage((raw: string | Buffer) => {
			let message: { type?: string };
			try {
				message = JSON.parse(String(raw));
			} catch {
				return;
			}
			if (message.type === 'input_audio.append' && options.liveDelta && !deltaSent.has(socket)) {
				deltaSent.add(socket);
				socket.send(JSON.stringify({ type: 'transcription.text.delta', text: options.liveDelta }));
			}
			if (message.type !== 'input_audio.end') return;
			endedRecordings++;
			socket.send(JSON.stringify({ type: 'transcription.done', transcript, model: 'test-realtime' }));
			if (options.holdCorrection) {
				socket.send(JSON.stringify({ type: 'correction.started' }));
				return;
			}
			sendCorrection(socket);
		});
	});

	return {
		releaseCorrection() {
			for (const socket of sockets) sendCorrection(socket);
		},
		get endedRecordings() {
			return endedRecordings;
		}
	};
}
