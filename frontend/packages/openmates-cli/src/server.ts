import { evaluateNotificationDestinationConfiguration, resolveHostNotificationDestinations } from "./serverNotifications.js";
/*
 * OpenMates CLI server management commands.
 *
 * Purpose: install, start, stop, restart, update, reset, and monitor a
 *          self-hosted OpenMates instance via Docker Compose.
 * Architecture: shells out to git/docker; optional quick tests reuse the
 *               instance-bound authenticated CLI client after explicit consent.
 * Architecture doc: docs/architecture/apps/cli-remote-access.md
 * Tests: frontend/packages/openmates-cli/tests/server.test.ts
 */

import { execFileSync, execSync, spawn as nodeSpawn, spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { appendFileSync, chmodSync, statSync, closeSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { createInterface as createPromptInterface } from "node:readline/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  type ServerConfig,
  loadServerConfig,
  removeServerConfig,
  resolveServerPath,
  saveServerConfig,
} from "./serverConfig.js";
import { renderOpenMatesAsciiLogo } from "./branding.js";
import { renderSupportStartReminder } from "./support.js";
import { ensureSourceInstallTranslations } from "./sourceInstallTranslations.js";
import {
  type CaddyAction,
  type CoreProfile,
  type ServerRole,
  type ServerDeploymentMode,
  OFFICIAL_CLOUD_NO_WEBAPP_COMPOSE_FILE,
  appendSelectedServices,
  composeDefinedServices,
  partitionDefinedServices,
  defaultOpenMatesCloudComposeFile,
  defaultOpenMatesCloudOverlayPath,
  parseServerRole,
  planBackup,
  planCaddyCommand,
  planContinuousUpdateService,
  planRuntimeMonitoringServices,
  planRuntimeVerification,
  planDockerComposeArgs,
  planRestore,
  planServerLogRangeArgs,
  planServerRuntime,
  planUpdate as planServerUpdate,
  parseEnvEntries,
  parseSecretEnvKey,
  redactEnvValue,
  resolveServiceSelection,
  resolveTemplateSource,
  resolveRuntimeDeploymentMode,
  shouldAutoInstallRuntimeMonitoringServices,
  shouldCheckWebHealth,
  summarizeSecretPreflight,
  type SecretPreflightSummary,
  unsetEnvValue,
  upsertEnvValue,
  type VaultSecretPresence,
  validateServerEnvironmentTarget,
} from "./serverPlanning.js";
import {
  OPENMATES_CLOUD_APPROVE_TEXT, OPENMATES_CLOUD_KEY_ENV, OPENMATES_CLOUD_SAVED_TEXT,
  cloudKeyBearerPart, formatCloudKeyStatus, isOpenMatesApiKey, listLocalProviderKeys, parseCloudKeyStatus,
  type CloudKeyStatus,
} from "./serverCloudKey.js";
import {
  parseStorageMigrationOutcome, parseStorageMigrationProgress, storageMigrationCommand,
  type StorageMigrationOutcome, type StorageMigrationProgress,
} from "./serverStorageMigration.js";
import { publishServerBackupArchive } from "./serverBackupArchive.js";
import { applyCaddyPathUpdate, caddyHostOperation, caddyUpdateRetryCommand, detectCaddyConfigPath, officialUploadOrigins, readCaddyUpdateState, renderOfficialUploadCaddyTemplate, resolveCaddyProfile, validateOfficialUploadCaddy, verifyCaddyCoreRoutes, verifyCaddyUploadRoutes, type CaddyUpdateResult } from "./serverCaddyUpdate.js";
import {
  CMS_CACHE_INSPECT_FORMAT,
  applyRuntimeCheckResults,
  buildOperationalDeliveryReceipt,
  buildUpdateCompletionOutcome,
  deliverUpdateCompletionEmail,
  deliverRuntimeNotification,
  evaluateOperationalReportFreshness,
  evaluateCmsCacheConsistency,
  evaluateRuntimeHeartbeat,
  evaluateRuntimeWatchdog,
  planOperationalMonitoring,
  planUpdateCompletionDelivery,
  probeRuntimeEmailService,
  readOperationalReportState,
  readRuntimeIncidentState,
  selectUpdateSourceLink,
  writeOperationalReportState,
  writeRuntimeIncidentState,
  type RuntimeCheckResult,
  type RuntimeNotificationDelivery,
  type RuntimeNotificationPayload,
  type UpdateCompletionOutcome,
} from "./serverHealth.js";
import type { OpenMatesClient } from "./client.js";
import {
  OPENROUTER_KEY_ENV,
  describeOpenRouterKeyCheck,
  needsStagedFirstStart,
  parseComposeImages,
  prepareSourceBindDirectories,
  renderReadyCheck,
  rootCleanupDockerArgs,
  runStagedFirstStart,
  validateOpenRouterKey,
} from "./serverPrepare.js";
import {
  acquireServerUpdateLock,
  readServerUpdateStatus as readUpdateStatus,
  serverUpdateStatusFile as updateStatusFile,
  writeServerUpdateStatus as writeUpdateStatus,
} from "./serverUpdateState.js";
import {
  assessQuickServerTestEligibility,
  decideQuickServerTestAction,
  mergeQuickServerTestUpdateStatus,
  runQuickServerTest,
  selectExpectedServerApiUrl,
  type QuickServerTestOutcome,
} from "./serverQuickTest.js";
import { resolveStableImageTag } from "./releaseChannel.js";
import { ensureRuntimeMetricsDirectory } from "./serverRuntimePaths.js";
import { editServerEnvFile, writeServerEnvFile } from "./serverEnvFile.js";
import {
  layoutProfileArgs,
  missingChatServices,
  recordWorkerLayoutStart,
  resolveWorkerLayout,
  retiredServices,
  selectLayoutServices,
  tracingEnvValue,
  type WorkerLayout,
} from "./serverWorkerLayout.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const SOURCE_COMPOSE_FILE = join("backend", "core", "docker-compose.yml");
const ROLE_IMAGE_COMPOSE_FILES: Record<ServerRole, string> = {
  core: join("backend", "core", "docker-compose.selfhost.yml"),
  upload: join("backend", "upload", "docker-compose.yml"),
  preview: join("backend", "preview", "docker-compose.preview.yml"),
};
const ROLE_TEMPLATE_FILES: Record<ServerRole, string> = {
  core: join("core", "docker-compose.selfhost.yml"),
  upload: join("upload", "docker-compose.yml"),
  preview: join("preview", "docker-compose.preview.yml"),
};
const CORE_NO_WEBAPP_TEMPLATE_FILE = join("core", "docker-compose.no-webapp.yml");
const CORE_PROMTAIL_CONFIG_FILE = join("backend", "core", "monitoring", "promtail", "promtail-config.yaml");
const CORE_ALERTMANAGER_CONFIG_FILE = join("backend", "core", "monitoring", "alertmanager", "alertmanager.yml");
const CORE_PROMETHEUS_CONFIG_DIR = join("backend", "core", "monitoring", "prometheus");
const COMPOSE_OVERRIDE = join("backend", "core", "docker-compose.override.yml");
const DEFAULT_INSTALL_PATH = join(homedir(), "openmates");
const REPO_URL = "https://github.com/glowingkitty/OpenMates.git";
const ROLE_PROVENANCE_SERVICE: Record<ServerRole, string> = {
  core: "api",
  upload: "app-uploads",
  preview: "preview",
};
const DEV_BRANCH = "dev";
const MAIN_BRANCH = "main";
const DEFAULT_IMAGE_REGISTRY = "ghcr.io/glowingkitty";
const UPDATE_HEALTH_TIMEOUT_MS = 120_000;
const UPDATE_HEALTH_INTERVAL_MS = 5_000;
const HEALTH_REQUEST_TIMEOUT_MS = 5_000;
const CHECKSUM_BUFFER_BYTES = 1024 * 1024;
const BACKUP_FORMAT_VERSION = 2;
const IMAGE_CHANNEL_TAGS = {
  stable: "stable",
  main: MAIN_BRANCH,
  dev: DEV_BRANCH,
} as const;
const SELFHOST_PROMTAIL_CONFIG_TEMPLATE = `server:
  http_listen_port: 9080
  grpc_listen_port: 0

positions:
  filename: /tmp/positions.yaml

clients:
  - url: http://openobserve:5080/api/default/loki/api/v1/push
    basic_auth:
      username: "\${OPENOBSERVE_ROOT_EMAIL}"
      password: "\${OPENOBSERVE_ROOT_PASSWORD}"

scrape_configs:
  - job_name: api-logs
    static_configs:
      - targets:
          - localhost
        labels:
          job: api-logs
          service: api
          container: api
          compose_project: openmates-core
          __path__: /var/log/api/api.log
    pipeline_stages:
      - drop:
          expression: '^\\s*$'
      - json:
          expressions:
            level: level
            message: message
            name: name
            event_type: event_type
            status: status
          ignore_parse_errors: true
      - labels:
          level:
          name:
          event_type:
          status:

  - job_name: container-logs
    docker_sd_configs:
      - host: unix:///var/run/docker.sock
        refresh_interval: 30s
    relabel_configs:
      - source_labels: ["__meta_docker_container_name"]
        regex: "/(.*)"
        target_label: "container"
      - source_labels: ["__meta_docker_container_log_stream"]
        target_label: "logstream"
      - source_labels: ["__meta_docker_container_label_com_docker_compose_service"]
        target_label: "service"
      - source_labels: ["__meta_docker_container_label_com_docker_compose_project"]
        target_label: "compose_project"
    pipeline_stages:
      - drop:
          expression: '^\\s*$'
      - json:
          expressions:
            json_level: level
          ignore_parse_errors: true
      - template:
          source: log_level
          template: "{{ if .json_level }}{{ .json_level }}{{ else }}info{{ end }}"
      - labels:
          level: log_level
`;
const BACKEND_CONFIG_FILE = join("backend", "config", "backend_config.yml");
const IMAGE_RUNTIME_CONFIG_FILE = join("config", "backend_config.yml");
const LOCAL_AI_MODELS_FILE = "local-ai-models.yml";
const OFF_BY_DEFAULT_FEATURES = new Map<string, string>([
  ["embed:code:application", "Application previews are still unstable"],
  ["app:workflows", "Workflow app is not ready by default"],
  ["platform:projects", "Projects workspace is not ready by default"],
  ["platform:plans", "Plans workspace is not ready by default"],
  ["platform:workflows", "Workflows workspace is off by default"],
  ["platform:tasks", "Tasks workspace is not implemented yet"],
]);
export const LOCAL_MODEL_RUNTIME_DEFAULTS = {
  ollama: {
    label: "Ollama",
    serverId: "ollama",
    baseUrl: "http://host.docker.internal:11434/v1",
    apiKey: "ollama",
  },
  "lm-studio": {
    label: "LM Studio",
    serverId: "lm_studio",
    baseUrl: "http://host.docker.internal:1234/v1",
    apiKey: "lm-studio",
  },
  "llama-cpp": {
    label: "llama.cpp server",
    serverId: "llama_cpp",
    baseUrl: "http://host.docker.internal:8080/v1",
    apiKey: "llama",
  },
  vllm: {
    label: "vLLM",
    serverId: "vllm",
    baseUrl: "http://host.docker.internal:8100/v1",
    apiKey: "vllm",
  },
  custom: {
    label: "Custom OpenAI-compatible API",
    serverId: "custom_openai_compatible",
    baseUrl: "",
    apiKey: "local",
  },
} as const;
const MODEL_CREATOR_OPTIONS = [
  { id: "alibaba", name: "Alibaba / Qwen", match: /(^|[-_:/])qwen/i },
  { id: "google", name: "Google / Gemma", match: /(^|[-_:/])gemma/i },
  { id: "mistral", name: "Mistral", match: /(^|[-_:/])(mistral|mixtral|ministral)/i },
  { id: "openai", name: "OpenAI", match: /(^|[-_:/])gpt-oss/i },
  { id: "deepseek", name: "DeepSeek", match: /(^|[-_:/])deepseek/i },
  { id: "custom", name: "Custom", match: null },
];
const MINIMAL_ENV_TEMPLATE = `# OpenMates self-host image-mode environment
SECRET__MISTRAL_AI__API_KEY=
SECRET__CEREBRAS__API_KEY=
SECRET__OPENAI__API_KEY=
SECRET__ANTHROPIC__API_KEY=
SECRET__GOOGLE_AI_STUDIO__API_KEY=
SECRET__TYPESAFE__API_KEY=
SECRET__OPENROUTER__API_KEY=
SECRET__TOGETHER__API_KEY=
SECRET__HETZNER__API_KEY=
SECRET__BRAVE__API_KEY=
SECRET__CONTEXT7__API_KEY=
DATABASE_ADMIN_EMAIL=admin@example.com
DATABASE_ADMIN_PASSWORD=
DATABASE_NAME=directus
DATABASE_USERNAME=directus
DATABASE_PASSWORD=
DIRECTUS_TOKEN=
DIRECTUS_SECRET=
DRAGONFLY_PASSWORD=
OPENOBSERVE_ROOT_EMAIL=admin@openmates.internal
OPENOBSERVE_ROOT_PASSWORD=
INTERNAL_API_SHARED_TOKEN=
TUNNEL_TRIGGER_SECRET=<PLACEHOLDER>
SERVER_ENVIRONMENT=production
FRONTEND_URLS="http://localhost:5173"
PRODUCTION_URL="http://localhost:5173"
TRUSTED_PROXY_IPS="172.16.0.0/12"
CORE_SIDECAR_URL=http://admin-sidecar:8001
CLEAR_CACHE_ON_UPDATE=true
SIGNUP_LIMIT=20
SELF_HOST_SIGNUP_MODE=invite_only
SELF_HOST_SIGNUP_ALLOWED_DOMAINS=
SELF_HOST_FIRST_INVITE_CODE=
APPLICATION_PREVIEW_ORIGIN=
PROD_CORE_API_URL=
PROD_INTERNAL_API_SHARED_TOKEN=
DEV_CORE_API_URL=
DEV_INTERNAL_API_SHARED_TOKEN=
PREVIEW_CORS_ORIGINS=https://openmates.org
PREVIEW_ALLOWED_REFERERS=https://openmates.org/*
OPENMATES_IMAGE_REGISTRY=${DEFAULT_IMAGE_REGISTRY}
OPENMATES_IMAGE_TAG=
OPENMATES_CLOUD_OVERLAY_ENABLED=false
GIT_WORK_DIR=
DOCKER_GID=999
CELERY_AUTOSCALE_MAX=3
CELERY_AUTOSCALE_MIN=1
TASK_WORKER_CONCURRENCY=3
APP_AI_WORKER_CONCURRENCY=3
APP_IMAGES_WORKER_CONCURRENCY=3
APP_MUSIC_WORKER_CONCURRENCY=2
TASK_WORKER_MEMORY_LIMIT=3g
APP_AI_WORKER_MEMORY_LIMIT=2g
APP_IMAGES_WORKER_MEMORY_LIMIT=1792m
APP_MUSIC_WORKER_MEMORY_LIMIT=1536m
APP_VIDEOS_WORKER_MEMORY_LIMIT=1280m
APP_PDF_WORKER_MEMORY_LIMIT=1536m
APP_DOCS_WORKER_MEMORY_LIMIT=1536m
APP_CODE_WORKER_MEMORY_LIMIT=1g
APP_SOCIAL_MEDIA_WORKER_MEMORY_LIMIT=1536m
`;
const VAULT_CONFIG_TEMPLATE = `# Minimal Vault configuration
listener "tcp" {
  address = "0.0.0.0:8200"
  tls_disable = true
}

storage "file" {
  path = "/vault/file"
}

api_addr = "http://0.0.0.0:8200"
ui = false
disable_mlock = true
log_level = "info"
`;
const LLM_PROVIDER_ENV_KEYS = new Set([
  "SECRET__MISTRAL_AI__API_KEY",
  "SECRET__CEREBRAS__API_KEY",
  "SECRET__OPENAI__API_KEY",
  "SECRET__ANTHROPIC__API_KEY",
  "SECRET__GOOGLE_AI_STUDIO__API_KEY",
  "SECRET__OPENROUTER__API_KEY",
  "SECRET__TOGETHER__API_KEY",
  "SECRET__HETZNER__API_KEY",
]);

// ---------------------------------------------------------------------------
// Shell helpers
// ---------------------------------------------------------------------------

/** Run a command synchronously, returning stdout. Throws on non-zero exit. */
function exec(cmd: string, cwd: string): string {
  return execSync(cmd, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

/** Run a command with inherited stdio so the user sees output live. Returns the exit code. */
function runInteractive(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = nodeSpawn(cmd, args, { cwd, stdio: "inherit", shell: false });
    child.on("close", (code) => resolve(code ?? 1));
    child.on("error", reject);
  });
}

function beginEngineeringRuntimeOperation(
  installPath: string,
  operationType: string,
  services: string[],
): string | null {
  const manager = join(installPath, "scripts", "engineering_control_plane.py");
  const sharedConfig = join(homedir(), ".config", "openmates", "engineering-control-plane.env");
  if (!existsSync(manager) || !existsSync(sharedConfig)) return null;
  const requestedBy = process.env.CODEX_THREAD_ID || `openmates-cli:${process.pid}`;
  const args = [
    manager,
    "operation",
    "begin",
    "--operation-type",
    operationType,
    "--requested-by",
    requestedBy,
    "--resource",
    "dev-stack",
  ];
  for (const service of services) args.push("--service", service);
  const output = execFileSync("python3", args, {
    cwd: installPath,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const parsed = JSON.parse(output.trim()) as { operation_key?: string };
  if (!parsed.operation_key) throw new Error("Engineering control plane did not return an operation key.");
  return parsed.operation_key;
}

function finishEngineeringRuntimeOperation(
  installPath: string,
  operationKey: string,
  status: "completed" | "failed",
): void {
  const manager = join(installPath, "scripts", "engineering_control_plane.py");
  execFileSync(
    "python3",
    [manager, "operation", "update", "--operation-key", operationKey, "--status", status],
    { cwd: installPath, stdio: ["ignore", "ignore", "pipe"] },
  );
}

async function withEngineeringRuntimeOperation(
  installPath: string,
  operationType: string,
  services: string[],
  mutation: () => Promise<void>,
): Promise<void> {
  const operationKey = beginEngineeringRuntimeOperation(installPath, operationType, services);
  try {
    await mutation();
  } catch (error) {
    if (operationKey) {
      try {
        finishEngineeringRuntimeOperation(installPath, operationKey, "failed");
      } catch (coordinationError) {
        console.error(`Failed to record runtime-operation failure: ${String(coordinationError)}`);
      }
    }
    throw error;
  }
  if (operationKey) finishEngineeringRuntimeOperation(installPath, operationKey, "completed");
}

function loadConfigForInstallPath(installPath: string): ServerConfig | null {
  const config = loadServerConfig();
  return config?.installPath === installPath ? config : null;
}

function getInstallMode(
  installPath: string,
  config: ServerConfig | null = loadConfigForInstallPath(installPath),
): NonNullable<ServerConfig["installMode"]> {
  if (config?.installMode) return config.installMode;
  if (existsSync(join(installPath, SOURCE_COMPOSE_FILE))) return "source";
  if (Object.values(ROLE_IMAGE_COMPOSE_FILES).some((composeFile) => existsSync(join(installPath, composeFile)))) return "image";
  return "source";
}

function getServerRole(flags: Record<string, string | boolean>, config: ServerConfig | null): ServerRole {
  return parseServerRole(typeof flags.role === "string" ? flags.role : config?.serverRole);
}

function getCoreProfile(flags: Record<string, string | boolean>, config: ServerConfig | null): CoreProfile {
  const value = typeof flags.profile === "string" ? flags.profile : config?.serverProfile;
  if (value === "minimal" || value === "standard" || value === "production") return value;
  return "production";
}

function normalizeServerDeploymentMode(value: string | undefined): ServerDeploymentMode {
  if (!value) return "self_host";
  if (value === "self_host" || value === "self-host") return "self_host";
  if (value === "official_cloud" || value === "official-cloud") return "official_cloud";
  throw new Error("Unsupported deployment mode. Use self-host or official-cloud.");
}

function getServerDeploymentMode(flags: Record<string, string | boolean>, config: ServerConfig | null): ServerDeploymentMode {
  if (flags["official-cloud"] === true) return "official_cloud";
  if (flags["deployment-mode"] === true) throw new Error("Provide a deployment mode value: --deployment-mode self-host|official-cloud.");
  if (typeof flags["deployment-mode"] === "string") return normalizeServerDeploymentMode(flags["deployment-mode"]);
  return normalizeServerDeploymentMode(config?.deploymentMode);
}

function getInstallDeploymentMode(installPath: string, config: ServerConfig | null): ServerDeploymentMode {
  const env = readEnvMap(installPath);
  if (env.OPENMATES_CLOUD_OVERLAY_ENABLED === "true") return "official_cloud";
  if (env.OPENMATES_CLOUD_OVERLAY_ENABLED === "false") return "self_host";
  return normalizeServerDeploymentMode(config?.deploymentMode);
}

function getOpenMatesCloudOverlayPath(flags: Record<string, string | boolean>, config: ServerConfig | null): string | undefined {
  const explicit = flags["openmatescloud-path"] ?? flags["openmates-cloud-path"];
  if (explicit === true) throw new Error("Provide an OpenMatesCloud path: --openmatescloud-path <dir>.");
  if (typeof explicit === "string") return resolve(explicit);
  return config?.openMatesCloudOverlayPath;
}

type InstallWorkerLayout = { layout: WorkerLayout; defaults: string[]; compose: string[]; dropMonitoring: boolean };

function composeServiceNames(installPath: string, compose: string[], allProfiles: boolean): string[] {
  const result = spawnSync("docker", [...compose, ...layoutProfileArgs(allProfiles), "config", "--services"], { cwd: installPath, encoding: "utf8", timeout: 30_000 });
  return result.status === 0 ? result.stdout.split("\n").map((line) => line.trim()).filter(Boolean) : [];
}

/** True when the installed Compose files define the grouped Lite workers (new enough for worker modes). */
function workerLayoutAvailable(installPath: string, compose: string[], role: ServerRole): boolean {
  return role === "core" && composeServiceNames(installPath, compose, true).includes("lite-interactive-worker");
}

/**
 * Resolve the Lite or Standard worker layout like the native CLI. `starting` selects (and later
 * stores) a mode on a full start; other commands reuse the stored one. Null for old Compose files.
 */
function resolveInstallWorkerLayout(
  installPath: string,
  withOverrides: boolean,
  installMode: "image" | "source",
  role: ServerRole,
  flags: Record<string, string | boolean>,
  deploymentMode: string,
  starting: boolean,
): InstallWorkerLayout | null {
  const requested = typeof flags["worker-mode"] === "string" ? flags["worker-mode"] : undefined;
  if (role !== "core") {
    if (requested !== undefined) throw new Error("--worker-mode applies to core self-host installations.");
    return null;
  }
  const compose = composeArgs(installPath, withOverrides, installMode, role);
  const defined = new Set(composeServiceNames(installPath, compose, true));
  const env = readEnvContent(installPath);
  const layout = resolveWorkerLayout({
    role,
    installPath,
    officialCloud: deploymentMode === "official_cloud",
    definedServices: defined,
    env: (key) => getEnvVar(env, key),
    requested,
    starting,
    dockerMemoryBytes: () => {
      const bytes = Number(execFileSync("docker", ["info", "--format", "{{.MemTotal}}"], { encoding: "utf8", timeout: 10_000 }).trim());
      if (!Number.isFinite(bytes) || bytes <= 0) throw new Error("Docker did not report available memory.");
      return bytes;
    },
  });
  if (!layout) return null;
  return { layout, compose, defaults: composeServiceNames(installPath, compose, false), dropMonitoring: flags.profile === undefined };
}

/** Full service list for a layout: unprofiled defaults without the inactive workers, plus the active ones. */
function layoutServices(resolved: InstallWorkerLayout): string[] {
  return selectLayoutServices(resolved.layout, resolved.defaults, resolved.dropMonitoring);
}

/** Stop workers of the other layout that are still running, only after the new layout's images are ready. */
function stopRetiredWorkers(installPath: string, resolved: InstallWorkerLayout): void {
  const retired = new Set(retiredServices(resolved.layout, resolved.dropMonitoring));
  const running = spawnSync("docker", [...resolved.compose, ...layoutProfileArgs(true), "ps", "--services", "--status", "running"], { cwd: installPath, encoding: "utf8", timeout: 30_000 });
  const stale = running.status === 0 ? running.stdout.split("\n").map((line) => line.trim()).filter((name) => retired.has(name)) : [];
  if (stale.length) {
    execFileSync("docker", [...resolved.compose, ...layoutProfileArgs(true), "stop", ...stale], { cwd: installPath, stdio: "inherit" });
  }
}

function hasServiceFilter(flags: Record<string, string | boolean>): boolean {
  return typeof flags.services === "string" || typeof flags.exclude === "string";
}

function selectedComposeServices(role: ServerRole, flags: Record<string, string | boolean>): string[] {
  return resolveServiceSelection(role, {
    services: typeof flags.services === "string" ? flags.services : undefined,
    exclude: typeof flags.exclude === "string" ? flags.exclude : undefined,
  });
}

function lifecycleServiceSelection(
  role: ServerRole,
  flags: Record<string, string | boolean>,
  config: ServerConfig | null,
): { services: string[]; requested: boolean } {
  if (hasServiceFilter(flags)) {
    return { services: selectedComposeServices(role, flags), requested: true };
  }
  if (config?.defaultServices?.length) {
    const services = resolveServiceSelection(role, { services: config.defaultServices });
    return { services: servicesDefinedByInstalledCompose(config, services), requested: true };
  }
  return { services: [], requested: false };
}

/**
 * Keep only default services that the installed Compose files define. A newer
 * CLI can know services that an older installed image release does not ship;
 * asking Compose for them aborts the whole start ("no such service").
 */
// Each CLI run resolves services several times; name a skipped service once.
const reportedSkippedServices = new Set<string>();

function servicesDefinedByInstalledCompose(config: ServerConfig, services: string[]): string[] {
  const texts = (config.composeFiles ?? [])
    .map((file) => join(config.installPath, file))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, "utf-8"));
  const { kept, missing } = partitionDefinedServices(services, composeDefinedServices(texts));
  const unreported = missing.filter((service) => !reportedSkippedServices.has(service));
  if (unreported.length) {
    unreported.forEach((service) => reportedSkippedServices.add(service));
    console.error(`Skipping ${unreported.join(", ")}: not part of the installed release. Run 'openmates server update' to get them.`);
    const chatWorkers = unreported.filter((service) => CHAT_ANSWER_WORKERS.has(service));
    if (chatWorkers.length) {
      console.error(`Warning: without ${chatWorkers.join(", ")} chat messages are accepted but never answered. Run 'openmates server update' before using chat.`);
    }
  }
  return kept;
}

// Workers that answer chat turns; a start without them looks healthy but chats stay silent.
const CHAT_ANSWER_WORKERS = new Set(["app-ai-worker", "app-ai-routing-worker"]);

type ReusedSetupContainer = { image: string; status: string; exitCode: number; health?: string };

type ReuseCompletedSetupInput = {
  role: ServerRole;
  installMode: string;
  servicesFlag: string | boolean | undefined;
  excludeFlag: string | boolean | undefined;
  selectedServices: string[];
  targetTag: string;
  registry: string;
};

function validateReuseCompletedSetupScope(input: ReuseCompletedSetupInput): void {
  if (input.role !== "core" || input.installMode !== "image" || typeof input.servicesFlag !== "string" || input.excludeFlag !== undefined) {
    throw new Error("--reuse-completed-setup requires a core image-mode update with explicit --services and no --exclude.");
  }
  if (!input.selectedServices.length || input.selectedServices.some((service) => service !== "api" && service !== "prometheus" && !service.endsWith("-worker"))) {
    throw new Error("--reuse-completed-setup allows only api, worker, and prometheus services; exclude setup and infrastructure services.");
  }
  if (!/^sha-[a-f0-9]{40}$/i.test(input.targetTag)) {
    throw new Error("--reuse-completed-setup requires an immutable --image-tag sha-<40 hex characters>.");
  }
}

export function validateReuseCompletedSetup(input: ReuseCompletedSetupInput & {
  setup: ReusedSetupContainer;
  dependencies: Record<string, ReusedSetupContainer>;
}): void {
  validateReuseCompletedSetupScope(input);
  const expectedImage = `${input.registry.replace(/\/$/, "")}/openmates-cms-setup:${input.targetTag}`;
  if (input.setup.image !== expectedImage || input.setup.status !== "exited" || input.setup.exitCode !== 0) {
    throw new Error(`--reuse-completed-setup requires cms-setup exited successfully with target image ${expectedImage}.`);
  }
  for (const service of ["cms", "cms-database", "cache", "vault"]) {
    const state = input.dependencies[service];
    if (!state || state.status !== "running" || (state.health !== undefined && state.health !== "healthy")) {
      throw new Error(`--reuse-completed-setup requires running, healthy ${service}.`);
    }
  }
}

export function imageUpdateUpArgs(baseArgs: string[], selectedServices: string[], filterRequested: boolean, reuseCompletedSetup: boolean): string[] {
  if (reuseCompletedSetup && (!filterRequested || selectedServices.length === 0)) {
    throw new Error("--reuse-completed-setup requires explicitly selected services.");
  }
  return appendSelectedServices([...baseArgs, "up", "-d", ...(reuseCompletedSetup ? ["--no-deps"] : [])], selectedServices, filterRequested);
}

function inspectReuseCompletedSetupContainer(installPath: string, withOverrides: boolean, service: string, includeStopped: boolean, installMode: "image" | "source" = "image"): ReusedSetupContainer {
  const compose = composeArgs(installPath, withOverrides, installMode, "core", false);
  const ps = spawnSync("docker", [...compose, "ps", ...(includeStopped ? ["-a"] : []), "-q", service], { cwd: installPath, encoding: "utf8", timeout: 5_000 });
  const ids = ps.status === 0 ? ps.stdout.trim().split(/\s+/).filter(Boolean) : [];
  if (ids.length !== 1) throw new Error(`--reuse-completed-setup could not identify one ${service} container.`);
  const inspect = (format: string): string => {
    const result = spawnSync("docker", ["inspect", "--format", format, ids[0]], { cwd: installPath, encoding: "utf8", timeout: 5_000 });
    if (result.status !== 0) throw new Error(`--reuse-completed-setup could not inspect ${service}.`);
    return result.stdout.trim();
  };
  const image = JSON.parse(inspect("{{json .Config.Image}}")) as string;
  const state = JSON.parse(inspect("{{json .State}}")) as { Status: string; ExitCode: number; Health?: { Status: string } };
  return { image, status: state.Status, exitCode: state.ExitCode, health: state.Health?.Status };
}

function verifyReuseCompletedSetup(installPath: string, withOverrides: boolean, input: ReuseCompletedSetupInput): void {
  validateReuseCompletedSetupScope(input);
  const setup = inspectReuseCompletedSetupContainer(installPath, withOverrides, "cms-setup", true);
  const dependencies = Object.fromEntries(["cms", "cms-database", "cache", "vault"].map((service) => [service, inspectReuseCompletedSetupContainer(installPath, withOverrides, service, false)]));
  validateReuseCompletedSetup({ ...input, setup, dependencies });
}

function verifyCoreSetupResult(installPath: string, withOverrides: boolean, installMode: "image" | "source", targetTag?: string): void {
  const setup = inspectReuseCompletedSetupContainer(installPath, withOverrides, "cms-setup", true, installMode);
  if (setup.status !== "exited" || setup.exitCode !== 0) {
    throw new Error("Target cms-setup did not exit successfully; API and email consumers remain stopped.");
  }
  if (installMode === "image") {
    const registry = (readEnvMap(installPath).OPENMATES_IMAGE_REGISTRY || DEFAULT_IMAGE_REGISTRY).replace(/\/$/, "");
    if (setup.image !== `${registry}/openmates-cms-setup:${targetTag}`) {
      throw new Error("Target cms-setup image did not match the requested tag; API and email consumers remain stopped.");
    }
  }
}

function shouldPullImages(): boolean {
  return process.env.OPENMATES_SKIP_IMAGE_PULL !== "1";
}

const CORE_NOTIFICATION_SERVICES = ["api", "task-worker", "task-scheduler"] as const;

/** A core code update must not leave old email consumers running after setup changes defaults. */
export function planCoreSetupUpdate(role: ServerRole, selectedServices: string[], filterRequested: boolean, reuseCompletedSetup = false): {
  required: boolean;
  pullOrBuildServices: string[];
  startServices: string[];
  stopServices: string[];
} {
  const required = role === "core" && (reuseCompletedSetup || !filterRequested || selectedServices.some((service) =>
    service === "cms" || service === "cms-setup" || service === "api" || service.endsWith("-worker") || service === "task-scheduler"));
  if (!required) return { required: false, pullOrBuildServices: selectedServices, startServices: selectedServices, stopServices: [] };
  const add = (services: string[], extra: readonly string[]) => [...new Set([...services, ...extra])];
  const cohort = add(selectedServices, CORE_NOTIFICATION_SERVICES);
  return {
    required: true,
    pullOrBuildServices: filterRequested ? add(cohort, reuseCompletedSetup ? [] : ["cms", "cms-setup"]) : selectedServices,
    startServices: filterRequested ? cohort.filter((service) => service !== "cms-setup") : selectedServices,
    stopServices: [...CORE_NOTIFICATION_SERVICES],
  };
}

/** The one-shot setup exit is checked before any target API or email consumer starts. */
export async function runCoreSetupUpdate(input: {
  compose: string[];
  stopServices: string[];
  upArgs: string[];
  reuseCompletedSetup: boolean;
  run: (args: string[]) => Promise<number>;
  verifySetup: () => void;
  step?: (name: string) => void;
}): Promise<void> {
  input.step?.("stop-email-consumers");
  if (await input.run([...input.compose, "stop", ...input.stopServices]) !== 0) {
    throw new Error("Could not stop old API and email consumers; setup was not started.");
  }
  if (!input.reuseCompletedSetup) {
    input.step?.("stage-cms");
    if (await input.run([...input.compose, "up", "-d", "--no-deps", "cms"]) !== 0) {
      throw new Error("Target CMS could not start; API and email consumers remain stopped.");
    }
    input.step?.("cms-setup");
    if (await input.run([...input.compose, "up", "--no-deps", "--force-recreate", "--exit-code-from", "cms-setup", "cms-setup"]) !== 0) {
      throw new Error("Target cms-setup failed; API and email consumers remain stopped. Fix setup and retry the update.");
    }
  }
  input.verifySetup();
  input.step?.("up");
  if (await input.run(input.upArgs) !== 0) {
    throw new Error("Target containers could not start; check Docker Compose and retry the update.");
  }
}

type FeatureOverrides = {
  enabled: string[];
  disabled: string[];
};

function normalizeFeatureList(items: string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const item of items) {
    const value = item.trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    normalized.push(value);
  }
  return normalized;
}

function parseListBlock(content: string, key: string): string[] {
  const match = content.match(new RegExp(`^${key}:\\n((?:[ \\t]+.*\\n?)*)`, "m"));
  if (!match) return [];
  const block = match[1] ?? "";
  return normalizeFeatureList(
    [...block.matchAll(/^\s*-\s*["']?([^"'\n#]+)["']?/gm)].map((item) => item[1] ?? ""),
  );
}

function parseFeatureOverrides(content: string): FeatureOverrides {
  const overridesMatch = content.match(/^feature_overrides:\n((?:[ \t]+.*\n?)*)/m);
  const overridesBlock = overridesMatch?.[1] ?? "";
  const enabled = parseListBlock(overridesBlock.replace(/^ {2}/gm, ""), "enabled");
  const disabled = parseListBlock(overridesBlock.replace(/^ {2}/gm, ""), "disabled");
  const legacyDisabledApps = parseListBlock(content, "disabled_apps").map((appId) =>
    appId.startsWith("app:") ? appId : `app:${appId}`,
  );
  return {
    enabled: normalizeFeatureList(enabled),
    disabled: normalizeFeatureList([...disabled, ...legacyDisabledApps]),
  };
}

function renderFeatureOverrides(overrides: FeatureOverrides): string {
  const renderList = (key: string, items: string[]) => {
    if (!items.length) return `  ${key}: []`;
    return [`  ${key}:`, ...items.map((item) => `    - "${item}"`)].join("\n");
  };
  return [
    "# Admin feature overrides. Changes require a server restart.",
    "feature_overrides:",
    renderList("enabled", overrides.enabled),
    renderList("disabled", overrides.disabled),
    "",
  ].join("\n");
}

function removeConfigBlock(content: string, key: string): string {
  return content.replace(new RegExp(`(?:^|\\n)#.*\\n${key}:\\n(?:[ \\t]+.*\\n?)*`, "m"), "\n")
    .replace(new RegExp(`^${key}:\\n(?:[ \\t]+.*\\n?)*`, "m"), "");
}

function updateFeatureOverridesContent(content: string, overrides: FeatureOverrides): string {
  let next = removeConfigBlock(content, "feature_overrides");
  next = removeConfigBlock(next, "disabled_apps");
  next = next.trimEnd();
  return `${next}\n\n${renderFeatureOverrides(overrides)}`;
}

function featureKind(featureId: string): string {
  return featureId.split(":", 1)[0] || "unknown";
}

/** Build the docker compose argument array. */
export function composeArgs(
  installPath: string,
  withOverrides: boolean,
  installMode: NonNullable<ServerConfig["installMode"]> = getInstallMode(installPath),
  role: ServerRole = "core",
  materializeCloudNoWebapp = true,
): string[] {
  const config = loadConfigForInstallPath(installPath);
  const deploymentMode = getInstallDeploymentMode(installPath, config);
  if (materializeCloudNoWebapp) ensureOfficialCloudNoWebappComposeFile(installPath, deploymentMode, role);
  const env = readEnvMap(installPath);
  const overlayPath = env.OPENMATES_CLOUD_OVERLAY_PATH || config?.openMatesCloudOverlayPath || undefined;
  const resolvedOverlayPath = overlayPath ?? defaultOpenMatesCloudOverlayPath(installPath);
  const overlayComposeFile = defaultOpenMatesCloudComposeFile(resolvedOverlayPath);
  return planDockerComposeArgs({
    openMatesPath: installPath,
    withOverrides,
    installMode,
    role,
    overrideExists: existsSync(join(installPath, COMPOSE_OVERRIDE)),
    deploymentMode,
    overlayPath,
    overlayComposeFile,
    overlayExists: deploymentMode === "official_cloud" && existsSync(resolvedOverlayPath) && existsSync(overlayComposeFile),
  });
}

/** Ensure compose interpolation has an absolute project mount path. */
function ensureGitWorkDirEnv(installPath: string): void {
  const envPath = join(installPath, ".env");
  if (!existsSync(envPath)) return;

  const content = readFileSync(envPath, "utf-8");
  const lineRegex = /^GIT_WORK_DIR=.*$/m;
  const value = `GIT_WORK_DIR=${installPath}`;

  if (lineRegex.test(content)) {
    const next = content.replace(lineRegex, value);
    if (next !== content) writeServerEnvFile(envPath, next);
    return;
  }

  const separator = content.endsWith("\n") ? "" : "\n";
  writeServerEnvFile(envPath, `${content}${separator}${value}\n`);
}

/** Check that docker is installed and the daemon is running. */
function requireDocker(): void {
  try {
    execSync("docker version", { stdio: "pipe" });
  } catch {
    throw new Error(
      "Docker is not installed or the Docker daemon is not running.\n" +
      "Install Docker: https://docs.docker.com/get-docker/\n" +
      "Start the daemon: sudo systemctl start docker",
    );
  }
}

/** Check that git is installed. */
function requireGit(): void {
  try {
    execSync("git --version", { stdio: "pipe" });
  } catch {
    throw new Error("git is not installed. Install it first: https://git-scm.com/downloads");
  }
}

function getPackageVersion(): string {
  try {
    const packageJson = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as { version?: string };
    return packageJson.version ?? "";
  } catch {
    return "";
  }
}

export function getDefaultImageTagForVersion(version: string): string {
  if (!version) return DEV_BRANCH;
  return /-(alpha|beta|rc)(\.|\d|$)/.test(version) ? `v${version}` : "stable";
}

function getDefaultImageTag(): string {
  const version = getPackageVersion();
  return getDefaultImageTagForVersion(version);
}

function defaultTemplateRefForVersion(version: string): string {
  return /-(alpha|beta|rc)(\.|\d|$)/.test(version) ? DEV_BRANCH : `v${version}`;
}

export function templateRefForImageTag(imageTag: string, packageVersion = ""): string {
  if (/^sha-[a-f0-9]{40}$/i.test(imageTag)) return imageTag.slice(4);
  if (imageTag === "stable") return MAIN_BRANCH;
  const channelTag = IMAGE_CHANNEL_TAGS[imageTag as keyof typeof IMAGE_CHANNEL_TAGS];
  if (channelTag) return channelTag;
  if (imageTag.startsWith("v")) return defaultTemplateRefForVersion(imageTag.slice(1));
  if (!imageTag && packageVersion) return defaultTemplateRefForVersion(packageVersion);
  return DEV_BRANCH;
}

export function resolveTargetImageTag(
  flags: Record<string, string | boolean>,
  currentTag: string,
  _packageVersion: string,
): { tag: string; channel?: "stable" | "dev" | "main" } {
  const imageTag = flags["image-tag"];
  const channel = flags.channel;
  if (imageTag === true) {
    throw new Error("Provide an image tag value: --image-tag <tag>.");
  }
  if (channel === true) {
    throw new Error("Provide an update channel value: --channel stable, --channel main, or --channel dev.");
  }
  if (typeof imageTag === "string" && typeof channel === "string") {
    throw new Error("Use either --image-tag or --channel, not both.");
  }

  if (typeof imageTag === "string") {
    const trimmed = imageTag.trim();
    if (!trimmed) throw new Error("--image-tag cannot be empty.");
    return { tag: trimmed };
  }

  if (typeof channel === "string") {
    const normalized = channel.trim().toLowerCase();
    const tag = IMAGE_CHANNEL_TAGS[normalized as keyof typeof IMAGE_CHANNEL_TAGS];
    if (!tag) {
      throw new Error("Unsupported update channel. Use --channel stable, --channel main, or --channel dev.");
    }
    return { tag, channel: tag };
  }

  const installedChannel = IMAGE_CHANNEL_TAGS[currentTag as keyof typeof IMAGE_CHANNEL_TAGS];
  if (installedChannel) return { tag: installedChannel, channel: installedChannel };
  return { tag: "stable", channel: "stable" };
}

function randomHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

function generateInviteCode(): string {
  const digits = Array.from(randomBytes(12), (byte) => String(byte % 10)).join("");
  return `${digits.slice(0, 4)}-${digits.slice(4, 8)}-${digits.slice(8, 12)}`;
}

function getEnvVar(content: string, name: string): string {
  const match = content.match(new RegExp(`^${name}=(.*)$`, "m"));
  return match?.[1]?.replace(/^"|"$/g, "") ?? "";
}

function setEnvVar(content: string, name: string, value: string): string {
  const line = `${name}=${value}`;
  const pattern = new RegExp(`^${name}=.*$`, "m");
  if (pattern.test(content)) {
    return content.replace(pattern, line);
  }
  const separator = content.endsWith("\n") ? "" : "\n";
  return `${content}${separator}${line}\n`;
}

/** Without OpenObserve (minimal profile) the api and workers would log failed trace exports every few seconds. */
function writeTracingEnv(installPath: string, services: readonly string[]): void {
  const envPath = join(installPath, ".env");
  writeServerEnvFile(envPath, setEnvVar(readFileSync(envPath, "utf-8"), "OTEL_TRACING_ENABLED", tracingEnvValue(services)));
}

function setEnvIfEmpty(content: string, name: string, value: string): string {
  return getEnvVar(content, name) ? content : setEnvVar(content, name, value);
}

function firstCsvValue(value: string): string {
  return value.split(",").map((item) => item.trim()).find(Boolean) ?? "";
}

function deriveSelfHostCliUrls(envContent: string): { apiUrl: string; appUrl: string } {
  return {
    apiUrl: firstCsvValue(getEnvVar(envContent, "VITE_API_URL")) || "http://127.0.0.1:8000",
    appUrl: firstCsvValue(getEnvVar(envContent, "PRODUCTION_URL")) || "http://localhost:5173",
  };
}

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to download ${url}: HTTP ${response.status}`);
  }
  return response.text();
}

function packagedTemplatePath(role: ServerRole): string {
  return join(dirname(new URL(import.meta.url).pathname), "..", "templates", ROLE_TEMPLATE_FILES[role]);
}

function packagedNoWebappTemplatePath(): string {
  return join(dirname(new URL(import.meta.url).pathname), "..", "templates", CORE_NO_WEBAPP_TEMPLATE_FILE);
}

function packagedCaddyTemplatePath(role: ServerRole): string {
  return join(dirname(new URL(import.meta.url).pathname), "..", "templates", "caddy", role, "Caddyfile");
}

function packagedCoreAlertmanagerTemplatePath(): string {
  return join(dirname(new URL(import.meta.url).pathname), "..", "templates", "core", "monitoring", "alertmanager", "alertmanager.yml");
}

export function ensureCoreAlertmanagerRuntimeFile(installPath: string): void {
  const templatePath = packagedCoreAlertmanagerTemplatePath();
  if (!existsSync(templatePath)) throw new Error(`Packaged Alertmanager config not found: ${templatePath}`);
  const runtimePath = join(installPath, CORE_ALERTMANAGER_CONFIG_FILE);
  if (fileHash(templatePath) === fileHash(runtimePath)) return;
  mkdirSync(dirname(runtimePath), { recursive: true });
  copyFileSync(templatePath, runtimePath);
}

export function ensureCorePrometheusRuntimeFiles(installPath: string): void {
  const packagedDir = join(dirname(new URL(import.meta.url).pathname), "..", "templates", "core", "monitoring", "prometheus");
  const runtimeDir = join(installPath, CORE_PROMETHEUS_CONFIG_DIR);
  for (const fileName of ["prometheus.yml", "alert_rules.yml"]) {
    const packagedPath = join(packagedDir, fileName);
    if (!existsSync(packagedPath)) throw new Error(`Packaged Prometheus file not found: ${packagedPath}`);
  }
  mkdirSync(runtimeDir, { recursive: true });
  for (const fileName of ["prometheus.yml", "alert_rules.yml"]) {
    const runtimePath = join(runtimeDir, fileName);
    if (!existsSync(runtimePath)) copyFileSync(join(packagedDir, fileName), runtimePath);
  }
}

function readOfficialCloudNoWebappComposeTemplate(): string {
  const packaged = packagedNoWebappTemplatePath();
  if (existsSync(packaged)) return readFileSync(packaged, "utf-8");
  return [
    "# backend/core/docker-compose.no-webapp.yml",
    "#",
    "# Keeps official OpenMatesCloud core runtimes backend-only while regular",
    "# self-host installs continue to start the webapp from the base compose file.",
    "",
    "services:",
    "  webapp:",
    "    profiles: [\"webapp\"]",
    "",
  ].join("\n");
}

function ensureOfficialCloudNoWebappComposeFile(
  installPath: string,
  deploymentMode: ServerDeploymentMode,
  role: ServerRole,
): void {
  if (deploymentMode !== "official_cloud" || role !== "core") return;
  const filePath = join(installPath, OFFICIAL_CLOUD_NO_WEBAPP_COMPOSE_FILE);
  if (existsSync(filePath)) return;
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, readOfficialCloudNoWebappComposeTemplate());
}

function fileHash(path: string): string | null {
  if (!existsSync(path)) return null;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export async function loadSelfHostComposeTemplate(
  templateRef: string,
  role: ServerRole,
  imageTag: string,
  packageVersion = getPackageVersion(),
): Promise<string> {
  const templateDir = process.env.OPENMATES_SELFHOST_TEMPLATE_DIR;
  if (templateDir) {
    return readFileSync(join(resolve(templateDir), ROLE_TEMPLATE_FILES[role]), "utf-8");
  }

  const packaged = packagedTemplatePath(role);
  const source = resolveTemplateSource({
    role,
    packagedTemplateExists: existsSync(packaged),
    templateUrl: process.env.OPENMATES_SELFHOST_COMPOSE_URL,
    templateRef,
    imageTag,
    packageVersion,
  });
  if (source.type === "packaged") return readFileSync(packaged, "utf-8");
  if (source.type === "url") return fetchText(source.url);
  return fetchText(`https://raw.githubusercontent.com/glowingkitty/OpenMates/${source.ref}/${source.path}`);
}

async function writeImageModeRuntimeFiles(installPath: string, imageTag: string, role: ServerRole): Promise<void> {
  const roleDir = join(installPath, "backend", role === "core" ? "core" : role);
  const vaultConfigDir = join(roleDir, "vault", "config");
  mkdirSync(vaultConfigDir, { recursive: true });
  mkdirSync(join(installPath, "config", "providers"), { recursive: true });
  writeFileSync(join(installPath, ROLE_IMAGE_COMPOSE_FILES[role]), await loadSelfHostComposeTemplate(templateRefForImageTag(imageTag, getPackageVersion()), role, imageTag));
  if (role === "core") {
    writeFileSync(join(installPath, OFFICIAL_CLOUD_NO_WEBAPP_COMPOSE_FILE), readOfficialCloudNoWebappComposeTemplate());
  }
  if (role === "core") {
    ensureCorePrometheusRuntimeFiles(installPath);
    const promtailConfigPath = join(installPath, CORE_PROMTAIL_CONFIG_FILE);
    mkdirSync(dirname(promtailConfigPath), { recursive: true });
    writeFileSync(promtailConfigPath, SELFHOST_PROMTAIL_CONFIG_TEMPLATE);
    ensureCoreAlertmanagerRuntimeFile(installPath);
  }
  writeFileSync(join(vaultConfigDir, "vault.hcl"), VAULT_CONFIG_TEMPLATE);
  ensureImageRuntimeConfig(installPath);

  const envPath = join(installPath, ".env");
  let envContent = existsSync(envPath) ? readFileSync(envPath, "utf-8") : MINIMAL_ENV_TEMPLATE;
  envContent = setEnvIfEmpty(envContent, "DATABASE_ADMIN_PASSWORD", randomHex(12));
  envContent = setEnvIfEmpty(envContent, "DATABASE_PASSWORD", randomHex(12));
  envContent = setEnvIfEmpty(envContent, "DIRECTUS_TOKEN", randomHex(32));
  envContent = setEnvIfEmpty(envContent, "DIRECTUS_SECRET", randomHex(32));
  envContent = setEnvIfEmpty(envContent, "DRAGONFLY_PASSWORD", randomHex(12));
  envContent = setEnvIfEmpty(envContent, "OPENOBSERVE_ROOT_PASSWORD", randomHex(32));
  envContent = setEnvIfEmpty(envContent, "INTERNAL_API_SHARED_TOKEN", randomHex(32));
  envContent = setEnvIfEmpty(envContent, "SELF_HOST_FIRST_INVITE_CODE", generateInviteCode());
  envContent = setEnvVar(envContent, "OPENMATES_IMAGE_TAG", imageTag);
  envContent = setEnvVar(envContent, "OPENMATES_IMAGE_REGISTRY", DEFAULT_IMAGE_REGISTRY);
  envContent = setEnvVar(envContent, "GIT_WORK_DIR", installPath);
  writeServerEnvFile(envPath, envContent.endsWith("\n") ? envContent : `${envContent}\n`);
}

function getImageTagFromEnv(installPath: string, config: ServerConfig | null): string {
  const envPath = join(installPath, ".env");
  if (existsSync(envPath)) {
    const envTag = getEnvVar(readFileSync(envPath, "utf-8"), "OPENMATES_IMAGE_TAG");
    if (envTag) return envTag;
  }
  return config?.imageTag ?? "";
}

function trailingSlashTrimmed(value: string): string {
  return value.replace(/\/+$/, "");
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function checkUrl(url: string): Promise<boolean> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), HEALTH_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
  }
}

export async function waitForServerHealth(
  installPath: string,
  role: ServerRole = "core",
  options: { checkWebApp?: boolean } = {},
): Promise<void> {
  if (role === "upload" || role === "preview") {
    const healthUrl = planServerRuntime({ role }).healthChecks[0];
    const deadline = Date.now() + UPDATE_HEALTH_TIMEOUT_MS;
    while (Date.now() < deadline) {
      if (await checkUrl(healthUrl)) return;
      await sleep(UPDATE_HEALTH_INTERVAL_MS);
    }
    throw new Error(`Updated ${role} server did not pass health checks in time. Tried ${healthUrl}.`);
  }

  const envPath = join(installPath, ".env");
  const envContent = existsSync(envPath) ? readFileSync(envPath, "utf-8") : "";
  const urls = deriveSelfHostCliUrls(envContent);
  const apiHealthUrl = `${trailingSlashTrimmed(urls.apiUrl)}/health`;
  const appUrl = trailingSlashTrimmed(urls.appUrl);
  const checkWebApp = options.checkWebApp !== false;
  const deadline = Date.now() + UPDATE_HEALTH_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const [apiOk, appOk] = await Promise.all([
      checkUrl(apiHealthUrl),
      checkWebApp ? checkUrl(appUrl) : Promise.resolve(true),
    ]);
    if (apiOk && appOk) return;
    await sleep(UPDATE_HEALTH_INTERVAL_MS);
  }

  const tried = checkWebApp ? `${apiHealthUrl} and ${appUrl}` : apiHealthUrl;
  throw new Error(
    "Updated containers started, but health checks did not pass in time. " +
    `Check 'openmates server status' and 'openmates server logs --tail 200'. Tried ${tried}.`,
  );
}

export function defaultCloneBranchForVersion(version: string): string | null {
  return /-(alpha|beta|rc)(\.|\d|$)/.test(version) ? DEV_BRANCH : null;
}

// ---------------------------------------------------------------------------
// LLM credential check
// ---------------------------------------------------------------------------

/**
 * Scan a .env file for at least one SECRET__*__API_KEY with a real value.
 * Returns true if at least one LLM provider key is configured.
 */
export function hasLlmCredentials(envPath: string): boolean {
  if (!existsSync(envPath)) return false;
  if (hasLocalAiModels(dirname(envPath))) return true;
  const content = readFileSync(envPath, "utf-8");
  for (const line of content.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("#") || !trimmed) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx);
    const value = trimmed.slice(eqIdx + 1).trim();
    if (
      LLM_PROVIDER_ENV_KEYS.has(key) &&
      value &&
      value !== "IMPORTED_TO_VAULT"
    ) {
      return true;
    }
  }
  return false;
}

function warnIfMissingLlmCredentials(installPath: string): void {
  const envPath = join(installPath, ".env");
  if (!existsSync(envPath)) {
    console.error(
      "No .env file found. Run 'openmates server install' first, or create .env from .env.example.",
    );
    return;
  }
  if (!hasLlmCredentials(envPath)) {
    console.error(
      "No LLM provider API key found in .env.\n" +
      "OpenMates will start, but AI chat/model processing will stay unavailable until you add one.\n\n" +
      "Run 'openmates server ai models add' to add a local Ollama, llama.cpp, vLLM or LM Studio model, or add at least one of these to your .env file:\n" +
      "  SECRET__OPENAI__API_KEY=sk-...\n" +
      "  SECRET__ANTHROPIC__API_KEY=sk-ant-...\n" +
      "  SECRET__GOOGLE_AI_STUDIO__API_KEY=...\n\n" +
      "After updating .env, run 'openmates server restart'.",
    );
  }
}

// ---------------------------------------------------------------------------
// Destructive operation confirmation
// ---------------------------------------------------------------------------

export async function confirmDestructive(phrase: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.question(`Type "${phrase}" to confirm: `, (answer) => {
      rl.close();
      resolve(answer.trim() === phrase);
    });
  });
}

// ---------------------------------------------------------------------------
// JSON output helper
// ---------------------------------------------------------------------------

function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

type LocalModelOverlay = {
  providers: Array<{
    provider_id: string;
    name?: string;
    description?: string;
    models: Array<Record<string, unknown>>;
  }>;
};

type LocalRuntimeKey = keyof typeof LOCAL_MODEL_RUNTIME_DEFAULTS;

function localModelsOverlayPath(installPath: string, installMode = getInstallMode(installPath)): string {
  if (installMode === "source") return join(installPath, "backend", "providers", LOCAL_AI_MODELS_FILE);
  return join(installPath, "config", "providers", LOCAL_AI_MODELS_FILE);
}

function imageBackendConfigPath(installPath: string): string {
  return join(installPath, IMAGE_RUNTIME_CONFIG_FILE);
}

function ensureImageRuntimeConfig(installPath: string): void {
  const configPath = imageBackendConfigPath(installPath);
  if (existsSync(configPath)) return;
  mkdirSync(dirname(configPath), { recursive: true });
  writeFileSync(configPath, renderFeatureOverrides({ enabled: [], disabled: [] }));
}

function readLocalModelOverlay(path: string): LocalModelOverlay {
  if (!existsSync(path)) return { providers: [] };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as LocalModelOverlay;
    return { providers: Array.isArray(parsed.providers) ? parsed.providers : [] };
  } catch (error) {
    throw new Error(
      `Could not parse ${path}. This file is managed by the OpenMates CLI and must remain JSON-compatible YAML. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

function writeLocalModelOverlay(path: string, overlay: LocalModelOverlay): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(overlay, null, 2)}\n`);
}

function hasLocalAiModels(installPath: string): boolean {
  const imagePath = join(installPath, "config", "providers", LOCAL_AI_MODELS_FILE);
  const sourcePath = join(installPath, "backend", "providers", LOCAL_AI_MODELS_FILE);
  return [imagePath, sourcePath].some((path) => {
    if (!existsSync(path)) return false;
    try {
      return readLocalModelOverlay(path).providers.some((provider) => provider.models.length > 0);
    } catch {
      return false;
    }
  });
}

function sanitizeModelId(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "") || "local-model";
}

function inferCreatorId(modelId: string): string {
  return MODEL_CREATOR_OPTIONS.find((option) => option.match?.test(modelId))?.id ?? "custom";
}

function creatorDisplayName(creatorId: string): string {
  return MODEL_CREATOR_OPTIONS.find((option) => option.id === creatorId)?.name ?? creatorId;
}

function normalizeCreatorId(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return normalized || "custom_local";
}

export function normalizeRuntimeKey(value: string): LocalRuntimeKey {
  const normalized = value.trim().toLowerCase().replace(/_/g, "-");
  if (normalized === "lmstudio" || normalized === "lm-studio") return "lm-studio";
  if (normalized === "ollama") return "ollama";
  if (normalized === "llamacpp" || normalized === "llama.cpp" || normalized === "llama-cpp" || normalized === "llama-server") return "llama-cpp";
  if (normalized === "vllm") return "vllm";
  return "custom";
}

function boolFromFlag(value: string | boolean | undefined, defaultValue = false): boolean {
  if (value === undefined) return defaultValue;
  if (value === true) return true;
  if (value === false) return false;
  const normalized = value.toLowerCase();
  return ["1", "true", "yes", "y", "on"].includes(normalized);
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}

function nowStamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function backupRoot(installPath: string): string {
  return join(installPath, "backups");
}

function roleBackupDir(installPath: string, role: ServerRole): string {
  return join(backupRoot(installPath), role);
}

function persistQuickServerTestOutcome(
  installPath: string,
  role: ServerRole,
  outcome: QuickServerTestOutcome,
): void {
  const current = readUpdateStatus(installPath, role);
  writeUpdateStatus(installPath, role, mergeQuickServerTestUpdateStatus(current, outcome));
}

function expectedServerApiUrl(
  installPath: string,
  config: ServerConfig | null,
  flags: Record<string, string | boolean>,
  allowApiUrlOverride: boolean,
): string {
  const envApiUrl = firstCsvValue(getEnvVar(readEnvContent(installPath), "VITE_API_URL"));
  return selectExpectedServerApiUrl({
    configuredApiUrl: envApiUrl || config?.apiUrl,
    explicitApiUrl: typeof flags["api-url"] === "string" ? flags["api-url"] : null,
    allowExplicitOverride: allowApiUrlOverride,
  });
}

function printQuickTestLoginGuidance(eligibility: Extract<ReturnType<typeof assessQuickServerTestEligibility>, { status: "login_required" }>): void {
  console.error("Quick server testing requires a CLI account logged into this self-hosted instance.");
  console.error("Run:");
  console.error(`  ${eligibility.loginCommand}`);
  console.error("Then run:");
  console.error(`  ${eligibility.rerunCommand}`);
}

async function promptForQuickServerTest(): Promise<boolean> {
  console.error("\nQuick server test:");
  console.error("  - Create, reload, and remove one temporary AI chat");
  console.error("  - Run math.calculate");
  console.error("  - Run one-result web.search");
  console.error("\nThese checks use your logged-in account and may consume credits.");
  const rl = createPromptInterface({ input: process.stdin, output: process.stderr });
  try {
    const answer = await rl.question("Continue with quick server test? [y/N] ");
    return ["y", "yes"].includes(answer.trim().toLowerCase());
  } finally {
    rl.close();
  }
}

async function maybeRunQuickServerTest(
  client: OpenMatesClient,
  installPath: string,
  role: ServerRole,
  config: ServerConfig | null,
  flags: Record<string, string | boolean>,
  standalone = false,
): Promise<QuickServerTestOutcome> {
  const action = decideQuickServerTestAction({
    interactive: process.stdin.isTTY === true && process.stderr.isTTY === true,
    json: flags.json === true,
    continuous: flags["continuous-update"] === true,
    skipQuickTest: flags["skip-quick-test"] === true,
    quickTest: flags["quick-test"] === true || standalone,
    confirmSpendCredits: flags["confirm-spend-credits"] === true,
    yes: flags.yes === true,
  });
  if (role !== "core") return { status: "not_run", reason: "non_core_role", checks: [] };
  if (action === "skip") {
    if (standalone) {
      throw new Error("Non-interactive quick tests require --confirm-spend-credits.");
    }
    return { status: "not_run", reason: "not_confirmed", checks: [] };
  }

  const eligibility = assessQuickServerTestEligibility({
    role,
    expectedApiUrl: expectedServerApiUrl(installPath, config, flags, standalone),
    client,
  });
  if (eligibility.status === "login_required") {
    printQuickTestLoginGuidance(eligibility);
    if (standalone || action === "run") {
      throw new Error("Log into the self-hosted instance before running quick server tests.");
    }
    return { status: "not_run", reason: eligibility.reason, checks: [] };
  }
  if (eligibility.status !== "ready") {
    return { status: "not_run", reason: eligibility.reason, checks: [] };
  }
  if (action === "prompt" && !await promptForQuickServerTest()) {
    return { status: "not_run", reason: "declined", checks: [] };
  }

  console.error("Running authenticated quick server test...");
  const result = await runQuickServerTest(client);
  if (flags.json !== true) {
    for (const check of result.checks) {
      const marker = check.status === "passed" ? "x" : "!";
      const reason = check.sanitized_reason ? ` (${check.sanitized_reason})` : "";
      console.error(`  [${marker}] ${check.id}${reason}`);
    }
  }
  return result;
}

type UpdateSourceLinks = {
  releaseUrl: string | null;
  sourceUrl: string | null;
  commitUrl: string | null;
  pullRequestUrl: string | null;
};

function targetSourceLinks(imageTag: string, templateRef: string): UpdateSourceLinks {
  const repositoryUrl = REPO_URL.replace(/\.git$/, "");
  if (imageTag.startsWith("v")) {
    return {
      releaseUrl: `${repositoryUrl}/releases/tag/${imageTag}`,
      sourceUrl: `${repositoryUrl}/tree/${imageTag}`,
      commitUrl: null,
      pullRequestUrl: null,
    };
  }
  const pullRequest = /^pr-(\d+)(?:-|$)/.exec(imageTag)?.[1];
  const revision = /^sha-([a-f0-9]{7,40})$/i.exec(imageTag)?.[1];
  return {
    releaseUrl: null,
    sourceUrl: `${repositoryUrl}/tree/${templateRef}`,
    commitUrl: revision ? `${repositoryUrl}/commit/${revision}` : null,
    pullRequestUrl: pullRequest ? `${repositoryUrl}/pull/${pullRequest}` : null,
  };
}

function installedImageLabels(input: { installPath: string; role: ServerRole; withOverrides: boolean }): Record<string, string> {
  const containerId = execFileSync(
    "docker",
    [...composeArgs(input.installPath, input.withOverrides, "image", input.role), "ps", "-q", ROLE_PROVENANCE_SERVICE[input.role]],
    { cwd: input.installPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
  if (!containerId) throw new Error("updated_container_unavailable");
  const labels = JSON.parse(execFileSync(
    "docker",
    ["inspect", "--format", "{{json .Config.Labels}}", containerId],
    { cwd: input.installPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  )) as Record<string, string> | null;
  if (labels?.["org.opencontainers.image.source"]?.trim().replace(/\.git$/, "") !== REPO_URL.replace(/\.git$/, "")) {
    throw new Error("installed_image_source_unverified");
  }
  return labels;
}

function installedImageMetadata(input: {
  installPath: string;
  role: ServerRole;
  withOverrides: boolean;
  templateRef: string;
  requestedTag: string;
}): { installedVersion: string; sourceLinks: UpdateSourceLinks } {
  const labels = installedImageLabels(input);
  const installedVersion = labels?.["org.opencontainers.image.version"]?.trim();
  if (!installedVersion) throw new Error("installed_image_version_unavailable");
  const imageSource = labels?.["org.opencontainers.image.source"]?.trim().replace(/\.git$/, "");
  if (imageSource !== REPO_URL.replace(/\.git$/, "")) throw new Error("installed_image_source_unverified");
  const sourceLinks = targetSourceLinks(installedVersion, input.templateRef);
  const revision = labels?.["org.opencontainers.image.revision"]?.trim();
  if (revision && /^[a-f0-9]{40}$/i.test(revision)) {
    sourceLinks.commitUrl = `${REPO_URL.replace(/\.git$/, "")}/commit/${revision}`;
  }
  sourceLinks.sourceUrl = imageSource;
  const requestedLinks = targetSourceLinks(input.requestedTag, input.templateRef);
  sourceLinks.pullRequestUrl = requestedLinks.pullRequestUrl;
  return { installedVersion, sourceLinks };
}

function sourceUpdateMetadata(installPath: string): { installedVersion: string; sourceLinks: UpdateSourceLinks } {
  const revision = exec("git rev-parse HEAD", installPath).trim();
  if (!/^[a-f0-9]{40}$/i.test(revision)) throw new Error("Unable to resolve the installed source revision for the completion email.");
  const remote = exec("git remote get-url origin", installPath).trim();
  if (!/^(?:https:\/\/github\.com\/glowingkitty\/OpenMates(?:\.git)?|git@github\.com:glowingkitty\/OpenMates(?:\.git)?)$/i.test(remote)) {
    throw new Error("Unable to verify canonical public source provenance for the completion email.");
  }
  const remoteRefs = exec(`git branch -r --contains ${revision}`, installPath)
    .split("\n")
    .map((value) => value.trim());
  if (!remoteRefs.some((value) => value.startsWith("origin/"))) {
    throw new Error("The installed source revision is not present on a canonical public remote branch.");
  }
  const repositoryUrl = REPO_URL.replace(/\.git$/, "");
  return {
    installedVersion: revision,
    sourceLinks: {
      releaseUrl: null,
      pullRequestUrl: null,
      commitUrl: `${repositoryUrl}/commit/${revision}`,
      sourceUrl: repositoryUrl,
    },
  };
}

function runAutomaticStorageMigration(
  installPath: string, role: ServerRole, installMode: "image" | "source",
  withOverrides: boolean,
): StorageMigrationOutcome {
  if (role !== "core") return { status: "not_applicable" };
  if (!shouldAutoInstallRuntimeMonitoringServices(process.env)) {
    return { status: "paused", reason: "inventory_refresh_service_disabled", retry_seconds: 60 };
  }
  if (!refreshStorageRuntimeInventory(installPath, role, installMode, withOverrides)) {
    return { status: "paused", reason: "runtime_inventory_refresh_unavailable", retry_seconds: 60 };
  }
  let sourceRevision: string | undefined;
  if (installMode === "source") {
    // A source build containing uncommitted code cannot be authorized by a
    // certificate for HEAD, even if the commit itself is release eligible.
    if (exec("git status --porcelain", installPath).trim()) {
      return { status: "pending", reason: "source_worktree_unverified" };
    }
    const revision = exec("git rev-parse HEAD", installPath).trim();
    if (!/^[a-f0-9]{40}$/i.test(revision)) {
      return { status: "pending", reason: "source_revision_unavailable" };
    }
    sourceRevision = revision;
  }
  const args = storageMigrationCommand(composeArgs(installPath, withOverrides, installMode, role), "auto", sourceRevision);
  const result = spawnSync("docker", args, {
    cwd: installPath, encoding: "utf8", timeout: 45_000,
    stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024,
  });
  if (result.error || result.status !== 0) {
    return { status: "paused", reason: "migration_coordinator_unavailable" };
  }
  try {
    return parseStorageMigrationOutcome(JSON.parse(result.stdout.trim()));
  } catch {
    // Only the bounded, sanitized coordinator status is exposed to callers.
  }
  return { status: "paused", reason: "migration_coordinator_response_invalid" };
}

function refreshStorageRuntimeInventory(
  installPath: string, role: ServerRole, installMode: "image" | "source", withOverrides: boolean,
): boolean {
  if (role !== "core") return true;
  if (installMode === "source" && exec("git status --porcelain", installPath).trim()) return false;
  try {
    const containers = execFileSync("docker", [...composeArgs(installPath, withOverrides, installMode, role), "ps", "--all", "-q", "api"],
      { cwd: installPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 }).trim().split(/\s+/).filter(Boolean);
    if (containers.length < 1 || containers.length > 128 || new Set(containers).size !== containers.length
        || containers.some((id) => !/^[a-f0-9]{12,64}$/.test(id))) return false;
    const cohort: unknown[] = [];
    for (const container of containers) {
      const output = execFileSync("docker", ["exec", container, "python", "/app/scripts/storage_runtime_inventory.py", "inspect"],
        { cwd: installPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15_000, maxBuffer: 64 * 1024 });
      cohort.push(JSON.parse(output.trim()));
    }
    const result = spawnSync("docker", ["exec", "-i", containers[0], "python", "/app/scripts/storage_runtime_inventory.py", "publish"],
      { cwd: installPath, encoding: "utf8", input: JSON.stringify(cohort), timeout: 45_000,
        stdio: ["pipe", "pipe", "pipe"], maxBuffer: 64 * 1024 });
    if (result.error || result.status !== 0) return false;
    const published = JSON.parse(result.stdout.trim()) as { status?: string };
    return published.status === "published";
  } catch { return false; }
}

function readStorageMigrationProgress(
  installPath: string, role: ServerRole, installMode: "image" | "source", withOverrides: boolean,
): StorageMigrationProgress {
  if (role !== "core") return { automatic: { status: "not_applicable" } };
  const result = spawnSync("docker", storageMigrationCommand(
    composeArgs(installPath, withOverrides, installMode, role), "status",
  ), { cwd: installPath, encoding: "utf8", timeout: 45_000,
       stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 });
  if (!result.error && result.status === 0) {
    try { return parseStorageMigrationProgress(JSON.parse(result.stdout.trim())); } catch { /* bounded status below */ }
  }
  return { automatic: { status: "paused", reason: "migration_coordinator_unavailable", retry_seconds: 60 } };
}

function copyIfExists(source: string, destination: string): void {
  if (!existsSync(source)) return;
  mkdirSync(dirname(destination), { recursive: true });
  cpSync(source, destination, { recursive: true, force: true });
}

function readEnvMap(installPath: string): Record<string, string> {
  const envPath = join(installPath, ".env");
  if (!existsSync(envPath)) return {};
  const values: Record<string, string> = {};
  for (const line of readFileSync(envPath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    values[trimmed.slice(0, eqIdx)] = trimmed.slice(eqIdx + 1).replace(/^"|"$/g, "");
  }
  return values;
}

function envPathForInstall(installPath: string): string {
  return join(installPath, ".env");
}

function readEnvContent(installPath: string): string {
  const envPath = envPathForInstall(installPath);
  return existsSync(envPath) ? readFileSync(envPath, "utf-8") : "";
}

function writeEnvContent(installPath: string, content: string): void {
  const envPath = envPathForInstall(installPath);
  writeServerEnvFile(envPath, content);
}

function writeDeploymentModeEnv(
  installPath: string,
  deploymentMode: ServerDeploymentMode,
  overlayPath?: string,
): { overlayPath: string | null } {
  let content = readEnvContent(installPath);
  content = setEnvVar(content, "OPENMATES_DEPLOYMENT_MODE", deploymentMode);
  if (deploymentMode === "self_host") {
    content = setEnvVar(content, "OPENMATES_CLOUD_OVERLAY_ENABLED", "false");
    content = setEnvVar(content, "OPENMATES_CLOUD_OVERLAY_PACKAGE", "");
    content = unsetEnvValue(content, "OPENMATES_CLOUD_OVERLAY_PATH");
    writeEnvContent(installPath, content);
    return { overlayPath: null };
  }

  const resolvedOverlayPath = resolve(overlayPath ?? defaultOpenMatesCloudOverlayPath(installPath));
  const overlayComposeFile = defaultOpenMatesCloudComposeFile(resolvedOverlayPath);
  if (!existsSync(resolvedOverlayPath) || !existsSync(overlayComposeFile)) {
    throw new Error(
      "OpenMatesCloud official-cloud mode requires an overlay checkout with " +
      `${overlayComposeFile}. Pass --openmatescloud-path <dir> or create the sibling OpenMatesCloud repository.`,
    );
  }

  content = setEnvVar(content, "OPENMATES_CLOUD_OVERLAY_ENABLED", "true");
  content = setEnvVar(content, "OPENMATES_CLOUD_OVERLAY_PACKAGE", "OpenMatesCloud");
  content = setEnvVar(content, "OPENMATES_CLOUD_OVERLAY_PATH", resolvedOverlayPath);
  writeEnvContent(installPath, content);
  return { overlayPath: resolvedOverlayPath };
}

function assertEnvKey(key: string | undefined): string {
  if (!key || !/^[A-Z][A-Z0-9_]*$/.test(key)) {
    throw new Error("Provide an env key such as SECRET__BRAVE__API_KEY.");
  }
  return key;
}

async function promptHiddenValue(prompt: string): Promise<string> {
  if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== "function") {
    const rl = createPromptInterface({ input: process.stdin, output: process.stderr });
    try {
      return await rl.question(prompt);
    } finally {
      rl.close();
    }
  }

  process.stderr.write(prompt);
  return await new Promise<string>((resolveValue, reject) => {
    let value = "";
    const onData = (buffer: Buffer) => {
      const char = buffer.toString("utf-8");
      if (char === "\u0003") {
        cleanup();
        reject(new Error("Input cancelled."));
        return;
      }
      if (char === "\r" || char === "\n") {
        cleanup();
        process.stderr.write("\n");
        resolveValue(value);
        return;
      }
      if (char === "\u007f" || char === "\b") {
        value = value.slice(0, -1);
        return;
      }
      value += char;
    };
    const cleanup = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
    };
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.on("data", onData);
  });
}

function requiredRuntimeEnvKeys(role: ServerRole): string[] {
  if (role === "core") {
    return [
      "DATABASE_ADMIN_EMAIL",
      "DATABASE_ADMIN_PASSWORD",
      "DATABASE_NAME",
      "DATABASE_USERNAME",
      "DATABASE_PASSWORD",
      "DIRECTUS_TOKEN",
      "DIRECTUS_SECRET",
      "DRAGONFLY_PASSWORD",
      "INTERNAL_API_SHARED_TOKEN",
    ];
  }
  if (role === "upload") {
    return ["PROD_CORE_API_URL", "PROD_INTERNAL_API_SHARED_TOKEN", "DEV_CORE_API_URL", "DEV_INTERNAL_API_SHARED_TOKEN"];
  }
  return ["PREVIEW_CORS_ORIGINS", "PREVIEW_ALLOWED_REFERERS"];
}

function missingRequiredEnvKeys(installPath: string, role: ServerRole): string[] {
  const env = readEnvMap(installPath);
  return requiredRuntimeEnvKeys(role).filter((key) => !env[key]);
}

type RuntimeSecretPreflight = SecretPreflightSummary & {
  vaultChecked: boolean;
  vaultUnavailableReason: string | null;
};

const LONG_RUNNING_SERVER_COMMANDS = new Set([
  "install",
  "start",
  "stop",
  "restart",
  "update",
  "preflight",
  "caddy",
  "backup",
  "restore",
  "reset",
  "make-admin",
  "ai",
  "uninstall",
]);

function shouldPrintServerCommandStart(
  subcommand: string,
  rest: string[],
  flags: Record<string, string | boolean>,
): boolean {
  if (flags.json === true || !LONG_RUNNING_SERVER_COMMANDS.has(subcommand)) return false;
  if (subcommand === "backup" && rest[0] === "list") return false;
  if (subcommand === "update" && rest[0] === "status") return false;
  if (subcommand === "ai" && rest[0] === "models" && (rest[1] === "list" || rest[1] === "remove")) return false;
  if (subcommand === "caddy" && (rest[0] === "status" || rest[0] === "diff")) return false;
  return true;
}

function printServerCommandStart(
  subcommand: string,
  rest: string[],
  flags: Record<string, string | boolean>,
): void {
  const command = ["server", subcommand, ...rest].join(" ");
  console.log(renderOpenMatesAsciiLogo());
  console.log("");
  console.log(`Running OpenMates ${command}...`);
  if (typeof flags.path === "string") console.log(`Path: ${resolve(flags.path)}`);
  if (typeof flags.role === "string") console.log(`Role: ${flags.role}`);
  console.log("");
}

function vaultCheckContainerForRole(role: ServerRole): string | null {
  if (role === "core") return "api";
  if (role === "upload") return "app-uploads";
  return null;
}

function readImportedVaultSecretPresence(role: ServerRole, importedSecrets: ReturnType<typeof parseSecretEnvKey>[]): {
  presence: Record<string, VaultSecretPresence>;
  checked: boolean;
  unavailableReason: string | null;
} {
  const checks = importedSecrets.filter((item): item is NonNullable<typeof item> => item !== null);
  if (checks.length === 0) return { presence: {}, checked: true, unavailableReason: null };
  const container = vaultCheckContainerForRole(role);
  if (!container) {
    return { presence: {}, checked: false, unavailableReason: `${role} role does not expose a Vault-backed app container for secret verification.` };
  }

  const script = `
import json
import os
import urllib.error
import urllib.request

checks = json.loads(os.environ["OPENMATES_SECRET_CHECKS"])
token_path = "/vault-data/api.token"
try:
    with open(token_path, "r", encoding="utf-8") as token_file:
        token = token_file.read().strip()
except Exception as exc:
    print(json.dumps({"ok": False, "reason": f"could not read {token_path}: {exc}", "presence": {}}))
    raise SystemExit(0)

presence = {}
for item in checks:
    request = urllib.request.Request(
        f"http://vault:8200/v1/{item['vaultPath']}",
        headers={"X-Vault-Token": token},
    )
    try:
        with urllib.request.urlopen(request, timeout=3) as response:
            payload = json.loads(response.read().decode("utf-8"))
        value = payload.get("data", {}).get("data", {}).get(item["vaultKey"])
        presence[item["envKey"]] = "present" if value else "missing"
    except urllib.error.HTTPError as exc:
        presence[item["envKey"]] = "missing" if exc.code == 404 else "unavailable"
    except Exception:
        presence[item["envKey"]] = "unavailable"

print(json.dumps({"ok": True, "presence": presence}))
`;

  try {
    const output = execFileSync(
      "docker",
      ["exec", "-e", `OPENMATES_SECRET_CHECKS=${JSON.stringify(checks)}`, container, "python", "-c", script],
      { encoding: "utf-8", timeout: 10_000, stdio: ["pipe", "pipe", "pipe"] },
    ).trim();
    const parsed = JSON.parse(output) as { ok?: boolean; reason?: string; presence?: Record<string, VaultSecretPresence> };
    if (parsed.ok === false) return { presence: {}, checked: false, unavailableReason: parsed.reason ?? "Vault check failed." };
    return { presence: parsed.presence ?? {}, checked: true, unavailableReason: null };
  } catch (error) {
    return {
      presence: {},
      checked: false,
      unavailableReason: `Vault check unavailable. Is the ${container} container running? ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function runtimeSecretPreflight(installPath: string, role: ServerRole): RuntimeSecretPreflight {
  const env = readEnvMap(installPath);
  const importedSecrets = Object.entries(env)
    .filter(([, value]) => value.trim() === "IMPORTED_TO_VAULT")
    .map(([envKey]) => parseSecretEnvKey(envKey))
    .filter((item): item is NonNullable<typeof item> => item !== null);
  const vault = readImportedVaultSecretPresence(role, importedSecrets);
  return {
    ...summarizeSecretPreflight({ env, vaultPresence: vault.presence }),
    vaultChecked: vault.checked,
    vaultUnavailableReason: vault.unavailableReason,
  };
}

function formatSecretPreflight(preflight: RuntimeSecretPreflight): string {
  const parts = [
    `${preflight.importedVaultPresent.length}/${preflight.importedSecretEnvKeys.length} imported verified`,
  ];
  if (preflight.importedVaultMissing.length) parts.push(`missing in Vault: ${preflight.importedVaultMissing.join(", ")}`);
  if (preflight.importedVaultUnavailable.length) parts.push(`unverified: ${preflight.importedVaultUnavailable.join(", ")}`);
  if (preflight.inlineSecretEnvKeys.length) parts.push(`inline SECRET entries: ${preflight.inlineSecretEnvKeys.length}`);
  if (preflight.emptySecretEnvKeys.length) parts.push(`empty SECRET entries: ${preflight.emptySecretEnvKeys.length}`);
  if (preflight.vaultUnavailableReason) parts.push(preflight.vaultUnavailableReason);
  return parts.join("; ");
}

function hashFile(path: string): string {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  const buffer = Buffer.allocUnsafe(CHECKSUM_BUFFER_BYTES);
  try {
    while (true) {
      const bytesRead = readSync(fd, buffer, 0, buffer.length, null);
      if (bytesRead === 0) break;
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    closeSync(fd);
  }
  return hash.digest("hex");
}

function writeChecksums(rootDir: string): void {
  const lines: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(path);
        continue;
      }
      if (entry.name === "checksums.sha256") continue;
      const relative = path.slice(rootDir.length + 1);
      lines.push(`${hashFile(path)}  ${relative}`);
    }
  };
  walk(rootDir);
  writeFileSync(join(rootDir, "checksums.sha256"), `${lines.sort().join("\n")}\n`);
}

function verifyChecksums(rootDir: string): void {
  const checksumsPath = join(rootDir, "checksums.sha256");
  if (!existsSync(checksumsPath)) throw new Error("Backup archive is missing checksums.sha256.");

  for (const line of readFileSync(checksumsPath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([a-f0-9]{64}) {2}(.+)$/);
    if (!match) throw new Error(`Invalid checksum entry: ${trimmed}`);
    const relative = match[2];
    if (relative.startsWith("/") || relative.split(/[\\/]/).includes("..")) {
      throw new Error(`Unsafe checksum path in backup archive: ${relative}`);
    }
    const filePath = join(rootDir, relative);
    if (!existsSync(filePath)) throw new Error(`Backup archive is missing checksummed file: ${relative}`);
    const actual = hashFile(filePath);
    if (actual !== match[1]) throw new Error(`Backup checksum mismatch for ${relative}.`);
  }
}

function createServerBackup(installPath: string, role: ServerRole, options: { output?: string; includeObservability?: boolean; preUpdate?: boolean } = {}): string {
  const plan = planBackup({ role, includeObservability: options.includeObservability });
  const backupDir = roleBackupDir(installPath, role);
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const archivePath = options.output
    ? resolve(options.output)
    : join(backupDir, options.preUpdate ? `latest-pre-update-${role}.tar.gz` : `openmates-${role}-${nowStamp()}.tar.gz`);
  mkdirSync(dirname(archivePath), { recursive: true, mode: 0o700 });
  const tempDir = mkdtempSync(join(backupDir, ".tmp-"));
  const env = readEnvMap(installPath);
  const manifest: {
    role: ServerRole;
    backup_format_version: number;
    created_at: string;
    cli_version: string;
    image_tag: string;
    recovery_scope: string;
    include_observability: boolean;
    contents: string[];
  } = {
    role,
    backup_format_version: BACKUP_FORMAT_VERSION,
    created_at: new Date().toISOString(),
    cli_version: getPackageVersion(),
    image_tag: getEnvVar(existsSync(join(installPath, ".env")) ? readFileSync(join(installPath, ".env"), "utf-8") : "", "OPENMATES_IMAGE_TAG"),
    recovery_scope: role === "core" ? "database-and-runtime-only" : "runtime-only",
    include_observability: false,
    contents: plan.contents.filter((content) => (
      content !== "runtime-env" || existsSync(join(installPath, ".env"))
    )).filter((content) => (
      content !== "runtime-config" || existsSync(join(installPath, "config"))
    )),
  };

  try {
    copyIfExists(join(installPath, ".env"), join(tempDir, "runtime", ".env"));
    copyIfExists(join(installPath, "config"), join(tempDir, "runtime", "config"));

    if (role === "core") {
      const databaseUser = env.DATABASE_USERNAME || "directus";
      const databaseName = env.DATABASE_NAME || "directus";
      const dumpFile = openSync(join(tempDir, "postgres.sql"), "w");
      try {
        const result = spawnSync(
          "docker",
          ["exec", "cms-database", "pg_dump", "--clean", "--if-exists", "--no-owner", "--no-privileges", "-U", databaseUser, databaseName],
          { encoding: "utf-8", stdio: ["ignore", dumpFile, "pipe"] },
        );
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(result.stderr || `pg_dump exited with status ${result.status}`);
      } catch (error) {
        throw new Error(`Postgres backup failed. Is cms-database running? ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        closeSync(dumpFile);
      }
    }

    writeFileSync(join(tempDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
    writeChecksums(tempDir);
    publishServerBackupArchive(tempDir, archivePath);
    return archivePath;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function validateExtractedServerBackup(tempDir: string, role: ServerRole): void {
  verifyChecksums(tempDir);
  const manifestPath = join(tempDir, "manifest.json");
  if (!existsSync(manifestPath)) throw new Error("Backup archive is missing manifest.json.");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf-8")) as { role?: string; backup_format_version?: number; recovery_scope?: string };
  if (manifest.role !== role) throw new Error(`Backup role '${manifest.role}' does not match requested role '${role}'.`);
  if (role === "core" && manifest.backup_format_version === BACKUP_FORMAT_VERSION && manifest.recovery_scope !== "full-core") {
    throw new Error("This backup records database and runtime state only; refusing unsafe full core restore.");
  }
}

function withValidatedServerBackup(installPath: string, role: ServerRole, file: string, useBackup: (tempDir: string) => void, tempRoot = roleBackupDir(installPath, role)): void {
  const archivePath = resolve(file);
  if (!existsSync(archivePath)) throw new Error(`Backup file not found: ${archivePath}`);
  mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
  const tempDir = mkdtempSync(join(tempRoot, ".restore-"));
  try {
    execSync(`tar -xzf ${shellQuote(archivePath)} -C ${shellQuote(tempDir)}`, { stdio: "pipe" });
    validateExtractedServerBackup(tempDir, role);
    useBackup(tempDir);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

function restoreServerBackup(installPath: string, role: ServerRole, file: string): void {
  withValidatedServerBackup(installPath, role, file, (tempDir) => {
    const env = readEnvMap(installPath);
    copyIfExists(join(tempDir, "runtime", ".env"), join(installPath, ".env"));
    copyIfExists(join(tempDir, "runtime", "config"), join(installPath, "config"));

    const postgresDump = join(tempDir, "postgres.sql");
    if (role === "core" && existsSync(postgresDump)) {
      const databaseUser = env.DATABASE_USERNAME || "directus";
      const databaseName = env.DATABASE_NAME || "directus";
      const dumpFile = openSync(postgresDump, "r");
      try {
        const result = spawnSync(
          "docker",
          ["exec", "-i", "cms-database", "psql", "-v", "ON_ERROR_STOP=1", "-U", databaseUser, databaseName],
          { encoding: "utf-8", stdio: [dumpFile, "pipe", "pipe"] },
        );
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(result.stderr || `psql exited with status ${result.status}`);
      } finally {
        closeSync(dumpFile);
      }
    }
  });
}

function restoreStopServices(
  installPath: string,
  withOverrides: boolean,
  installMode: ServerConfig["installMode"],
  role: ServerRole,
): string[] {
  if (role !== "core") return [];
  const command = ["docker", ...composeArgs(installPath, withOverrides, installMode, role), "config", "--services"]
    .map(shellQuote)
    .join(" ");
  return execSync(command, { cwd: installPath, encoding: "utf-8" })
    .split("\n")
    .map((service) => service.trim())
    .filter((service) => service && service !== "cms-database");
}

async function promptText(question: string, defaultValue = ""): Promise<string> {
  if (!process.stdin.isTTY) {
    if (defaultValue) return defaultValue;
    throw new Error(`${question} is required: pass it as a flag when running non-interactively.`);
  }
  const rl = createPromptInterface({ input: process.stdin, output: process.stderr });
  try {
    const suffix = defaultValue ? ` (${defaultValue})` : "";
    const answer = await rl.question(`${question}${suffix}: `);
    return answer.trim() || defaultValue;
  } finally {
    rl.close();
  }
}

async function promptChoice(question: string, choices: Array<{ value: string; label: string }>, defaultValue: string): Promise<string> {
  console.error(question);
  choices.forEach((choice, index) => {
    const marker = choice.value === defaultValue ? " [default]" : "";
    console.error(`  ${index + 1}. ${choice.label}${marker}`);
  });
  const answer = await promptText("Choose number or value", defaultValue);
  const numeric = Number.parseInt(answer, 10);
  if (Number.isInteger(numeric) && numeric >= 1 && numeric <= choices.length) {
    return choices[numeric - 1].value;
  }
  const direct = choices.find((choice) => choice.value === answer || choice.label.toLowerCase() === answer.toLowerCase());
  return direct?.value ?? answer;
}

/** The container-only alias resolves to host loopback for the host-side setup probe; the stored URL is unchanged. */
export function hostProbeUrl(baseUrl: string): string {
  return baseUrl.replace(/\/+$/, "").replace(/^(https?:\/\/)host\.docker\.internal(?=[:/]|$)/i, "$1127.0.0.1");
}

async function fetchLocalModelIds(baseUrl: string, apiKey: string): Promise<string[]> {
  const response = await fetch(`${hostProbeUrl(baseUrl)}/models`, {
    headers: { Authorization: `Bearer ${apiKey || "local"}` },
  });
  if (!response.ok) throw new Error(`Failed to fetch local models: HTTP ${response.status}`);
  const body = await response.json() as { data?: Array<{ id?: string }> };
  return (body.data ?? []).map((model) => model.id).filter((id): id is string => Boolean(id));
}

async function testLocalModel(baseUrl: string, apiKey: string, modelId: string, timeoutMs = 120_000): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${hostProbeUrl(baseUrl)}/chat/completions`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${apiKey || "local"}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: modelId,
        messages: [
          { role: "system", content: "Answer with only the number." },
          { role: "user", content: "1+2?" },
        ],
        stream: false,
        temperature: 0,
      }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content?.trim() ?? "";
  } finally {
    clearTimeout(timeout);
  }
}

function upsertLocalModel(path: string, providerId: string, providerName: string, model: Record<string, unknown>): void {
  const overlay = readLocalModelOverlay(path);
  let provider = overlay.providers.find((item) => item.provider_id === providerId);
  if (!provider) {
    provider = {
      provider_id: providerId,
      name: providerName,
      description: `Local self-hosted models for ${providerName}.`,
      models: [],
    };
    overlay.providers.push(provider);
  }
  const modelId = model.id;
  provider.models = provider.models.filter((existing) => existing.id !== modelId);
  provider.models.push(model);
  writeLocalModelOverlay(path, overlay);
}

function removeLocalModel(path: string, fullModelId: string): boolean {
  const [providerId, modelId] = fullModelId.split("/", 2);
  if (!providerId || !modelId) throw new Error("Use provider/model-id format.");
  const overlay = readLocalModelOverlay(path);
  const provider = overlay.providers.find((item) => item.provider_id === providerId);
  if (!provider) return false;
  const before = provider.models.length;
  provider.models = provider.models.filter((model) => model.id !== modelId);
  writeLocalModelOverlay(path, overlay);
  return provider.models.length !== before;
}

function localModelsFromOverlay(overlay: LocalModelOverlay): Array<{ providerId: string; model: Record<string, unknown> }> {
  return overlay.providers.flatMap((provider) => provider.models.map((model) => ({ providerId: provider.provider_id, model })));
}

// ---------------------------------------------------------------------------
// Subcommands
// ---------------------------------------------------------------------------

async function serverStatus(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const statusCompose = composeArgs(installPath, withOverrides, getInstallMode(installPath, config), role);
  const args = [...statusCompose, ...layoutProfileArgs(workerLayoutAvailable(installPath, statusCompose, role)), "ps"];
  const selection = lifecycleServiceSelection(role, flags, config);

  if (flags.json === true) {
    args.push("--format", "json");
  }
  if (selection.requested) args.push(...selection.services);

  if (flags.json === true) {
    const output = execFileSync("docker", args, { cwd: installPath, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
    const containers: unknown[] = [];
    if (output) {
      if (output.startsWith("[")) containers.push(...JSON.parse(output));
      else for (const line of output.split("\n")) containers.push(JSON.parse(line));
    }
    printJson({ command: "status", path: installPath, role, containers,
      storageMigration: readStorageMigrationProgress(installPath, role, getInstallMode(installPath, config), withOverrides) });
    return;
  }
  const code = await runInteractive("docker", args, installPath);
  if (code !== 0) process.exit(code);
  const migration = readStorageMigrationProgress(installPath, role, getInstallMode(installPath, config), withOverrides);
  const outcome = migration.automatic;
  console.log(`Storage migration: ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""}${outcome.retry_seconds ? `; retry in ${outcome.retry_seconds}s` : ""}`);
  if (migration.legacy_full_graph) console.log(`Legacy full graph migration: ${migration.legacy_full_graph.status} (${migration.legacy_full_graph.reason ?? "policy_pending"})`);
  if (migration.message_segments) console.log(`Message segments: ${JSON.stringify(migration.message_segments)}`);
  if (migration.message_pages) console.log(`Message pages: ${JSON.stringify(migration.message_pages)}`);
  if (migration.version_rows) console.log(`Version rows: ${JSON.stringify(migration.version_rows)}`);
}

function sourceBuildCommitSha(installPath: string): string {
  try {
    if (exec("git status --porcelain", installPath).trim()) return "";
    const revision = exec("git rev-parse HEAD", installPath).trim();
    return /^[a-f0-9]{40}$/i.test(revision) ? revision.toLowerCase() : "";
  } catch {
    // Starting custom/dirty code stays supported, without release attestation.
    return "";
  }
}

/** Source installs: create bind mount sources before Docker creates them as root. */
function ensureSourceBindDirectories(installPath: string, installMode: string, role: ServerRole): void {
  if (installMode !== "source" || role !== "core") return;
  prepareSourceBindDirectories(installPath, {
    exists: (path) => existsSync(path),
    mkdir: (path, mode) => { mkdirSync(path, { recursive: true, mode }); },
    chmod: (path, mode) => chmodSync(path, mode),
  });
}

/** `<status> <exit code>` of a service's container in this compose project, or null. */
function composeContainerState(installPath: string, compose: string[], service: string): string | null {
  const ps = spawnSync("docker", [...compose, "ps", "-a", "-q", service], { cwd: installPath, encoding: "utf8", timeout: 10_000 });
  const id = ps.status === 0 ? ps.stdout.trim().split(/\s+/).filter(Boolean)[0] : undefined;
  if (!id) return null;
  const inspect = spawnSync("docker", ["inspect", "--format", "{{.State.Status}} {{.State.ExitCode}}", id], { encoding: "utf8", timeout: 10_000 });
  return inspect.status === 0 ? inspect.stdout.trim() : null;
}

/** Wait up to `timeoutMs` for a compose service's health check to pass. */
async function waitForComposeServiceHealthy(installPath: string, compose: string[], service: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ps = spawnSync("docker", [...compose, "ps", "-q", service], { cwd: installPath, encoding: "utf8", timeout: 10_000 });
    const id = ps.status === 0 ? ps.stdout.trim().split(/\s+/).filter(Boolean)[0] : undefined;
    if (id) {
      const health = spawnSync("docker", ["inspect", "--format", "{{.State.Health.Status}}", id], { encoding: "utf8", timeout: 10_000 });
      if (health.status === 0 && health.stdout.trim() === "healthy") return true;
    }
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
  return false;
}

async function serverStart(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  ensureRuntimeMetricsDirectory(installPath);
  warnIfMissingLlmCredentials(installPath);

  let config = loadConfigForInstallPath(installPath);
  if (flags["with-overrides"] === true && !config && !loadServerConfig()) {
    // An unregistered source checkout otherwise treats --with-overrides as a
    // one-shot Compose choice. A later command from an agent worktree can then
    // recreate CMS without its host port and strand the control-plane hooks.
    await serverRegister({ path: installPath, "with-overrides": true });
    config = loadConfigForInstallPath(installPath);
  }
  const withOverrides = flags["with-overrides"] === true || config?.composeProfile === "full";
  const role = getServerRole(flags, config);
  const installMode = getInstallMode(installPath, config);
  const deploymentMode = getInstallDeploymentMode(installPath, config);
  let selection = lifecycleServiceSelection(role, flags, config);
  if (selection.requested && typeof flags["worker-mode"] === "string") {
    throw new Error("Select a worker mode on a full server start.");
  }
  const workerLayout = selection.requested ? null : resolveInstallWorkerLayout(installPath, withOverrides, installMode, role, flags, deploymentMode, true);
  if (workerLayout) selection = { services: layoutServices(workerLayout), requested: true };
  const pullArgs = [...composeArgs(installPath, withOverrides, installMode, role), "pull"];
  ensureSourceBindDirectories(installPath, installMode, role);
  const args = [...composeArgs(installPath, withOverrides, installMode, role), "up", "-d"];
  if (selection.requested) {
    pullArgs.push(...selection.services);
    args.push(...selection.services);
  }

  // Update saved profile if starting with overrides
  if (config && withOverrides && config.composeProfile !== "full") {
    saveServerConfig({ ...config, composeProfile: "full" });
  }

  console.error("Starting OpenMates server...");
  let code = 0;
  if (installMode === "image" && shouldPullImages()) {
    // Image tags are pinned per release, so images already on disk (pulled at
    // install or loaded with 'images import') are current. Starting offline must work.
    const configArgs = [...composeArgs(installPath, withOverrides, installMode, role), "config", "--images",
      ...(selection.requested ? selection.services : [])];
    if (composeImagesPresent(configArgs, installPath)) {
      console.error("All images are present; skipping download. Refresh them with: openmates server images pull");
    } else {
      code = await runInteractive("docker", pullArgs, installPath);
      if (code !== 0) process.exit(code);
    }
  }
  if (installMode === "source") {
    const buildArgs = [...composeArgs(installPath, withOverrides, installMode, role),
      "build", "--build-arg", `BUILD_COMMIT_SHA=${sourceBuildCommitSha(installPath)}`];
    if (selection.requested) buildArgs.push(...selection.services);
    console.error("Building source containers...");
    code = await runInteractive("docker", buildArgs, installPath);
    if (code !== 0) process.exit(code);
  }
  const compose = composeArgs(installPath, withOverrides, installMode, role);
  if (needsStagedFirstStart({ role, selectedServices: selection.requested ? selection.services : null, cmsSetupState: composeContainerState(installPath, compose, "cms-setup") })) {
    await runStagedFirstStart({
      compose,
      run: (stageArgs) => runInteractive("docker", stageArgs, installPath),
      waitForSetup: async () => {
        const wait = spawnSync("docker", ["wait", "cms-setup"], { cwd: installPath, encoding: "utf8" });
        return wait.status === 0 ? Number(wait.stdout.trim()) : 1;
      },
      waitForCmsHealthy: () => waitForComposeServiceHealthy(installPath, compose, "cms", 5 * 60_000),
      log: (message) => console.error(message),
    });
  }
  if (workerLayout) stopRetiredWorkers(installPath, workerLayout);
  code = await runInteractive("docker", args, installPath);
  if (code !== 0) process.exit(code);
  if (workerLayout) recordWorkerLayoutStart(installPath, workerLayout.layout, (message) => console.error(message));

  if (flags.json === true) {
    printJson({ command: "start", status: "success", path: installPath });
  } else {
    console.log("\nServer started.");
    console.log("API:     http://localhost:8000");
    if (deploymentMode === "official_cloud") {
      console.log("Web app: deployed separately for official cloud");
    } else {
      console.log("Web app: http://localhost:5173");
    }
    if (withOverrides) {
      console.log("Directus CMS: http://localhost:8055");
      console.log("Grafana:      http://localhost:3000");
    }
    console.log(renderSupportStartReminder());
  }
}

async function serverStop(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const selection = lifecycleServiceSelection(role, flags, config);
  const stopCompose = composeArgs(installPath, withOverrides, getInstallMode(installPath, config), role);
  const stopProfiles = layoutProfileArgs(!selection.requested && workerLayoutAvailable(installPath, stopCompose, role));
  const args = selection.requested
    ? [...stopCompose, "stop", ...selection.services]
    : [...stopCompose, ...stopProfiles, "down"];

  console.error("Stopping OpenMates server...");
  const code = await runInteractive("docker", args, installPath);
  if (code !== 0) process.exit(code);

  if (flags.json === true) {
    printJson({ command: "stop", status: "success", path: installPath });
  } else {
    console.log("Server stopped.");
  }
}

async function serverRestart(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  ensureRuntimeMetricsDirectory(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const installMode = getInstallMode(installPath, config);
  const selection = lifecycleServiceSelection(role, flags, config);

  await withEngineeringRuntimeOperation(
    installPath,
    flags.rebuild === true ? "product_server_rebuild" : "product_server_restart",
    selection.services,
    async () => {
      if (flags.rebuild === true) {
        if (installMode === "image") {
          throw new Error(
            "Image-mode installs use prebuilt images and cannot rebuild locally. " +
            "Run 'openmates server update' to pull newer images, or reinstall with --from-source to build from source.",
          );
        }
        // Full rebuild: down → optional cache reset → selected build → selected up
        console.error("Rebuilding OpenMates server (this may take a few minutes)...");
        const rebuildLayout = selection.requested ? null : resolveInstallWorkerLayout(installPath, withOverrides, installMode, role, flags, getInstallDeploymentMode(installPath, loadConfigForInstallPath(installPath)), false);
        const rebuildServices = rebuildLayout ? layoutServices(rebuildLayout) : selection.services;
        const rebuildFiltered = selection.requested || rebuildLayout !== null;
        const downArgs = [...composeArgs(installPath, withOverrides, installMode, role), ...layoutProfileArgs(rebuildLayout !== null), "down"];
        let code = await runInteractive("docker", downArgs, installPath);
        if (code !== 0) throw new Error(`Docker Compose down failed with exit code ${code}.`);

        if (flags["reset-cache"] === true) {
          try {
            exec("docker volume rm openmates-cache-data", installPath);
          } catch {
            // Volume may not exist — that's fine.
          }
        }

        const buildArgs = appendSelectedServices(
          [...composeArgs(installPath, withOverrides, installMode, role), "build"],
          rebuildServices,
          rebuildFiltered,
        );
        code = await runInteractive("docker", buildArgs, installPath);
        if (code !== 0) throw new Error(`Docker Compose build failed with exit code ${code}.`);

        const upArgs = appendSelectedServices(
          [...composeArgs(installPath, withOverrides, installMode, role), "up", "-d"],
          rebuildServices,
          rebuildFiltered,
        );
        code = await runInteractive("docker", upArgs, installPath);
        if (code !== 0) throw new Error(`Docker Compose up failed with exit code ${code}.`);
      } else {
        // Graceful restart (no rebuild)
        console.error("Restarting OpenMates server...");
        const restartCompose = composeArgs(installPath, withOverrides, installMode, role);
        const args = [...restartCompose, ...layoutProfileArgs(!selection.requested && workerLayoutAvailable(installPath, restartCompose, role)), "restart"];
        if (selection.requested) args.push(...selection.services);
        const code = await runInteractive("docker", args, installPath);
        if (code !== 0) throw new Error(`Docker Compose restart failed with exit code ${code}.`);
      }
    },
  );

  if (flags.json === true) {
    printJson({ command: "restart", status: "success", path: installPath, rebuild: flags.rebuild === true });
  } else {
    console.log("Server restarted.");
  }
}

async function serverLogs(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const selection = lifecycleServiceSelection(role, flags, config);
  const args = [...composeArgs(installPath, withOverrides, getInstallMode(installPath, config), role), "logs"];

  if (flags.follow === true || flags.f === true) {
    args.push("--follow");
  }

  args.push(...planServerLogRangeArgs(flags));

  const container = flags.container;
  if (typeof container === "string" && !hasServiceFilter(flags)) {
    args.push(container);
  } else if (selection.requested) {
    args.push(...selection.services);
  }

  const code = await runInteractive("docker", args, installPath);
  if (code !== 0) process.exit(code);
}

async function serverRegister(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  requireGit();
  const installPath = resolveServerPath(
    typeof flags.path === "string" ? flags : { ...flags, path: process.cwd() },
  );
  const envPath = join(installPath, ".env");
  if (!existsSync(join(installPath, SOURCE_COMPOSE_FILE))) {
    throw new Error(`Source Compose file not found: ${join(installPath, SOURCE_COMPOSE_FILE)}`);
  }
  if (!existsSync(envPath)) {
    throw new Error(`Runtime env file not found: ${envPath}`);
  }

  const gitRoot = resolve(exec("git rev-parse --show-toplevel", installPath));
  if (gitRoot !== installPath) {
    throw new Error(`--path must point to the OpenMates Git checkout root (${gitRoot}).`);
  }

  const existing = loadServerConfig();
  if (existing?.installPath && resolve(existing.installPath) !== installPath && flags.yes !== true) {
    throw new Error(
      `Another server is registered at ${existing.installPath}. ` +
      "Rerun with --yes to replace the local CLI registration; no server data will be changed.",
    );
  }

  const role = getServerRole(flags, null);
  const profile = getCoreProfile(flags, null);
  const deploymentFlagSpecified = flags["official-cloud"] === true || typeof flags["deployment-mode"] === "string";
  const deploymentMode = deploymentFlagSpecified
    ? getServerDeploymentMode(flags, null)
    : getInstallDeploymentMode(installPath, null);
  if (deploymentMode === "official_cloud" && role !== "core") {
    throw new Error("Official-cloud overlay registration is only supported for the core server role.");
  }
  const overlayPath = getOpenMatesCloudOverlayPath(flags, null)
    ?? readEnvMap(installPath).OPENMATES_CLOUD_OVERLAY_PATH
    ?? defaultOpenMatesCloudOverlayPath(installPath);
  const overlayComposeFile = defaultOpenMatesCloudComposeFile(overlayPath);
  if (deploymentMode === "official_cloud" && (!existsSync(overlayPath) || !existsSync(overlayComposeFile))) {
    throw new Error(`OpenMatesCloud overlay path is required for official-cloud mode: ${overlayPath}`);
  }

  const runtimePlan = planServerRuntime({
    role,
    profile,
    withAlerts: flags["with-alerts"] === true,
    includeWebapp: deploymentMode !== "official_cloud",
  });
  const defaultServices = hasServiceFilter(flags)
    ? selectedComposeServices(role, flags)
    : runtimePlan.defaultServices;
  const cliUrls = deriveSelfHostCliUrls(readFileSync(envPath, "utf-8"));
  const config: ServerConfig = {
    installPath,
    installedAt: existing?.installPath === installPath ? existing.installedAt : Date.now(),
    composeProfile: flags["with-overrides"] === true ? "full" : "core",
    serverRole: role,
    serverProfile: profile,
    defaultServices,
    composeFiles: [SOURCE_COMPOSE_FILE],
    installMode: "source",
    sourceStrategy: "working_tree",
    deploymentMode,
    openMatesCloudOverlayPath: deploymentMode === "official_cloud" ? overlayPath : undefined,
    ...cliUrls,
  };
  saveServerConfig(config);

  if (flags.json === true) {
    printJson({ command: "register", status: "success", ...config });
  } else {
    console.log(`Registered existing OpenMates checkout at ${installPath}.`);
    console.log("Mode: source (current working tree; Git is never pulled automatically)");
    console.log(`Deployment: ${deploymentMode === "official_cloud" ? "official cloud backend" : "self-host"}`);
    console.log(`Services: ${defaultServices.join(", ")}`);
  }
}


// ---------------------------------------------------------------------------
// Installation preparation: OpenRouter key, image pull/export/import, ready check
// ---------------------------------------------------------------------------

function isInteractiveInstall(flags: Record<string, string | boolean>): boolean {
  return process.stdin.isTTY === true && process.stderr.isTTY === true && flags.yes !== true && flags.json !== true;
}

/**
 * Validate an OpenRouter key against the API. Returns the key to save, or null
 * when it is invalid/skipped. Interactive callers get up to three tries.
 */
async function acquireOpenRouterKey(initial: string | undefined, interactive: boolean): Promise<string | null> {
  let candidate = initial?.trim() || "";
  const maxAttempts = interactive ? 3 : 1;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (!candidate) {
      if (!interactive) return null;
      candidate = (await promptHiddenValue("Paste your OpenRouter API key (hidden, empty to skip): ")).trim();
      if (!candidate) return null;
    }
    const check = await validateOpenRouterKey(candidate);
    console.error(describeOpenRouterKeyCheck(check));
    if (check.state !== "invalid") return candidate;
    candidate = "";
    if (attempt < maxAttempts) console.error("Please try again.");
  }
  return null;
}

function saveOpenRouterKey(installPath: string, key: string): void {
  writeEnvContent(installPath, upsertEnvValue(readEnvContent(installPath), OPENROUTER_KEY_ENV, key));
  chmodSync(envPathForInstall(installPath), 0o600);
  console.error(`Saved the OpenRouter key to ${envPathForInstall(installPath)} (permissions 600).`);
}

const OPENROUTER_ADD_LATER = "Add it later with: openmates server ai key openrouter (or 'openmates server ai key openmates' to use an OpenMates API key)";

/** Install-time OpenRouter step. Returns true when a key is saved. */
async function setupOpenRouterKeyDuringInstall(installPath: string, flags: Record<string, string | boolean>): Promise<boolean> {
  if (flags["skip-openrouter"] === true) {
    console.error(`Skipping OpenRouter key. ${OPENROUTER_ADD_LATER}`);
    return false;
  }
  const interactive = isInteractiveInstall(flags);
  const provided = typeof flags["openrouter-key"] === "string" ? flags["openrouter-key"] : process.env.OPENMATES_OPENROUTER_API_KEY;
  if (!provided && interactive) {
    console.error("\nOpenMates needs at least one AI provider key. An OpenRouter key alone covers every AI step.");
    const answer = (await promptText("Do you already have an OpenRouter account? [y/N]")).toLowerCase();
    if (!answer.startsWith("y")) {
      console.error("\n  1. Sign up at https://openrouter.ai");
      console.error("  2. Create a key at https://openrouter.ai/keys");
      console.error("  3. Add credits at https://openrouter.ai/settings/credits (a few euros are enough to try OpenMates)\n");
    }
  }
  const key = await acquireOpenRouterKey(provided, interactive);
  if (!key) {
    console.error(`No OpenRouter key saved. ${OPENROUTER_ADD_LATER}`);
    return false;
  }
  saveOpenRouterKey(installPath, key);
  return true;
}

function installComposeContext(installPath: string, flags: Record<string, string | boolean>) {
  const config = loadConfigForInstallPath(installPath);
  const withOverrides = flags["with-overrides"] === true || config?.composeProfile === "full";
  const role = getServerRole(flags, config);
  const installMode = getInstallMode(installPath, config);
  const selection = lifecycleServiceSelection(role, flags, config);
  return {
    installMode,
    base: composeArgs(installPath, withOverrides, installMode, role),
    services: selection.requested ? selection.services : [],
  };
}

function listInstalledImages(installPath: string, flags: Record<string, string | boolean>): string[] {
  const ctx = installComposeContext(installPath, flags);
  const output = execFileSync("docker", [...ctx.base, "config", "--images", ...ctx.services], {
    cwd: installPath,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return parseComposeImages(output);
}

/** True when every image the given 'compose config --images' call lists is already on disk. */
function composeImagesPresent(configArgs: string[], installPath: string): boolean {
  const listed = spawnSync("docker", configArgs, { cwd: installPath, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
  if (listed.status !== 0) return false;
  const images = parseComposeImages(listed.stdout);
  return images.length > 0 && images.every(isImagePresent);
}

function isImagePresent(image: string): boolean {
  return spawnSync("docker", ["image", "inspect", image], { stdio: "ignore" }).status === 0;
}

/** Pull all images of the selected services with Compose progress visible. Returns success. */
async function pullInstalledImages(installPath: string, flags: Record<string, string | boolean>): Promise<boolean> {
  const ctx = installComposeContext(installPath, flags);
  if (ctx.installMode !== "image") {
    console.error("Source install: images are built on 'openmates server start', nothing to pull.");
    return true;
  }
  console.error("\nDownloading OpenMates images (about 11 GB, this takes a while) ...");
  const code = await runInteractive("docker", [...ctx.base, "pull", ...ctx.services], installPath);
  if (code !== 0) {
    console.error("\nImage download did not finish (network or disk problem). Already downloaded layers are kept.");
    console.error("Run 'openmates server images pull' to resume.");
    return false;
  }
  console.error("Images downloaded.");
  return true;
}

function collectReadyCheck(installPath: string, flags: Record<string, string | boolean>) {
  let dockerRunning = true;
  try {
    execSync("docker version", { stdio: "pipe" });
  } catch {
    dockerRunning = false;
  }
  let imagesPresent: number | null = null;
  let imagesRequired: number | null = null;
  if (dockerRunning && installComposeContext(installPath, flags).installMode === "image") {
    try {
      const images = listInstalledImages(installPath, flags);
      imagesRequired = images.length;
      imagesPresent = images.filter(isImagePresent).length;
    } catch (error) {
      console.error(`Could not list the required images: ${error instanceof Error ? error.message : String(error)}`);
      imagesRequired = 0;
      imagesPresent = null;
    }
  }
  const content = readEnvContent(installPath);
  return renderReadyCheck({
    dockerRunning,
    imagesPresent,
    imagesRequired: imagesPresent === null ? null : imagesRequired,
    openRouterKeySet: getEnvVar(content, OPENROUTER_KEY_ENV).trim().length > 0,
    inviteCode: getEnvVar(content, "SELF_HOST_FIRST_INVITE_CODE") || undefined,
    missingChatWorkers: missingChatAnswerWorkers(installPath),
  });
}

/** Chat-answering workers the installed core Compose files do not define (empty when unknown). */
function missingChatAnswerWorkers(installPath: string): string[] {
  const config = loadServerConfig();
  if (!config || resolve(config.installPath) !== resolve(installPath) || (config.serverRole ?? "core") !== "core") return [];
  const texts = (config.composeFiles ?? [])
    .map((file) => join(config.installPath, file))
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file, "utf-8"));
  if (!texts.length) return [];
  return missingChatServices(composeDefinedServices(texts));
}

function printReadyCheck(installPath: string, flags: Record<string, string | boolean>): boolean {
  const result = collectReadyCheck(installPath, flags);
  console.log(`\n${result.lines.join("\n")}`);
  return result.ready;
}

async function serverCheck(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  if (flags.json === true) {
    const result = collectReadyCheck(installPath, flags);
    printJson({ command: "check", ready: result.ready, lines: result.lines });
    if (!result.ready) process.exitCode = 1;
    return;
  }
  if (!printReadyCheck(installPath, flags)) process.exitCode = 1;
}

async function serverImages(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const action = rest[0];
  const installPath = resolveServerPath(flags);
  requireDocker();
  if (action === "pull") {
    if (!(await pullInstalledImages(installPath, flags))) process.exit(1);
    printReadyCheck(installPath, flags);
    return;
  }
  if (action === "export") {
    const output = resolve(typeof flags.output === "string" ? flags.output : "openmates-images.tar");
    const images = listInstalledImages(installPath, flags);
    const missing = images.filter((image) => !isImagePresent(image));
    if (missing.length) {
      throw new Error(`${missing.length} image(s) are not downloaded yet. Run 'openmates server images pull' first.`);
    }
    console.error(`Exporting ${images.length} images to ${output} (this takes a while) ...`);
    const code = await runInteractive("docker", ["save", "-o", output, ...images], installPath);
    if (code !== 0) throw new Error("docker save failed.");
    const sizeGb = statSync(output).size / 1024 ** 3;
    console.log(`Exported ${images.length} images to ${output} (${sizeGb.toFixed(1)} GB).`);
    console.log("On the target machine run: openmates server images import <file>");
    return;
  }
  if (action === "import") {
    const file = rest[1];
    if (!file) throw new Error("Usage: openmates server images import <file>");
    const path = resolve(file);
    if (!existsSync(path)) throw new Error(`Image archive not found: ${path}`);
    console.error(`Loading images from ${path} ...`);
    const code = await runInteractive("docker", ["load", "-i", path], installPath);
    if (code !== 0) throw new Error("docker load failed.");
    printReadyCheck(installPath, flags);
    return;
  }
  throw new Error("Usage: openmates server images pull|export [--output openmates-images.tar]|import <file>");
}

const AI_KEY_USAGE =
  "Usage: openmates server ai key <openrouter|openmates> [--key <key>] [--path <install>] [--no-wait] [--json]";

/** Run the backend status helper inside the api container; returns null when the server is not running. */
function readCloudKeyStatus(installPath: string, flags: Record<string, string | boolean>): CloudKeyStatus | null {
  const ctx = installComposeContext(installPath, flags);
  const result = spawnSync(
    "docker",
    [...ctx.base, "exec", "-T", "api", "python", "-m", "backend.shared.providers.openmates_cloud.status"],
    { cwd: installPath, encoding: "utf-8", timeout: 60_000 },
  );
  if (result.error || result.status !== 0) return null;
  return parseCloudKeyStatus(result.stdout ?? "");
}

async function serverAiKeyOpenMates(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const interactive = process.stdin.isTTY === true && process.stderr.isTTY === true && flags.json !== true;
  let key = (typeof flags.key === "string" ? flags.key : process.env.OPENMATES_CLOUD_API_KEY ?? "").trim();
  if (!key) {
    if (!interactive) throw new Error("Pass --key <key> or set OPENMATES_CLOUD_API_KEY when running non-interactively.");
    key = (await promptHiddenValue("Paste your OpenMates API key (hidden): ")).trim();
  }
  if (!isOpenMatesApiKey(key)) {
    throw new Error("That is not an OpenMates API key. Keys start with 'sk-api-'; create one in openmates.org > Settings > Developers > API keys.");
  }
  writeEnvContent(installPath, upsertEnvValue(readEnvContent(installPath), OPENMATES_CLOUD_KEY_ENV, cloudKeyBearerPart(key)));
  chmodSync(envPathForInstall(installPath), 0o600);
  const json = flags.json === true;
  let running = false;
  try {
    const ctx = installComposeContext(installPath, flags);
    running = execFileSync("docker", [...ctx.base, "ps", "-q"], { cwd: installPath, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim().length > 0;
  } catch {
    running = false;
  }
  if (!json) {
    console.log(OPENMATES_CLOUD_SAVED_TEXT);
    console.error(`Saved to ${envPathForInstall(installPath)} (permissions 600).`);
  }
  // The running api container reads the key only after a restart, so a status
  // poll can only report once the server was restarted with the new key.
  let status: CloudKeyStatus | null = null;
  if (running) {
    status = readCloudKeyStatus(installPath, flags);
    if (!json && (!status || status.state === "not_configured")) {
      console.log("Server is running: apply the key with 'openmates server start' (restart keeps the old settings), then run 'openmates server ai status'.");
    }
  } else if (!json) {
    console.log("Key saved. It is used at the next 'openmates server start'.");
  }
  if (status && status.state !== "not_configured" && flags["no-wait"] !== true && !json) {
    console.log(OPENMATES_CLOUD_APPROVE_TEXT);
    const deadline = Date.now() + 10 * 60_000;
    while (status && status.state === "device_not_approved" && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5000));
      status = readCloudKeyStatus(installPath, flags);
    }
    if (status?.state === "ok") console.log(`Approved. Balance: ${status.credits ?? 0} credits.`);
    else if (status) console.log(formatCloudKeyStatus(status, []).slice(0, -1).join("\n"));
  }
  if (json) {
    printJson({ command: "server ai key openmates", status: "success", restartRequired: running, cloud: status });
  }
}

async function serverAiStatus(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const status = readCloudKeyStatus(installPath, flags);
  if (!status) throw new Error("Could not read the status: the api container is not running. Start it with 'openmates server start'.");
  const local = listLocalProviderKeys(readEnvContent(installPath), LLM_PROVIDER_ENV_KEYS);
  if (flags.json === true) {
    printJson({ command: "server ai status", status: "success", cloud: status, localProviderKeys: local });
    return;
  }
  for (const line of formatCloudKeyStatus(status, local)) console.log(line);
}

async function serverAiKey(args: string[], flags: Record<string, string | boolean>): Promise<void> {
  if (args[0] === "openmates") return serverAiKeyOpenMates(flags);
  if (args[0] !== "openrouter") throw new Error(AI_KEY_USAGE);
  const installPath = resolveServerPath(flags);
  const interactive = process.stdin.isTTY === true && process.stderr.isTTY === true;
  const provided = typeof flags.key === "string" ? flags.key : process.env.OPENMATES_OPENROUTER_API_KEY;
  if (!provided && !interactive) throw new Error("Pass --key <key> when running non-interactively.");
  const key = await acquireOpenRouterKey(provided, interactive);
  if (!key) throw new Error("No valid OpenRouter key saved. Create one at https://openrouter.ai/keys");
  saveOpenRouterKey(installPath, key);
  let running = false;
  try {
    const ctx = installComposeContext(installPath, flags);
    running = execFileSync("docker", [...ctx.base, "ps", "-q"], { cwd: installPath, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim().length > 0;
  } catch {
    running = false;
  }
  if (flags.json === true) {
    printJson({ command: "server ai key openrouter", status: "success", restartRequired: running });
    return;
  }
  console.log(running ? "Server is running: apply the key with 'openmates server start' (restart keeps the old settings)." : "Key saved. It is used at the next 'openmates server start'.");
}

async function serverInstall(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = typeof flags.path === "string" ? resolve(flags.path) : DEFAULT_INSTALL_PATH;
  const sourcePath = typeof flags["source-path"] === "string" ? resolve(flags["source-path"]) : null;
  const fromSource = flags["from-source"] === true || sourcePath !== null;
  const role = getServerRole(flags, null);
  const profile = getCoreProfile(flags, null);
  const deploymentMode = getServerDeploymentMode(flags, null);
  const requestedOverlayPath = getOpenMatesCloudOverlayPath(flags, null);
  if (deploymentMode === "official_cloud" && role !== "core") {
    throw new Error("Official-cloud overlay installs are only supported for the core server role.");
  }
  const runtimePlan = planServerRuntime({
    role,
    profile,
    withAlerts: flags["with-alerts"] === true,
    includeWebapp: deploymentMode !== "official_cloud",
  });

  // Check if already installed
  if (existsSync(join(installPath, SOURCE_COMPOSE_FILE)) || Object.values(ROLE_IMAGE_COMPOSE_FILES).some((composeFile) => existsSync(join(installPath, composeFile)))) {
    console.error(`OpenMates already exists at ${installPath}.`);
    console.error("Use 'openmates server update' to update, or choose a different --path.");
    process.exit(1);
  }

  if (!fromSource) {
    requireDocker();
    mkdirSync(installPath, { recursive: true });
    ensureRuntimeMetricsDirectory(installPath);

    // Copy custom .env if provided before generated defaults are filled in.
    if (typeof flags["env-path"] === "string") {
      const envSource = resolve(flags["env-path"]);
      if (!existsSync(envSource)) {
        throw new Error(`Env file not found: ${envSource}`);
      }
      writeServerEnvFile(join(installPath, ".env"), readFileSync(envSource, "utf8"));
      console.error(`Copied ${envSource} to ${installPath}/.env`);
    }

    const requestedImageTag = typeof flags["image-tag"] === "string" ? flags["image-tag"] : getDefaultImageTag();
    const imageTag = requestedImageTag === "stable" ? await resolveStableImageTag() : requestedImageTag;
    console.error(`Preparing OpenMates image-mode install at ${installPath}...`);
    await writeImageModeRuntimeFiles(installPath, imageTag, role);
    const overlay = writeDeploymentModeEnv(installPath, deploymentMode, requestedOverlayPath);
    writeTracingEnv(installPath, runtimePlan.defaultServices);
    const cliUrls = deriveSelfHostCliUrls(readFileSync(join(installPath, ".env"), "utf-8"));
    try {
      exec("docker network create openmates", installPath);
    } catch {
      // Network already exists.
    }

    saveServerConfig({
      installPath,
      installedAt: Date.now(),
      composeProfile: role === "core" ? "core" : "core",
      serverRole: role,
      serverProfile: profile,
      defaultServices: runtimePlan.defaultServices,
      composeFiles: runtimePlan.composeFiles,
      installMode: "image",
      deploymentMode,
      openMatesCloudOverlayPath: overlay.overlayPath ?? undefined,
      imageTag,
      imageChannel: requestedImageTag === "stable" ? "stable" : undefined,
      ...cliUrls,
    });
    try {
      await autoInstallRuntimeMonitoringServices(installPath, role);
    } catch (error) {
      throw new Error(`Server files were installed but runtime monitoring service installation failed: ${error instanceof Error ? error.message : String(error)}`);
    }

    const openRouterKeySaved = await setupOpenRouterKeyDuringInstall(installPath, flags);
    let imagesPulled = false;
    if (flags["no-pull"] === true || !shouldPullImages()) {
      console.error("Skipping image download. Run 'openmates server images pull' before you start OpenMates.");
    } else {
      imagesPulled = await pullInstalledImages(installPath, flags);
    }

    if (flags.json === true) {
      printJson({ command: "install", status: "success", path: installPath, mode: "image", imageTag, openRouterKeySaved, imagesPulled });
    } else {
      const firstInvite = getEnvVar(readFileSync(join(installPath, ".env"), "utf-8"), "SELF_HOST_FIRST_INVITE_CODE");
      console.log(`\nOpenMates installed at ${installPath}`);
      console.log(`Mode: image (${DEFAULT_IMAGE_REGISTRY}, tag ${imageTag})`);
      console.log(`Deployment: ${deploymentMode === "official_cloud" ? "official cloud overlay" : "self-host core"}`);
      console.log("\nNext steps:");
      console.log("  1. Run: openmates server start");
      console.log("  2. Open http://localhost:5173");
      if (firstInvite) console.log(`  3. Sign up with invite code: ${firstInvite}`);
      console.log("  4. After signup, make yourself admin: openmates server make-admin your@email.com");
      console.log(`\nCLI default API: ${cliUrls.apiUrl}`);
      if (!openRouterKeySaved) {
        console.log("\nOptional: edit .env first to add LLM provider API keys. Source builds are available with --from-source.");
      }
      printReadyCheck(installPath, flags);
    }
    return;
  }

  requireGit();

  // Clone the repository. CI can pass --source-path to test the checked-out branch
  // instead of whatever is currently published on the default remote branch.
  const cloneSource = sourcePath ?? REPO_URL;
  const cloneBranch = sourcePath ? null : defaultCloneBranchForVersion(getPackageVersion());
  const cloneArgs = ["clone"];
  if (cloneBranch) {
    cloneArgs.push("--branch", cloneBranch);
  }
  cloneArgs.push(cloneSource, installPath);
  console.error(`Cloning OpenMates from ${cloneSource} to ${installPath}...`);
  if (cloneBranch) {
    console.error(`Using ${cloneBranch} branch for this prerelease CLI.`);
  }
  const cloneCode = await runInteractive(
    "git",
    cloneArgs,
    process.cwd(),
  );
  if (cloneCode !== 0) {
    throw new Error("Failed to clone the OpenMates repository.");
  }
  ensureRuntimeMetricsDirectory(installPath);

  // Copy custom .env if provided
  if (typeof flags["env-path"] === "string") {
    const envSource = resolve(flags["env-path"]);
    if (!existsSync(envSource)) {
      throw new Error(`Env file not found: ${envSource}`);
    }
    writeServerEnvFile(join(installPath, ".env"), readFileSync(envSource, "utf8"));
    console.error(`Copied ${envSource} to ${installPath}/.env`);
  }

  const translationResult = ensureSourceInstallTranslations(installPath, sourcePath);
  if (translationResult.status === "copied") {
    console.error(`Prepared ${translationResult.copiedFiles} generated locale JSON files for source install.`);
  } else if (translationResult.status === "built") {
    console.error("Generated locale JSON files for source install.");
  }

  // Run setup.sh
  console.error("\nRunning setup script...");
  const setupCode = await runInteractive(
    "bash",
    ["setup.sh"],
    installPath,
  );
  if (setupCode !== 0) {
    console.error("Setup script failed. Check the output above for details.");
    process.exit(setupCode);
  }

  // Save config
  const envPath = join(installPath, ".env");
  const overlay = writeDeploymentModeEnv(installPath, deploymentMode, requestedOverlayPath);
  if (existsSync(envPath)) writeTracingEnv(installPath, runtimePlan.defaultServices);
  const cliUrls = deriveSelfHostCliUrls(existsSync(envPath) ? readFileSync(envPath, "utf-8") : "");
  saveServerConfig({
    installPath,
    installedAt: Date.now(),
    composeProfile: "core",
    serverRole: role,
    serverProfile: profile,
    defaultServices: runtimePlan.defaultServices,
    composeFiles: runtimePlan.composeFiles,
      installMode: "source",
      sourceStrategy: "managed_clone",
      deploymentMode,
    openMatesCloudOverlayPath: overlay.overlayPath ?? undefined,
    ...cliUrls,
  });
  try {
    await autoInstallRuntimeMonitoringServices(installPath, role);
  } catch (error) {
    throw new Error(`Server files were installed but runtime monitoring service installation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  if (flags.json === true) {
    printJson({ command: "install", status: "success", path: installPath, mode: "source" });
  } else {
    console.log(`\nOpenMates installed at ${installPath}`);
    console.log(`Deployment: ${deploymentMode === "official_cloud" ? "official cloud overlay" : "self-host core"}`);
    console.log("\nNext steps:");
    console.log("  1. Run: openmates server start");
    console.log("  2. Open http://localhost:5173");
    console.log("  3. After signup, make yourself admin: openmates server make-admin your@email.com");
    console.log(`\nCLI default API: ${cliUrls.apiUrl}`);
    console.log("\nOptional: edit .env first to add LLM provider API keys. Without keys, the web app and backend still start, but AI model processing is unavailable.");
  }
}

async function installContinuousUpdateService(flags: Record<string, string | boolean>): Promise<void> {
  const config = loadServerConfig();
  const role = getServerRole(flags, config);
  const channel = typeof flags.channel === "string" ? flags.channel : config?.imageChannel ?? "stable";
  const window = typeof flags.window === "string" ? flags.window : "02:00-04:00 UTC";
  const plan = planContinuousUpdateService({ role, channel, window });
  const servicePath = join("/etc", "systemd", "system", plan.serviceName);
  const timerPath = join("/etc", "systemd", "system", plan.timerName);

  if (flags["dry-run"] === true || flags.json === true) {
    printJson({ command: "update install-service", status: "planned", role, servicePath, timerPath, unit: plan.unit, timer: plan.timer });
    return;
  }

  try {
    writeFileSync(servicePath, plan.unit, { mode: 0o644 });
    writeFileSync(timerPath, plan.timer, { mode: 0o644 });
    execSync("systemctl daemon-reload", { stdio: "pipe" });
    execSync(`systemctl enable --now ${shellQuote(plan.timerName)}`, { stdio: "pipe" });
  } catch (error) {
    throw new Error(
      `Could not install systemd updater. Run with sudo or use --dry-run to inspect generated units. ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  console.log(`Installed ${plan.timerName}.`);
}

type RuntimeVerifierOutput = {
  status: "passed" | "failed";
  role: ServerRole;
  completed_at: number;
  checks: Array<RuntimeCheckResult & { required: boolean; duration_ms: number; sanitized_reason?: string; failure_class?: string }>;
  restoreCommand?: string | null;
  restoreStatus?: "available" | "restore_unavailable";
};

function inspectCmsCacheConsistency(
  installPath: string,
  withOverrides: boolean,
  installMode: NonNullable<ServerConfig["installMode"]>,
): RuntimeVerifierOutput["checks"][number] {
  const composeResult = spawnSync(
    "docker",
    [...composeArgs(installPath, withOverrides, installMode, "core"), "ps", "-q", "cms"],
    { cwd: installPath, encoding: "utf-8", timeout: 5_000 },
  );
  const containerIds = composeResult.status === 0 ? composeResult.stdout.trim().split(/\s+/).filter(Boolean) : [];
  const containerId = containerIds.length === 1 ? containerIds[0] : undefined;
  if (!containerId) {
    return evaluateCmsCacheConsistency({ containerFound: false, inspectionSucceeded: false, filteredEnvironment: "" });
  }
  const inspectResult = spawnSync(
    "docker",
    ["inspect", "--format", CMS_CACHE_INSPECT_FORMAT, containerId],
    { cwd: installPath, encoding: "utf-8", timeout: 5_000 },
  );
  return evaluateCmsCacheConsistency({
    containerFound: true,
    inspectionSucceeded: inspectResult.status === 0,
    filteredEnvironment: inspectResult.status === 0 ? inspectResult.stdout : "",
  });
}

function runRuntimeVerification(installPath: string, role: ServerRole, config: ServerConfig | null): RuntimeVerifierOutput {
  const envText = existsSync(join(installPath, ".env")) ? readFileSync(join(installPath, ".env"), "utf-8") : "";
  const mode = resolveRuntimeDeploymentMode({
    envText,
    overlayExists: existsSync(config?.openMatesCloudOverlayPath ?? defaultOpenMatesCloudOverlayPath(installPath)),
  });
  const backupPath = join(roleBackupDir(installPath, role), `latest-pre-update-${role}.tar.gz`);
  const plan = planRuntimeVerification({ role, deploymentMode: mode.effectiveMode, hasVerifiedBackup: existsSync(backupPath) });
  const verifierService = { core: "api", upload: "app-uploads", preview: "preview" }[role];
  const installMode = getInstallMode(installPath, config);
  const withOverrides = config?.composeProfile === "full";

  console.error("Post-update runtime contract:");
  for (const check of plan.checks) console.error(`  [ ] ${check.id}`);
  const result = spawnSync(
    "docker",
    [...composeArgs(installPath, withOverrides, installMode, role), "exec", "-T", verifierService, "python", "-m", "backend.scripts.runtime_health_verifier", "--role", role, "--json"],
    { cwd: installPath, encoding: "utf-8", timeout: (plan.globalDeadlineSeconds + 5) * 1000 },
  );
  if (result.error) throw result.error;
  let output: RuntimeVerifierOutput;
  try {
    output = JSON.parse(result.stdout.trim()) as RuntimeVerifierOutput;
  } catch {
    throw new Error(`Runtime verifier returned invalid output (${result.status ?? "unknown"}).`);
  }
  output.checks = output.checks.map((check) => ({ ...check, failureClass: check.failureClass ?? check.failure_class }));
  if (role === "core") {
    const cmsCacheCheck = inspectCmsCacheConsistency(installPath, withOverrides, installMode);
    output.checks.push(cmsCacheCheck);
    if (cmsCacheCheck.status !== "passed") output.status = "failed";
  }
  if (mode.effectiveMode === "official_cloud") {
    const notificationCheck = evaluateNotificationDestinationConfiguration(runtimeNotificationConfig(installPath));
    // Emit success too so the durable incident writer can close a repaired check.
    output.checks.push(notificationCheck);
    if (notificationCheck.status === "failed") output.status = "failed";
  }
  for (const check of output.checks) {
    const marker = check.status === "passed" ? "x" : "!";
    console.error(`  [${marker}] ${check.id}${check.sanitized_reason ? ` (${check.sanitized_reason})` : ""}`);
  }
  return { ...output, restoreCommand: plan.restoreCommand, restoreStatus: plan.restoreStatus };
}

function runtimeNotificationConfig(installPath: string) {
  const env = readEnvMap(installPath);
  const value = (key: string): string | undefined => process.env[key] || env[key] || undefined;
  const serverConfig = loadConfigForInstallPath(installPath);
  const deploymentMode = getInstallDeploymentMode(installPath, serverConfig);
  const serverEnvironment = value("SERVER_ENVIRONMENT") === "production" ? "production" : "development";
  const environment: RuntimeNotificationPayload["environment"] = deploymentMode === "self_host" ? "self_host" : serverEnvironment;
  const destinations = resolveHostNotificationDestinations(value, deploymentMode, serverEnvironment);
  const webhookUrl = value("OPENMATES_RUNTIME_HEALTH_WEBHOOK_URL");
  const webhookSecret = value("OPENMATES_RUNTIME_HEALTH_WEBHOOK_SECRET");
  const allowLocalDevelopmentFixture = value("SERVER_ENVIRONMENT") === "development"
    && value("OPENMATES_RUNTIME_HEALTH_ALLOW_LOCAL_WEBHOOK_FIXTURE") === "true";
  const genericWebhook = webhookUrl && webhookSecret
    ? { url: webhookUrl, secret: webhookSecret, allowLocalDevelopmentFixture }
    : undefined;
  return {
    environment,
    deploymentMode,
    serverName: value("OPENMATES_RUNTIME_SERVER_NAME"),
    version: value("OPENMATES_IMAGE_TAG") || serverConfig?.imageTag || "source",
    ...destinations,
    genericWebhook,
  };
}

async function runUpdateCompletionEmailGate(input: {
  installPath: string;
  role: ServerRole;
  updateMode: "image" | "source";
  installedVersion: string;
  sourceLinks: UpdateSourceLinks;
  previousStatus: Record<string, unknown>;
  deduplicateAcceptedVersion: boolean;
}): Promise<UpdateCompletionOutcome & { completedAt: string; deliveryId?: string; deliveryPendingAt?: string }> {
  const completedAt = new Date().toISOString();
  const source = selectUpdateSourceLink(input.sourceLinks);
  if (!source) {
    return {
      ...buildUpdateCompletionOutcome({ status: "unavailable", attempts: 0, sanitizedReason: "public_source_link_unavailable" }),
      completedAt,
    };
  }
  const deliveryPlan = planUpdateCompletionDelivery({
    previousStatus: input.previousStatus,
    updateMode: input.updateMode,
    installedVersion: input.installedVersion,
    continuousUpdate: input.deduplicateAcceptedVersion,
    now: new Date(completedAt),
  });
  if (deliveryPlan.action === "blocked") {
    return {
      ...buildUpdateCompletionOutcome({ status: "unavailable", attempts: 0, sanitizedReason: deliveryPlan.reason }),
      completedAt,
      deliveryId: deliveryPlan.deliveryId,
      deliveryPendingAt: deliveryPlan.pendingAt,
    };
  }
  if (deliveryPlan.action === "reuse_accepted") {
    return {
      ...buildUpdateCompletionOutcome({ status: "accepted", attempts: deliveryPlan.attempts, sanitizedReason: "unchanged_version_already_notified" }),
      completedAt,
      deliveryId: deliveryPlan.deliveryId,
    };
  }
  const deliveryId = deliveryPlan.deliveryId ?? randomUUID();
  const deliveryPendingAt = deliveryPlan.pendingAt ?? completedAt;
  const previousAttempts = deliveryPlan.previousAttempts ?? 0;
  const { role: _role, updated_at: _updatedAt, ...currentStatus } = readUpdateStatus(input.installPath, input.role);
  writeUpdateStatus(input.installPath, input.role, {
    ...currentStatus,
    status: "in_progress",
    step: "completion-email",
    updateMode: input.updateMode,
    installedVersion: input.installedVersion,
    sourceLink: source.url,
    completionEmailDeliveryId: deliveryId,
    completionEmailPendingAt: deliveryPendingAt,
    completionEmailDelivery: { status: "pending", attempts: previousAttempts },
  });
  const payload = {
    deliveryId,
    updateMode: input.updateMode,
    installedVersion: input.installedVersion,
    role: input.role,
    completedAt,
    source,
  };
  const delivery = await deliverUpdateCompletionEmail(
    runtimeNotificationConfig(input.installPath).email,
    payload,
    undefined,
    previousAttempts,
    (attempts) => {
      const { role: _role, updated_at: _updatedAt, ...latestStatus } = readUpdateStatus(input.installPath, input.role);
      writeUpdateStatus(input.installPath, input.role, {
        ...latestStatus,
        status: "in_progress",
        step: "completion-email",
        completionEmailDeliveryId: deliveryId,
        completionEmailPendingAt: deliveryPendingAt,
        completionEmailDelivery: { status: "pending", attempts },
      });
    },
  );
  return { ...buildUpdateCompletionOutcome(delivery), completedAt, deliveryId, deliveryPendingAt };
}

async function dispatchRuntimeEvent(
  installPath: string,
  role: ServerRole,
  kind: RuntimeNotificationPayload["kind"],
  checks: RuntimeVerifierOutput["checks"],
  occurredAt: string,
): Promise<RuntimeNotificationDelivery[]> {
  const failedChecks = checks.filter((check) => check.status === "failed");
  const notificationConfig = runtimeNotificationConfig(installPath);
  const reportedChecks = failedChecks.length ? failedChecks : checks;
  return deliverRuntimeNotification(notificationConfig, {
    role,
    kind,
    occurredAt,
    environment: notificationConfig.environment,
    serverName: notificationConfig.serverName || `${notificationConfig.environment}-${role}`,
    deploymentMode: notificationConfig.deploymentMode,
    version: notificationConfig.version,
    checkIds: reportedChecks.map((check) => check.id),
    checkDetails: reportedChecks.map((check) => ({
      id: check.id,
      failureClass: check.failureClass,
      reason: check.sanitized_reason,
    })),
    sanitizedReason: failedChecks[0]?.sanitized_reason ?? (kind === "recovery" ? "required_checks_recovered" : "runtime_health_event"),
  });
}

async function persistRuntimeResult(installPath: string, role: ServerRole, output: RuntimeVerifierOutput): Promise<RuntimeNotificationDelivery[]> {
  const previous = await readRuntimeIncidentState(installPath, role);
  const applied = applyRuntimeCheckResults(previous, output.checks, new Date(output.completed_at * 1000).toISOString());
  await writeRuntimeIncidentState(installPath, role, applied.state);
  const deliveries = await Promise.all(applied.events.map((event) => dispatchRuntimeEvent(
    installPath,
    role,
    event.type === "recovered" ? "recovery" : event.type === "service_critical" ? "critical" : "incident",
    output.checks.filter((check) => check.id === event.checkId),
    new Date(output.completed_at * 1000).toISOString(),
  )));
  return deliveries.flat();
}

async function installRuntimeMonitoringServices(installPath: string, role: ServerRole): Promise<void> {
  const executablePath = resolve(process.argv[1] ?? "/usr/local/bin/openmates");
  const plan = planRuntimeMonitoringServices({ role, installPath, executablePath });
  const notificationConfig = runtimeNotificationConfig(installPath);
  const emailServiceAvailable = notificationConfig.email
    ? await probeRuntimeEmailService(notificationConfig.email)
    : false;
  if (notificationConfig.email && !emailServiceAvailable) {
    console.error("Operational email reports remain disabled because the configured email service is unavailable.");
  }
  const deploymentMode = getInstallDeploymentMode(installPath, loadConfigForInstallPath(installPath));
  const operationalPlan = planOperationalMonitoring({
    environment: deploymentMode === "official_cloud"
      ? (readEnvMap(installPath).SERVER_ENVIRONMENT === "production" ? "production" : "development")
      : "self_host",
    role,
    installPath,
    executablePath,
    adminEmail: notificationConfig.email?.to,
    emailServiceAvailable,
    discordConfigured: Boolean(notificationConfig.discordWebhookUrl),
  });
  const files = [
    [plan.serviceName, plan.unit],
    [plan.timerName, plan.timer],
    [plan.watchdogServiceName, plan.watchdogUnit],
    [plan.watchdogTimerName, plan.watchdogTimer],
    ...(operationalPlan.scheduleEnabled ? [
      [operationalPlan.digestServiceName, operationalPlan.digestUnit],
      [operationalPlan.digestTimerName, operationalPlan.digestTimer],
      [operationalPlan.watchdogServiceName, operationalPlan.watchdogUnit],
      [operationalPlan.watchdogTimerName, operationalPlan.watchdogTimer],
    ] : []),
  ].filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1]));
  const reportStatePath = join(installPath, ".openmates", "runtime-health", `${role}-operational-report.json`);
  const reportMetricsDir = join(installPath, ".openmates", "runtime-health", "metrics");
  const startedMetricPath = join(reportMetricsDir, "operational-report-started.prom");
  const successMetricPath = join(reportMetricsDir, "operational-report.prom");
  const operationalUnitNames = [
    operationalPlan.digestServiceName,
    operationalPlan.digestTimerName,
    operationalPlan.watchdogServiceName,
    operationalPlan.watchdogTimerName,
  ];
  if (operationalPlan.scheduleEnabled) {
    mkdirSync(dirname(reportStatePath), { recursive: true, mode: 0o700 });
    mkdirSync(reportMetricsDir, { recursive: true, mode: 0o700 });
    if (!existsSync(reportStatePath)) {
      writeFileSync(
        reportStatePath,
        `${JSON.stringify({ incidentOpen: false, monitoringStartedAt: new Date().toISOString() }, null, 2)}\n`,
        { mode: 0o600 },
      );
    }
    if (!existsSync(startedMetricPath)) {
      writeFileSync(
        startedMetricPath,
        `operational_report_monitoring_started_timestamp_seconds{environment="${operationalPlan.environment}"} ${Math.floor(Date.now() / 1000)}\n`,
        { mode: 0o600 },
      );
    }
  } else {
    const installedOperationalUnits = operationalUnitNames.filter((name) => existsSync(join("/etc", "systemd", "system", name)));
    const installedOperationalTimers = installedOperationalUnits.filter((name) => name.endsWith(".timer"));
    if (installedOperationalTimers.length) {
      execFileSync("systemctl", ["disable", "--now", ...installedOperationalTimers], { stdio: "pipe" });
    }
    for (const name of installedOperationalUnits) rmSync(join("/etc", "systemd", "system", name));
    for (const path of [reportStatePath, startedMetricPath, successMetricPath]) {
      if (existsSync(path)) rmSync(path);
    }
  }
  for (const [name, content] of files) writeFileSync(join("/etc", "systemd", "system", name), content, { mode: 0o644 });
  execSync("systemctl daemon-reload", { stdio: "pipe" });
  const timers = files.filter(([name]) => name.endsWith(".timer")).map(([name]) => name);
  execSync(`systemctl enable --now ${timers.map(shellQuote).join(" ")}`, { stdio: "pipe" });
  // Reload the new cadence even when these timers were already active.
  execFileSync("systemctl", ["restart", plan.timerName], { stdio: "pipe" });
  // An in-flight oneshot may still execute the previous installed CLI code.
  // Restart it without waiting for the health run; inactive oneshots stay idle.
  execFileSync("systemctl", ["--no-block", "try-restart", plan.serviceName], { stdio: "pipe" });
  for (const timer of timers) execFileSync("systemctl", ["is-active", "--quiet", timer], { stdio: "pipe" });
}

async function autoInstallRuntimeMonitoringServices(installPath: string, role: ServerRole): Promise<"installed" | "skipped"> {
  if (!shouldAutoInstallRuntimeMonitoringServices(process.env)) {
    console.error("Skipping runtime monitoring service installation because OPENMATES_SKIP_RUNTIME_MONITORING=1.");
    return "skipped";
  }
  await installRuntimeMonitoringServices(installPath, role);
  return "installed";
}

export function caddyUpdatePlan(installPath: string, role: ServerRole, config: ServerConfig | null, flags: Record<string, string | boolean>) {
  if (flags["caddy-config"] === true) throw new Error("Provide --caddy-config <file>.");
  const explicit = typeof flags["caddy-config"] === "string" ? flags["caddy-config"] : undefined;
  const configPath = detectCaddyConfigPath(explicit) ?? "/etc/caddy/Caddyfile";
  if (explicit && !existsSync(configPath)) throw new Error("caddy_explicit_config_missing");
  const required = role === "core" && getInstallDeploymentMode(installPath, config) === "official_cloud";
  if (!existsSync(configPath) && required) throw new Error("Managed cloud Caddyfile is missing; update cannot proceed.");
  const prior = role === "upload" ? readCaddyUpdateState(join(installPath, ".openmates", "caddy", `${role}.json`), configPath, null) : undefined;
  const profile = resolveCaddyProfile(role, flags["caddy-profile"], prior ? prior.profile ?? "self-host" : undefined);
  if (profile === "official-upload" && !existsSync(configPath)) throw new Error("caddy_official_upload_host_missing");
  if (role === "upload" && existsSync(configPath)) {
    const live = caddyHostOperation({ action: "read", configPath }).content!;
    if (profile === "official-upload") validateOfficialUploadCaddy(live);
    else if (live.includes("@prod_origin") || live.includes("@dev_origin")) throw new Error("caddy_profile_required_official_upload");
  }
  return { configPath, status: existsSync(configPath) ? "planned" : "not_installed", profile };
}

async function updateServerCaddy(input: {
  installPath: string; role: ServerRole; config: ServerConfig | null;
  flags: Record<string, string | boolean>; mode: "image" | "source"; withOverrides: boolean;
}): Promise<CaddyUpdateResult> {
  const plan = caddyUpdatePlan(input.installPath, input.role, input.config, input.flags);
  if (plan.status === "not_installed") return { status: "not_installed" };
  const live = caddyHostOperation({ action: "read", configPath: plan.configPath }).content!;
  const cloud = getInstallDeploymentMode(input.installPath, input.config) === "official_cloud";
  let site: string | null = null;
  let templatePath = `frontend/packages/openmates-cli/templates/caddy/${input.role}/Caddyfile`;
  if (cloud && input.role === "core") {
    const sites = ["api.openmates.org", "api.dev.openmates.org"].filter(name => live.split("\n").some(line => line.trim() === `${name} {`));
    if (sites.length !== 1) throw new Error("caddy_managed_site_ambiguous");
    site = sites[0];
    templatePath = site === "api.openmates.org" ? "deployment/prod_server/Caddyfile" : "deployment/dev_server/Caddyfile";
  } else if (cloud) {
    templatePath = `deployment/${input.role}_server/Caddyfile`;
  } else if (plan.profile === "official-upload") {
    templatePath = "deployment/upload_server/Caddyfile";
  }
  const revision = input.mode === "image"
    ? installedImageLabels(input)["org.opencontainers.image.revision"]?.trim()
    : exec("git rev-parse HEAD", input.installPath).trim();
  if (!revision || !/^[a-f0-9]{40}$/i.test(revision)) throw new Error("caddy_release_revision_invalid");
  let target: string;
  if (input.mode === "source") {
    target = readFileSync(join(input.installPath, templatePath), "utf8");
  } else {
    // Never use the installed CLI's old packaged routes or a moving branch.
    const response = await fetch(`https://raw.githubusercontent.com/glowingkitty/OpenMates/${revision}/${templatePath}`, { signal: AbortSignal.timeout(15_000), redirect: "error" });
    if (!response.ok) throw new Error("caddy_release_template_unavailable");
    target = await response.text();
  }
  const env = readEnvMap(input.installPath);
  const urls = deriveSelfHostCliUrls(readEnvContent(input.installPath));
  const domain = env[`DEPLOY_${input.role.toUpperCase()}_DOMAIN`];
  const liveHostname = live.split("\n").map(line => /^([^\s{$]+)\s+\{$/.exec(line)?.[1]).find(Boolean);
  const hostname = site ?? (plan.profile === "official-upload" ? liveHostname : domain ?? liveHostname);
  if (!hostname) throw new Error("caddy_public_endpoint_unavailable");
  if (plan.profile === "official-upload") {
    const email = /^\s*email\s+(\S+)\s*$/m.exec(live)?.[1];
    if (!email) throw new Error("caddy_official_upload_email_missing");
    target = renderOfficialUploadCaddyTemplate(target, hostname, email);
    validateOfficialUploadCaddy(live, officialUploadOrigins(target));
  }
  const baseUrl = hostname.includes("://") ? hostname : `https://${hostname}`;
  const endpoint = new URL(baseUrl);
  if (!["http:", "https:"].includes(endpoint.protocol) || endpoint.username || endpoint.password) throw new Error("caddy_public_endpoint_invalid");
  return applyCaddyPathUpdate({
    installPath: input.installPath, role: input.role, configPath: plan.configPath,
    site, target, revision, profile: plan.profile,
    verify: async () => {
      if (input.role === "core") await verifyCaddyCoreRoutes(baseUrl, new URL(urls.appUrl).origin);
      else if (plan.profile === "official-upload") await verifyCaddyUploadRoutes(baseUrl, officialUploadOrigins(target));
      else {
        const response = await fetch(`${baseUrl}/health`, { redirect: "error", signal: AbortSignal.timeout(5_000) });
        if (!response.ok) throw new Error("caddy_health_route_failed");
      }
    },
  });
}

async function runCaddyUpdateStep(input: Parameters<typeof updateServerCaddy>[0]): Promise<CaddyUpdateResult> {
  writeUpdateStatus(input.installPath, input.role, { status: "in_progress", step: "caddy-update" });
  try {
    const result = await updateServerCaddy(input);
    console.error(`Caddy: ${result.status}${result.revision ? ` (${result.revision.slice(0, 12)})` : ""}`);
    return result;
  } catch (error) {
    const reason = error instanceof Error && /^caddy_[a-z_:-]+$/.test(error.message) ? error.message : "caddy_update_failed";
    writeUpdateStatus(input.installPath, input.role, { status: "degraded", step: "caddy-update", caddy: { status: "failed", sanitizedReason: reason } });
    const command = caddyRetryForInstall(input.installPath, input.role, input.flags, reason);
    throw new Error(`Caddy update failed (${reason}); update is degraded. Updated containers remain running.\nAfter resolving the reported problem, run:\n${command}`);
  }
}

function caddyRetryForInstall(installPath: string, role: ServerRole, flags: Record<string, string | boolean>, reason?: string): string {
  const explicit = typeof flags["caddy-config"] === "string" ? flags["caddy-config"] : undefined;
  let configPath = explicit ?? "/path/to/active/Caddyfile";
  try { configPath = detectCaddyConfigPath(explicit) ?? "/etc/caddy/Caddyfile"; } catch { /* Require the active path when detection is unavailable. */ }
  return caddyUpdateRetryCommand({ installPath, role, configPath,
    profile: flags["caddy-profile"] === "official-upload" || reason === "caddy_profile_required_official_upload" ? "official-upload" : undefined });
}

async function updateCaddyOnly(installPath: string, role: ServerRole, config: ServerConfig | null, flags: Record<string, string | boolean>): Promise<CaddyUpdateResult> {
  const release = acquireServerUpdateLock(installPath);
  let result: CaddyUpdateResult | undefined;
  try {
    await withEngineeringRuntimeOperation(installPath, "caddy-update", ["caddy"], async () => {
      result = await updateServerCaddy({ installPath, role, config, flags, mode: getInstallMode(installPath, config), withOverrides: flags["with-overrides"] === true || config?.composeProfile === "full" });
    });
    return result!;
  } finally { release(); }
}

export async function updateCaddyAfterCliUpgrade(flags: Record<string, string | boolean>): Promise<CaddyUpdateResult | { status: "pending" | "planned"; retryCommand: string; reason?: string } | undefined> {
  let installPath: string;
  try { installPath = resolveServerPath(flags); } catch (error) {
    if (flags.path !== undefined) throw error;
    return undefined;
  }
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  let configPath: string | undefined;
  try { configPath = detectCaddyConfigPath(typeof flags["caddy-config"] === "string" ? flags["caddy-config"] : undefined); }
  catch { return { status: "pending", reason: "caddy_running_config_requires_explicit_path", retryCommand: caddyUpdateRetryCommand({ installPath, role, configPath: "/path/to/active/Caddyfile" }) }; }
  if (!configPath) return undefined;
  const retryCommand = caddyUpdateRetryCommand({ installPath, role, configPath,
    profile: flags["caddy-profile"] === "official-upload" ? "official-upload" : undefined });
  // An unregistered checkout is not permission to mutate its host during a
  // package upgrade. Its exact follow-up still uses the installed server release.
  if (flags["dry-run"] === true || (!config && typeof flags.path !== "string")) {
    return { status: flags["dry-run"] === true ? "planned" : "pending", retryCommand };
  }
  try {
    return await updateCaddyOnly(installPath, role, config, { ...flags, "caddy-config": configPath });
  } catch (error) {
    const reason = error instanceof Error && /^caddy_[a-z_:-]+$/.test(error.message) ? error.message : "caddy_update_failed";
    return { status: "pending", retryCommand: reason === "caddy_profile_required_official_upload"
      ? caddyUpdateRetryCommand({ installPath, role, configPath, profile: "official-upload" }) : retryCommand, reason };
  }
}

async function serverUpdate(client: OpenMatesClient, rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  if (rest[0] === "status") {
    const installPath = resolveServerPath(flags);
    const config = loadConfigForInstallPath(installPath);
    const role = getServerRole(flags, config);
    const filePath = updateStatusFile(installPath, role);
    const status = readUpdateStatus(installPath, role);
    if (flags.json === true) {
      printJson(existsSync(filePath) ? status : { role, status: "unknown" });
      return;
    }
    if (!existsSync(filePath)) {
      console.log(`No update status recorded for ${role}.`);
      return;
    }
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  if (rest[0] === "install-service") {
    if (flags.continuous !== true) throw new Error("Usage: openmates server update install-service --continuous [--channel main|dev|stable]");
    await installContinuousUpdateService(flags);
    return;
  }

  if (flags.continuous === true) {
    const intervalMinutes = typeof flags.interval === "string" ? Number.parseInt(flags.interval, 10) : 30;
    if (!Number.isFinite(intervalMinutes) || intervalMinutes < 5) throw new Error("--interval must be at least 5 minutes.");
    console.error(`Running continuous updater every ${intervalMinutes} minutes. Use Ctrl+C to stop.`);
    while (true) {
      try {
        await serverUpdate(client, [], { ...flags, continuous: false, "continuous-update": true });
      } catch (error) {
        console.error(`Continuous update iteration degraded: ${error instanceof Error ? error.message : String(error)}`);
      }
      await sleep(intervalMinutes * 60_000);
    }
  }

  const installPath = resolveServerPath(flags);
  const dryRun = flags["dry-run"] === true;
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const installMode = getInstallMode(installPath, config);
  const reuseCompletedSetup = flags["reuse-completed-setup"] === true;
  if (flags["reuse-completed-setup"] !== undefined && !reuseCompletedSetup) {
    throw new Error("--reuse-completed-setup does not take a value.");
  }
  let guardedTarget: { tag: string; channel?: "stable" | "dev" | "main" } | undefined;
  if (reuseCompletedSetup) {
    const selection = lifecycleServiceSelection(role, flags, config);
    const requested = resolveTargetImageTag(flags, getImageTagFromEnv(installPath, config), getPackageVersion());
    guardedTarget = requested.channel === "stable" ? { ...requested, tag: await resolveStableImageTag() } : requested;
    validateReuseCompletedSetupScope({
      role,
      installMode,
      servicesFlag: flags.services,
      excludeFlag: flags.exclude,
      selectedServices: selection.services,
      targetTag: guardedTarget.tag,
      registry: DEFAULT_IMAGE_REGISTRY,
    });
    if (!dryRun) {
      requireDocker();
      verifyReuseCompletedSetup(installPath, withOverrides, {
        role, installMode, servicesFlag: flags.services, excludeFlag: flags.exclude,
        selectedServices: selection.services, targetTag: guardedTarget.tag,
        registry: readEnvMap(installPath).OPENMATES_IMAGE_REGISTRY || DEFAULT_IMAGE_REGISTRY,
      });
    }
  }
  if (!dryRun) {
    ensureGitWorkDirEnv(installPath);
    ensureRuntimeMetricsDirectory(installPath);
  }

  const deploymentMode = getInstallDeploymentMode(installPath, config);
  const caddyPlan = caddyUpdatePlan(installPath, role, config, flags);
  const releaseUpdateLock = dryRun ? () => undefined : acquireServerUpdateLock(installPath);
  try {
  const previousUpdateStatus = readUpdateStatus(installPath, role);
  const selection = lifecycleServiceSelection(role, flags, config);
  const filterRequested = selection.requested;
  const selectedServices = selection.services;
  const coreSetupPlan = planCoreSetupUpdate(role, selectedServices, filterRequested, reuseCompletedSetup);
  const sourceStrategy = config?.sourceStrategy ?? "managed_clone";
  const missingEnvKeys = missingRequiredEnvKeys(installPath, role);
  const secretPreflight = runtimeSecretPreflight(installPath, role);
  const missingOrUnverifiedSecrets = [
    ...missingEnvKeys,
    ...secretPreflight.importedVaultMissing,
    ...secretPreflight.importedVaultUnavailable,
  ];

  if (installMode === "source" && (flags["image-tag"] !== undefined || flags.channel !== undefined)) {
    throw new Error("--image-tag and --channel only apply to image-mode installs. Source-mode installs update from Git.");
  }

  if (!dryRun) requireDocker();

  console.error("Updating OpenMates...");

  if (installMode === "image") {
    const currentTag = getImageTagFromEnv(installPath, config);
    const requestedTarget = resolveTargetImageTag(flags, currentTag, getPackageVersion());
    const target = guardedTarget ?? (requestedTarget.channel === "stable"
      ? { ...requestedTarget, tag: await resolveStableImageTag() }
      : requestedTarget);
    const templateRef = templateRefForImageTag(target.tag, getPackageVersion());
    const sourceLinks = targetSourceLinks(target.tag, templateRef);
    const safetyPlan = planServerUpdate({ role, selectedServices, dryRun, skipBackup: flags["skip-backup"] === true, continuous: false, missingRequiredSecrets: missingOrUnverifiedSecrets });
    const plan = {
      command: "update",
      role,
      path: installPath,
      mode: "image",
      currentImageTag: currentTag || null,
      targetImageTag: target.tag,
      channel: target.channel ?? null,
      templateRef,
      caddy: caddyPlan,
      selectedServices: filterRequested ? coreSetupPlan.startServices : "all",
      requestedServices: filterRequested ? selectedServices : "all",
      preparedServices: filterRequested ? coreSetupPlan.pullOrBuildServices : "all",
      setupMigration: coreSetupPlan.required ? (reuseCompletedSetup ? "verified_reuse" : "automatic") : "not_applicable",
      stoppedBeforeSetup: coreSetupPlan.stopServices,
      coreSetupGate: {
        required: coreSetupPlan.required,
        stopServices: coreSetupPlan.stopServices,
        setupService: "cms-setup",
        failurePolicy: "keep-email-consumers-stopped",
      },
      steps: safetyPlan.steps,
      backupName: safetyPlan.backupName,
      missingRequiredEnvKeys: missingEnvKeys,
      secretPreflight,
      providerKeyReminders: secretPreflight.emptySecretEnvKeys,
      sourceLinks,
      reuseCompletedSetup,
      blocked: safetyPlan.blocked,
      blockReason: safetyPlan.blockReason,
      dryRun,
    };

    if (dryRun) {
      if (flags.json === true) {
        printJson({ ...plan, status: "planned" });
      } else {
        console.log("Update plan:");
        console.log(`  Mode:          image`);
        console.log(`  Current tag:   ${currentTag || "unknown"}`);
        console.log(`  Target tag:    ${target.tag}`);
        console.log(`  Template ref:  ${templateRef}`);
        console.log(`  Source:        ${sourceLinks.releaseUrl ?? sourceLinks.sourceUrl}`);
        console.log(`  Role:          ${role}`);
        console.log(`  Services:      ${filterRequested ? coreSetupPlan.startServices.join(", ") : "all"}`);
        if (filterRequested && coreSetupPlan.required) console.log(`  Prepared:      ${coreSetupPlan.pullOrBuildServices.join(", ")}`);
        if (coreSetupPlan.required) console.log(`  Setup:         stop ${coreSetupPlan.stopServices.join(", ")}, ${reuseCompletedSetup ? "verify completed" : "run target"} cms-setup, then start target services`);
        console.log(`  Backup:        ${safetyPlan.backupName ?? "none"}`);
        console.log(`  Steps:         ${safetyPlan.steps.join(" -> ")}`);
        console.log(`  Env preflight: ${missingEnvKeys.length ? `missing ${missingEnvKeys.join(", ")}` : "ok"}`);
        console.log(`  Vault secrets: ${formatSecretPreflight(secretPreflight)}`);
        if (secretPreflight.emptySecretEnvKeys.length) {
          console.log(`  Provider keys: add ${secretPreflight.emptySecretEnvKeys.join(", ")} to activate those providers`);
        }
        console.log(`  Commands:      refresh compose, docker compose pull, ${coreSetupPlan.required ? "stop email consumers, cms-setup, " : ""}docker compose up -d, health checks`);
      }
      return;
    }

    if (safetyPlan.blocked) throw new Error(safetyPlan.blockReason ?? "Update blocked by preflight.");
    if (missingOrUnverifiedSecrets.length && flags.yes !== true) {
      throw new Error(
        `Required runtime secret checks failed: ${missingOrUnverifiedSecrets.join(", ")}. ` +
        "Add missing values with 'openmates server env set <KEY>', ensure IMPORTED_TO_VAULT markers exist in Vault, or rerun with --yes after reviewing.",
      );
    }

    console.error(`Mode: image`);
    console.error(`Current image tag: ${currentTag || "unknown"}`);
    console.error(`Target image tag: ${target.tag}`);
    console.error(`Source: ${sourceLinks.releaseUrl ?? sourceLinks.sourceUrl}`);
    if (secretPreflight.emptySecretEnvKeys.length) {
      console.error(`Provider key reminders: add ${secretPreflight.emptySecretEnvKeys.join(", ")} to activate those providers.`);
    }
    writeUpdateStatus(installPath, role, { status: "in_progress", targetImageTag: target.tag, sourceLinks, providerKeyReminders: secretPreflight.emptySecretEnvKeys, step: "backup" });
    if (safetyPlan.backupName) {
      console.error(`Creating rotating pre-update backup: ${safetyPlan.backupName}`);
      createServerBackup(installPath, role, { preUpdate: true });
    } else {
      console.error("Skipping pre-update backup for this role or because --skip-backup was passed.");
    }
    console.error(`Refreshing self-host runtime files from ${templateRef}...`);
    await writeImageModeRuntimeFiles(installPath, target.tag, role);

    const pullArgs = appendSelectedServices(
      [...composeArgs(installPath, withOverrides, installMode, role), "pull"],
      coreSetupPlan.pullOrBuildServices,
      filterRequested,
    );
    let code = 0;
    if (shouldPullImages()) {
      writeUpdateStatus(installPath, role, { status: "in_progress", targetImageTag: target.tag, sourceLinks, providerKeyReminders: secretPreflight.emptySecretEnvKeys, step: "pull" });
      console.error("Pulling prebuilt images...");
      code = await runInteractive("docker", pullArgs, installPath);
      if (code !== 0) throw new Error(`Docker image pull failed with exit code ${code}.`);
    } else {
      console.error("Skipping image pull because OPENMATES_SKIP_IMAGE_PULL=1.");
    }

    const compose = composeArgs(installPath, withOverrides, installMode, role);
    const updateLayout = filterRequested ? null : resolveInstallWorkerLayout(installPath, withOverrides, installMode, role, flags, deploymentMode, false);
    const upArgs = updateLayout
      ? [...compose, "up", "-d", ...layoutServices(updateLayout)]
      : imageUpdateUpArgs(compose, coreSetupPlan.startServices, filterRequested, reuseCompletedSetup);
    if (coreSetupPlan.required) {
      let updateStep = "stop-email-consumers";
      try {
        await runCoreSetupUpdate({
          compose,
          stopServices: coreSetupPlan.stopServices,
          upArgs,
          reuseCompletedSetup,
          run: (args) => runInteractive("docker", args, installPath),
          verifySetup: () => {
            verifyCoreSetupResult(installPath, withOverrides, "image", target.tag);
            if (reuseCompletedSetup) verifyReuseCompletedSetup(installPath, withOverrides, {
              role, installMode, servicesFlag: flags.services, excludeFlag: flags.exclude,
              selectedServices, targetTag: target.tag,
              registry: readEnvMap(installPath).OPENMATES_IMAGE_REGISTRY || DEFAULT_IMAGE_REGISTRY,
            });
          },
          step: (step) => {
            updateStep = step;
            writeUpdateStatus(installPath, role, { status: "in_progress", targetImageTag: target.tag, sourceLinks, step });
          },
        });
      } catch (error) {
        writeUpdateStatus(installPath, role, { status: "degraded", targetImageTag: target.tag, sourceLinks, step: updateStep });
        throw error;
      }
    } else {
      writeUpdateStatus(installPath, role, { status: "in_progress", targetImageTag: target.tag, sourceLinks, step: "up" });
      code = await runInteractive("docker", upArgs, installPath);
      if (code !== 0) throw new Error(`Docker image restart failed with exit code ${code}.`);
    }

    console.error("Waiting for role health checks...");
    let successfulRuntimeOutput: RuntimeVerifierOutput | null = null;
    let caddy: CaddyUpdateResult | null = null;
    try {
      writeUpdateStatus(installPath, role, { status: "in_progress", targetImageTag: target.tag, sourceLinks, providerKeyReminders: secretPreflight.emptySecretEnvKeys, step: "health-check" });
      await waitForServerHealth(installPath, role, {
        checkWebApp: shouldCheckWebHealth({ role, deploymentMode, selectedServices, filterRequested }),
      });
      caddy = await runCaddyUpdateStep({ installPath, role, config, flags, mode: "image", withOverrides });
      const runtimeOutput = runRuntimeVerification(installPath, role, config);
      await persistRuntimeResult(installPath, role, runtimeOutput);
      if (runtimeOutput.status !== "passed") {
        const notificationDelivery = await dispatchRuntimeEvent(installPath, role, "post_update_failed", runtimeOutput.checks, new Date().toISOString());
        let monitoringProvision = "installed";
        try {
          monitoringProvision = await autoInstallRuntimeMonitoringServices(installPath, role);
        } catch {
          monitoringProvision = "failed";
        }
        writeUpdateStatus(installPath, role, {
          status: "degraded",
          targetImageTag: target.tag,
          step: "runtime-verification",
          caddy,
          checks: runtimeOutput.checks,
          restoreStatus: runtimeOutput.restoreStatus,
          restoreCommand: runtimeOutput.restoreCommand,
          notificationDelivery,
          monitoringProvision,
        });
        const restore = runtimeOutput.restoreCommand ? ` Restore with: ${runtimeOutput.restoreCommand}` : " restore_unavailable";
        throw new Error(`Post-update runtime verification failed; updated containers remain running.${restore}`);
      }
      successfulRuntimeOutput = runtimeOutput;
    } catch (error) {
      await runInteractive("docker", [...composeArgs(installPath, withOverrides, installMode, role), "ps"], installPath);
      throw error;
    }

    const automaticStorageMigration = runAutomaticStorageMigration(installPath, role, installMode, withOverrides);
    console.error(`Storage migration: ${automaticStorageMigration.status}${automaticStorageMigration.reason ? ` (${automaticStorageMigration.reason})` : ""}`);

    if (config) {
      saveServerConfig({ ...config, imageTag: target.tag, imageChannel: target.channel });
    }
    try {
      await autoInstallRuntimeMonitoringServices(installPath, role);
    } catch (error) {
      const restoreCommand = safetyPlan.backupName
        ? `openmates server restore --role ${role} --file ${join(roleBackupDir(installPath, role), safetyPlan.backupName)}`
        : null;
      writeUpdateStatus(installPath, role, {
        status: "degraded",
        targetImageTag: target.tag,
        step: "monitoring-service",
        restoreStatus: restoreCommand ? "available" : "restore_unavailable",
        restoreCommand,
      });
      throw new Error(`Runtime checks passed but monitoring service installation failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    const quickTest = await maybeRunQuickServerTest(client, installPath, role, config, flags);
    persistQuickServerTestOutcome(installPath, role, quickTest);
    if (quickTest.status === "failed") {
      if (flags.json === true) {
        printJson({ ...plan, status: "degraded", dryRun: false, runtimeVerification: successfulRuntimeOutput, quickTest });
      }
      throw new Error("Authenticated quick server test failed; updated containers remain running.");
    }
    let imageMetadata: ReturnType<typeof installedImageMetadata>;
    try {
      imageMetadata = installedImageMetadata({ installPath, role, withOverrides, templateRef, requestedTag: target.tag });
    } catch {
      const completion = buildUpdateCompletionOutcome({ status: "unavailable", attempts: 0, sanitizedReason: "image_provenance_unavailable" });
      writeUpdateStatus(installPath, role, {
        status: completion.updateStatus,
        targetImageTag: target.tag,
        updateMode: "image",
        step: "completion-email",
        checks: successfulRuntimeOutput?.checks ?? [],
        runtimeCompletedAt: successfulRuntimeOutput?.completed_at,
        quickTest,
        automaticStorageMigration,
        completionEmailDelivery: completion.delivery,
      });
      if (flags.json === true) {
        printJson({ ...plan, status: completion.updateStatus, dryRun: false, runtimeVerification: successfulRuntimeOutput, quickTest, completionEmailDelivery: completion.delivery });
      }
      throw new Error("Server update completed but installed image provenance could not be resolved for the admin completion email; updated containers remain running.");
    }
    const completion = await runUpdateCompletionEmailGate({
      installPath,
      role,
      updateMode: "image",
      installedVersion: imageMetadata.installedVersion,
      sourceLinks: imageMetadata.sourceLinks,
      previousStatus: previousUpdateStatus,
      deduplicateAcceptedVersion: flags["continuous-update"] === true,
    });
    writeUpdateStatus(installPath, role, {
      status: completion.updateStatus,
      targetImageTag: target.tag,
      installedVersion: imageMetadata.installedVersion,
      caddy,
      updateMode: "image",
      sourceLinks: imageMetadata.sourceLinks,
      sourceLink: selectUpdateSourceLink(imageMetadata.sourceLinks)?.url,
      providerKeyReminders: secretPreflight.emptySecretEnvKeys,
      step: completion.updateStatus === "success" ? "complete" : "completion-email",
      checks: successfulRuntimeOutput?.checks ?? [],
      runtimeCompletedAt: successfulRuntimeOutput?.completed_at,
      quickTest,
      automaticStorageMigration,
      completionEmailDelivery: completion.delivery,
      completionEmailDeliveryId: completion.deliveryId,
      completionEmailPendingAt: completion.deliveryPendingAt,
      completedAt: completion.completedAt,
    });
    if (flags.json === true) {
      printJson({
        ...plan,
        status: completion.updateStatus,
        dryRun: false,
        installedVersion: imageMetadata.installedVersion,
        sourceLinks: imageMetadata.sourceLinks,
        runtimeVerification: successfulRuntimeOutput,
        caddy,
        quickTest,
        automaticStorageMigration,
        completionEmailDelivery: completion.delivery,
        completedAt: completion.completedAt,
      });
    }
    if (completion.updateStatus === "degraded") {
      throw new Error("Server update completed but the admin completion email was not accepted; updated containers remain running.");
    }
    if (flags.json !== true) {
      console.log("Server images updated, containers restarted, health checks passed, and the admin completion email was accepted.");
    }
    return;
  }

  if (dryRun) {
    if (flags.json === true) {
      printJson({
        command: "update",
        status: "planned",
        path: installPath,
        mode: "source",
        sourceStrategy,
        caddy: caddyPlan,
        selectedServices: filterRequested ? coreSetupPlan.startServices : "all",
        requestedServices: filterRequested ? selectedServices : "all",
        preparedServices: filterRequested ? coreSetupPlan.pullOrBuildServices : "all",
        setupMigration: coreSetupPlan.required ? "automatic" : "not_applicable",
        coreSetupGate: {
          required: coreSetupPlan.required,
          stopServices: coreSetupPlan.stopServices,
          setupService: "cms-setup",
          failurePolicy: "keep-email-consumers-stopped",
        },
        checkWebApp: shouldCheckWebHealth({ role, deploymentMode, selectedServices, filterRequested }),
        dryRun: true,
      });
    } else {
      console.log("Update plan:");
      console.log(`  Mode:          source (${sourceStrategy === "working_tree" ? "current working tree" : "managed clone"})`);
      console.log(`  Services:      ${filterRequested ? coreSetupPlan.startServices.join(", ") : "all"}`);
      if (filterRequested && coreSetupPlan.required) console.log(`  Prepared:      ${coreSetupPlan.pullOrBuildServices.join(", ")}`);
      if (coreSetupPlan.required) console.log(`  Setup:         stop ${coreSetupPlan.stopServices.join(", ")}, run target cms-setup, then start target services`);
      console.log(`  Web health:    ${shouldCheckWebHealth({ role, deploymentMode, selectedServices, filterRequested }) ? "enabled" : "skipped"}`);
      console.log(`  Commands:      ${sourceStrategy === "working_tree" ? "docker compose build" : "git pull --ff-only, docker compose build"}, ${coreSetupPlan.required ? "stop email consumers, cms-setup, " : ""}docker compose up -d, health checks`);
    }
    return;
  }

  if (sourceStrategy === "working_tree") {
    if (flags.force === true) {
      throw new Error("--force is not supported for registered working-tree servers; commit or resolve local changes explicitly.");
    }
    console.error("Using the registered working tree without pulling or changing Git state.");
  } else {
    requireGit();
    if (flags.force === true) {
      throw new Error("--force is disabled because automated git stash is unsafe. Resolve local changes explicitly, then rerun update.");
    }
    try {
      const pullOutput = exec("git pull --ff-only", installPath);
      console.error(pullOutput || "Already up to date.");
    } catch {
      throw new Error(
        "Failed to pull updates. Your local branch may have diverged or contain local changes.\n" +
        "Resolve the working tree explicitly, then rerun update.",
      );
    }
  }

  // Bake only clean source provenance into every rebuilt API/worker image;
  // a dirty development tree keeps automatic archive advancement paused.
  let sourceBuildRevision = "";
  try {
    if (!exec("git status --porcelain", installPath).trim()) {
      const revision = exec("git rev-parse HEAD", installPath).trim();
      if (/^[a-f0-9]{40}$/i.test(revision)) sourceBuildRevision = revision.toLowerCase();
    }
  } catch { /* A build without verified provenance remains supported. */ }
  // Rebuild and restart
  const buildArgs = appendSelectedServices(
    [...composeArgs(installPath, withOverrides, installMode, role), "build", "--build-arg", `BUILD_COMMIT_SHA=${sourceBuildRevision}`],
    coreSetupPlan.pullOrBuildServices,
    filterRequested,
  );
  console.error("Rebuilding containers...");
  let code = await runInteractive("docker", buildArgs, installPath);
  if (code !== 0) throw new Error(`Docker source build failed with exit code ${code}.`);

  ensureSourceBindDirectories(installPath, installMode, role);
  const compose = composeArgs(installPath, withOverrides, installMode, role);
  const updateLayout = filterRequested ? null : resolveInstallWorkerLayout(installPath, withOverrides, installMode, role, flags, deploymentMode, false);
  const upArgs = updateLayout
    ? [...compose, "up", "-d", ...layoutServices(updateLayout)]
    : appendSelectedServices([...compose, "up", "-d"], coreSetupPlan.startServices, filterRequested);
  if (coreSetupPlan.required) {
    let updateStep = "stop-email-consumers";
    try {
      await runCoreSetupUpdate({
        compose,
        stopServices: coreSetupPlan.stopServices,
        upArgs,
        reuseCompletedSetup: false,
        run: (args) => runInteractive("docker", args, installPath),
        verifySetup: () => verifyCoreSetupResult(installPath, withOverrides, "source"),
        step: (step) => {
          updateStep = step;
          writeUpdateStatus(installPath, role, { status: "in_progress", step });
        },
      });
    } catch (error) {
      writeUpdateStatus(installPath, role, { status: "degraded", step: updateStep });
      throw error;
    }
  } else {
    code = await runInteractive("docker", upArgs, installPath);
    if (code !== 0) throw new Error(`Docker source restart failed with exit code ${code}.`);
  }

  const checkWebApp = shouldCheckWebHealth({ role, deploymentMode, selectedServices, filterRequested });
  console.error(checkWebApp ? "Waiting for API and web health checks..." : "Waiting for API health checks...");
  let successfulRuntimeOutput: RuntimeVerifierOutput | null = null;
  let caddy: CaddyUpdateResult | null = null;
  try {
    await waitForServerHealth(installPath, role, { checkWebApp });
    caddy = await runCaddyUpdateStep({ installPath, role, config, flags, mode: "source", withOverrides });
    const runtimeOutput = runRuntimeVerification(installPath, role, config);
    await persistRuntimeResult(installPath, role, runtimeOutput);
    if (runtimeOutput.status !== "passed") {
      const notificationDelivery = await dispatchRuntimeEvent(installPath, role, "post_update_failed", runtimeOutput.checks, new Date().toISOString());
      let monitoringProvision = "installed";
      try {
        monitoringProvision = await autoInstallRuntimeMonitoringServices(installPath, role);
      } catch {
        monitoringProvision = "failed";
      }
      writeUpdateStatus(installPath, role, {
        status: "degraded",
        step: "runtime-verification",
        caddy,
        checks: runtimeOutput.checks,
        restoreStatus: runtimeOutput.restoreStatus,
        restoreCommand: runtimeOutput.restoreCommand,
        notificationDelivery,
        monitoringProvision,
      });
      const restore = runtimeOutput.restoreCommand ? ` Restore with: ${runtimeOutput.restoreCommand}` : " restore_unavailable";
      throw new Error(`Post-update runtime verification failed; updated containers remain running.${restore}`);
    }
    successfulRuntimeOutput = runtimeOutput;
  } catch (error) {
    await runInteractive("docker", [...composeArgs(installPath, withOverrides, installMode, role), "ps"], installPath);
    throw error;
  }

  const automaticStorageMigration = runAutomaticStorageMigration(installPath, role, installMode, withOverrides);
  console.error(`Storage migration: ${automaticStorageMigration.status}${automaticStorageMigration.reason ? ` (${automaticStorageMigration.reason})` : ""}`);

  try {
    await autoInstallRuntimeMonitoringServices(installPath, role);
  } catch (error) {
    writeUpdateStatus(installPath, role, { status: "degraded", step: "monitoring-service", restoreStatus: "restore_unavailable", restoreCommand: null });
    throw new Error(`Runtime checks passed but monitoring service installation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const quickTest = await maybeRunQuickServerTest(client, installPath, role, config, flags);
  persistQuickServerTestOutcome(installPath, role, quickTest);
  if (quickTest.status === "failed") {
    if (flags.json === true) {
      printJson({ command: "update", status: "degraded", path: installPath, mode: "source", runtimeVerification: successfulRuntimeOutput, quickTest });
    }
    throw new Error("Authenticated quick server test failed; updated containers remain running.");
  }
  let sourceMetadata: ReturnType<typeof sourceUpdateMetadata>;
  try {
    sourceMetadata = sourceUpdateMetadata(installPath);
  } catch {
    const completion = buildUpdateCompletionOutcome({ status: "unavailable", attempts: 0, sanitizedReason: "source_revision_unavailable" });
    writeUpdateStatus(installPath, role, {
      status: completion.updateStatus,
      updateMode: "source",
      step: "completion-email",
      checks: successfulRuntimeOutput?.checks ?? [],
      runtimeCompletedAt: successfulRuntimeOutput?.completed_at,
      quickTest,
      automaticStorageMigration,
      completionEmailDelivery: completion.delivery,
    });
    if (flags.json === true) {
      printJson({ command: "update", status: completion.updateStatus, path: installPath, mode: "source", runtimeVerification: successfulRuntimeOutput, quickTest, completionEmailDelivery: completion.delivery });
    }
    throw new Error("Server update completed but its source revision could not be resolved for the admin completion email; updated containers remain running.");
  }
  const completion = await runUpdateCompletionEmailGate({
    installPath,
    role,
    updateMode: "source",
    installedVersion: sourceMetadata.installedVersion,
    sourceLinks: sourceMetadata.sourceLinks,
    previousStatus: previousUpdateStatus,
    deduplicateAcceptedVersion: flags["continuous-update"] === true,
  });
  writeUpdateStatus(installPath, role, {
    status: completion.updateStatus,
    installedVersion: sourceMetadata.installedVersion,
    caddy,
    updateMode: "source",
    sourceLinks: sourceMetadata.sourceLinks,
    sourceLink: selectUpdateSourceLink(sourceMetadata.sourceLinks)?.url,
    step: completion.updateStatus === "success" ? "complete" : "completion-email",
    checks: successfulRuntimeOutput?.checks ?? [],
    runtimeCompletedAt: successfulRuntimeOutput?.completed_at,
    quickTest,
    automaticStorageMigration,
    completionEmailDelivery: completion.delivery,
    completionEmailDeliveryId: completion.deliveryId,
    completionEmailPendingAt: completion.deliveryPendingAt,
    completedAt: completion.completedAt,
  });
  if (flags.json === true) {
    printJson({
      command: "update",
      status: completion.updateStatus,
      path: installPath,
      mode: "source",
      installedVersion: sourceMetadata.installedVersion,
      sourceLinks: sourceMetadata.sourceLinks,
      runtimeVerification: successfulRuntimeOutput,
      caddy,
      quickTest,
      automaticStorageMigration,
      completionEmailDelivery: completion.delivery,
      completedAt: completion.completedAt,
    });
  }
  if (completion.updateStatus === "degraded") {
    throw new Error("Server update completed but the admin completion email was not accepted; updated containers remain running.");
  }
  if (flags.json !== true) {
    console.log("Server updated, restarted, health checks passed, and the admin completion email was accepted.");
  }
  } finally {
    releaseUpdateLock();
  }
}

async function serverTest(
  client: OpenMatesClient,
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (flags.quick !== true && flags["quick-test"] !== true) {
    throw new Error("Usage: openmates server test --quick [--confirm-spend-credits] [--json]");
  }
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const result = await maybeRunQuickServerTest(client, installPath, role, config, flags, true);
  if (flags.json === true) printJson({ command: "test", role, quickTest: result });
  else if (result.status === "passed") console.log("Authenticated quick server test passed.");
  if (result.status === "failed") throw new Error("Authenticated quick server test failed.");
}

async function serverVerify(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const output = runRuntimeVerification(installPath, role, config);
  await persistRuntimeResult(installPath, role, output);
  if (flags.json === true) printJson(output);
  else console.log(`Runtime verification ${output.status} for ${role}.`);
  if (output.status !== "passed") throw new Error("One or more required runtime checks failed.");
}

async function serverMonitoring(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  if (rest[0] === "install-service") {
    const plan = planRuntimeMonitoringServices({ role, installPath, executablePath: resolve(process.argv[1] ?? "/usr/local/bin/openmates") });
    const files = [
      [plan.serviceName, plan.unit],
      [plan.timerName, plan.timer],
      [plan.watchdogServiceName, plan.watchdogUnit],
      [plan.watchdogTimerName, plan.watchdogTimer],
    ].filter((entry): entry is [string, string] => Boolean(entry[0] && entry[1]));
    if (flags["dry-run"] === true || flags.json === true) {
      printJson({ command: "monitoring install-service", status: "planned", role, files: files.map(([name, content]) => ({ name, content })) });
      return;
    }
    await installRuntimeMonitoringServices(installPath, role);
    console.log(`Installed runtime monitor and independent watchdog for ${role}.`);
    return;
  }

  if (rest[0] === "digest") {
    requireDocker();
    const deploymentMode = getInstallDeploymentMode(installPath, config);
    const environment = deploymentMode === "official_cloud"
      ? (readEnvMap(installPath).SERVER_ENVIRONMENT === "production" ? "production" : "development")
      : "self_host";
    const channel = typeof flags.channel === "string" ? flags.channel : "email,discord";
    const result = spawnSync(
      "docker",
      [
        ...composeArgs(installPath, config?.composeProfile === "full", getInstallMode(installPath, config), role),
        "exec", "-T", "api", "python", "-m", "backend.scripts.operational_monitoring",
        "--environment", environment, "--channels", channel,
        ...(flags.test === true ? ["--test"] : []),
      ],
      { cwd: installPath, encoding: "utf-8", timeout: 120_000 },
    );
    const outputLine = result.stdout.trim().split("\n").filter(Boolean).at(-1);
    if (!outputLine) throw new Error("Operational report command returned no structured output.");
    const output = JSON.parse(outputLine) as {
      delivery_state: string;
      report_id: string;
      report_sha256: string;
      receipts: Array<{ environment: "development" | "production" | "self_host"; channel: "email" | "discord"; state: "queued" | "accepted" | "failed" | "unavailable"; attempt_count: number; occurred_at: string; sanitized_failure_class?: string; destination_source?: string; fallback_used?: boolean }>;
    };
    const accepted = output.delivery_state === "accepted";
    const state = await readOperationalReportState(installPath, role);
    const nextState = accepted
      ? { ...state, incidentOpen: false, incidentOpenedAt: undefined, lastAcceptedReportAt: new Date().toISOString() }
      : state;
    await writeOperationalReportState(installPath, role, nextState);
    const metricsDir = join(installPath, ".openmates", "runtime-health", "metrics");
    mkdirSync(metricsDir, { recursive: true, mode: 0o700 });
    if (accepted) {
      writeFileSync(
        join(metricsDir, "operational-report.prom"),
        `operational_report_last_success_timestamp_seconds{environment="${output.receipts[0]?.environment ?? environment}"} ${Math.floor(Date.now() / 1000)}\n`,
        { mode: 0o600 },
      );
    }
    const redactedReceipts = output.receipts.map((receipt) => buildOperationalDeliveryReceipt({
      environment: receipt.environment,
      reportId: output.report_id,
      reportSha256: output.report_sha256,
      channel: receipt.channel,
      state: receipt.state,
      attemptCount: receipt.attempt_count,
      occurredAt: receipt.occurred_at,
      sanitizedFailureClass: receipt.sanitized_failure_class,
      destinationSource: receipt.destination_source,
      fallbackUsed: receipt.fallback_used,
    }));
    const receiptDir = join(installPath, ".openmates", "runtime-health", "receipts");
    mkdirSync(receiptDir, { recursive: true, mode: 0o700 });
    const receiptMonth = new Date().toISOString().slice(0, 7);
    for (const receipt of redactedReceipts) {
      appendFileSync(join(receiptDir, `${receiptMonth}.jsonl`), `${JSON.stringify(receipt)}\n`, { mode: 0o600 });
    }
    const displayed = { command: "monitoring digest", reportId: output.report_id, reportSha256: output.report_sha256, deliveryState: output.delivery_state, receipts: redactedReceipts };
    if (flags.json === true) printJson(displayed);
    else console.log(JSON.stringify(displayed, null, 2));
    if (result.status !== 0 || output.delivery_state !== "accepted") throw new Error("Operational report delivery did not succeed on every requested channel.");
    return;
  }

  if (rest[0] === "report-watchdog") {
    const reportState = await readOperationalReportState(installPath, role);
    const evaluated = evaluateOperationalReportFreshness(reportState, new Date());
    await writeOperationalReportState(installPath, role, evaluated.state);
    const delivery = evaluated.event
      ? await dispatchRuntimeEvent(
          installPath,
          role,
          evaluated.event.type === "operational_report_recovered" ? "recovery" : "monitor_stale",
          [{ id: "operational.report", status: evaluated.event.type === "operational_report_recovered" ? "passed" : "failed", required: true, duration_ms: 0, sanitized_reason: evaluated.event.reason }],
          new Date().toISOString(),
        )
      : [];
    if (flags.json === true) printJson({ command: "monitoring report-watchdog", event: evaluated.event, delivery, state: evaluated.state });
    else console.log(JSON.stringify({ event: evaluated.event, delivery, state: evaluated.state }, null, 2));
    return;
  }

  const state = await readRuntimeIncidentState(installPath, role);
  if (rest[0] === "status") {
    const watchdog = evaluateRuntimeWatchdog(state, new Date());
    const output = { role, ...state, stale: watchdog.notification?.kind === "stale" };
    if (flags.json === true) printJson(output);
    else console.log(JSON.stringify(output, null, 2));
    return;
  }
  if (rest[0] !== "run") throw new Error("Usage: openmates server monitoring run|status|install-service|digest|report-watchdog [--role core|upload|preview]");

  if (flags.watchdog === true) {
    const evaluated = evaluateRuntimeWatchdog(state, new Date());
    await writeRuntimeIncidentState(installPath, role, evaluated.state);
    const delivery = evaluated.notification
      ? await dispatchRuntimeEvent(installPath, role, "monitor_stale", [], new Date().toISOString())
      : [];
    if (flags.json === true) printJson({ role, notification: evaluated.notification, delivery, state: evaluated.state });
    return;
  }

  let output: RuntimeVerifierOutput;
  try {
    requireDocker();
    const inventoryRefreshed = refreshStorageRuntimeInventory(
      installPath, role, getInstallMode(installPath, config), config?.composeProfile === "full",
    );
    output = runRuntimeVerification(installPath, role, config);
    if (!inventoryRefreshed) {
      output.checks.push({ id: "core.storage_migration_inventory", status: "failed", required: false,
        duration_ms: 0, failureClass: "configuration", sanitized_reason: "runtime_inventory_refresh_unavailable" });
    }
  } catch (error) {
    console.error(`Runtime verifier unavailable: ${error instanceof Error ? error.name : "UnknownError"}`);
    output = {
      status: "failed",
      role,
      completed_at: Date.now() / 1000,
      checks: [{
        id: `${role}.runtime_verifier_available`,
        status: "failed",
        required: true,
        duration_ms: 0,
        failureClass: "critical_availability",
        sanitized_reason: "runtime_verifier_unavailable",
      }],
    };
  }
  await persistRuntimeResult(installPath, role, output);
  let nextState = await readRuntimeIncidentState(installPath, role);
  const heartbeat = evaluateRuntimeHeartbeat(nextState, new Date());
  nextState = heartbeat.state;
  await writeRuntimeIncidentState(installPath, role, nextState);
  const heartbeatDelivery = heartbeat.notification
    ? await dispatchRuntimeEvent(installPath, role, "daily_heartbeat", output.checks, new Date().toISOString())
    : [];
  if (flags.json === true) printJson({ ...output, notification: heartbeat.notification, notificationDelivery: heartbeatDelivery });
  if (output.status !== "passed") throw new Error("Runtime monitor found required check failures.");
}

async function serverNotifications(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  if (rest[0] !== "test") throw new Error("Usage: openmates server notifications test --channel email|discord|webhook|all [--json]");
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const channel = typeof flags.channel === "string" ? flags.channel : "all";
  if (!new Set(["email", "discord", "webhook", "all"]).has(channel)) throw new Error("--channel must be email, discord, webhook, or all.");
  const eventKind = typeof flags["event-kind"] === "string" ? flags["event-kind"] : "delivery_test";
  if (!new Set(["delivery_test", "incident", "critical", "recovery"]).has(eventKind)) {
    throw new Error("--event-kind must be delivery_test, incident, critical, or recovery.");
  }
  if (eventKind !== "delivery_test" && readEnvMap(installPath).SERVER_ENVIRONMENT !== "development") {
    throw new Error("Synthetic notification event kinds are restricted to development.");
  }
  const notificationConfig = runtimeNotificationConfig(installPath);
  if (channel !== "all") {
    if (channel !== "email") notificationConfig.email = undefined;
    if (channel !== "discord") notificationConfig.discordWebhookUrl = undefined;
    if (channel !== "webhook") notificationConfig.genericWebhook = undefined;
  }
  const deliveries = await deliverRuntimeNotification(notificationConfig, {
    role,
    kind: eventKind as RuntimeNotificationPayload["kind"],
    occurredAt: new Date().toISOString(),
    environment: notificationConfig.environment,
    serverName: notificationConfig.serverName || `${notificationConfig.environment}-${role}`,
    deploymentMode: notificationConfig.deploymentMode,
    version: notificationConfig.version,
    checkIds: [eventKind === "delivery_test" ? "monitor" : "core.object_storage"],
    sanitizedReason: eventKind === "recovery" ? "storage_available" : eventKind === "delivery_test" ? "operator_requested_delivery_test" : "storage_unavailable",
  });
  const output = {
    command: "notifications test",
    role,
    eventKind,
    configured: deliveries.length > 0,
    discordDestination: channel === "discord" || channel === "all"
      ? { source: notificationConfig.discordDestinationSource, fallbackUsed: notificationConfig.discordFallbackUsed }
      : undefined,
    deliveries,
  };
  if (flags.json === true && flags.compact === true) console.log(JSON.stringify(output));
  else if (flags.json === true) printJson(output);
  else console.log(JSON.stringify(output, null, 2));
  if (deliveries.some((delivery) => delivery.status === "exhausted")) throw new Error("One or more notification delivery tests failed.");
}

async function serverReset(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  ensureRuntimeMetricsDirectory(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const installMode = getInstallMode(installPath, config);

  const userDataOnly = flags["delete-user-data-only"] === true;

  if (userDataOnly) {
    console.error("\nWARNING: This will delete all user data (database and cache).");
    console.error("Server configuration and code will be preserved.\n");
  } else {
    console.error("\nWARNING: This will stop the server and delete ALL data including:");
    console.error("  - Database (all user accounts, chats, settings)");
    console.error("  - Cache");
    console.error("  - All Docker volumes\n");
  }

  if (flags.yes !== true) {
    const confirmed = await confirmDestructive("DELETE ALL DATA");
    if (!confirmed) {
      console.error("Reset cancelled.");
      return;
    }
  }

  console.error("Resetting server...");

  if (userDataOnly) {
    // Stop, remove specific volumes, restart
    const downArgs = [...composeArgs(installPath, withOverrides, installMode, role), "down"];
    let code = await runInteractive("docker", downArgs, installPath);
    if (code !== 0) process.exit(code);

    // Remove data volumes. Keep the legacy database volume name for older installs.
    for (const vol of ["openmates-cache-data", "openmates-postgres-data", "openmates-cms-database-data"]) {
      try {
        exec(`docker volume rm ${vol}`, installPath);
        console.error(`  Removed volume: ${vol}`);
      } catch {
        // Volume may not exist
      }
    }

    // Source installs rebuild after clearing data. Image installs restart from pulled images.
    if (installMode === "source") {
      const buildArgs = [...composeArgs(installPath, withOverrides, installMode, role), "build"];
      code = await runInteractive("docker", buildArgs, installPath);
      if (code !== 0) process.exit(code);
    }

    ensureSourceBindDirectories(installPath, installMode, role);
    const upArgs = [...composeArgs(installPath, withOverrides, installMode, role), "up", "-d"];
    code = await runInteractive("docker", upArgs, installPath);
    if (code !== 0) process.exit(code);
  } else {
    // Full reset: remove everything
    const args = [...composeArgs(installPath, withOverrides, installMode, role), "down", "-v"];
    const code = await runInteractive("docker", args, installPath);
    if (code !== 0) process.exit(code);
  }

  if (flags.json === true) {
    printJson({ command: "reset", status: "success", path: installPath, userDataOnly });
  } else {
    console.log("Server reset complete.");
    if (!userDataOnly) {
      console.log("Run 'openmates server start' to start fresh.");
    }
  }
}

async function serverMakeAdmin(
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);

  const email = rest[0];
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error(
      "Usage: openmates server make-admin <email>\n" +
      "Provide a valid email address of the user to grant admin privileges.",
    );
  }

  console.error(`Granting admin privileges to ${email}...`);
  const code = await runInteractive(
    "docker",
    ["exec", "api", "python", "/app/backend/scripts/create_admin.py", email],
    installPath,
  );
  if (code !== 0) {
    throw new Error(
      "Failed to grant admin privileges. Make sure:\n" +
      "  - The server is running ('openmates server status')\n" +
      "  - The user has signed up with this email address",
    );
  }

  if (flags.json === true) {
    printJson({ command: "make-admin", status: "success", email });
  } else {
    console.log(`Admin privileges granted to ${email}.`);
  }
}

async function serverFeatures(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const action = rest[0] ?? "list";
  const featureId = rest[1];
  const installPath = resolveServerPath(flags);
  const installMode = getInstallMode(installPath);
  if (installMode === "image") ensureImageRuntimeConfig(installPath);
  const configPath = installMode === "image" ? imageBackendConfigPath(installPath) : join(installPath, BACKEND_CONFIG_FILE);
  if (!existsSync(configPath)) {
    throw new Error(`Backend config not found at ${configPath}. Run 'openmates server install' first or pass --path <dir>.`);
  }

  const content = readFileSync(configPath, "utf-8");
  const overrides = parseFeatureOverrides(content);
  const writeOverrides = (nextOverrides: FeatureOverrides) => {
    writeFileSync(configPath, updateFeatureOverridesContent(content, nextOverrides));
    console.log(`Updated ${configPath}`);
    console.log("Restart the server for feature changes to take effect: openmates server restart");
  };

  if (action === "list") {
    console.log("Feature overrides:");
    console.log(`  enabled: ${overrides.enabled.length ? overrides.enabled.join(", ") : "none"}`);
    console.log(`  disabled: ${overrides.disabled.length ? overrides.disabled.join(", ") : "none"}`);
    console.log("\nKnown off-by-default features:");
    for (const [id, reason] of OFF_BY_DEFAULT_FEATURES.entries()) {
      const override = overrides.enabled.includes(id) ? "enabled override" : overrides.disabled.includes(id) ? "disabled override" : "default off";
      console.log(`  ${id} (${featureKind(id)}): ${override} - ${reason}`);
    }
    return;
  }

  if (!featureId) {
    throw new Error(`Usage: openmates server features ${action} <feature-id>`);
  }

  if (action === "enable") {
    writeOverrides({
      enabled: normalizeFeatureList([...overrides.enabled, featureId]),
      disabled: overrides.disabled.filter((id) => id !== featureId),
    });
    return;
  }

  if (action === "disable") {
    writeOverrides({
      enabled: overrides.enabled.filter((id) => id !== featureId),
      disabled: normalizeFeatureList([...overrides.disabled, featureId]),
    });
    return;
  }

  if (action === "reset") {
    writeOverrides({
      enabled: overrides.enabled.filter((id) => id !== featureId),
      disabled: overrides.disabled.filter((id) => id !== featureId),
    });
    return;
  }

  if (action === "explain") {
    const defaultReason = OFF_BY_DEFAULT_FEATURES.get(featureId);
    const override = overrides.enabled.includes(featureId) ? "enabled" : overrides.disabled.includes(featureId) ? "disabled" : "none";
    const defaultState = defaultReason ? "off" : "on";
    const effective = override === "enabled" ? "enabled" : override === "disabled" ? "disabled" : defaultState === "on" ? "enabled" : "disabled";
    console.log(`Feature: ${featureId}`);
    console.log(`Kind: ${featureKind(featureId)}`);
    console.log(`Default: ${defaultState}${defaultReason ? ` (${defaultReason})` : ""}`);
    console.log(`Override: ${override}`);
    console.log(`Effective after restart: ${effective}`);
    return;
  }

  throw new Error(`Unknown server features command '${action}'. Use list, enable, disable, reset, or explain.`);
}

async function serverAiModelsAdd(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const installMode = getInstallMode(installPath);
  const overlayPath = localModelsOverlayPath(installPath, installMode);

  const runtimeInput = typeof flags.runtime === "string"
    ? flags.runtime
    : await promptChoice(
        "Which local runtime should OpenMates use?",
        [
          { value: "ollama", label: "Ollama" },
          { value: "lm-studio", label: "LM Studio" },
          { value: "llama-cpp", label: "llama.cpp server (llama-server)" },
          { value: "vllm", label: "vLLM" },
          { value: "custom", label: "Custom OpenAI-compatible API" },
        ],
        "ollama",
      );
  const runtimeKey = normalizeRuntimeKey(runtimeInput);
  const runtime = LOCAL_MODEL_RUNTIME_DEFAULTS[runtimeKey];
  const baseUrl = typeof flags["base-url"] === "string"
    ? flags["base-url"]
    : await promptText("OpenAI-compatible base URL", runtime.baseUrl);
  const apiKey = typeof flags["api-key"] === "string"
    ? flags["api-key"]
    : runtimeKey === "custom"
      ? await promptText("API key", runtime.apiKey)
      : runtime.apiKey;

  let availableModels: string[] = [];
  try {
    availableModels = await fetchLocalModelIds(baseUrl, apiKey);
  } catch (error) {
    console.error(`Could not fetch /v1/models: ${error instanceof Error ? error.message : String(error)}`);
  }

  const rawModelId = typeof flags.model === "string"
    ? flags.model
    : availableModels.length
      ? await promptChoice(
          "Which installed model should OpenMates add?",
          [...availableModels.map((id) => ({ value: id, label: id })), { value: "manual", label: "Enter manually" }],
          availableModels[0],
        )
      : await promptText("Local model ID");
  const serverModelId = rawModelId === "manual" ? await promptText("Local model ID") : rawModelId;
  if (!serverModelId) throw new Error("Model ID is required.");

  const inferredCreator = inferCreatorId(serverModelId);
  const creatorInput = typeof flags.creator === "string"
    ? flags.creator
    : await promptChoice(
        "Who created the model?",
        MODEL_CREATOR_OPTIONS.map((option) => ({ value: option.id, label: option.name })),
        inferredCreator,
      );
  const providerId = creatorInput === "custom"
    ? normalizeCreatorId(await promptText("Custom creator/provider ID", "custom_local"))
    : normalizeCreatorId(creatorInput);
  const providerName = providerId === creatorInput ? creatorDisplayName(providerId) : providerId;
  const internalModelId = typeof flags.id === "string" ? sanitizeModelId(flags.id) : `${sanitizeModelId(serverModelId)}-local`;
  const displayName = typeof flags.name === "string" ? flags.name : await promptText("Display name", serverModelId);
  const supportsImages = boolFromFlag(flags.images ?? flags.image ?? flags.vision, false);
  const supportsTools = boolFromFlag(flags.tools ?? flags["tool-use"], false);
  const contextWindowInput = typeof flags["context-window"] === "string"
    ? flags["context-window"]
    : await promptText("Context window tokens", "32768");
  const contextWindow = Number.parseInt(contextWindowInput, 10) || 32768;
  // Slow CPU inference can need minutes per reply: `--timeout <seconds>` lifts the backend request timeout (default 600).
  const timeoutSeconds = typeof flags.timeout === "string" ? Number.parseInt(flags.timeout, 10) : 0;
  if (typeof flags.timeout === "string" && !(timeoutSeconds > 0)) throw new Error("--timeout must be a positive number of seconds.");

  if (flags["skip-test"] !== true) {
    console.error(`Testing ${runtime.label} model '${serverModelId}'...`);
    const testOutput = await testLocalModel(baseUrl, apiKey, serverModelId, Math.max(120, timeoutSeconds) * 1000);
    if (!testOutput) throw new Error("Local model test returned no content. Not saving model.");
    console.error(`Test response: ${testOutput}`);
  }

  const model = {
    id: internalModelId,
    name: displayName,
    description: `${displayName} served locally through ${runtime.label}.`,
    country_origin: "local",
    for_app_skill: "ai.ask",
    allow_auto_select: false,
    local: true,
    self_hosted: true,
    input_types: supportsImages ? ["text", "image"] : ["text"],
    output_types: ["text"],
    default_server: runtime.serverId,
    servers: [
      {
        id: runtime.serverId,
        name: runtime.label,
        model_id: serverModelId,
        region: "local",
        base_url: baseUrl.replace(/\/+$/, ""),
        api_key: apiKey,
        supports_tools: supportsTools,
        ...(timeoutSeconds > 0 ? { timeout_seconds: timeoutSeconds } : {}),
      },
    ],
    pricing: { fixed: { credits: 0 } },
    costs: {
      input_per_million_token: { price: 0, currency: "USD", max_context: contextWindow },
      output_per_million_token: { price: 0, currency: "USD", max_context: contextWindow },
    },
    features: {
      streaming: true,
      tool_use: supportsTools,
      max_context: contextWindow,
    },
  };

  upsertLocalModel(overlayPath, providerId, providerName, model);
  if (installMode === "image") ensureImageRuntimeConfig(installPath);

  if (flags.json === true) {
    printJson({ command: "server ai models add", status: "success", model: `${providerId}/${internalModelId}`, overlayPath });
  } else {
    console.log(`Added local model: ${providerId}/${internalModelId}`);
    console.log(`Updated ${overlayPath}`);
    console.log("Restart the server for model changes to take effect: openmates server restart");
    console.log("Self-hosted local models charge 0 credits; token usage may still be recorded in usage history.");
  }
}

async function serverAiModelsList(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const overlayPath = localModelsOverlayPath(installPath);
  const overlay = readLocalModelOverlay(overlayPath);
  const models = localModelsFromOverlay(overlay).map(({ providerId, model }) => ({
    id: `${providerId}/${String(model.id ?? "")}`,
    name: model.name ?? model.id,
    server: Array.isArray(model.servers) ? (model.servers[0] as Record<string, unknown> | undefined)?.id : undefined,
    serverModelId: Array.isArray(model.servers) ? (model.servers[0] as Record<string, unknown> | undefined)?.model_id : undefined,
  }));
  if (flags.json === true) {
    printJson({ overlayPath, models });
    return;
  }
  if (!models.length) {
    console.log("No local AI models configured. Add one with: openmates server ai models add");
    return;
  }
  console.log("Local AI models:");
  for (const model of models) {
    console.log(`  ${model.id} (${model.server}: ${model.serverModelId})`);
  }
}

async function serverAiModelsTest(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const overlayPath = localModelsOverlayPath(installPath);
  const fullModelId = rest[0];
  if (!fullModelId || !fullModelId.includes("/")) throw new Error("Usage: openmates server ai models test <provider/model-id>");
  const [providerId, modelId] = fullModelId.split("/", 2);
  const overlay = readLocalModelOverlay(overlayPath);
  const provider = overlay.providers.find((item) => item.provider_id === providerId);
  const model = provider?.models.find((item) => item.id === modelId);
  const server = Array.isArray(model?.servers) ? model.servers[0] as Record<string, unknown> | undefined : undefined;
  if (!server) throw new Error(`Local model not found in ${overlayPath}: ${fullModelId}`);
  const baseUrl = String(server.base_url ?? "");
  const apiKey = String(server.api_key ?? "local");
  const serverModelId = String(server.model_id ?? "");
  const output = await testLocalModel(baseUrl, apiKey, serverModelId);
  if (flags.json === true) {
    printJson({ model: fullModelId, status: "success", output });
  } else {
    console.log(`Model test succeeded: ${fullModelId}`);
    console.log(`Response: ${output}`);
  }
}

async function serverAiModelsRemove(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const overlayPath = localModelsOverlayPath(installPath);
  const fullModelId = rest[0];
  if (!fullModelId) throw new Error("Usage: openmates server ai models remove <provider/model-id>");
  const removed = removeLocalModel(overlayPath, fullModelId);
  if (flags.json === true) {
    printJson({ command: "server ai models remove", status: removed ? "success" : "not_found", model: fullModelId });
  } else if (removed) {
    console.log(`Removed local model: ${fullModelId}`);
    console.log("Restart the server for model changes to take effect: openmates server restart");
  } else {
    console.log(`Local model not found: ${fullModelId}`);
  }
}

async function serverAi(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const area = rest[0];
  const action = rest[1] ?? "list";
  const args = rest.slice(2);
  if (area === "key") return serverAiKey(rest.slice(1), flags);
  if (area === "status") return serverAiStatus(flags);
  if (area !== "models") throw new Error("Usage: openmates server ai models <add|list|test|remove> | openmates server ai key <openrouter|openmates> | openmates server ai status");
  switch (action) {
    case "add":    return serverAiModelsAdd(flags);
    case "list":   return serverAiModelsList(flags);
    case "test":   return serverAiModelsTest(args, flags);
    case "remove": return serverAiModelsRemove(args, flags);
    default:
      throw new Error(`Unknown server ai models command '${action}'. Use add, list, test, or remove.`);
  }
}

async function serverBackup(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const action = rest[0];
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);

  if (action === "list") {
    const dir = roleBackupDir(installPath, role);
    const files = existsSync(dir) ? readdirSync(dir).filter((item) => item.endsWith(".tar.gz")).sort() : [];
    if (flags.json === true) {
      printJson({ role, backupDir: dir, files });
      return;
    }
    console.log(`Backups for ${role}:`);
    if (!files.length) {
      console.log("  none");
      return;
    }
    for (const file of files) console.log(`  ${join(dir, file)}`);
    return;
  }

  requireDocker();
  const output = typeof flags.output === "string" ? flags.output : undefined;
  const archivePath = createServerBackup(installPath, role, {
    output,
    includeObservability: flags["include-observability"] === true,
  });

  if (flags.json === true) {
    printJson({ command: "backup", status: "success", role, file: archivePath });
  } else {
    console.log(`Backup created: ${archivePath}`);
  }
}

async function serverRestore(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const file = typeof flags.file === "string" ? flags.file : "";
  if (!file) throw new Error("Usage: openmates server restore --file <backup.tar.gz> [--role core|upload|preview] [--yes]");
  const restorePlan = planRestore({ role, file, yes: flags.yes === true });

  if (restorePlan.requiresConfirmation) {
    console.error(`\nWARNING: This will restore ${role} data from ${file}.`);
    const confirmed = await confirmDestructive("RESTORE OPENMATES BACKUP");
    if (!confirmed) {
      console.error("Restore cancelled.");
      return;
    }
  }

  // Reject invalid or unsafe archives before touching running services. The
  // restore path validates again after shutdown in case the archive changes.
  withValidatedServerBackup(installPath, role, file, () => {}, tmpdir());
  const withOverrides = config?.composeProfile === "full";
  const installMode = getInstallMode(installPath, config);
  const stopArgs = [...composeArgs(installPath, withOverrides, installMode, role), "stop", ...restoreStopServices(installPath, withOverrides, installMode, role)];
  let code = await runInteractive("docker", stopArgs, installPath);
  if (code !== 0) process.exit(code);
  restoreServerBackup(installPath, role, file);
  ensureRuntimeMetricsDirectory(installPath);
  ensureSourceBindDirectories(installPath, installMode, role);
  code = await runInteractive("docker", [...composeArgs(installPath, withOverrides, installMode, role), "up", "-d"], installPath);
  if (code !== 0) process.exit(code);
  await waitForServerHealth(installPath, role);

  if (flags.json === true) {
    printJson({ command: "restore", status: "success", role, file });
  } else {
    console.log(`Restore completed for ${role}.`);
  }
}

async function serverUninstall(flags: Record<string, string | boolean>): Promise<void> {
  requireDocker();
  const installPath = resolveServerPath(flags);
  ensureGitWorkDirEnv(installPath);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const withOverrides = config?.composeProfile === "full";
  const keepData = flags["keep-data"] === true;

  console.error("\nWARNING: This will completely uninstall OpenMates:");
  console.error(`  - Stop and remove all containers`);
  if (!keepData) {
    console.error("  - Delete all Docker volumes (database, cache — ALL DATA LOST)");
  } else {
    console.error("  - Docker volumes will be PRESERVED (data can be restored)");
  }
  console.error("  - Remove locally built Docker images");
  console.error("  - Remove the Docker network");
  console.error(`  - Delete the installation directory: ${installPath}`);
  console.error("");

  if (flags.yes !== true) {
    const confirmed = await confirmDestructive("UNINSTALL OPENMATES");
    if (!confirmed) {
      console.error("Uninstall cancelled.");
      return;
    }
  }

  console.error("Uninstalling OpenMates...");

  // 1. Stop containers and remove volumes + locally built images
  const downArgs = [...composeArgs(installPath, withOverrides, getInstallMode(installPath, config), role), "down", "--rmi", "local"];
  if (!keepData) {
    downArgs.push("-v");
  }
  await runInteractive("docker", downArgs, installPath);

  // 2. Remove Docker network
  try {
    exec("docker network rm openmates", installPath);
    console.error("  Removed Docker network: openmates");
  } catch {
    // Network may not exist or may be in use
  }

  // 3. Remove installation directory
  try {
    rmSync(installPath, { recursive: true, force: true });
    console.error(`  Removed installation directory: ${installPath}`);
  } catch (e: unknown) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== "EACCES" && code !== "EPERM") {
      console.error(`  Could not remove ${installPath}: ${e instanceof Error ? e.message : e}`);
    } else {
      // Files written by containers into bind mounts are root-owned.
      const image = spawnSync("docker", ["image", "inspect", "postgres:13-alpine"], { stdio: "ignore" }).status === 0
        ? "postgres:13-alpine" : "alpine:3.20";
      const cleanup = spawnSync("docker", rootCleanupDockerArgs(installPath, image), { encoding: "utf8" });
      try {
        if (cleanup.status !== 0) throw new Error(cleanup.stderr.trim() || `docker exited ${cleanup.status}`);
        rmSync(installPath, { recursive: true, force: true });
        console.error(`  Removed installation directory: ${installPath} (container-owned files removed through Docker)`);
      } catch (retryError: unknown) {
        console.error(`  Could not remove ${installPath}: ${retryError instanceof Error ? retryError.message : retryError}`);
        console.error(`  Remove it by hand: sudo rm -rf ${installPath}`);
      }
    }
  }

  // 4. Remove server config
  removeServerConfig();

  if (flags.json === true) {
    printJson({ command: "uninstall", status: "success", path: installPath, keepData });
  } else {
    console.log("\nOpenMates has been uninstalled.");
    if (keepData) {
      console.log("Docker volumes were preserved. Reinstall and restart to recover data.");
    }
  }
}

async function serverPreflight(flags: Record<string, string | boolean>): Promise<void> {
  const installPath = resolveServerPath(flags);
  const config = loadConfigForInstallPath(installPath);
  const role = getServerRole(flags, config);
  const services = hasServiceFilter(flags) ? selectedComposeServices(role, flags) : [];
  const missingEnvKeys = missingRequiredEnvKeys(installPath, role);
  const secretPreflight = runtimeSecretPreflight(installPath, role);
  const missingOrUnverifiedSecrets = [
    ...missingEnvKeys,
    ...secretPreflight.importedVaultMissing,
    ...secretPreflight.importedVaultUnavailable,
  ];
  const updatePlan = planServerUpdate({ role, selectedServices: services, dryRun: true, continuous: true, missingRequiredSecrets: missingOrUnverifiedSecrets });
  const runtimePlan = planServerRuntime({
    role,
    profile: getCoreProfile(flags, config),
    withAlerts: flags["with-alerts"] === true,
  });
  const caddyPlan = planCaddyCommand({ role, action: "status" });
  const preflight = {
    command: "preflight",
    status: updatePlan.blocked ? "blocked" : "ok",
    path: installPath,
    role,
    profile: runtimePlan.profile,
    services: hasServiceFilter(flags) ? services : "all",
    healthChecks: runtimePlan.healthChecks,
    updateSteps: updatePlan.steps,
    backupName: updatePlan.backupName,
    missingRequiredEnvKeys: missingEnvKeys,
    secretPreflight,
    missingOrUnverifiedSecrets,
    blocked: updatePlan.blocked,
    blockReason: updatePlan.blockReason,
    caddy: caddyPlan,
  };

  if (flags.json === true) {
    printJson(preflight);
    return;
  }

  console.log("Server preflight plan:");
  console.log(`  Role:          ${role}`);
  console.log(`  Profile:       ${runtimePlan.profile ?? "n/a"}`);
  console.log(`  Services:      ${hasServiceFilter(flags) ? services.join(", ") : "all"}`);
  console.log(`  Backup:        ${updatePlan.backupName ?? "none"}`);
  console.log(`  Env preflight: ${missingEnvKeys.length ? `missing ${missingEnvKeys.join(", ")}` : "ok"}`);
  console.log(`  Vault secrets: ${formatSecretPreflight(secretPreflight)}`);
  if (updatePlan.blocked) console.log(`  Blocked:       ${updatePlan.blockReason}`);
  console.log(`  Health checks: ${runtimePlan.healthChecks.join(", ")}`);
  console.log(`  Caddy steps:   ${caddyPlan.steps.join(" -> ")}`);
}

async function serverCaddy(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  if (rest[0] === "update") {
    if (flags["caddy-config"] === true) throw new Error("Provide --caddy-config <file>.");
    const installPath = resolveServerPath(flags);
    const config = loadConfigForInstallPath(installPath);
    const role = getServerRole(flags, config);
    try {
      const plan = caddyUpdatePlan(installPath, role, config, flags);
      const retryCommand = caddyUpdateRetryCommand({ installPath, role, configPath: plan.configPath, profile: plan.profile });
      if (flags["dry-run"] === true) {
        if (flags.json === true) printJson({ command: "caddy update", ...plan, role, path: installPath, mode: getInstallMode(installPath, config), retryCommand });
        else console.log(`Caddy release update: ${plan.status}\nRun: ${retryCommand}`);
        return;
      }
      const result = plan.status === "not_installed" ? { status: "not_installed" } : await updateCaddyOnly(installPath, role, config, { ...flags, "caddy-config": plan.configPath });
      if (flags.json === true) printJson({ command: "caddy update", role, ...result });
      else console.log(`Caddy: ${result.status}`);
    } catch (error) {
      const reason = error instanceof Error && /^caddy_[a-z_:-]+$/.test(error.message) ? error.message : "caddy_update_failed";
      const retryCommand = caddyRetryForInstall(installPath, role, flags, reason);
      throw new Error(`Caddy update failed (${reason}).\nAfter resolving the reported problem, run:\n${retryCommand}`);
    }
    return;
  }
  const action = (rest[0] ?? "status") as CaddyAction;
  if (!["check", "status", "diff", "apply"].includes(action)) {
    throw new Error("Usage: openmates server caddy check|status|diff|apply|update [--role core|upload|preview]");
  }
  const config = loadServerConfig();
  const role = getServerRole(flags, config);
  const appliedPath = typeof flags.config === "string" ? flags.config : "/etc/caddy/Caddyfile";
  const templatePath = packagedCaddyTemplatePath(role);
  if (!existsSync(templatePath)) throw new Error(`Packaged Caddy template not found: ${templatePath}`);
  const plan = planCaddyCommand({ role, action, appliedPath });
  const payload = {
    ...plan,
    templatePath,
    templateHash: fileHash(templatePath),
    appliedHash: fileHash(appliedPath),
    drift: fileHash(templatePath) !== fileHash(appliedPath),
  };

  if (flags.json === true) {
    printJson(payload);
    return;
  }

  if (action === "check") {
    execSync(`caddy validate --config ${shellQuote(templatePath)}`, { stdio: "inherit" });
    console.log(`Caddy template is valid for ${role}.`);
    return;
  }

  if (action === "diff") {
    if (!existsSync(appliedPath)) throw new Error(`Applied Caddyfile not found: ${appliedPath}`);
    try {
      execSync(`diff -u ${shellQuote(appliedPath)} ${shellQuote(templatePath)}`, { stdio: "inherit" });
    } catch (error) {
      const status = typeof error === "object" && error !== null && "status" in error ? (error as { status?: number }).status : undefined;
      if (status !== 1) throw error;
    }
    return;
  }

  if (action === "apply") {
    execSync(`caddy validate --config ${shellQuote(templatePath)}`, { stdio: "inherit" });
    if (flags.yes !== true) {
      console.error(`\nWARNING: This will replace ${appliedPath} with the packaged ${role} Caddyfile.`);
      const confirmed = await confirmDestructive("APPLY CADDYFILE");
      if (!confirmed) {
        console.error("Caddy apply cancelled.");
        return;
      }
    }
    const backupPath = `${appliedPath}.openmates-backup-${nowStamp()}`;
    const hadExistingCaddyfile = existsSync(appliedPath);
    try {
      mkdirSync(dirname(appliedPath), { recursive: true });
      if (hadExistingCaddyfile) copyFileSync(appliedPath, backupPath);
      copyFileSync(templatePath, appliedPath);
      execSync("systemctl reload caddy", { stdio: "inherit" });
    } catch (error) {
      throw new Error(`Could not apply Caddyfile. Run with sudo or use --config <writable path>. ${error instanceof Error ? error.message : String(error)}`);
    }
    console.log(`Applied Caddyfile for ${role}. ${hadExistingCaddyfile ? `Backup: ${backupPath}` : "No previous Caddyfile existed."}`);
    return;
  }

  console.log(`Caddy ${action} plan:`);
  console.log(`  Role:          ${payload.role}`);
  console.log(`  Template:      ${payload.templatePath}`);
  console.log(`  Applied:       ${payload.appliedPath}`);
  console.log(`  Template hash: ${payload.templateHash ?? "missing"}`);
  console.log(`  Applied hash:  ${payload.appliedHash ?? "missing"}`);
  console.log(`  Drift:         ${payload.drift ? "yes" : "no"}`);
  console.log(`  Steps:         ${payload.steps.join(" -> ")}`);
}

async function serverEnv(rest: string[], flags: Record<string, string | boolean>): Promise<void> {
  const action = rest[0] ?? "list";
  const installPath = resolveServerPath(flags);
  const content = readEnvContent(installPath);
  const entries = parseEnvEntries(content);

  if (action === "list") {
    const category = typeof flags.category === "string" ? flags.category : rest[1];
    const filtered = category ? entries.filter((entry) => entry.category === category) : entries;
    if (flags.json === true) {
      printJson({ command: "env list", path: envPathForInstall(installPath), entries: filtered });
      return;
    }
    let lastCategory = "";
    for (const entry of filtered) {
      if (entry.category !== lastCategory) {
        lastCategory = entry.category;
        console.log(`\n${entry.category}:`);
      }
      console.log(`  ${entry.key}=${entry.redactedValue}`);
    }
    if (!filtered.length) console.log("No env entries found.");
    return;
  }

  if (action === "get") {
    const key = assertEnvKey(rest[1]);
    const entry = entries.find((item) => item.key === key);
    if (flags.json === true) {
      printJson({ command: "env get", key, value: entry ? redactEnvValue(key, entry.value) : null });
      return;
    }
    console.log(`${key}=${entry ? redactEnvValue(key, entry.value) : ""}`);
    return;
  }

  if (action === "set") {
    const key = assertEnvKey(rest[1]);
    const value = typeof flags.value === "string" ? flags.value : await promptHiddenValue(`Value for ${key}: `);
    writeEnvContent(installPath, upsertEnvValue(content, key, value));
    if (flags.json === true) {
      printJson({ command: "env set", status: "success", key });
      return;
    }
    console.log(`Updated ${key} in ${envPathForInstall(installPath)}.`);
    return;
  }

  if (action === "unset") {
    const key = assertEnvKey(rest[1]);
    if (flags.yes !== true) {
      const confirmed = await confirmDestructive(`UNSET ${key}`);
      if (!confirmed) {
        console.error("Env unset cancelled.");
        return;
      }
    }
    writeEnvContent(installPath, unsetEnvValue(content, key));
    if (flags.json === true) {
      printJson({ command: "env unset", status: "success", key });
      return;
    }
    console.log(`Removed ${key} from ${envPathForInstall(installPath)}.`);
    return;
  }

  if (action === "check" || action === "doctor") {
    const config = loadConfigForInstallPath(installPath);
    const role = getServerRole(flags, config);
    const missingRuntime = missingRequiredEnvKeys(installPath, role);
    const secretPreflight = runtimeSecretPreflight(installPath, role);
    const missingSecrets = [...secretPreflight.emptySecretEnvKeys, ...secretPreflight.importedVaultMissing, ...secretPreflight.importedVaultUnavailable];
    if (flags.json === true) {
      printJson({ command: `env ${action}`, role, missingRuntime, secretPreflight, ok: missingRuntime.length === 0 && missingSecrets.length === 0 });
      return;
    }
    console.log(`Env file: ${envPathForInstall(installPath)}`);
    console.log(`Runtime required keys: ${missingRuntime.length ? `missing ${missingRuntime.join(", ")}` : "ok"}`);
    console.log(`Provider/Vault secrets: ${formatSecretPreflight(secretPreflight)}`);
    if (action === "doctor" && missingSecrets.length) {
      console.log("\nAdd missing provider secrets with:");
      for (const key of missingSecrets) console.log(`  openmates server env set ${key}`);
    }
    return;
  }

  if (action === "edit") {
    const category = rest[1];
    if (category) {
      const keys = entries.filter((entry) => entry.category === category).map((entry) => entry.key);
      console.error(keys.length ? `Focused ${category} keys: ${keys.join(", ")}` : `No existing ${category} keys found; opening canonical .env.`);
    }
    const editor = process.env.EDITOR || "nano";
    const code = await editServerEnvFile(envPathForInstall(installPath), (temporary) => runInteractive(editor, [temporary], installPath));
    if (code !== 0) process.exit(code);
    return;
  }

  throw new Error("Usage: openmates server env list|get|set|unset|check|doctor|edit [key|category]");
}

// ---------------------------------------------------------------------------
// Help
// ---------------------------------------------------------------------------

export function printServerHelp(): void {
  console.log(`
OpenMates Server Management

Usage: openmates server <command> [options]

Commands:
  install         Install OpenMates server (prebuilt GHCR images by default)
  register        Adopt an existing source checkout without cloning or changing Git state
  start           Start the server
  stop            Stop the server
  restart         Restart the server
  status          Show server status (container health)
  logs            Display server logs
  update          Update to latest version (pull images, or git pull + rebuild for source installs)
  test            Run explicitly consented authenticated functional checks
  verify          Run the role-aware provider-free runtime contract without updating
  monitoring      Install, run, or inspect periodic runtime monitoring and the host watchdog
  notifications   Send labeled runtime-health notification delivery tests
  preflight       Show role/update/Caddy preflight plan
  env             Safely list, set, unset, check, doctor, or edit the runtime .env
  caddy           Plan host-level Caddyfile check/status/diff/apply operations
  backup          Create or list backups
  restore         Restore a backup archive
  make-admin      Grant admin privileges to a user
  ai              Manage self-hosted local AI models and the OpenRouter key
  check           Installation check: Docker, images, AI provider key, invite code
  images          Pull, export or import the Docker images (USB-stick fallback)
  reset           Reset server data (requires confirmation)
  uninstall       Completely remove OpenMates (requires confirmation)

Global Options:
  --path <dir>    Override the server installation directory
  --json          Output machine-readable JSON
  --role <role>   Server role: core, upload, or preview (default: core)
  --help          Show this help message

Command Options:
  install:
    --path <dir>        Install directory (default: ~/openmates)
    --env-path <file>   Copy a pre-existing .env file during install
    --profile <name>    Core profile: minimal, standard, or production
    --with-alerts       Include alertmanager in production profile planning
    --image-tag <tag>   Prebuilt image tag (default: CLI version tag)
    --from-source       Clone/build from source instead of using prebuilt GHCR images
    --source-path <dir> Clone from a local checkout instead of GitHub (implies --from-source)
    --openrouter-key <key>  OpenRouter API key to validate and save (or env OPENMATES_OPENROUTER_API_KEY)
    --skip-openrouter   Do not ask for or save an OpenRouter key
    --no-pull           Do not download the Docker images during install
    Interactive installs also ask about the OpenRouter key (hidden input) and download all
    images (about 11 GB); --yes keeps the install non-interactive.

  register:
    --path <dir>        Existing OpenMates checkout (default: current directory)
    --with-overrides   Persist local admin/Directus port overrides
    --profile <name>   Core profile: minimal, standard, or production
    --with-alerts      Include alertmanager in the persisted service set
    --services <csv>   Persist only selected role services
    --exclude <csv>    Persist all role services except selected services
    --yes              Replace a different saved local server registration

  start:
    --with-overrides    Include admin UIs (Directus CMS, Grafana)
    --services <csv>    Start only selected role services
    --exclude <csv>     Start all role services except selected services

  restart:
    --rebuild           Full rebuild (down + build + up) instead of graceful restart
    --reset-cache       Delete the cache volume during --rebuild (never implicit)
    --services <csv>    Restart only selected role services
    --exclude <csv>     Restart all role services except selected services

  logs:
    --container <name>  Filter logs to a specific service (e.g. api, cms)
    --services <csv>    Filter logs to selected role services
    --exclude <csv>     Filter logs to all role services except selected services
    --follow, -f        Stream logs in real time
    --tail <n>          Number of lines to show (default: 100)
    --since <value>     Show logs since a duration or timestamp (e.g. 10m, 2026-08-22T10:00:00Z)

  update:
    --dry-run           Show update plan without changing files or containers
    --caddy-config <file> Host Caddyfile (default: /etc/caddy/Caddyfile); automatically update managed routes
    --caddy-profile official-upload  Preserve the upload host's prod/dev Origin routing; saved after verification
    --services <csv>    Update only selected role services
    --exclude <csv>     Update all role services except selected services
    --image-tag <tag>   Image mode: update to a specific prebuilt image tag
    --channel <name>    Image mode: update using stable/main or dev channel tags
    --reuse-completed-setup  Core image mode: reuse verified sha-<40 hex> cms-setup with explicit --services
    --continuous        Run continuously in foreground, or use with install-service
    --interval <min>    Foreground continuous update interval (default: 30)
    install-service --continuous --channel <name> --window <window>
    --force             Source mode: stash local changes before pulling
    --skip-quick-test   Do not offer the authenticated post-update quick test
    --quick-test        Request the quick test (automation also needs --confirm-spend-credits)
    --confirm-spend-credits  Explicitly authorize the bounded paid quick test

  test:
    openmates server test --quick [--confirm-spend-credits] [--json]
    Interactive runs ask before spending; non-interactive runs require explicit spend confirmation.

  verify:
    openmates server verify [--role core|upload|preview] [--json]

  monitoring:
    openmates server monitoring install-service [--role core|upload|preview] [--dry-run]
    openmates server monitoring run [--role core|upload|preview] [--watchdog]
    openmates server monitoring status [--role core|upload|preview] [--json]
    System service installation requires root privileges.

  notifications:
    openmates server notifications test --channel email|discord|webhook|all [--json]

  env:
    openmates server env list [providers|integrations|observability|advanced|runtime]
    openmates server env get <KEY>
    openmates server env set <KEY> [--value <value>]
    openmates server env unset <KEY> [--yes]
    openmates server env check
    openmates server env doctor
    openmates server env edit [category]

  backup:
    openmates server backup [--role core|upload|preview] [--output <file>] [--include-observability]
    openmates server backup list [--role core|upload|preview]

  restore:
    openmates server restore --file <backup.tar.gz> [--role core|upload|preview] [--yes]

  caddy:
    openmates server caddy check|status|diff|apply [--role core|upload|preview] [--config /etc/caddy/Caddyfile]
    openmates server caddy update [--path <installation>] [--role core|upload|preview] [--caddy-config <file>] [--dry-run]
      Merge the installed server release's configuration, preserve host edits, validate and reload.

  reset:
    --delete-user-data-only   Only delete database and cache (preserve config)
    --yes                     Skip confirmation prompt

  uninstall:
    --keep-data         Preserve Docker volumes (data can be restored later)
    --yes               Skip confirmation prompt

  make-admin:
    openmates server make-admin <email>

  features:
    openmates server features list
    openmates server features enable <feature-id>
    openmates server features disable <feature-id>
    openmates server features reset <feature-id>
    openmates server features explain <feature-id>

  images:
    openmates server images pull
    openmates server images export [--output openmates-images.tar]
    openmates server images import <file>

  ai key:
    openmates server ai key openrouter [--key <key>]
    openmates server ai key openmates [--key sk-api-...] [--no-wait] [--json]
    openmates server ai status [--json]

  ai models:
    openmates server ai models add [--runtime ollama|llama-cpp|vllm|lm-studio|custom] [--base-url URL] [--api-key KEY]
                                   [--model ID] [--name NAME] [--creator ID] [--context-window N] [--tools] [--images]
                                   [--timeout SECONDS] [--skip-test]
    openmates server ai models list
    openmates server ai models test <provider/model-id>
    openmates server ai models remove <provider/model-id>

Examples:
  openmates server install
  openmates server register --path . --with-overrides
  openmates server start --with-overrides
  openmates server logs --container api --follow
  openmates server make-admin user@example.com
  openmates server features disable app:videos
  openmates server ai models add
  openmates server ai key openrouter
  openmates server ai key openmates
  openmates server ai status
  openmates server check
  openmates server images export --output openmates-images.tar
  openmates server features enable embed:code:application
  openmates server update
  openmates server update --dry-run
  openmates server update --image-tag v0.16.0
  openmates server update --channel dev
  openmates server restart --rebuild
`.trim());
}

// ---------------------------------------------------------------------------
// Dispatcher
// ---------------------------------------------------------------------------

export async function handleServer(
  client: OpenMatesClient,
  subcommand: string | undefined,
  rest: string[],
  flags: Record<string, string | boolean>,
): Promise<void> {
  if (!subcommand || subcommand === "help" || flags.help === true) {
    printServerHelp();
    return;
  }

  validateServerEnvironmentTarget(subcommand, flags.environment);

  if (shouldPrintServerCommandStart(subcommand, rest, flags)) {
    printServerCommandStart(subcommand, rest, flags);
  }

  switch (subcommand) {
    case "register":   return serverRegister(flags);
    case "status":     return serverStatus(flags);
    case "start":      return serverStart(flags);
    case "stop":       return serverStop(flags);
    case "restart":    return serverRestart(flags);
    case "logs":       return serverLogs(flags);
    case "install":    return serverInstall(flags);
    case "update":     return serverUpdate(client, rest, flags);
    case "test":       return serverTest(client, flags);
    case "verify":     return serverVerify(flags);
    case "monitoring": return serverMonitoring(rest, flags);
    case "notifications": return serverNotifications(rest, flags);
    case "preflight":  return serverPreflight(flags);
    case "env":        return serverEnv(rest, flags);
    case "caddy":      return serverCaddy(rest, flags);
    case "backup":     return serverBackup(rest, flags);
    case "restore":    return serverRestore(flags);
    case "reset":      return serverReset(flags);
    case "make-admin": return serverMakeAdmin(rest, flags);
    case "ai":         return serverAi(rest, flags);
    case "check":      return serverCheck(flags);
    case "images":     return serverImages(rest, flags);
    case "features":   return serverFeatures(rest, flags);
    case "uninstall":  return serverUninstall(flags);
    default:
      throw new Error(`Unknown server command '${subcommand}'. Run 'openmates server --help'.`);
  }
}
