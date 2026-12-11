// frontend/packages/openmates-cli/src/serverCloudKey.ts
// Pure helpers for `openmates server ai key openmates` and `server ai status`:
// key validation, status JSON parsing/formatting and local provider key scan.
// Architecture: docs/architecture/ai/self-host-openmates-cloud-key.md

export const OPENMATES_CLOUD_KEY_ENV = "SECRET__OPENMATES_CLOUD__API_KEY";
export const OPENMATES_CLOUD_KEY_PREFIX = "sk-api-";

export const OPENMATES_CLOUD_SAVED_TEXT =
  "Saved your OpenMates API key. AI requests, decisions and app skills without their own provider key now go to the OpenMates cloud and are charged to the key owner's credits. Chats, files, memories, accounts and keys stay on this server; each request is processed by OpenMates and not stored.";
export const OPENMATES_CLOUD_APPROVE_TEXT =
  "Approve this server in openmates.org > Settings > Developers > Devices.";

export type CloudKeyState =
  | "ok"
  | "device_not_approved"
  | "invalid_key"
  | "missing_scope"
  | "insufficient_credits"
  | "rate_limited"
  | "unavailable"
  | "not_configured";

export interface CloudKeyStatus {
  configured: boolean;
  state: CloudKeyState;
  message: string;
  credits: number | null;
  key: Record<string, unknown> | null;
}

const STATES: ReadonlySet<string> = new Set([
  "ok", "device_not_approved", "invalid_key", "missing_scope", "insufficient_credits", "rate_limited",
  "unavailable", "not_configured",
]);

/**
 * The part of `sk-api-<bearer>[.<decryption secret>]` that authenticates requests. The suffix
 * unwraps the key owner's account key; a self-hosted server never needs it, so it is dropped
 * before saving and never sent to the cloud (same split as the SDK's ApiKey).
 */
export function cloudKeyBearerPart(key: string): string {
  const v = key.trim();
  const dot = v.indexOf(".");
  return dot === -1 ? v : v.slice(0, dot);
}

/** True when the value looks like an OpenMates API key (`sk-api-` + body, optionally `.<suffix>`). */
export function isOpenMatesApiKey(value: string): boolean {
  const v = value.trim();
  return v.startsWith(OPENMATES_CLOUD_KEY_PREFIX) && v.length > OPENMATES_CLOUD_KEY_PREFIX.length && !/\s/.test(v);
}

/** Parse the last JSON line printed by the backend status helper. */
export function parseCloudKeyStatus(output: string): CloudKeyStatus {
  const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (!lines[i].startsWith("{")) continue;
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(lines[i]) as Record<string, unknown>;
    } catch {
      continue;
    }
    const state = typeof raw.state === "string" && STATES.has(raw.state) ? (raw.state as CloudKeyState) : "unavailable";
    return {
      configured: raw.configured === true,
      state,
      message: typeof raw.message === "string" ? raw.message : "",
      credits: typeof raw.credits === "number" ? raw.credits : null,
      key: raw.key && typeof raw.key === "object" ? (raw.key as Record<string, unknown>) : null,
    };
  }
  throw new Error("The server returned no OpenMates cloud key status.");
}

function keyBudgetLine(key: Record<string, unknown> | null): string | null {
  if (!key) return null;
  // Field names of the cloud's GET /v1/api-key/status `key` object.
  // credit_limit is `{credits, period}` or null when the key has no budget.
  const limit = key.credit_limit as { credits?: unknown } | null | undefined;
  const budget = limit && typeof limit === "object" ? limit.credits : undefined;
  const remaining = key.remaining_credits;
  if (typeof budget === "number" && typeof remaining === "number") return `Key budget: ${remaining} of ${budget} credits remaining`;
  if (typeof remaining === "number") return `Key budget: ${remaining} credits remaining`;
  if (typeof budget === "number") return `Key budget: ${budget} credits`;
  return null;
}

/** Human output lines for `server ai status`. */
export function formatCloudKeyStatus(status: CloudKeyStatus, localKeys: string[]): string[] {
  const lines = [`OpenMates cloud key: ${status.state}`];
  if (status.credits !== null) lines.push(`Balance: ${status.credits} credits`);
  const budget = keyBudgetLine(status.key);
  if (budget) lines.push(budget);
  if (status.message) lines.push(status.message);
  lines.push(
    localKeys.length
      ? `Local provider keys (take precedence over the cloud key): ${localKeys.join(", ")}`
      : "Local provider keys: none",
  );
  return lines;
}

/** Names of provider key variables in .env content that hold a real value. */
export function listLocalProviderKeys(envContent: string, providerEnvKeys: ReadonlySet<string>): string[] {
  const found: string[] = [];
  for (const line of envContent.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const name = trimmed.slice(0, eq);
    const value = trimmed.slice(eq + 1).trim();
    if (providerEnvKeys.has(name) && value && value !== "IMPORTED_TO_VAULT") found.push(name);
  }
  return found;
}
