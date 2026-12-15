/*
 * OpenMates CLI self-update helper.
 *
 * Purpose: update the globally installed openmates npm package from the CLI.
 * Architecture: no network logic here; delegates to the user's package manager.
 * Safety: tests use --dry-run so they never mutate the local installation.
 * Tests: frontend/packages/openmates-cli/tests/cli.test.ts
 */

import { spawnSync, execFile } from "node:child_process";
import { readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

export type SelfUpdatePlan = {
  packageManager: SupportedPackageManager;
  command: string;
  args: string[];
  packageSpec: string;
  target: string;
  currentVersion: string;
  dryRun: boolean;
  channel: "dev" | "stable";
  persistChannel: boolean;
  allowDowngrade: boolean;
};

export type SelfUpdateStatus = {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean | null;
  checkError: string | null;
};

type SupportedPackageManager = "npm" | "pnpm" | "yarn" | "bun";

const PACKAGE_NAME = "openmates";
// Installation-wide preference: auth profiles must share the same update channel.
function updateDirectory(): string { return resolve(process.env.OPENMATES_UPDATE_DIR?.trim() || join(homedir(), ".openmates")); }
function channelFile(): string { return join(updateDirectory(), "updates.json"); }
const executeFile = promisify(execFile);
const UPDATE_REMINDER_DELAY_MS = 24 * 60 * 60 * 1000;
export type TuiUpdateOffer = { plan: SelfUpdatePlan; latestVersion: string };

/** A skipped notification is deferred across TUI restarts and auth profiles. */
export function deferTuiUpdate(now = Date.now()): void {
  const path = join(updateDirectory(), "tui-update-reminder.json");
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ nextPromptAt: now + UPDATE_REMINDER_DELAY_MS }) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

/** Keep npm lookup off the terminal event loop; unavailable checks never block entry. */
export async function checkTuiUpdate(now = Date.now()): Promise<TuiUpdateOffer | null> {
  try {
    try {
      const reminder = JSON.parse(readFileSync(join(updateDirectory(), "tui-update-reminder.json"), "utf8"));
      if (Number.isFinite(reminder.nextPromptAt) && reminder.nextPromptAt > now) return null;
    } catch { /* Missing or invalid reminder means the update can be offered. */ }
    const plan = buildSelfUpdatePlan({});
    const forced = process.env.OPENMATES_CLI_LATEST_VERSION?.trim();
    const latestVersion = forced || (await executeFile(commandName("npm"), ["view", `${PACKAGE_NAME}@${plan.target}`, "version", "--prefer-online"], {
      encoding: "utf8", timeout: 10_000,
    })).stdout.trim().split("\n").at(-1)?.trim();
    if (!latestVersion || compareVersions(latestVersion, plan.currentVersion) <= 0) return null;
    return { plan: pinSelfUpdatePlan(plan, latestVersion), latestVersion };
  } catch { return null; }
}

/** Install only after the terminal user chooses Update, with the checked version pinned. */
export async function installTuiUpdate(offer: TuiUpdateOffer): Promise<void> {
  const plan = offer.plan;
  if (plan.dryRun) return;
  try {
    await executeFile(plan.command, plan.args, { encoding: "utf8", maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, npm_config_prefer_online: "true" } });
  } catch {
    throw new Error(`Update failed. Retry or skip for now; you can also run openmates update --verbose.`);
  }
  if (installedNpmPrefix() && getCliPackageVersion() !== plan.target) {
    throw new Error("The installed version could not be verified. Retry or run openmates update --verbose.");
  }
  persistSelfUpdateChannel(plan);
}
function parseChannel(value: unknown): "dev" | "stable" {
  if (value === "dev") return "dev";
  if (value === "stable" || value === "main") return "stable";
  throw new Error("--channel must be dev, stable, or main (alias for stable)");
}
export function savedChannel(): "dev" | "stable" {
  try {
    return parseChannel(JSON.parse(readFileSync(channelFile(), "utf8")).channel);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return getCliPackageVersion().includes("-") ? "dev" : "stable";
    }
    throw error;
  }
}
export function persistSelfUpdateChannel(plan: SelfUpdatePlan): void {
  if (plan.dryRun || !plan.persistChannel) return;
  const path = channelFile();
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ channel: plan.channel }) + "\n", { mode: 0o600 });
  renameSync(temporary, path);
}

// Resolve the running package, rather than npm's potentially unrelated default prefix.
export function installedNpmPrefix(moduleUrl = import.meta.url, platform = process.platform): string | null {
  const packageRoot = dirname(dirname(fileURLToPath(moduleUrl)));
  const modules = dirname(packageRoot);
  if (basename(packageRoot) !== PACKAGE_NAME || basename(modules) !== "node_modules") return null;
  if (platform === "win32") return dirname(modules);
  return basename(dirname(modules)) === "lib" ? dirname(dirname(modules)) : null;
}

export function compareVersions(left: string, right: string): number {
  const parse = (value: string) => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value);
    if (!match) throw new Error(`Cannot compare CLI version '${value}'`);
    return { core: match.slice(1, 4).map(BigInt), pre: match[4]?.split(".") };
  };
  const a = parse(left), b = parse(right);
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i] ? 1 : -1;
  if (!a.pre || !b.pre) return a.pre ? -1 : b.pre ? 1 : 0;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return BigInt(x) > BigInt(y) ? 1 : BigInt(x) < BigInt(y) ? -1 : 0;
    if (nx !== ny) return nx ? -1 : 1;
    return x > y ? 1 : -1;
  }
  return 0;
}
const SAFE_TARGET_RE = /^[a-zA-Z0-9._@+~:-]+$/;

export function getCliPackageVersion(): string {
  try {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as { version?: string };
    return packageJson.version ?? "unknown";
  } catch {
    return "unknown";
  }
}

export function buildSelfUpdatePlan(flags: Record<string, string | boolean>): SelfUpdatePlan {
  const packageManager = parsePackageManager(flags["package-manager"]);
  const channel = flags.channel === undefined ? savedChannel() : parseChannel(flags.channel);
  const target = parseTarget(flags.version ?? (channel === "dev" ? "alpha" : "latest"));
  const packageSpec = `${PACKAGE_NAME}@${target}`;
  const { command, args } = commandForPackageManager(packageManager, packageSpec);
  return {
    channel,
    persistChannel: flags.channel !== undefined,
    allowDowngrade: flags["allow-downgrade"] === true,
    packageManager,
    command,
    args,
    packageSpec,
    target,
    currentVersion: getCliPackageVersion(),
    dryRun: flags["dry-run"] === true,
  };
}

export function checkSelfUpdateStatus(plan: SelfUpdatePlan): SelfUpdateStatus {
  const latest = resolveTargetVersion(plan.target);
  if (!latest.version) {
    return {
      currentVersion: plan.currentVersion,
      latestVersion: null,
      updateAvailable: null,
      checkError: latest.error,
    };
  }
  return {
    currentVersion: plan.currentVersion,
    latestVersion: latest.version,
    updateAvailable: compareVersions(latest.version, plan.currentVersion) > 0 ||
      (plan.allowDowngrade && compareVersions(latest.version, plan.currentVersion) !== 0),
    checkError: null,
  };
}

/** Install the version we checked, even when npm's dist-tag cache is older. */
export function pinSelfUpdatePlan(plan: SelfUpdatePlan, version: string): SelfUpdatePlan {
  const packageSpec = `${PACKAGE_NAME}@${parseTarget(version)}`;
  const { command, args } = commandForPackageManager(plan.packageManager, packageSpec);
  return { ...plan, target: version, packageSpec, command, args };
}

export function runSelfUpdate(plan: SelfUpdatePlan, options: { verbose?: boolean } = {}): void {
  if (plan.dryRun) return;
  const result = spawnSync(plan.command, plan.args, {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, npm_config_prefer_online: "true" },
  });
  if (options.verbose && result.stdout) process.stderr.write(result.stdout);
  if (options.verbose && result.stderr) process.stderr.write(result.stderr);
  if (result.error) {
    throw new Error(`Unable to run ${plan.command}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const output = [result.stdout, result.stderr].filter(Boolean).join("\n").trim();
    const suffix = output ? `\n${output}` : "";
    throw new Error(`${plan.command} ${plan.args.join(" ")} failed with exit code ${result.status ?? "unknown"}${suffix}`);
  }
  // A zero npm exit code only means its requested operation completed. Confirm
  // that it actually replaced the running global installation before claiming success.
  if (installedNpmPrefix()) {
    const installed = getCliPackageVersion();
    if (installed !== plan.target) {
      throw new Error(`CLI upgrade installed version ${installed}; expected ${plan.target}. Retry the upgrade with --verbose to inspect package-manager output.`);
    }
  }
}

function resolveTargetVersion(target: string): { version: string | null; error: string | null } {
  const forced = process.env.OPENMATES_CLI_LATEST_VERSION;
  if (forced && forced.trim()) return { version: forced.trim(), error: null };
  if (/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9._-]+)?$/.test(target)) {
    return { version: target, error: null };
  }
  const result = spawnSync(commandName("npm"), ["view", `${PACKAGE_NAME}@${target}`, "version", "--prefer-online"], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 30_000,
  });
  if (result.error) return { version: null, error: result.error.message };
  if (result.status !== 0) {
    const message = (result.stderr || result.stdout || `npm view exited with ${result.status ?? "unknown"}`).trim();
    return { version: null, error: message };
  }
  const version = result.stdout.trim().split("\n").at(-1)?.trim() ?? "";
  return version ? { version, error: null } : { version: null, error: "npm did not return a version" };
}

function parsePackageManager(value: string | boolean | undefined): SupportedPackageManager {
  if (value === undefined) return detectPackageManager();
  if (value === "npm" || value === "pnpm" || value === "yarn" || value === "bun") return value;
  throw new Error("--package-manager must be one of npm, pnpm, yarn, or bun");
}

function parseTarget(value: string | boolean | undefined): string {
  if (value === undefined) return "latest";
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("--version requires a version or npm dist-tag");
  }
  if (!SAFE_TARGET_RE.test(value)) {
    throw new Error("--version contains unsupported characters");
  }
  return value;
}

function detectPackageManager(): SupportedPackageManager {
  const userAgent = process.env.npm_config_user_agent ?? "";
  if (userAgent.startsWith("pnpm/")) return "pnpm";
  if (userAgent.startsWith("yarn/")) return "yarn";
  if (userAgent.startsWith("bun/")) return "bun";
  return "npm";
}

function commandForPackageManager(
  packageManager: SupportedPackageManager,
  packageSpec: string,
): { command: string; args: string[] } {
  if (packageManager === "pnpm") return { command: commandName("pnpm"), args: ["add", "-g", packageSpec] };
  if (packageManager === "yarn") return { command: commandName("yarn"), args: ["global", "add", packageSpec] };
  if (packageManager === "bun") return { command: commandName("bun"), args: ["install", "-g", packageSpec] };
  const prefix = installedNpmPrefix();
  return { command: commandName("npm"), args: ["install", "-g", packageSpec, ...(prefix ? ["--prefix", prefix] : [])] };
}

function commandName(name: SupportedPackageManager): string {
  return process.platform === "win32" ? `${name}.cmd` : name;
}
