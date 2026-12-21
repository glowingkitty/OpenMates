/**
 * @file shellStartTimes.ts
 * @description Cold and warm start timeline of the Apple app's web interface
 * (TASK-6546, owner report on TestFlight 120: "dark screen, then a spinner,
 * then the UI").
 *
 * One line from the tap to a usable app: the app's own steps (process start,
 * app launch, web view created, page requested, page committed; from
 * `WebShellLaunchTimes.swift` over the bridge) plus the page's steps (HTML
 * received and parsed, scripts started, first paint, language ready, page
 * mounted, start screen ready, chat list shown, chat visible, session
 * confirmed, socket open, sync complete). A return from the background gets
 * its own short timeline (painted again, socket open again).
 *
 * The timeline goes to the opt-in, development-only timing upload
 * (`/v1/settings/apple-startup-timings`, the consenting account only; every
 * other account gets 403 and production 404, both ignored) and to one console
 * line, which reaches the admin log forwarder. Step names and milliseconds
 * only: no content, identifiers or credentials. Outside the app this does
 * nothing.
 *
 * Native counterpart: apple/OpenMates/Sources/Features/WebShell/WebShellLaunchTimes.swift
 * Design: docs/architecture/apple/web-interface-shell.md
 * Specification: specifications/features/apple-web-interface/specification.yml
 * Assertions: apple-web-interface.shell.cold-start-timeline
 */

import { getApiEndpoint } from '@repo/ui/config/api';
import { get } from 'svelte/store';
import { authStore } from '@repo/ui/stores/authState';
import {
	isNativeAppShell,
	nativeLaunchTimes,
	reportNativeStartScreen
} from '@repo/ui/services/nativeAppShell';

const UPLOAD_PATH = '/v1/settings/apple-startup-timings';
/** The cold timeline is sent once sync is complete, or at this point at the latest. */
const COLD_DEADLINE_MS = 20_000;
const RESUME_SOCKET_WAIT_MS = 8_000;
const MAX_ELAPSED_MS = 120_000;

type Steps = Record<string, number>;

const coldSteps: Steps = {};
let coldSent = false;
let installed = false;
let resumeSteps: Steps | null = null;
let resumeZero = 0;

function now(): number {
	return performance.timeOrigin + performance.now();
}

/** Records a page step of the cold start once (epoch milliseconds). */
export function markShellStart(step: string): void {
	if (!installed || coldSent || coldSteps[step] !== undefined) return;
	coldSteps[step] = now();
	if (step === 'shell-sync-complete') void sendCold();
}

function relative(steps: Steps, zero: number): { step: string; elapsed_ms: number }[] {
	return Object.entries(steps)
		.map(([step, epoch]) => ({ step, elapsed_ms: Math.round(epoch - zero) }))
		.filter((timing) => timing.elapsed_ms >= 0 && timing.elapsed_ms <= MAX_ELAPSED_MS)
		.sort((a, b) => a.elapsed_ms - b.elapsed_ms);
}

async function upload(kind: string, timings: { step: string; elapsed_ms: number }[]): Promise<void> {
	if (timings.length === 0) return;
	console.info(`[ColdStart] ${kind} ${timings.map((t) => `${t.step}=${t.elapsed_ms}`).join(' ')}`);
	try {
		const response = await fetch(getApiEndpoint(UPLOAD_PATH), {
			method: 'POST',
			credentials: 'include',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ timings })
		});
		// 401/403/404: not the consenting account, signed out, or not the dev server.
		const status = response.status;
		if (!response.ok && ![401, 403, 404].includes(status)) {
			console.warn(`[ColdStart] timing upload answered HTTP ${status}`);
		}
	} catch {
		console.warn('[ColdStart] timing upload not sent (offline)');
	}
}

/** The page's own steps that the browser records by itself. */
function navigationSteps(): Steps {
	const steps: Steps = {};
	const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
	if (navigation) {
		if (navigation.responseStart > 0) steps['shell-html-received'] = performance.timeOrigin + navigation.responseStart;
		if (navigation.domInteractive > 0) steps['shell-html-parsed'] = performance.timeOrigin + navigation.domInteractive;
	}
	const paint = performance.getEntriesByType('paint').find((entry) => entry.name === 'first-contentful-paint');
	if (paint) steps['shell-first-paint'] = performance.timeOrigin + paint.startTime;
	const session = performance.getEntriesByName('openmates:rust:auth-first-session-adopted')[0];
	if (session) steps['shell-session-confirmed'] = performance.timeOrigin + session.startTime;
	// The first chat's messages on screen (ActiveChat.svelte, next frame after the DOM).
	const chat = performance.getEntriesByName('openmates:open:messages-frame')[0];
	if (chat) steps['shell-chat-visible'] = performance.timeOrigin + chat.startTime;
	return steps;
}

async function sendCold(): Promise<void> {
	if (coldSent) return;
	coldSent = true;
	let native: Awaited<ReturnType<typeof nativeLaunchTimes>> = null;
	try {
		native = await nativeLaunchTimes();
	} catch {
		console.warn('[ColdStart] app launch times unavailable');
	}
	const steps: Steps = { ...(native?.steps ?? {}), ...navigationSteps(), ...coldSteps };
	const zero = native?.zeroEpochMS ?? performance.timeOrigin;
	await upload(native?.prewarmed ? 'cold(prewarmed)' : 'cold', relative(steps, zero));
}

function markResume(step: string): void {
	if (!resumeSteps || resumeSteps[step] !== undefined) return;
	resumeSteps[step] = now();
}

function finishResume(): void {
	if (!resumeSteps) return;
	const steps = resumeSteps;
	resumeSteps = null;
	void upload('warm', relative(steps, resumeZero));
}

/**
 * Starts the timeline at boot (earliest page script). The app signals each
 * return from the background with `openmates-native-resume` and the tap time.
 */
export function startShellStartTimes(): void {
	if (installed || !isNativeAppShell()) return;
	installed = true;
	coldSteps['shell-scripts-started'] = now();
	watchDom();
	setTimeout(() => void sendCold(), COLD_DEADLINE_MS);
	// The app restored this page after iOS ended it or it stopped answering:
	// one line for the opt-in diagnostics (reason and count only).
	window.addEventListener('openmates-native-recovered', (event) => {
		const detail = (event as CustomEvent<{ reason?: string; count?: number }>).detail;
		console.warn('[WebShell] page restored by the app', {
			reason: detail?.reason ?? 'unknown',
			count: detail?.count ?? 0
		});
	});
	window.addEventListener('openmates-native-resume', (event) => {
		const startedAt = (event as CustomEvent<{ startedAt?: number }>).detail?.startedAt;
		if (typeof startedAt !== 'number' || !coldSent) return;
		resumeZero = startedAt;
		resumeSteps = {};
		requestAnimationFrame(() => {
			markResume('shell-resume-painted');
			setTimeout(finishResume, RESUME_SOCKET_WAIT_MS);
		});
	});
}

/** Connects the sync service's socket and sync events once it exists. */
export function watchShellSync(sync: EventTarget): void {
	if (!installed) return;
	sync.addEventListener('webSocketConnected', () => {
		markShellStart('shell-socket-opened');
		if (resumeSteps) {
			markResume('shell-resume-socket-opened');
			finishResume();
		}
	});
	sync.addEventListener('phasedSyncComplete', () => markShellStart('shell-sync-complete'));
}

const HOME_CHAT_CARD =
	'[data-testid="recent-chats-scroll-container"] [data-chat-id]:not([data-testid="resume-chat-draft-card"]):not(:has([data-testid="example-chat-badge"]))';

function afterPaint(report: () => void): void {
	requestAnimationFrame(() => requestAnimationFrame(report));
}

/** Observe the painted start screen and let the native shell keep its cover. */
function watchDom(): void {
	const targets: [string, string][] = [
		['shell-start-screen-ready', '[data-testid="message-editor"]'],
		['shell-chat-list-shown', `[data-testid="chat-item-wrapper"], ${HOME_CHAT_CARD}`]
	];
	let reportedEditor = false;
	let requestedCover = false;
	const check = () => {
		for (const [step, selector] of targets) {
			if (coldSteps[step] === undefined && document.querySelector(selector)) markShellStart(step);
		}
		if (!reportedEditor && document.querySelector('[data-testid="message-editor"]')) {
			reportedEditor = true;
			afterPaint(() => reportNativeStartScreen({ signedIn: false, hasChats: false }));
		}
		// The sidebar stays closed on iPhone. Only the home row can supply
		// a start-screen picture, including after chat data arrives late.
		const homeChat = document.querySelector(HOME_CHAT_CARD);
		if (!requestedCover && homeChat && get(authStore).isAuthenticated) {
			requestedCover = true;
			afterPaint(() => {
				if (homeChat.isConnected && get(authStore).isAuthenticated) {
					reportNativeStartScreen({ signedIn: true, hasChats: true });
				}
			});
		}
		if (requestedCover && reportedEditor && targets.every(([step]) => coldSteps[step] !== undefined)) {
			observer.disconnect();
		}
	};
	const observer = new MutationObserver(check);
	observer.observe(document.documentElement, { childList: true, subtree: true });
	window.setTimeout(() => observer.disconnect(), COLD_DEADLINE_MS);
	check();
}
