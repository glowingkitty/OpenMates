/**
 * `openmates apps design embroidery`: turn a local SVG into embroidery machine files.
 *
 * design.embroidery is a chat-only skill (no REST POST): it reads its source graphic
 * from an embed of the conversation. The CLI therefore runs it the same way the web
 * app does, without a new server path: a temporary chat uploads the SVG (the same
 * encrypted upload as `chats new @file`), one turn asks for the conversion with the
 * exact settings, the CLI waits for the result embed, downloads and decrypts its
 * machine files locally, and deletes the temporary chat. Billing, sandbox and
 * encrypted-embed rules stay those of the chat flow.
 */

import { existsSync, statSync } from "node:fs";
import { basename, extname, resolve } from "node:path";

/** Values accepted by the server (backend/apps/design/embroidery/request.py). */
export const EMBROIDERY_HOOPS = ["100x100", "130x180", "160x260", "200x300", "none"] as const;
export const EMBROIDERY_FABRICS = ["light", "normal", "stretchy"] as const;
const MIN_WIDTH_MM = 20;
const MAX_WIDTH_MM = 400;
const MIN_BORDER_MM = 1;
const MAX_BORDER_MM = 8;
const MIN_APPLIQUE_SATIN_MM = 2;
const HEX_COLOUR = /^#[0-9a-fA-F]{6}$/;
const RESULT_TYPE = "embroidery_design";
export const DEFAULT_EMBROIDERY_TIMEOUT_MS = 15 * 60 * 1000;
const POLL_INTERVAL_MS = 5_000;
/** How long to look for a result embed after a finished turn that did not reference one. */
const MISSING_RESULT_GRACE_MS = 60_000;

export interface EmbroideryOptions {
  file: string;
  widthMm: number;
  hoop: (typeof EMBROIDERY_HOOPS)[number];
  fabric: (typeof EMBROIDERY_FABRICS)[number];
  borderMm?: number;
  borderColour?: string;
  fitHoop: boolean;
  /** Tack-down and satin edge (--border-mm wide, 3 mm default) with one stop. */
  applique: boolean;
  outputDir: string;
  keepChat: boolean;
  timeoutMs: number;
}

function stringValue(flags: Record<string, string | boolean>, name: string): string | undefined {
  const value = flags[name];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function numberInRange(raw: string, flag: string, min: number, max: number): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${flag} must be a number of millimetres between ${min} and ${max}.`);
  }
  return value;
}

/** Validate the command line before anything is uploaded or charged. */
export function parseEmbroideryOptions(
  positionals: string[],
  flags: Record<string, string | boolean>,
): EmbroideryOptions {
  const file = stringValue(flags, "file") ?? positionals[0];
  if (!file) throw new Error("Missing --file <graphic.svg>.");
  const path = resolve(file);
  if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`File not found: ${file}`);
  if (extname(path).toLowerCase() !== ".svg") {
    throw new Error("design embroidery needs a vector graphic (.svg). Vectorize a photo first, e.g. in a chat with images.vectorize.");
  }
  const fitHoop = flags["fit-hoop"] === true;
  const widthRaw = stringValue(flags, "width") ?? stringValue(flags, "width-mm");
  if (!widthRaw && !fitHoop) throw new Error("Missing --width <mm> (or --fit-hoop with --hoop).");
  const widthMm = widthRaw ? numberInRange(widthRaw, "--width", MIN_WIDTH_MM, MAX_WIDTH_MM) : 100;
  const hoop = (stringValue(flags, "hoop") ?? "none") as EmbroideryOptions["hoop"];
  if (!EMBROIDERY_HOOPS.includes(hoop)) throw new Error(`--hoop must be one of: ${EMBROIDERY_HOOPS.join(", ")}.`);
  if (fitHoop && hoop === "none") throw new Error("--fit-hoop needs --hoop <size>.");
  const fabric = (stringValue(flags, "fabric") ?? "normal") as EmbroideryOptions["fabric"];
  if (!EMBROIDERY_FABRICS.includes(fabric)) throw new Error(`--fabric must be one of: ${EMBROIDERY_FABRICS.join(", ")}.`);
  const borderRaw = stringValue(flags, "border-mm") ?? stringValue(flags, "border");
  const borderMm = borderRaw ? numberInRange(borderRaw, "--border-mm", MIN_BORDER_MM, MAX_BORDER_MM) : undefined;
  const borderColour = stringValue(flags, "border-colour") ?? stringValue(flags, "border-color");
  if (borderColour && !HEX_COLOUR.test(borderColour)) throw new Error("--border-colour must be a hex colour like #000000.");
  const applique = flags["applique"] === true;
  if (borderColour && borderMm === undefined && !applique) throw new Error("--border-colour needs --border-mm.");
  if (applique && borderMm !== undefined && borderMm < MIN_APPLIQUE_SATIN_MM) {
    throw new Error(`--applique needs --border-mm of at least ${MIN_APPLIQUE_SATIN_MM}.`);
  }
  const timeoutRaw = stringValue(flags, "timeout");
  const timeoutSeconds = timeoutRaw ? Number(timeoutRaw) : DEFAULT_EMBROIDERY_TIMEOUT_MS / 1000;
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 30) throw new Error("--timeout must be at least 30 seconds.");
  const outputDir = resolve(stringValue(flags, "output") ?? `${basename(path, extname(path))}-embroidery`);
  return {
    file: path, widthMm, hoop, fabric, borderMm, borderColour, fitHoop, applique, outputDir,
    keepChat: flags["keep-chat"] === true, timeoutMs: timeoutSeconds * 1000,
  };
}

/** The one instruction sent with the uploaded graphic; settings are explicit so nothing is guessed. */
export function buildEmbroideryPrompt(options: EmbroideryOptions, fileToken: string): string {
  const settings = [
    options.fitHoop ? "fit_hoop=true" : `width_mm=${options.widthMm}`,
    `hoop=${options.hoop}`,
    `fabric=${options.fabric}`,
    ...(options.borderMm !== undefined ? [`border_mm=${options.borderMm}`] : []),
    ...(options.borderColour ? [`border_colour=${options.borderColour}`] : []),
    ...(options.applique ? ["applique=true"] : []),
  ].join(", ");
  return (
    "Convert the attached SVG graphic into embroidery machine files with design.embroidery. " +
    `Use the attached graphic unchanged as the source and exactly these settings: ${settings}. ` +
    "Do not create, redraw or vectorize another graphic, and do not ask follow-up questions.\n\n" +
    `@${fileToken}`
  );
}

/** Minimal embed shape this module reads. */
export interface EmbroideryEmbed {
  embedId: string;
  type: string | null;
  appId: string | null;
  content: Record<string, unknown> | null;
}

export interface EmbroideryResultState<E extends EmbroideryEmbed> {
  finished: E[];
  failed: E[];
  pending: E[];
}

/** Split the conversation's embroidery result embeds by status. */
export function embroideryResults<E extends EmbroideryEmbed>(embeds: E[]): EmbroideryResultState<E> {
  const state: EmbroideryResultState<E> = { finished: [], failed: [], pending: [] };
  for (const embed of embeds) {
    if (embed.type !== RESULT_TYPE) continue;
    const status = typeof embed.content?.status === "string" ? embed.content.status : "processing";
    if (status === "finished") state.finished.push(embed);
    else if (status === "error" || status === "failed" || status === "cancelled") state.failed.push(embed);
    else state.pending.push(embed);
  }
  return state;
}

/** Plain summary of a finished result for terminal and JSON output. */
export function embroiderySummary(embed: EmbroideryEmbed): Record<string, unknown> {
  const c = embed.content ?? {};
  const pick = (key: string) => (c[key] === undefined ? null : c[key]);
  const threads = Array.isArray(c.threads) ? c.threads : [];
  return {
    title: pick("title"), width_mm: pick("width_mm"), height_mm: pick("height_mm"),
    stitch_count: pick("stitch_count"), thread_changes: pick("thread_changes"),
    estimated_minutes: pick("estimated_minutes"), thread_length_m: pick("thread_length_m"),
    hoop: pick("hoop"), fits_hoop: pick("fits_hoop"), fabric: pick("fabric"), border_mm: pick("border_mm"),
    applique: c.applique === true,
    threads, notes: Array.isArray(c.notes) ? c.notes : [],
  };
}

export interface EmbroideryTurn {
  chatId: string;
  status: "completed" | "waiting_for_user" | "queued";
}

export interface EmbroideryDeps<E extends EmbroideryEmbed> {
  sendTurn(message: string): Promise<EmbroideryTurn>;
  loadEmbeds(chatId: string): Promise<E[]>;
  saveFiles(embeds: E[], outputDir: string): Promise<{ saved: string[]; errors: Array<{ embed_id: string; message: string }> }>;
  deleteChat(chatId: string): Promise<void>;
  progress(line: string): void;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

export interface EmbroideryRunResult<E extends EmbroideryEmbed> {
  chatId: string | null;
  chatDeleted: boolean;
  results: E[];
  saved: string[];
  errors: Array<{ embed_id: string; message: string }>;
}

async function waitForResults<E extends EmbroideryEmbed>(
  deps: EmbroideryDeps<E>, chatId: string, timeoutMs: number,
): Promise<EmbroideryResultState<E>> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const now = deps.now ?? Date.now;
  const started = now();
  let lastStage = "";
  for (;;) {
    const state = embroideryResults(await deps.loadEmbeds(chatId));
    const seen = state.finished.length + state.failed.length + state.pending.length;
    if (seen > 0 && state.pending.length === 0) return state;
    const stage = state.pending.map((embed) => String(embed.content?.stage ?? embed.content?.status ?? "processing")).join(", ");
    if (stage && stage !== lastStage) { deps.progress(`Converting: ${stage}`); lastStage = stage; }
    const elapsed = now() - started;
    if (seen === 0 && elapsed > MISSING_RESULT_GRACE_MS) {
      throw new Error("The assistant did not start design.embroidery for this graphic. No machine files were made.");
    }
    if (elapsed > timeoutMs) throw new Error(`The conversion did not finish within ${Math.round(timeoutMs / 1000)} s.`);
    await sleep(POLL_INTERVAL_MS);
  }
}

/** Run one conversion end to end; the temporary chat is deleted unless keepChat is set. */
export async function runDesignEmbroidery<E extends EmbroideryEmbed>(
  deps: EmbroideryDeps<E>,
  options: EmbroideryOptions,
  fileToken: string,
): Promise<EmbroideryRunResult<E>> {
  const outcome: EmbroideryRunResult<E> = { chatId: null, chatDeleted: false, results: [], saved: [], errors: [] };
  try {
    deps.progress(`Uploading ${basename(options.file)} and starting the conversion…`);
    const turn = await deps.sendTurn(buildEmbroideryPrompt(options, fileToken));
    outcome.chatId = turn.chatId;
    if (turn.status === "waiting_for_user") {
      throw new Error("The assistant asked a question instead of converting the graphic. No machine files were made.");
    }
    const state = await waitForResults(deps, turn.chatId, options.timeoutMs);
    if (state.finished.length === 0) {
      const reason = state.failed.map((embed) => String(embed.content?.error ?? "conversion failed")).join("; ");
      throw new Error(`Embroidery conversion failed: ${reason}`);
    }
    deps.progress("Downloading and decrypting the machine files…");
    const { saved, errors } = await deps.saveFiles(state.finished, options.outputDir);
    Object.assign(outcome, { results: state.finished, saved, errors });
  } finally {
    if (outcome.chatId && !options.keepChat) {
      await deps.deleteChat(outcome.chatId);
      outcome.chatDeleted = true;
    }
  }
  return outcome;
}
