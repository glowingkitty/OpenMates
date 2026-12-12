// Self-host worker layout (Lite or Standard) for the npm CLI. Mirrors
// frontend/packages/openmates-tui-native/src/server/worker_layout.rs and the
// server-management Specification: Docker memory picks the layout on a full
// start, the choice is stored in `.openmates/core-worker-mode`, and the legacy
// per-app workers are replaced by the profiled grouped workers.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const STANDARD_MEMORY_BYTES = 16_000_000_000;
export const WORKER_MODE_STATE = ".openmates/core-worker-mode";
export const LITE_WORKERS = ["lite-interactive-worker", "lite-background-worker"] as const;
export const OPTIONAL_MONITORING = ["openobserve", "promtail", "prometheus", "cadvisor", "node-exporter", "alertmanager"] as const;

/** OTEL_TRACING_ENABLED for the start services: traces only go to OpenObserve when it runs (minimal has none). */
export function tracingEnvValue(services: readonly string[]): "true" | "false" {
  return services.includes("openobserve") ? "true" : "false";
}

type WorkerGroup = { env: string; group: string; legacy: string[] };
const GROUPS: WorkerGroup[] = [
  { env: "OPENMATES_INTERACTIVE_WORKERS", group: "interactive-worker", legacy: ["app-ai-worker", "app-ai-routing-worker"] },
  { env: "OPENMATES_BACKGROUND_WORKERS", group: "background-worker", legacy: ["task-worker", "user-init-worker", "core-worker", "reminder-worker", "app-social-media-worker"] },
  { env: "OPENMATES_USER_WORKERS", group: "user-work-worker", legacy: ["user-tasks-worker", "workflow-worker"] },
  { env: "OPENMATES_HEAVY_WORKERS", group: "heavy-worker", legacy: ["app-images-worker", "app-music-worker", "app-videos-worker", "app-pdf-worker", "app-docs-worker", "app-code-worker"] },
];

export type WorkerMode = "lite" | "standard";

export type WorkerLayout = {
  active: string[];
  inactive: string[];
  mode: WorkerMode | null;
  explanation: string | null;
  lite: boolean;
};

export function parseWorkerMode(value: string): WorkerMode {
  if (value === "lite" || value === "standard") return value;
  throw new Error("Worker mode must be auto, lite, or standard.");
}

const modeName = (mode: WorkerMode): string => (mode === "lite" ? "Lite" : "Standard");

/** Standard needs 16 GB of Docker memory; everything smaller runs Lite. */
export function detectWorkerMode(memoryBytes: number): WorkerMode {
  return memoryBytes >= STANDARD_MEMORY_BYTES ? "standard" : "lite";
}

/** True when the installed Compose files define the grouped Lite workers. */
export function workerLayoutSupported(role: string, defined: Set<string>): boolean {
  return role === "core" && defined.has(LITE_WORKERS[0]);
}

export function readStoredWorkerMode(installPath: string): WorkerMode | null {
  const path = join(installPath, WORKER_MODE_STATE);
  if (!existsSync(path)) return null;
  return parseWorkerMode(readFileSync(path, "utf-8").trim());
}

export function writeStoredWorkerMode(installPath: string, mode: WorkerMode): void {
  const path = join(installPath, WORKER_MODE_STATE);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, mode, { mode: 0o600 });
}

type Override = boolean | null;

/** Build the active and inactive worker services for a mode (null = official or mixed layout). */
export function buildWorkerLayout(mode: WorkerMode | null, official: boolean, overrides: Override[]): WorkerLayout {
  const active: string[] = [];
  const inactive: string[] = [];
  const useLite = !official && mode === "lite" && overrides.every((value) => value === null);
  if (useLite) active.push(...LITE_WORKERS);
  else inactive.push(...LITE_WORKERS);
  GROUPS.forEach((entry, index) => {
    if (useLite) {
      inactive.push(entry.group, ...entry.legacy);
    } else if (overrides[index] ?? (official || mode !== null)) {
      active.push(entry.group);
      inactive.push(...entry.legacy);
    } else {
      active.push(...entry.legacy);
      inactive.push(entry.group);
    }
  });
  return { active, inactive, mode, explanation: null, lite: useLite };
}

export type ResolveWorkerLayoutInput = {
  role: string;
  installPath: string;
  officialCloud: boolean;
  definedServices: Set<string>;
  /** Reads a value from the install's .env file. */
  env: (key: string) => string;
  /** `--worker-mode` flag value (undefined when absent). */
  requested: string | undefined;
  /** True for a full server start, which selects and stores a mode. */
  starting: boolean;
  /** Docker memory in bytes; only called when auto detection is needed. */
  dockerMemoryBytes: () => number;
};

/** Resolve the layout, or null when the installed Compose file has no grouped workers (old installs). */
export function resolveWorkerLayout(input: ResolveWorkerLayoutInput): WorkerLayout | null {
  const { requested } = input;
  if (input.role !== "core") {
    if (requested !== undefined) throw new Error("--worker-mode applies to core self-host installations.");
    return null;
  }
  if (!workerLayoutSupported(input.role, input.definedServices)) {
    if (requested !== undefined) throw new Error("Update the installation before selecting a worker mode.");
    return null;
  }
  const overrides: Override[] = GROUPS.map((entry) => {
    const value = input.env(entry.env).trim();
    if (!value) return null;
    if (value === "grouped") return true;
    if (value === "legacy") return false;
    throw new Error("Worker group switches must be grouped or legacy.");
  });
  const mixed = overrides.some((value) => value !== null);
  if (requested !== undefined && (input.officialCloud || mixed)) {
    throw new Error("--worker-mode requires a self-host installation without group overrides.");
  }
  const saved = readStoredWorkerMode(input.installPath);
  if (input.officialCloud || mixed) {
    const layout = buildWorkerLayout(null, input.officialCloud && (input.starting || saved !== null), overrides);
    if (input.starting) {
      layout.mode = "standard";
      layout.explanation = "Using the configured prefork worker groups.";
    }
    return layout;
  }
  if (!input.starting) return buildWorkerLayout(saved, false, overrides);
  let mode: WorkerMode;
  let explanation: string;
  if (requested !== undefined && requested !== "auto") {
    mode = parseWorkerMode(requested);
    explanation = `Worker mode: ${modeName(mode)} (selected by --worker-mode)`;
  } else {
    const bytes = input.dockerMemoryBytes();
    mode = detectWorkerMode(bytes);
    explanation = `Worker mode: ${modeName(mode)} (Docker has ${(bytes / 1e9).toFixed(1)} GB; Standard needs ${STANDARD_MEMORY_BYTES / 1e9} GB)`;
  }
  const layout = buildWorkerLayout(mode, false, overrides);
  layout.explanation = explanation;
  return layout;
}

/** Replace the legacy workers in a default service list with the layout's workers. */
export function selectLayoutServices(layout: WorkerLayout, defaults: string[], dropMonitoring: boolean): string[] {
  const drop = new Set<string>(layout.inactive);
  if (layout.lite && dropMonitoring) OPTIONAL_MONITORING.forEach((name) => drop.add(name));
  return [...defaults.filter((name) => !drop.has(name) && !layout.active.includes(name)), ...layout.active];
}

/** Services to stop when switching layouts (the inactive workers plus Lite monitoring). */
export function retiredServices(layout: WorkerLayout, dropMonitoring: boolean): string[] {
  return layout.lite && dropMonitoring ? [...layout.inactive, ...OPTIONAL_MONITORING] : [...layout.inactive];
}

/** Compose-level flag that makes profiled grouped workers visible to ps, stop, down and restart. */
export function layoutProfileArgs(supported: boolean): string[] {
  return supported ? ["--profile", "*"] : [];
}

/** Chat-answering services missing from the installed Compose files; any chat-capable layout is enough. */
export function missingChatServices(defined: Set<string>): string[] {
  if (defined.has("lite-interactive-worker") || defined.has("interactive-worker")) return [];
  return ["app-ai-worker", "app-ai-routing-worker"].filter((name) => !defined.has(name));
}

/** Persist the chosen mode after a successful start and print the explanation once. */
export function recordWorkerLayoutStart(installPath: string, layout: WorkerLayout, print: (message: string) => void): void {
  if (layout.mode) writeStoredWorkerMode(installPath, layout.mode);
  if (layout.explanation) print(layout.explanation);
}
