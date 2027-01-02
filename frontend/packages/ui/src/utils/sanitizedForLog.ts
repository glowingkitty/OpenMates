/**
 * Describes a message from the server or any printed object for a console line. The console is collected and can be
 * forwarded, so a line names ids, numbers and counts, and only the length of any text. What an error says stays.
 */
const MAX_LENGTH = 80;
const MAX_ERROR_LENGTH = 300;
/** One word, in a field that holds an id, a kind or a state. Codes are left out: a gift card code is money. */
const WORD = /^[\w.:-]+$/;
const NAMES_A_THING = /(^|_)(id|type|status|state|reason|step)$|[a-z](Id|Type|Status|State|Reason|Step|Class)$/;
const NAMES_AN_ERROR = /^(error|err|errorMessage|error_message)$/;

function describeValue(key: string, value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`.slice(0, MAX_ERROR_LENGTH);
  if (typeof value === "string") {
    if (NAMES_AN_ERROR.test(key)) return value.slice(0, MAX_ERROR_LENGTH);
    return NAMES_A_THING.test(key) && value.length <= MAX_LENGTH && WORD.test(value) ? value : `text(${value.length})`;
  }
  if (Array.isArray(value)) return `list(${value.length})`;
  return typeof value === "object" ? `object(${Object.keys(value).length})` : typeof value;
}

export function sanitizedForLog(payload: unknown): unknown {
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload instanceof Error)
    return describeValue("", payload);
  return Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, describeValue(key, value)]));
}
