/**
 * The call of the timeline interface (contract module of area D): a thin view over the
 * existing voice call engine (services/voiceCall.ts). The engine does audio, transcription,
 * turns, speech, camera and billing; this module only maps its state to what the call bar
 * shows (what was said, who speaks, camera) and keeps `nav.inCall` in step with it.
 *
 * Until the sorting is live a call from the timeline has a chat and a card of its own
 * (`OWN_CHAT_PER_CALL`); a call from the opened conversation runs in that conversation. Either way
 * the drawer shows what was said (see ../conversation/api.svelte.ts). Nothing extra is shown after a call.
 */
import { get } from 'svelte/store';
import { text } from '@openmates/ui/src/i18n/translations';
import {
	voiceCallController,
	type VoiceCallState,
	type VoiceCallStatus
} from '@openmates/ui/src/services/voiceCall';
import { voiceCallSpokenProgress } from '@openmates/ui/src/services/voiceCallSpokenProgressStore';
import { assistantSpeechController } from '@openmates/ui/src/services/assistantSpeechController';
import { webSocketService } from '@openmates/ui/src/services/websocketService';
import { incognitoMode } from '@openmates/ui/src/stores/incognitoModeStore';
import { websocketStatus } from '@openmates/ui/src/stores/websocketStatusStore';
import { nav } from '../core/nav.svelte';
import {
	conversation,
	conversationChatId,
	rememberConversationChat,
	scheduleReload,
	showCallChat,
	startConversation
} from '../conversation/api.svelte';
import { plainText } from '../conversation/plainText';
import { closeCallCore, openCallCore } from './core';
import { S } from './strings';
import { answersOfThisCall, moodOf, spokenPart, withSaid, type Said } from './transcript';

export type Speaker = 'user' | 'assistant' | 'none';

/**
 * Interim: two calls about different things are two cards. Once the orchestrator sorts what is said
 * onto the cards, set this to false: calls then run in the one conversation again.
 */
export const OWN_CHAT_PER_CALL = true;

/** The running call was started from the timeline and has its own chat. */
let ownChat = false;

function bind(chatId: string): void {
	if (ownChat) showCallChat(chatId);
	else rememberConversationChat(chatId);
}

/** Read by the shell: with this module there are calls. */
export const tapCalls = true;

export const call = $state<{
	status: VoiceCallStatus;
	/** What was said in this call, a few turns, the newest last; empty before the first word. */
	said: Said[];
	/** The newest words while the conversation does not hold them yet, for its drawer. */
	line: string;
	/** Whose words are the newest. */
	speaker: Speaker;
	/** Who is speaking right now, for the glow. */
	mood: 'mine' | 'its' | 'calm';
	camera: boolean;
	/** The microphone is off: the engine sends no audio. Straight from the engine, never kept apart. */
	muted: boolean;
	error: string | null;
	/** Live camera picture and facing, for the camera view. */
	cameraStream: MediaStream | null;
	cameraFacing: 'user' | 'environment';
	cameraPending: boolean;
}>({
	status: 'idle',
	said: [],
	line: '',
	speaker: 'none',
	mood: 'calm',
	camera: false,
	muted: false,
	error: null,
	cameraStream: null,
	cameraFacing: 'environment',
	cameraPending: false
});

/** Public error codes the engine reports; anything else reads as "call unavailable". */
const KNOWN_ERRORS = new Set([
	'microphone_denied',
	'microphone_missing',
	'microphone_failed',
	'session_expired',
	'connection_failed',
	'connection_lost',
	'invalid_response',
	'transcript_save_failed',
	'turn_not_sent',
	'transcript_limit',
	'context_too_large',
	'context_unavailable',
	'call_unavailable',
	'camera_denied',
	'camera_missing',
	'camera_failed',
	'source_frame_failed',
	'media_unavailable'
]);

type PolicyDocument = Document & {
	permissionsPolicy?: { allowsFeature(feature: string): boolean };
	featurePolicy?: { allowsFeature(feature: string): boolean };
};

/**
 * True when the page itself forbids the device (Permissions-Policy header), so the user
 * cannot allow it. Browsers without this query report the ordinary "access was denied".
 */
function pageForbids(feature: 'microphone' | 'camera'): boolean {
	const doc = document as PolicyDocument;
	return (doc.permissionsPolicy ?? doc.featurePolicy)?.allowsFeature(feature) === false;
}

function errorText(code: string): string {
	if (code === 'camera_denied' && pageForbids('camera')) return S.cameraNotAllowed;
	const t = get(text);
	if (code === 'insufficient_credits') return t('settings.billing.insufficient_credits_error');
	return t(`voicecall.${KNOWN_ERRORS.has(code) ? code : 'call_unavailable'}`);
}

function answerText(state: VoiceCallState): string {
	const id = state.assistantMessageId;
	if (!id) return '';
	const fromConversation = conversation.items.find((i) => i.kind === 'answer' && i.id === id);
	const markdown =
		fromConversation && fromConversation.kind === 'answer'
			? fromConversation.markdown
			: assistantSpeechController.getCurrentSourceText(id);
	return plainText(markdown);
}

/** A camera problem is a passing remark: the call goes on and its line comes back. */
const CAMERA_ERROR_MS = 5000;
let cameraError: string | null = null;
let cameraErrorText: string | null = null;
let cameraErrorTimer: ReturnType<typeof setTimeout> | null = null;

function noteCameraError(code: string | null): void {
	if (code === cameraError) return;
	cameraError = code;
	if (cameraErrorTimer) clearTimeout(cameraErrorTimer);
	cameraErrorTimer = null;
	cameraErrorText = code ? errorText(code) : null;
	if (!code) return;
	cameraErrorTimer = setTimeout(() => {
		cameraErrorTimer = null;
		cameraErrorText = null;
		refreshSaid();
	}, CAMERA_ERROR_MS);
}

function apply(state: VoiceCallState): void {
	// The engine was never asked: its state must not wipe the reason off the bar.
	if (refused) return;
	take(state);
	const newest = call.said.at(-1);
	call.speaker = !newest ? 'none' : newest.ai ? 'assistant' : 'user';
	const saved = !newest || conversation.items.some((i) => i.id === newest.id);
	call.line = saved ? '' : newest.text;
}

function take(state: VoiceCallState): void {
	call.status = state.status;
	call.camera = state.cameraEnabled;
	call.muted = state.muted;
	call.cameraStream = state.cameraStream;
	call.cameraFacing = state.cameraFacing;
	call.cameraPending = state.cameraPending;
	noteCameraError(state.cameraError);
	call.error = state.error ? errorText(state.error) : cameraErrorText;

	if (state.status === 'live' && state.chatId) bind(state.chatId);

	call.mood = moodOf(state);
	if (!isRunning(state.status)) return;
	const heard = state.liveTranscript;
	if (heard) hear(heard.messageId, false, heard.text);
	const id = state.assistantMessageId;
	if (!id || !answers.has(state)) return;
	const spoken = get(voiceCallSpokenProgress);
	if (spoken?.messageId === id) {
		hear(id, true, spokenPart(answerText(state), spoken.words));
	} else if (!heard && !state.userSpeaking) {
		// Spoken to the end, or not spoken at all: the whole answer. An answer the user
		// interrupted stays as far as it was heard.
		if (!interrupted.has(id)) hear(id, true, answerText(state));
	} else if (call.said.some((said) => said.id === id)) {
		interrupted.add(id);
	}
}

const interrupted = new Set<string>();
const answers = answersOfThisCall();

function hear(id: string, ai: boolean, text: string): void {
	call.said = withSaid(call.said, id, ai, text);
}

function forgetSaid(): void {
	call.said = [];
	call.line = '';
	call.speaker = 'none';
	interrupted.clear();
	answers.clear();
}

/** A failed start keeps the bar a moment so the reason can be read. */
const FAILED_BAR_MS = 5000;
let failedTimer: ReturnType<typeof setTimeout> | null = null;

function clearFailed(): void {
	if (failedTimer) clearTimeout(failedTimer);
	failedTimer = null;
	refused = false;
}

function leaveSoon(): void {
	if (failedTimer) return;
	failedTimer = setTimeout(() => {
		clearFailed();
		nav.inCall = false;
	}, FAILED_BAR_MS);
}

/** The page forbids the microphone, so this tap started no call; the bar only says why. */
let refused = false;

function refuse(reason: string): void {
	forgetSaid();
	refused = true;
	call.status = 'error';
	call.error = reason;
	call.mood = 'calm';
	nav.inCall = true;
	leaveSoon();
}

/** A tap right after the page opened may come before the app is connected. */
const CONNECT_WAIT_MS = 15_000;

/** Undefined when connected; otherwise true once connected, false when that takes too long. */
function whenConnected(): Promise<boolean> | undefined {
	if (webSocketService.isConnected()) return undefined;
	return new Promise((resolve) => {
		let stop = () => {};
		const done = (connected: boolean) => {
			clearTimeout(timer);
			resolve(connected);
			// The store calls back while subscribing, before `stop` is known.
			queueMicrotask(() => stop());
		};
		const timer = setTimeout(() => done(false), CONNECT_WAIT_MS);
		stop = websocketStatus.subscribe(() => {
			if (webSocketService.isConnected()) done(true);
		});
	});
}

const isRunning = (status: VoiceCallStatus) => status === 'connecting' || status === 'live';

let subscribed = false;
let previous: VoiceCallStatus = 'idle';

function ensureSubscribed(): void {
	if (subscribed || typeof window === 'undefined') return;
	subscribed = true;
	voiceCallController.subscribe((state) => {
		apply(state);
		const running = isRunning(state.status);
		if (running) {
			clearFailed();
			nav.inCall = true;
		} else if (previous === 'connecting' || previous === 'live') {
			closeCallCore();
			// Nothing extra after a call: the bar goes, the three buttons come back.
			if (state.status !== 'error') nav.inCall = false;
			forgetSaid();
			// "Call, now" is over in the conversation too, even if the end is not saved yet.
			scheduleReload();
		}
		if (state.status === 'error' && nav.inCall) leaveSoon();
		previous = state.status;
	});
	// The answer grows with the voice, word by word.
	voiceCallSpokenProgress.subscribe(() => refreshSaid());
}

/**
 * Starts a call: in a chat of its own from the timeline, in the conversation while that is open. Call it directly from the tap: a phone allows sound
 * only there, so nothing may be awaited before the engine starts. A call that cannot start
 * says so in the call bar; this never rejects.
 */
export async function startCall(): Promise<void> {
	try {
		await begin();
	} catch (err: unknown) {
		console.error('[timeline/call] the call did not start', err);
		refuse(errorText('call_unavailable'));
	}
}

function begin(): Promise<void> {
	ensureSubscribed();
	startConversation();
	const state = get(voiceCallController);
	if (state.status === 'connecting' || state.status === 'live') {
		nav.inCall = true;
		return Promise.resolve();
	}
	clearFailed();
	call.error = null;
	nav.typing = false;
	// A call is saved as a chat, which Incognito promises not to do.
	if (incognitoMode.get()) {
		refuse(S.incognito);
		return Promise.resolve();
	}
	if (pageForbids('microphone')) {
		refuse(S.microphoneNotAllowed);
		return Promise.resolve();
	}
	nav.inCall = true;
	openCallCore();
	ownChat = OWN_CHAT_PER_CALL && !nav.drawer;
	const chatId = ownChat ? null : conversationChatId();
	return voiceCallController
		.start(chatId ?? undefined, bind, whenConnected())
		.finally(() => {
			if (!isRunning(get(voiceCallController).status)) closeCallCore();
		});
}

export function hangUp(): Promise<void> {
	clearFailed();
	voiceCallController.hangup();
	nav.inCall = false;
	return Promise.resolve();
}

/** The engine stops sending audio at once, ends a half-spoken sentence once and plays the short sound. */
export function setMuted(muted: boolean): void {
	voiceCallController.setMuted(muted);
}

export function setCamera(on: boolean): Promise<void> {
	return voiceCallController.setCameraEnabled(on);
}

export function turnCamera(): Promise<void> {
	return voiceCallController.flipCamera();
}

/** Keeps the words in step with answers that arrive in the conversation while speaking. */
export function refreshSaid(): void {
	apply(get(voiceCallController));
}

/** The bar opened: without a call behind it (a link or a reload with `call=1`) it leaves at once. */
export function watchCall(): void {
	ensureSubscribed();
	const failed = refused || failedTimer !== null;
	if (!failed && !isRunning(get(voiceCallController).status)) nav.inCall = false;
}
