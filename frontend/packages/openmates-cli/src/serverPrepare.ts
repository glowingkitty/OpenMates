/**
 * Installation helpers for `openmates server install`: OpenRouter key
 * validation, Docker image list parsing and the installation readiness check.
 * Pure functions plus one injectable-fetch call, so they are unit-testable.
 */

export const OPENROUTER_KEY_ENV = "SECRET__OPENROUTER__API_KEY";
export const OPENROUTER_KEY_URL = "https://openrouter.ai/api/v1/key";
export const OPENROUTER_KEY_TIMEOUT_MS = 10_000;

export type OpenRouterKeyCheck =
  | { state: "valid"; limitRemaining: number | null }
  | { state: "invalid" }
  | { state: "unreachable"; reason: string };

/** Classify the HTTP answer of GET /api/v1/key. */
export function parseOpenRouterKeyResponse(status: number, body: unknown): OpenRouterKeyCheck {
  if (status === 401 || status === 403) return { state: "invalid" };
  if (status >= 200 && status < 300) {
    const data = (body as { data?: { limit_remaining?: unknown } } | null)?.data;
    const remaining = data?.limit_remaining;
    return { state: "valid", limitRemaining: typeof remaining === "number" ? remaining : null };
  }
  return { state: "unreachable", reason: `OpenRouter answered HTTP ${status}` };
}

/** Validate a key against OpenRouter. Never throws: network problems become "unreachable". */
export async function validateOpenRouterKey(
  key: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = OPENROUTER_KEY_TIMEOUT_MS,
): Promise<OpenRouterKeyCheck> {
  try {
    const response = await fetchImpl(OPENROUTER_KEY_URL, {
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return parseOpenRouterKeyResponse(response.status, body);
  } catch (error) {
    return { state: "unreachable", reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Human line for a key check; never contains the key. */
export function describeOpenRouterKeyCheck(check: OpenRouterKeyCheck): string {
  if (check.state === "valid") {
    return check.limitRemaining === null
      ? "Key valid."
      : `Key valid. Remaining credit: $${check.limitRemaining.toFixed(2)}.`;
  }
  if (check.state === "invalid") return "OpenRouter rejected this key (invalid or revoked).";
  return `Could not reach OpenRouter to check the key (${check.reason}). Saving it anyway.`;
}

/** Parse `docker compose config --images` output into a sorted unique image list. */
export function parseComposeImages(output: string): string[] {
  const images = output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !/\s/.test(line));
  return [...new Set(images)].sort();
}

export interface ReadyCheckInput {
  dockerRunning: boolean;
  imagesPresent: number | null;
  imagesRequired: number | null;
  openRouterKeySet: boolean;
  inviteCode?: string;
  /** Chat-answering workers the installed release does not define; non-empty means chats stay silent. */
  missingChatWorkers?: string[];
}

export interface ReadyCheckResult {
  ready: boolean;
  lines: string[];
}

/** Render the installation readiness check. images null = not applicable (source install). */
export function renderReadyCheck(input: ReadyCheckInput): ReadyCheckResult {
  const imagesApply = input.imagesPresent !== null && input.imagesRequired !== null;
  const imagesOk = !imagesApply || input.imagesPresent === input.imagesRequired;
  const lines = ["Installation check:"];
  lines.push(`  ${input.dockerRunning ? "✓" : "✗"} Docker ${input.dockerRunning ? "running" : "not running (start Docker Desktop or the daemon)"}`);
  if (imagesApply) {
    lines.push(
      `  ${imagesOk ? "✓" : "✗"} Images present: ${input.imagesPresent}/${input.imagesRequired}` +
        (imagesOk ? "" : " (run: openmates server images pull)"),
    );
  }
  lines.push(
    input.openRouterKeySet
      ? "  ✓ OpenRouter key saved"
      : "  - OpenRouter key skipped (add later: openmates server ai key openrouter)",
  );
  const chatWorkersOk = !input.missingChatWorkers?.length;
  if (!chatWorkersOk) {
    lines.push(
      `  ✗ Chat worker missing: ${input.missingChatWorkers!.join(", ")}. Chats would never be answered` +
        " (run: openmates server update)",
    );
  }
  if (input.inviteCode) lines.push(`  ✓ Invite code: ${input.inviteCode}`);
  const ready = input.dockerRunning && imagesOk && chatWorkersOk;
  lines.push("");
  lines.push(
    ready
      ? "Installation complete. Start OpenMates with: openmates server start"
      : "Not ready yet: fix the ✗ items above, then run: openmates server check",
  );
  return { ready, lines };
}

/**
 * Source-mode bind mount sources that Docker would otherwise create as root,
 * mirroring the native installer (openmates-tui-native/src/server/bind_mounts.rs).
 * The api image runs as uid 1000, so only a newly created logs directory is
 * made writable for it; an existing directory is never widened.
 */
export const SOURCE_BIND_DIRECTORIES: ReadonlyArray<readonly [string, number]> = [
  ["backend/core/vault/setup/data", 0o700],
  ["backend/core/api/logs", 0o777],
  ["backend/core/directus/uploads", 0o755],
  [".openmates", 0o755],
  [".openmates/app-packages", 0o755],
  [".cursor", 0o755],
  ["test-results", 0o755],
];

export interface BindDirectoryFs {
  exists(path: string): boolean;
  mkdir(path: string, mode: number): void;
  chmod(path: string, mode: number): void;
}

/** Create missing source bind mount directories with their modes. Returns the created paths. */
export function prepareSourceBindDirectories(installPath: string, fs: BindDirectoryFs): string[] {
  const created: string[] = [];
  for (const [relative, mode] of SOURCE_BIND_DIRECTORIES) {
    const path = `${installPath.replace(/\/+$/, "")}/${relative}`;
    if (fs.exists(path)) continue;
    fs.mkdir(path, mode);
    fs.chmod(path, mode); // mkdir applies the umask; set the intended mode explicitly
    created.push(path);
  }
  return created;
}

/**
 * First start of a core server: the CMS health check requires the schema that
 * the one-shot `cms-setup` container creates, and on a laptop that takes longer
 * than the CMS health deadline. A plain `compose up` then fails with "cms is
 * unhealthy". So until `cms-setup` has once exited 0, start the CMS, wait for
 * `cms-setup` to finish, and only then bring up everything else.
 */
export function needsStagedFirstStart(input: {
  role: string;
  /** Explicit or saved service selection (a profile saves one); null starts every service. */
  selectedServices: string[] | null;
  cmsSetupState: string | null;
}): boolean {
  if (input.role !== "core") return false;
  if (input.selectedServices && !input.selectedServices.includes("cms")) return false;
  return input.cmsSetupState !== "exited 0";
}

export async function runStagedFirstStart(input: {
  compose: string[];
  run: (args: string[]) => Promise<number>;
  waitForSetup: () => Promise<number>;
  /** Resolves true once the CMS health check passes; the schema it checks now exists. */
  waitForCmsHealthy: () => Promise<boolean>;
  log: (message: string) => void;
}): Promise<void> {
  input.log("First start: setting up the database. This takes 10 to 20 minutes once; later starts take about a minute.");
  if (await input.run([...input.compose, "up", "-d", "cms"]) !== 0) {
    throw new Error("The CMS could not start. Check 'docker compose logs cms'.");
  }
  if (await input.run([...input.compose, "up", "-d", "--no-deps", "cms-setup"]) !== 0) {
    throw new Error("Database setup could not start. Check 'docker logs cms-setup'.");
  }
  const exitCode = await input.waitForSetup();
  if (exitCode !== 0) {
    throw new Error(`Database setup failed (exit code ${exitCode}). See 'docker logs cms-setup', then run 'openmates server start' again.`);
  }
  // Compose refuses dependants at once while the CMS still reports the
  // unhealthy state from the setup window, so wait for the next passing check.
  if (!await input.waitForCmsHealthy()) {
    throw new Error("Database setup finished but the CMS did not become healthy. Check 'docker logs cms'.");
  }
  input.log("Database setup complete. Starting the remaining services...");
}

/**
 * Containers write into the bind-mounted folders of an install (logs, Vault
 * setup data, uploads) as root, so a plain recursive delete by the user fails
 * with EACCES. Uninstall then empties the folder through a short-lived root
 * container that mounts only this folder. Returns the `docker` arguments, or
 * throws for a path that must never be emptied this way.
 */
export function rootCleanupDockerArgs(installPath: string, image: string): string[] {
  const normalized = installPath.replace(/\/+$/, "");
  if (!normalized.startsWith("/") || normalized.split("/").filter(Boolean).length < 2) {
    throw new Error(`Refusing to empty ${installPath} with root privileges: not a dedicated installation folder.`);
  }
  return [
    "run", "--rm", "--network", "none", "--entrypoint", "find",
    "-v", `${normalized}:/openmates-uninstall`,
    image, "/openmates-uninstall", "-mindepth", "1", "-xdev", "-delete",
  ];
}
