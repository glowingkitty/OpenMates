/**
 * Routing ops of the crypto unit: which card a sentence of the one conversation belongs to
 * (packages/openmates-browser-bindings/src/browser_orchestrator_route.rs).
 *
 * All rules (what the server is asked, limits, when a card may be chosen, splitting, corrections)
 * run in the Rust core (packages/openmates-rust/src/client/orchestrator_moment.rs and
 * orchestrator_route.rs). The page only asks the question and carries out the returned route.
 */
import { rustWebCrypto } from './webCryptoClient';
import type { WebCryptoOp } from './webCryptoClient';

export type OrchestratorRouteOp =
  | 'orchestratorRouteQuestion' | 'orchestratorRoute' | 'orchestratorNamesAnotherCard';

/** Worker export behind each op; spread into the crypto unit's async export table. */
export const ORCHESTRATOR_ROUTE_ASYNC_EXPORTS: Record<OrchestratorRouteOp, string> = {
  orchestratorRouteQuestion: 'orchestratorRouteQuestion',
  orchestratorRoute: 'orchestratorRoute',
  orchestratorNamesAnotherCard: 'orchestratorNamesAnotherCard',
};

export interface MomentCard { chat_id: string; title: string; line: string | null; project_id: string | null }

/** What the device knows when a sentence is said or typed. */
export interface OrchestratorMoment {
  message: string;
  /** The same words with personal data replaced; only these leave the device with the question. */
  safe_message: string;
  open_card: MomentCard | null;
  /** The chat of `open_card` is open on the whole screen. */
  chat_open: boolean;
  /** Empty without the user's consent. */
  cards: MomentCard[];
  projects: { id: string; name: string }[];
  picked_project: string | null;
  /** What the check replaced; the core hides each of them in every text of the question. */
  hidden?: { stand_in: string; original: string }[];
}

export interface RoutePart {
  text: string;
  target: 'card' | 'new' | 'conversation';
  card_id: string | null;
  project_id: string | null;
  change: 'stays' | 'moves' | 'started' | 'corrected';
}
export type OrchestratorRoute = { kind: 'send'; parts: RoutePart[] } | { kind: 'ask'; /** Chat ids that may be meant, the likelier first; at most two. */ candidates: string[] };

async function call<T>(op: WebCryptoOp, ...args: unknown[]): Promise<T> {
  const client = rustWebCrypto();
  if (!client) throw new Error('rust_core_unavailable');
  return client.call<T>(op, ...args);
}

/** The question for the server; null when there is nothing to ask. Texts only, no ids. */
export async function orchestratorRouteQuestion(moment: OrchestratorMoment): Promise<Record<string, unknown> | null> {
  return JSON.parse(await call<string>('orchestratorRouteQuestion', JSON.stringify(moment)));
}

/** Where the sentence goes; `answers` is null when the server gave none in time. */
export async function orchestratorRoute(moment: OrchestratorMoment, answers: unknown): Promise<OrchestratorRoute> {
  return JSON.parse(await call<string>(
    'orchestratorRoute', JSON.stringify(moment), answers == null ? null : JSON.stringify(answers)));
}

/** Whether a sentence said in an open chat names another card, judged on this device alone. */
export async function orchestratorNamesAnotherCard(
  message: string, openChatId: string, cards: MomentCard[],
): Promise<boolean> {
  return call<boolean>('orchestratorNamesAnotherCard', message, openChatId, JSON.stringify(cards));
}
