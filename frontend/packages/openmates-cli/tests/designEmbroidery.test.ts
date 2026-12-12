/**
 * `openmates apps design embroidery` regression tests: option validation, the exact
 * conversion request, waiting on the result embed, and deletion of the temporary
 * chat on success and failure. Synthetic embeds only; the live dev run on a real
 * SVG is the end-to-end proof.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  buildEmbroideryPrompt,
  embroideryResults,
  parseEmbroideryOptions,
  runDesignEmbroidery,
  type EmbroideryEmbed,
} from "../src/designEmbroidery.js";

const dir = mkdtempSync(join(tmpdir(), "embroidery-test-"));
const svg = join(dir, "graphic.svg");
writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');

const result = (status: string, extra: Record<string, unknown> = {}): EmbroideryEmbed => ({
  embedId: `e-${status}-${Math.random()}`, type: "embroidery_design", appId: "design",
  content: { status, ...extra },
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("options: validates file, width, hoop, fabric and border before any upload", () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90", hoop: "100x100", output: join(dir, "out") });
  assert.equal(options.widthMm, 90);
  assert.equal(options.hoop, "100x100");
  assert.equal(options.fabric, "normal");
  assert.equal(options.keepChat, false);
  assert.throws(() => parseEmbroideryOptions([], { file: svg }), /--width/);
  assert.throws(() => parseEmbroideryOptions([], { file: svg, width: "10" }), /between 20 and 400/);
  assert.throws(() => parseEmbroideryOptions([], { file: svg, width: "90", hoop: "90x90" }), /--hoop/);
  assert.throws(() => parseEmbroideryOptions([], { file: svg, width: "90", fabric: "denim" }), /--fabric/);
  assert.throws(() => parseEmbroideryOptions([], { file: svg, width: "90", "border-mm": "12" }), /between 1 and 8/);
  assert.throws(() => parseEmbroideryOptions([], { file: join(dir, "missing.svg"), width: "90" }), /File not found/);
  assert.throws(() => parseEmbroideryOptions([], { "fit-hoop": true, file: svg }), /--fit-hoop needs --hoop/);
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("prompt: names the skill, the exact settings and attaches the file", () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90", hoop: "100x100", "border-mm": "2" });
  const prompt = buildEmbroideryPrompt(options, svg);
  assert.match(prompt, /design\.embroidery/);
  assert.match(prompt, /width_mm=90, hoop=100x100, fabric=normal, border_mm=2/);
  assert.ok(prompt.endsWith(`@${svg}`));
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("results: only embroidery_design embeds are split by status", () => {
  const state = embroideryResults([
    result("finished"), result("processing"), result("error"),
    { embedId: "x", type: "image", appId: "images", content: { status: "finished" } },
  ]);
  assert.deepEqual([state.finished.length, state.pending.length, state.failed.length], [1, 1, 1]);
});

function fakeDeps(rounds: EmbroideryEmbed[][], opts: { failSend?: boolean } = {}) {
  const deleted: string[] = [];
  const saved: string[][] = [];
  let call = 0;
  let clock = 0;
  return {
    deleted, saved,
    deps: {
      sendTurn: async () => {
        if (opts.failSend) throw new Error("send failed");
        return { chatId: "chat-1", status: "completed" as const };
      },
      loadEmbeds: async () => rounds[Math.min(call++, rounds.length - 1)],
      saveFiles: async (embeds: EmbroideryEmbed[], out: string) => {
        saved.push(embeds.map((embed) => embed.embedId));
        return { saved: [join(out, "design.dst")], errors: [] };
      },
      deleteChat: async (chatId: string) => { deleted.push(chatId); },
      progress: () => {},
      sleep: async (ms: number) => { clock += ms; },
      now: () => clock,
    },
  };
}

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("run: waits for the result, saves its files and deletes the temporary chat", async () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90", output: join(dir, "out") });
  const done = result("finished", { stitch_count: 2050 });
  const fake = fakeDeps([[], [result("processing")], [done]]);
  const outcome = await runDesignEmbroidery(fake.deps, options, svg);
  assert.deepEqual(outcome.results, [done]);
  assert.equal(outcome.saved.length, 1);
  assert.deepEqual(fake.deleted, ["chat-1"]);
  assert.equal(outcome.chatDeleted, true);
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("run: a failed conversion reports its reason and still deletes the chat", async () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90" });
  const fake = fakeDeps([[result("error", { error: "Too many stitches" })]]);
  await assert.rejects(runDesignEmbroidery(fake.deps, options, svg), /Too many stitches/);
  assert.deepEqual(fake.deleted, ["chat-1"]);
  assert.equal(fake.saved.length, 0);
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("run: no result embed after the grace period fails instead of waiting forever", async () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90" });
  const fake = fakeDeps([[]]);
  await assert.rejects(runDesignEmbroidery(fake.deps, options, svg), /did not start design\.embroidery/);
  assert.deepEqual(fake.deleted, ["chat-1"]);
});

// contract-test: supporting surface=cli assertions=cli.design.embroidery-command
test("run: --keep-chat keeps the temporary chat", async () => {
  const options = parseEmbroideryOptions([], { file: svg, width: "90", "keep-chat": true });
  const fake = fakeDeps([[result("finished")]]);
  const outcome = await runDesignEmbroidery(fake.deps, options, svg);
  assert.deepEqual(fake.deleted, []);
  assert.equal(outcome.chatDeleted, false);
});
