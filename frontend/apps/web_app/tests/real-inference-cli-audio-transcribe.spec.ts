/** Real dev coverage for batch transcription, local video extraction and chat usage. */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './helpers/cookie-audit';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- existing CLI pairing harness
const { finishDifferential, setupDifferential } = require('./helpers/cli-native-differential');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- existing CLI proof harness
const { recordRust, rustEnv } = require('./helpers/rust-cli-terminal');
// eslint-disable-next-line @typescript-eslint/no-require-imports -- existing real-provider guard
const { requireRealInference } = require('./helpers/real-inference-guard');

// proof-audio: not_required reason=The browser pairs the CLI; the CLI reads files from disk and plays no audio.
// contract-test: direct surface=cli assertions=audio.transcribe.cli-verbatim,audio.transcribe.cli-video-privacy,audio.transcribe.cli-credit-rate,audio.transcribe.chat-verbatim,audio.transcribe.chat-usage
test('transcribes long M4A and local video and attributes a verbatim chat attachment', async ({ page }, testInfo) => {
  test.setTimeout(1_200_000);
  const launch = process.env.PLAYWRIGHT_TEST_BASE_URL ?? 'https://app.dev.openmates.org';
  requireRealInference('CLI audio transcription', launch);
  const work = mkdtempSync(join(tmpdir(), 'openmates-transcription-'));
  const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', ...args], { timeout: 120_000 });
  const short = join(work, 'retake.m4a');
  const quiet = join(work, 'quiet.m4a');
  const end = join(work, 'end.m4a');
  const long = join(work, 'long.m4a');
  const video = join(work, 'retake.mov');
  const silent = join(work, 'silent.mp4');
  const output = join(work, 'long.txt');
  const diff = await setupDifferential(page, testInfo, 'audio-transcribe');
  try {
    const aac = ['-c:a', 'aac', '-ar', '48000', '-ac', '2', '-b:a', '128k'];
    ffmpeg(['-f', 'lavfi', '-i', 'flite=text=We planned Tuesday. Actually no. Thursday is the new plan. Please keep this retake.:voice=slt', ...aac, short]);
    ffmpeg(['-f', 'lavfi', '-i', 'flite=text=This is the end of the blue umbrella recording.:voice=slt', ...aac, end]);
    // Keep distinct speech at both ends without prompting recognition loops
    // from hundreds of identical retakes. The live proof also uses real speech.
    ffmpeg(['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '60', ...aac, quiet]);
    const inputs = join(work, 'concat.txt');
    writeFileSync(inputs, "file 'retake.m4a'\n" + "file 'quiet.m4a'\n".repeat(66) + "file 'end.m4a'\n");
    ffmpeg(['-f', 'concat', '-i', inputs, '-c', 'copy', long]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=8', '-i', short, '-shortest', '-c:v', 'mpeg4', '-c:a', 'copy', video]);
    ffmpeg(['-f', 'lavfi', '-i', 'color=c=blue:s=320x240:r=8:d=2', '-c:v', 'mpeg4', silent]);

    const apps = await diff.native(['apps', 'list', '--json']);
    expect(apps.code).toBe(0);
    expect(JSON.parse(apps.stdout).apps.find((app: { id: string }) => app.id === 'audio').skills)
      .toContainEqual(expect.objectContaining({ id: 'transcribe' }));
    const info = await diff.native(['apps', 'skill-info', 'audio', 'transcribe', '--json']);
    expect(info.code).toBe(0);
    expect(JSON.parse(info.stdout).cli_parameters).toContainEqual(expect.objectContaining({ name: '--file', required: true }));
    const invalid = await diff.native(['apps', 'audio', 'transcribe', '--file', silent]);
    expect(invalid.code).not.toBe(0);
    expect(invalid.stderr).toMatch(/no usable audio track/i);

    const proof = recordRust(diff.binary, ['apps', 'audio', 'transcribe', '--file', video], rustEnv(diff.nativeHome, diff.apiUrl, launch), testInfo, 'video-verbatim');
    try {
      const result = await proof.waitForExit(180_000);
      expect(result.code).toBe(0);
      expect(result.output).toMatch(/Tuesday[\s\S]*Thursday[\s\S]*retake/i);
      expect(result.output).toContain('3 credits per started minute');
    } finally {
      await proof.dispose();
    }

    const result = await diff.native(['apps', 'audio', 'transcribe', '--file', long, '--output', output, '--json'], 540_000);
    expect(result.code).toBe(0);
    const batch = JSON.parse(result.stdout);
    expect(batch.duration_seconds).toBeGreaterThanOrEqual(3960);
    expect(batch.credits_per_started_minute).toBe(3);
    expect(batch.transcript).toMatch(/Tuesday[\s\S]*Thursday/i);
    expect(batch.transcript).toMatch(/end of the blue umbrella recording/i);
    expect(readFileSync(output, 'utf8')).toBe(batch.transcript);

    const chat = await diff.npm(['chats', 'new', `Transcribe this audio verbatim, no commentary: @${short}`, '--json'], 180_000);
    expect(chat.code).toBe(0);
    const turn = JSON.parse(chat.stdout);
    expect(turn.assistant).toMatch(/Tuesday[\s\S]*Thursday[\s\S]*retake/i);
    expect(turn.assistant).not.toContain('"type":"code"');
    await expect.poll(async () => {
      const usage = await diff.native(['chats', 'usage', turn.chatId, '--json']);
      if (usage.code !== 0) return undefined;
      const report = JSON.parse(usage.stdout);
      expect(report.total_credits).toBe(report.entries.reduce((sum: number, entry: { credits: number }) => sum + entry.credits, 0));
      return report.entries.find((entry: { app_id: string; skill_id: string }) => entry.app_id === 'audio' && entry.skill_id === 'transcribe')?.credits;
    }, { timeout: 30_000 }).toBe(3);
  } finally {
    rmSync(work, { recursive: true, force: true });
    await finishDifferential(diff);
  }
});
