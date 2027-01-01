/** Local model ranges join the existing reversible encrypted-mapping boundary. */
import { codingIdentifierRanges } from "../../secret-scanner/src/identifierRanges.js";
import { ProjectFilePrivacy } from "../../ui/src/services/projectFilePrivacy.js";
import { PII_TYPE_TO_CATEGORY, type PIIDetectionOptions, type PIIMappingGeneric } from "../../ui/src/components/enter_message/services/piiDetectionService.js";
import type { DecryptedMemoryEntry } from "./client.js";
import { SECRET_PII_CATEGORIES, disabledPIICategories } from "../../ui/src/services/privacyChoices.js";
import { enhancedScopeEnabled, privacyError, privacyProfile, readPrivacyPreferences, type PrivacyScope } from "./privacyModel.js";
import { ensurePrivacyDaemon, privacyRpc, stopPrivacyDaemon, type NativePrivacyRange } from "./privacyWorker.js";

const LABELS: Record<string, { type: string; category: string }> = {
  private_person: { type: "OTHER", category: "names" }, private_address: { type: "ADDRESS", category: "addresses" },
  private_email: { type: "EMAIL", category: "email_addresses" }, private_phone: { type: "PHONE", category: "phone_numbers" },
  secret: { type: "GENERIC_SECRET", category: "generic_secrets" }, account_number: { type: "OTHER", category: "iban_bank_account" },
  private_date: { type: "OTHER", category: "birthdays" }, private_url: { type: "OTHER", category: "private_urls" },
};
export function convertNativePrivacyRanges(text: string, spans: NativePrivacyRange[], disabled = new Set<string>()): Array<{ start: number; end: number; type: string }> {
  const offsets = new Map<number, number>([[0, 0]]); let bytes = 0; let units = 0;
  for (const character of text) {
    if (character.length === 1 && /[\uD800-\uDFFF]/.test(character)) throw privacyError("privacy_invalid_unicode");
    bytes += Buffer.byteLength(character); units += character.length; offsets.set(bytes, units);
  }
  const protectedRanges = codingIdentifierRanges(text); const result = [];
  for (const span of spans) {
    const label = LABELS[span.label];
    const start = offsets.get(span.start), end = offsets.get(span.end);
    if (!label || !Number.isInteger(span.start) || !Number.isInteger(span.end) || start === undefined || end === undefined || end <= start) throw privacyError("privacy_invalid_semantic_range");
    if (!SECRET_PII_CATEGORIES.has(label.category) && disabled.has(label.category)) continue;
    const context = text.slice(Math.max(0, start - 60), Math.min(text.length, end + 60));
    const explicitSecret = /\b(?:password|secret|credential|api[_ -]?key|token)\b/i.test(context);
    if (protectedRanges.some((r) => start < r.end && end > r.start) && !(span.label === "secret" && explicitSecret && !text.slice(start, end).startsWith("["))) continue;
    if ((span.label === "private_date" || span.label === "account_number") && /\b(?:commit|sha|hash|build|release|branch|timestamp|version)\b/i.test(context) && !/\b(?:birth|birthday|born|dob|account|iban)\b/i.test(context)) continue;
    result.push({ start, end, type: label.type });
  }
  return result;
}
export function privacyDetectionOptions(memories: DecryptedMemoryEntry[]): { enabled: boolean; detection: PIIDetectionOptions } {
  const settings = memories.find((m) => m.app_id === "privacy" && m.item_type === "pii_detection_settings")?.data as { masterEnabled?: boolean; categories?: Record<string, boolean> } | undefined;
  const master = settings?.masterEnabled !== false;
  // Secrets are always hidden: a stored "off" (per category or master) never reaches detection,
  // and with the master switch off every other category, the semantic ones included, is skipped.
  const disabled = disabledPIICategories(settings?.categories, master);
  if (!master) for (const { category } of Object.values(LABELS)) if (!SECRET_PII_CATEGORIES.has(category)) disabled.add(category);
  return { enabled: true, detection: {
    disabledCategories: disabled,
    personalDataEntries: !master ? [] : memories.filter((m) => m.app_id === "privacy" && m.item_type === "personal_data_entry").flatMap((entry) => {
      const data = entry.data as { enabled?: boolean; textToHide?: string; replaceWith?: string; addressLines?: Record<string, string> };
      return data.enabled && data.textToHide && data.replaceWith ? [{ id: entry.id, textToHide: data.textToHide, replaceWith: data.replaceWith, additionalTexts: Object.values(data.addressLines ?? {}) }] : [];
    }),
  } };
}
/**
 * Memories for one message sent with `--no-pii-detection` / `piiDetection: false`:
 * the same as Privacy protection being off. Secrets are still hidden.
 * Spec: pii.secrets.always-hidden.
 */
export function memoriesWithProtectionOff(memories: DecryptedMemoryEntry[]): DecryptedMemoryEntry[] {
  return [
    ...memories.filter((m) => m.app_id !== "privacy"),
    { id: "message-protection-off", app_id: "privacy", item_type: "pii_detection_settings", data: { masterEnabled: false } } as unknown as DecryptedMemoryEntry,
  ];
}
/** A known value that is certainly no secret. Untyped values count as secrets. */
function isKnownPersonalValue(mapping: PIIMappingGeneric): boolean {
  if (!mapping.type) return false;
  const category = (PII_TYPE_TO_CATEGORY as Record<string, string | undefined>)[mapping.type];
  return category === undefined || !SECRET_PII_CATEGORIES.has(category);
}
export async function scanEnhancedText(text: string, scope: PrivacyScope, disabled = new Set<string>(), progress?: (done: number, total: number) => void): Promise<Array<{ start: number; end: number; type: string }>> {
  const preferences = await readPrivacyPreferences(); if (!text || !enhancedScopeEnabled(preferences, scope)) return [];
  try {
    await ensurePrivacyDaemon();
    const ranges: Array<{ start: number; end: number; type: string }> = [];
    // Overlapping bounded windows process every character; neither truncation
    // nor a size-based switch back to deterministic detection is permitted.
    for (let start = 0; start < text.length; start += 8192) {
      let from = Math.max(0, start - 1024), end = Math.min(text.length, start + 9216);
      if (from > 0 && /[\uDC00-\uDFFF]/.test(text[from]!)) from--;
      if (end < text.length && /[\uDC00-\uDFFF]/.test(text[end]!)) end++;
      progress?.(start, text.length);
      const window = text.slice(from, end);
      const result = await privacyRpc({ op: "scan", text: window, scope: privacyProfile(), idleSeconds: preferences.idleSeconds });
      if (!Array.isArray(result.spans)) throw privacyError("privacy_worker_protocol_failed");
      ranges.push(...convertNativePrivacyRanges(window, result.spans, disabled).map((r) => ({ ...r, start: r.start + from, end: r.end + from })));
    }
    progress?.(text.length, text.length);
    return ranges;
  } catch (error) { await stopPrivacyDaemon(); throw error; }
}
/** Compile configured custom values once; deterministic detector precedence stays unchanged. */
export type CompiledCliPrivacy = ReturnType<typeof privacyDetectionOptions> & {
  matchPersonal: (text: string) => Array<{ start: number; end: number; type: string }>;
};
export function compileCliPrivacy(memories: DecryptedMemoryEntry[]): CompiledCliPrivacy {
  const options = privacyDetectionOptions(memories);
  const entries = (options.detection.personalDataEntries ?? []).flatMap(entry =>
    [entry.textToHide, ...(entry.additionalTexts ?? [])].filter(value => value?.trim())
      .map(value => ({ text: value.toLowerCase(), length: value.length, type: entry.type ?? "EMAIL" })));
  return { enabled: options.enabled, detection: { ...options.detection, personalDataEntries: [] },
    matchPersonal(text) {
      const lower = text.toLowerCase();
      const ranges: Array<{ start: number; end: number; type: string }> = [];
      for (const entry of entries) {
        let from = 0;
        while (from < lower.length) {
          const start = lower.indexOf(entry.text, from);
          if (start < 0) break;
          const end = start + entry.length;
          if (!ranges.some(range => start < range.end && end > range.start)) ranges.push({ start, end, type: entry.type });
          from = end;
        }
      }
      return ranges;
    },
  };
}

export async function prepareCliMessagePrivacy(text: string, memories: DecryptedMemoryEntry[], existing: PIIMappingGeneric[] = [], scope: PrivacyScope = { kind: "message" }, progress?: (done: number, total: number) => void, compiled?: CompiledCliPrivacy, secretsOnly = false): Promise<{ message: string; mappings: Array<{ original: string; placeholder: string; type: string }> }> {
  const options = secretsOnly ? compileCliPrivacy(memoriesWithProtectionOff(memories)) : compiled ?? compileCliPrivacy(memories); let mappings = existing;
  const privacy = new ProjectFilePrivacy({ ...options, preserveMappedTokens: true, mappings: existing, ...(secretsOnly ? { keepVisible: isKnownPersonalValue } : {}), save: async (value) => { mappings = value; },
    detectEnhanced: async (value) => [...options.matchPersonal(value), ...await scanEnhancedText(value, scope, options.detection.disabledCategories, progress)],
  });
  const message = await privacy.redactResult(text) as string;
  return { message, mappings: mappings.map((mapping) => ({ ...mapping, type: mapping.type ?? "OTHER" })) };
}

/** Warm only an already enabled worker; send-time detection remains authoritative. */
export async function warmCliMessagePrivacy(): Promise<void> {
  const preferences = await readPrivacyPreferences();
  if (enhancedScopeEnabled(preferences, { kind: "message" })) await ensurePrivacyDaemon();
}
