/** Terminal argument and output adapter for the shared native transcription path. */
import { existsSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, resolve } from "node:path";
import type { OpenMatesClient } from "./client.js";

const RATE = 3;
const USAGE = "openmates apps audio transcribe --file <path> [--output <path>] [--json]";

type Transcript = {
  transcript: string;
  model: string | null;
  duration_seconds: number | null;
  credits_per_started_minute: number;
};

function localPath(value: string): string {
  return resolve(value.startsWith("~/") ? resolve(homedir(), value.slice(2)) : value);
}

function loadNative(): (path: string, session: string) => Promise<string> {
  const require = createRequire(import.meta.url);
  try {
    const binding = require(`../native/${process.platform}-${process.arch}.node`);
    if (typeof binding.cliTranscribeLocalMedia === "function") {
      return binding.cliTranscribeLocalMedia;
    }
  } catch {
    // Older builds and unsupported platforms give the same actionable error.
  }
  throw new Error("Install an OpenMates CLI build with native audio transcription for this platform.");
}

export async function handleLocalTranscription(
  client: OpenMatesClient,
  args: string[],
  flags: Record<string, string | boolean>,
  apiKey?: string,
): Promise<void> {
  if (flags.help === true) {
    console.log(`${USAGE}

  --file    Local audio or video, including M4A, MOV and MP4.
  --output  Write transcript text to a new file.
  --json    Return the original transcript and metadata.

Requires FFmpeg. The CLI extracts the audio locally and uploads only audio.
${RATE} credits per started minute.`);
    return;
  }

  if (args.length || typeof flags.file !== "string" || !flags.file.trim()) {
    throw new Error(`Usage: ${USAGE}`);
  }
  if (apiKey) throw new Error("Transcription needs a signed-in CLI session for encrypted upload.");
  if (flags.output === true) throw new Error("--output needs a file path.");
  const output = typeof flags.output === "string" ? localPath(flags.output) : null;
  if (output && (existsSync(output) || !statSync(dirname(output), { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error("--output must name a new file in an existing folder.");
  }

  const session = client.getSession();
  const result = JSON.parse(await loadNative()(localPath(flags.file), JSON.stringify({
    api_url: session.apiUrl,
    session_id: session.sessionId,
    cookies: session.cookies,
    ws_token: session.wsToken,
    master_key: session.masterKeyExportedB64,
    hashed_email: session.hashedEmail,
    user_email_salt: session.userEmailSalt,
    email_encryption_key: session.emailEncryptionKeyB64 ?? null,
    created_at: session.createdAt,
    paired_session_expires_at: session.pairedSessionExpiresAt ?? null,
    active_team_id: session.activeTeamId ?? null,
  }))) as Transcript;

  if (output) writeFileSync(output, result.transcript, { flag: "wx", mode: 0o600 });
  if (flags.json === true) {
    console.log(JSON.stringify({ ...result, output }, null, 2));
  } else {
    if (!output) process.stdout.write(result.transcript);
    if (!output && process.stdout.isTTY && process.stderr.isTTY && result.transcript && !result.transcript.endsWith("\n")) {
      process.stderr.write("\n");
    }
    process.stderr.write(`${result.credits_per_started_minute} credits per started minute.\n`);
  }
}
