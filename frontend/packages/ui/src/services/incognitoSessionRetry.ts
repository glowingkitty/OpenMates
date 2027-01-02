/**
 * Holds an Incognito question for the short time in which the server can still refuse it for want of a live
 * session, and carries out what the shared Rust core decides then (packages/openmates-rust/src/web_ws/incognito.rs):
 * the same question leaves again on a new connection, or the person is told.
 *
 * The question is held in memory only and is never stored.
 */
import { wsCall } from "./rustCore/ws/wsUnitClient";

export const INCOGNITO_SESSION_REFUSED = "volatile_live_session_required";

const HOLD_MS = 30_000;

interface Held {
  payload: unknown;
  resends: number;
  timer: ReturnType<typeof setTimeout>;
}

export interface IncognitoRetryHost {
  renewConnection(): void;
  send(payload: unknown): Promise<void>;
  /** The question does not leave again: `error` is the server's refusal or the failure to send. */
  tell(error: unknown): void;
}

export interface IncognitoSessionRetry {
  /** A frame has left: an Incognito question is held until it can no longer be refused. */
  sent(type: string, payload: unknown): void;
  /** The server refused a question. Refusals are handled one after the other. */
  refused(error: unknown): Promise<void>;
  /** Forgets everything, for example when the person logs out. */
  drop(): void;
}

function questionId(type: string, payload: unknown): string | null {
  if (type !== "chat_message_added" || !payload || typeof payload !== "object") return null;
  const { is_incognito, message } = payload as { is_incognito?: unknown; message?: { message_id?: unknown } };
  return is_incognito === true && typeof message?.message_id === "string" ? message.message_id : null;
}

export function createIncognitoSessionRetry(host: IncognitoRetryHost): IncognitoSessionRetry {
  const held = new Map<string, Held>();
  /** How many questions are on their way again: they share one new connection. */
  let underWay = 0;
  /** Counts the logouts, so that a decision made before one is not carried out after it. */
  let drops = 0;
  let last: Promise<void> = Promise.resolve();

  function forget(id: string): void {
    const one = held.get(id);
    if (one) clearTimeout(one.timer);
    held.delete(id);
  }

  async function handle(error: unknown, asOf: number): Promise<void> {
    if (asOf !== drops) return;
    const named = (error as { message_id?: unknown } | null)?.message_id;
    const plan = await wsCall("incognitoRefusal", {
      messageId: typeof named === "string" ? named : null,
      held: [...held].map(([id, { resends }]) => ({ id, resends })),
      renewing: underWay > 0,
    });
    if (asOf !== drops) return;
    const one = plan.id === null ? undefined : held.get(plan.id);
    if (plan.kind === "tell" || !one) {
      if (plan.id !== null) forget(plan.id);
      host.tell(error);
      return;
    }
    const { id } = plan;
    one.resends = plan.resends;
    if (plan.renew) host.renewConnection();
    underWay += 1;
    void host
      .send(one.payload)
      .catch((failure: unknown) => {
        if (asOf !== drops) return;
        forget(id);
        host.tell(failure);
      })
      .finally(() => {
        underWay -= 1;
      });
  }

  return {
    sent(type, payload) {
      const id = questionId(type, payload);
      if (!id) return;
      const resends = held.get(id)?.resends ?? 0;
      forget(id);
      held.set(id, { payload, resends, timer: setTimeout(() => held.delete(id), HOLD_MS) });
    },
    refused(error) {
      const asOf = drops;
      last = last
        .then(() => handle(error, asOf))
        .catch((failure: unknown) => {
          console.error("[IncognitoSessionRetry] No decision for a refused question:", failure);
          if (asOf === drops) host.tell(error);
        });
      return last;
    },
    drop() {
      drops += 1;
      for (const id of [...held.keys()]) forget(id);
    },
  };
}
