/**
 * Warn when the installed CLI is a whole release (minor version) behind its
 * channel. An old CLI can fail against a newer server, e.g. by rejecting new
 * recovery payload fields, so the warning goes to stderr before each command
 * and is repeated next to command errors.
 *
 * The latest version comes from the public npm dist-tags (no account data is
 * sent) and is cached for 24 hours in ~/.openmates/cli-update-check.json; the
 * refresh never delays a command by more than its short timeout.
 * Opt out with OPENMATES_NO_UPDATE_CHECK=1. Tests pin the latest version with
 * OPENMATES_CLI_LATEST_VERSION.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { compareVersions } from "./selfUpdate.js";

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 2500;
const DIST_TAGS_URL = "https://registry.npmjs.org/-/package/openmates/dist-tags";

interface UpdateCheckCache { checked_at: number; tags: Record<string, string> }

function cachePath(): string {
  return join(homedir(), ".openmates", "cli-update-check.json");
}

function readCache(): UpdateCheckCache | null {
  try {
    const parsed = JSON.parse(readFileSync(cachePath(), "utf8")) as UpdateCheckCache;
    return typeof parsed.checked_at === "number" && parsed.tags && typeof parsed.tags === "object" ? parsed : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return null;
    throw error;
  }
}

function writeCache(cache: UpdateCheckCache): void {
  const path = cachePath();
  mkdirSync(join(homedir(), ".openmates"), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
  renameSync(temporary, path);
}

const releaseOf = (version: string): string | null => /^(\d+)\.(\d+)\./.exec(version)?.slice(1, 3).join(".") ?? null;

/** Pure decision (exported for tests): a newer release than the running one. */
export function outdatedNoticeText(current: string, latest: string | null): string | null {
  if (!latest || current === "unknown") return null;
  const currentRelease = releaseOf(current), latestRelease = releaseOf(latest);
  if (!currentRelease || !latestRelease || currentRelease === latestRelease) return null;
  try {
    if (compareVersions(latest, current) <= 0) return null;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Cannot compare CLI version")) return null;
    throw error;
  }
  return `OpenMates CLI ${current} is outdated (latest ${latest}). Older CLIs can fail against the current server; run: openmates upgrade`;
}

/** Latest version for the channel, refreshing the cache when it is stale. */
export async function latestCliVersion(channel: "dev" | "stable"): Promise<string | null> {
  const forced = process.env.OPENMATES_CLI_LATEST_VERSION?.trim();
  if (forced) return forced;
  const tag = channel === "dev" ? "alpha" : "latest";
  const cached = readCache();
  if (cached && Date.now() - cached.checked_at < CACHE_TTL_MS) return cached.tags[tag] ?? null;
  try {
    const response = await fetch(DIST_TAGS_URL, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) return cached?.tags[tag] ?? null;
    const tags = await response.json() as Record<string, unknown>;
    const clean = Object.fromEntries(Object.entries(tags).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
    try {
      writeCache({ checked_at: Date.now(), tags: clean });
    } catch (error) {
      // Read-only or full home folder: check again next time instead of failing the command.
      if (!["EACCES", "EPERM", "EROFS", "ENOSPC"].includes(String((error as NodeJS.ErrnoException).code))) throw error;
    }
    return clean[tag] ?? null;
  } catch (error) {
    // Offline or slow registry: the warning is advisory, keep the command running.
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "TypeError")) {
      return cached?.tags[tag] ?? null;
    }
    throw error;
  }
}

export async function cliOutdatedNotice(current: string, channel: () => "dev" | "stable"): Promise<string | null> {
  if (process.env.OPENMATES_NO_UPDATE_CHECK === "1") return null;
  // Test runners and CI pin their own CLI builds; only an explicit pin is checked there.
  if ((process.env.CI || process.env.VITEST) && !process.env.OPENMATES_CLI_LATEST_VERSION) return null;
  return outdatedNoticeText(current, await latestCliVersion(channel()));
}
