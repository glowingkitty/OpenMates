/**
 * @file nativeSpeech.ts
 * @description On-device speech to text in the Apple app (TASK-753).
 *
 * Inside the Apple app's web interface the phone transcribes speech itself
 * (Voz by Desert Ant Labs, an on-device model the app downloads once). The web
 * app keeps capturing the microphone exactly as before (echo cancellation,
 * speech gate) but hands the 16 kHz PCM chunks to the app over the
 * `openmatesNative` bridge instead of a server socket. The app answers with
 * live text updates through `window.__openmatesNativeSpeech`. No audio or text
 * leaves the device for transcription, and nothing is charged for it.
 *
 * Server transcription stays in use while the model is not ready, for
 * languages the model does not cover and when the user turned on Cloud
 * transcription in Privacy settings (a per-device choice kept here).
 *
 * Design: docs/architecture/apple/web-interface-shell.md
 * Specification: specifications/features/apple-on-device-speech/specification.yml
 * Assertions: apple-on-device-speech.default-on-device,
 *   video-call.audio.on-device-transcription
 */

import { isNativeAppShell } from "./nativeAppShell";

export type NativeSpeechState =
  | "ready"
  | "downloading"
  | "waiting_for_wifi"
  | "unsupported_language"
  | "unavailable";

export interface NativeSpeechStatus {
  state: NativeSpeechState;
  /** Download progress 0...1 while downloading or waiting for Wi-Fi. */
  progress?: number;
  /** Total download size in bytes, for the mobile data question. */
  bytes_total?: number;
}

export interface NativeSpeechUpdate {
  /** Words the model will not change any more (append-only). */
  committed: string;
  /** Words still being decided after the committed ones. */
  tentative: string;
  final: boolean;
}

type NativeSpeechMessage =
  | { kind: "status"; status: NativeSpeechStatus }
  | ({ kind: "update"; session_id: string } & NativeSpeechUpdate);

declare global {
  interface Window {
    __openmatesNativeSpeech?: (message: NativeSpeechMessage) => void;
  }
}

/** Per-device choice: use paid server transcription instead of the phone. */
export const CLOUD_TRANSCRIPTION_KEY = "openmates.cloudTranscription";
/**
 * Price of cloud (server) realtime transcription, shown next to the cloud
 * switch. Source of truth: REALTIME_TRANSCRIPTION_CREDITS_PER_MINUTE in
 * backend/apps/audio/pricing.py (pinned by backend/tests/test_audio_realtime_transcription.py).
 */
export const CLOUD_TRANSCRIPTION_CREDITS_PER_MINUTE = 15;
/** Size of the pinned Voz model download (VozModelFiles.totalBytes in the app). */
export const VOZ_MODEL_BYTES = 336_665_673;
const MAX_VOCABULARY_TERMS = 100;
const MAX_TERM_CHARS = 64;

let status: NativeSpeechStatus = { state: "unavailable" };
const statusListeners = new Set<(value: NativeSpeechStatus) => void>();
const sessions = new Map<string, (update: NativeSpeechUpdate) => void>();
let installed = false;

async function call<T>(type: string, payload: Record<string, unknown> = {}): Promise<T> {
  const handler = window.webkit?.messageHandlers?.openmatesNative;
  if (!handler) throw new Error("Native app bridge unavailable");
  return (await handler.postMessage({ type, ...payload })) as T;
}

function setStatus(value: NativeSpeechStatus): void {
  status = value;
  for (const listener of statusListeners) listener(value);
}

function isStatus(value: unknown): value is NativeSpeechStatus {
  const state = (value as NativeSpeechStatus | null)?.state;
  return ["ready", "downloading", "waiting_for_wifi", "unsupported_language", "unavailable"].includes(state as string);
}

/** Starts listening to the app's speech messages and asks for the model state once. */
export function installNativeSpeech(): void {
  if (installed || !isNativeAppShell()) return;
  installed = true;
  window.__openmatesNativeSpeech = (message) => {
    if (message?.kind === "status" && isStatus(message.status)) {
      setStatus(message.status);
    } else if (message?.kind === "update" && typeof message.session_id === "string") {
      sessions.get(message.session_id)?.({
        committed: String(message.committed ?? ""),
        tentative: String(message.tentative ?? ""),
        final: message.final === true,
      });
    }
  };
  void call<unknown>("speech.status").then((value) => {
    if (isStatus(value)) setStatus(value);
  }, () => setStatus({ state: "unavailable" }));
}

export function nativeSpeechStatus(): NativeSpeechStatus {
  return status;
}

export function onNativeSpeechStatus(listener: (value: NativeSpeechStatus) => void): () => void {
  statusListeners.add(listener);
  listener(status);
  return () => statusListeners.delete(listener);
}

export function cloudTranscriptionChosen(): boolean {
  try {
    return localStorage.getItem(CLOUD_TRANSCRIPTION_KEY) === "on";
  } catch {
    // Storage blocked: keep the private default (on-device).
    return false;
  }
}

export function setCloudTranscriptionChosen(enabled: boolean): void {
  if (enabled) localStorage.setItem(CLOUD_TRANSCRIPTION_KEY, "on");
  else localStorage.removeItem(CLOUD_TRANSCRIPTION_KEY);
}

/** The app transcribes on the phone right now (model ready, language covered, not opted out). */
export function onDeviceTranscriptionActive(): boolean {
  return isNativeAppShell() && !cloudTranscriptionChosen() && status.state === "ready";
}

/**
 * The app would transcribe on the phone but cannot yet (model still loading
 * or waiting for Wi-Fi), so this recording uses the server and says so.
 */
export function onDeviceTranscriptionPending(): boolean {
  return isNativeAppShell() && !cloudTranscriptionChosen() &&
    (status.state === "downloading" || status.state === "waiting_for_wifi");
}

/** Lets the app download the model over mobile data (asked in Privacy settings). */
export async function allowNativeSpeechDownloadOnCellular(): Promise<void> {
  const value = await call<unknown>("speech.download", { allow_cellular: true });
  if (isStatus(value)) setStatus(value);
}

/** Recognition hints: chat title words, names, product terms. Bounded and de-duplicated. */
export function speechVocabulary(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of terms) {
    const term = raw.trim().replace(/\s+/g, " ");
    const key = term.toLowerCase();
    if (!term || term.length > MAX_TERM_CHARS || seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= MAX_VOCABULARY_TERMS) break;
  }
  return result;
}

export interface NativeSpeechSession {
  /** Hands 16 kHz mono PCM16 (base64) to the phone's model. */
  append(audio: string): void;
  /** Ends input; resolves with the final text once the model has read every chunk. */
  finish(): Promise<string>;
  cancel(): void;
}

/** One continuous transcription on the phone (a dictation or one spoken call turn). */
export async function startNativeSpeech(options: {
  purpose: "dictation" | "call";
  vocabulary: readonly string[];
  onUpdate: (update: NativeSpeechUpdate) => void;
}): Promise<NativeSpeechSession> {
  const started = await call<{ session_id?: unknown }>("speech.start", {
    purpose: options.purpose,
    vocabulary: speechVocabulary(options.vocabulary),
  });
  const sessionId = started?.session_id;
  if (typeof sessionId !== "string" || !sessionId) throw new Error("On-device transcription did not start");
  sessions.set(sessionId, options.onUpdate);
  let open = true;
  // Appends keep their order: each waits for the previous reply.
  let appended: Promise<unknown> = Promise.resolve();
  const close = () => {
    open = false;
    sessions.delete(sessionId);
  };
  return {
    append(audio) {
      if (!open) return;
      appended = appended.then(() => call("speech.append", { session_id: sessionId, audio }));
    },
    async finish() {
      if (!open) throw new Error("On-device transcription already ended");
      open = false;
      try {
        await appended;
        const result = await call<{ text?: unknown }>("speech.finish", { session_id: sessionId });
        return typeof result?.text === "string" ? result.text.trim() : "";
      } finally {
        sessions.delete(sessionId);
      }
    },
    cancel() {
      if (!open) return;
      close();
      void call("speech.cancel", { session_id: sessionId }).catch(() => undefined);
    },
  };
}

/** Joins committed and tentative words into the text shown while speaking. */
export function speechText(update: Pick<NativeSpeechUpdate, "committed" | "tentative">): string {
  return [update.committed.trim(), update.tentative.trim()].filter(Boolean).join(" ");
}

/** Test hook: forget cached state between unit tests. */
export function resetNativeSpeechForTests(): void {
  installed = false;
  status = { state: "unavailable" };
  statusListeners.clear();
  sessions.clear();
}

// Ask the app for the model state as soon as any speech feature loads, so the
// first recording already knows whether the phone can transcribe.
if (typeof window !== "undefined") installNativeSpeech();
