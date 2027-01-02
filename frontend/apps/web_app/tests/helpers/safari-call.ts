/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * A phone in Safari's engine (or Chromium, same size) that makes voice calls without a real
 * microphone, and measures the sound that is really PLAYED, not only the sound that is sent.
 *
 * - Microphone: WebKit in Playwright has no fake microphone, so getUserMedia returns the stream of
 *   an AudioContext destination that plays synthetic speech clips (only synthetic voices).
 *   The call's own inaudible background loop does not count.
 * - Heard sound: every node the page connects to an AudioContext destination also feeds an
 *   analyser; HTMLMediaElements are watched for a moving clock. `loud` and `media` together are what was heard. Levels are sampled every 50 ms.
 * - Echo: the sound the page plays is mixed back into the microphone stream, delayed and quieter,
 *   like a phone whose loudspeaker is picked up by its own microphone.
 * Used by voice-call-safari.spec.ts and, with real voices and models, helpers/safari-calls.ts.
 */
import type { Browser, BrowserContext, Page } from '@playwright/test';

const { chromium, devices } = require('@playwright/test');
const { createIsolatedBrowserContext, declareTestState, loginToTestAccount } = require('./chat-test-helpers');
const { keepAuthCookiesOnPlainHttpWebKit } = require('./webkit-local-cookies');
const { launchWebkit } = require('../timeline/helpers/webkit-devices');

export type Engine = 'webkit' | 'chromium';
export interface Echo {
	delayMs: number;
	gain: number;
}
/** What the page's loudspeaker did between `ask()` and now, in seconds (`null`: never a sound). */
export interface Heard {
	heardSeconds: number;
	longestGapSeconds: number;
	firstSoundAfterQuestionSeconds: number | null;
	lastSoundAfterQuestionSeconds: number | null;
	nowAfterQuestionSeconds: number;
	detectorReady: number;
	detectorFailed: number;
	mediaSeconds: number;
	echoMixed: boolean;
}

const signedIn = declareTestState({
	auth: 'fresh login with the same test account',
	browserStorage: 'fresh',
	account: 'disposable isolated test account',
	chat: 'a chat started by the call itself',
	notifications: 'none',
	securityReminders: 'none'
});

/** iPhone as Safari shows it: user agent, 390x844, touch. Chromium gets the same size and agent. */
export async function openPhone(engine: Engine, echo: Echo | null, videoDir?: string): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
	const browser: Browser = engine === 'webkit' ? await launchWebkit() : await chromium.launch({ args: [] });
	const phone = devices['iPhone 14'];
	const context: BrowserContext = await createIsolatedBrowserContext(browser, signedIn, {
		userAgent: phone.userAgent,
		// A spec's own default (microphone) would reach this context too, and Safari's engine refuses to know it.
		permissions: [],
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: phone.deviceScaleFactor,
		hasTouch: true,
		isMobile: engine === 'webkit',
		...(videoDir ? { recordVideo: { dir: videoDir, size: { width: 390, height: 844 } } } : {})
	});
	await keepAuthCookiesOnPlainHttpWebKit(context, browser.browserType().name());
	const page = await context.newPage();
	await page.addInitScript(installInPage, echo);
	await loginToTestAccount(page);
	return { browser, context, page };
}

/** Makes a synthetic clip known to the page under `name` (a WAV file's bytes). */
export async function loadClip(page: Page, name: string, wav: Buffer): Promise<void> {
	await page.evaluate(
		async ({ name, base64 }) => {
			const api = (window as unknown as { __safariCall: { load: (n: string, b: string) => Promise<void> } }).__safariCall;
			await api.load(name, base64);
		},
		{ name, base64: wav.toString('base64') }
	);
}

/** Speaks a loaded clip into the call; the clock of `heard()` starts when the clip has ended. */
export async function ask(page: Page, name: string, slice?: { from: number; seconds: number }): Promise<void> {
	await page.evaluate(
		({ name, slice }) => (window as unknown as { __safariCall: { ask: (n: string, s?: { from: number; seconds: number }) => Promise<void> } }).__safariCall.ask(name, slice),
		{ name, slice }
	);
}

export async function micReady(page: Page): Promise<boolean> {
	return page.evaluate(() => (window as unknown as { __safariCall: { micRequests: number } }).__safariCall.micRequests > 0);
}

/** State of the microphone and the loudspeakers, for the report of a call that did not start. */
export async function condition(page: Page): Promise<string> {
	return page.evaluate(() => JSON.stringify((window as unknown as { __safariCall: { condition: unknown } }).__safariCall.condition));
}

export async function heard(page: Page): Promise<Heard> {
	return page.evaluate(() => (window as unknown as { __safariCall: { report: () => Heard } }).__safariCall.report());
}

/** The browser-side half. It runs before the app's own scripts; it must not import anything. */
function installInPage(echo: Echo | null): void {
	const w = window as unknown as Record<string, unknown>;
	const Native = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
	if (!Native) return;
	const STEP_MS = 50;
	const LOUD = 0.004;
	const samples: { at: number; loud: boolean; media: boolean }[] = [];
	const clips = new Map<string, AudioBuffer>();
	const analysers: AnalyserNode[] = [];
	const media = new Set<HTMLMediaElement>();
	const lastTime = new WeakMap<HTMLMediaElement, number>();
	const state = { micRequests: 0, questionEndedAt: 0, detectorReady: 0, detectorFailed: 0, echoMixed: false };
	let mic: { context: AudioContext; output: MediaStreamAudioDestinationNode; echoIn: GainNode } | null = null;
	const ours = new WeakSet<AudioNode>();
	const taps = new WeakMap<AudioContext, GainNode>();
	const contexts = new Set<AudioContext>();

	const micContext = (): NonNullable<typeof mic> => {
		if (mic) return mic;
		const context = new Native();
		const output = context.createMediaStreamDestination();
		const echoIn = context.createGain();
		echoIn.gain.value = 1;
		if (echo) {
			const delay = context.createDelay(1);
			delay.delayTime.value = echo.delayMs / 1000;
			const quieter = context.createGain();
			quieter.gain.value = echo.gain;
			echoIn.connect(delay);
			delay.connect(quieter);
			quieter.connect(output);
		}
		for (const node of [output, echoIn]) ours.add(node);
		mic = { context, output, echoIn };
		return mic;
	};

	// Every connection to a loudspeaker also feeds a tap: the analyser hears it, the echo mixes it into the microphone.
	const nativeConnect = AudioNode.prototype.connect as (this: AudioNode, ...args: unknown[]) => AudioNode | void;
	AudioNode.prototype.connect = function (this: AudioNode, ...args: unknown[]) {
		const result = nativeConnect.apply(this, args);
		const target = args[0];
		if (target instanceof AudioDestinationNode && !ours.has(this) && this.context !== mic?.context) {
			const context = this.context as AudioContext;
			let tap = taps.get(context);
			if (!tap) {
				tap = context.createGain();
				taps.set(context, tap);
				contexts.add(context);
				ours.add(tap);
				const analyser = context.createAnalyser();
				analyser.fftSize = 1024;
				nativeConnect.call(tap, analyser);
				analysers.push(analyser);
				if (echo) {
					const stream = context.createMediaStreamDestination();
					nativeConnect.call(tap, stream);
					const input = micContext();
					const source = input.context.createMediaStreamSource(stream.stream);
					nativeConnect.call(source, input.echoIn);
					state.echoMixed = true;
				}
			}
			nativeConnect.call(this, tap);
		}
		return result;
	} as typeof AudioNode.prototype.connect;

	const nativePlay = HTMLMediaElement.prototype.play;
	HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
		media.add(this);
		return nativePlay.apply(this);
	};

	const buffer = new Float32Array(1024);
	setInterval(() => {
		let loud = false;
		for (const analyser of analysers) {
			// The loudspeaker of an ended call is closed: its analyser keeps the last sound for ever.
			if (analyser.context.state !== 'running') continue;
			analyser.getFloatTimeDomainData(buffer);
			let sum = 0;
			for (const value of buffer) sum += value * value;
			if (Math.sqrt(sum / buffer.length) > LOUD) loud = true;
		}
		let playing = false;
		for (const element of media) {
			// The call's inaudible loop that keeps the page alive in the background is no voice.
			if (element.dataset.testid === 'voice-call-keepalive') continue;
			const before = lastTime.get(element);
			lastTime.set(element, element.currentTime);
			if (!element.paused && !element.muted && element.volume > 0 && before !== undefined && element.currentTime > before) playing = true;
		}
		samples.push({ at: performance.now(), loud, media: playing });
	}, STEP_MS);

	// The detector worker: count its 'ready' and 'error' messages (the fallback line is in the console too).
	const NativeWorker = window.Worker;
	window.Worker = new Proxy(NativeWorker, {
		construct(Target, args) {
			const worker: Worker = Reflect.construct(Target, args);
			if (String(args[0]).includes('voiceCallDetector.worker')) {
				worker.addEventListener('message', ({ data }) => {
					if (data?.type === 'ready') state.detectorReady++;
					if (data?.type === 'error') state.detectorFailed++;
				});
				worker.addEventListener('error', () => state.detectorFailed++);
			}
			return worker;
		}
	});

	const devices = {
		getUserMedia: async (constraints?: MediaStreamConstraints): Promise<MediaStream> => {
			if (!constraints?.audio) throw new DOMException('Only the microphone is faked here', 'NotFoundError');
			const { context, output } = micContext();
			state.micRequests++;
			await context.resume();
			return output.stream;
		},
		enumerateDevices: async () => [{ deviceId: 'fake', kind: 'audioinput', label: 'Synthetic microphone', groupId: 'fake' }],
		addEventListener: () => {},
		removeEventListener: () => {}
	};
	const existing = navigator.mediaDevices;
	// On the prototype: WebKit may hand out a new object for `navigator.mediaDevices`, without what was set on the old one.
	if (existing) {
		for (const name of ['getUserMedia', 'enumerateDevices'] as const) {
			Object.defineProperty(Object.getPrototypeOf(existing), name, { value: devices[name], configurable: true, writable: true });
		}
	}
	else Object.defineProperty(navigator, 'mediaDevices', { value: devices, configurable: true });

	w.__safariCall = {
		get micRequests() {
			return state.micRequests;
		},
		/** For the report of a call that did not start. */
		get condition() {
			return { micRequests: state.micRequests, microphone: mic?.context.state ?? 'none', loudspeakers: [...contexts].map((context) => context.state), secure: window.isSecureContext };
		},
		async load(name: string, base64: string) {
			const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
			clips.set(name, await micContext().context.decodeAudioData(bytes.buffer));
		},
		async ask(name: string, slice?: { from: number; seconds: number }) {
			const { context, output } = micContext();
			const clip = clips.get(name);
			if (!clip) throw new Error(`No clip ${name}`);
			const source = context.createBufferSource();
			source.buffer = clip;
			ours.add(source);
			nativeConnect.call(source, output);
			const seconds = slice ? Math.min(slice.seconds, clip.duration - slice.from) : clip.duration;
			await new Promise<void>((resolve) => {
				source.onended = () => resolve();
				source.start(0, slice?.from ?? 0, seconds);
			});
			state.questionEndedAt = performance.now();
		},
		report(): Heard {
			const after = samples.filter((s) => s.at >= state.questionEndedAt);
			const loud = after.filter((s) => s.loud || s.media);
			const secondsOf = (ms: number): number => Math.round(ms) / 1000;
			let longestGap = 0;
			for (let i = 1; i < loud.length; i++) longestGap = Math.max(longestGap, loud[i].at - loud[i - 1].at - STEP_MS);
			return {
				heardSeconds: secondsOf(loud.length * STEP_MS),
				longestGapSeconds: secondsOf(longestGap),
				firstSoundAfterQuestionSeconds: loud.length ? secondsOf(loud[0].at - state.questionEndedAt) : null,
				lastSoundAfterQuestionSeconds: loud.length ? secondsOf(loud[loud.length - 1].at - state.questionEndedAt) : null,
				nowAfterQuestionSeconds: secondsOf(performance.now() - state.questionEndedAt),
				detectorReady: state.detectorReady,
				detectorFailed: state.detectorFailed,
				mediaSeconds: secondsOf(after.filter((s) => s.media).length * STEP_MS),
				echoMixed: state.echoMixed
			};
		}
	};
}
