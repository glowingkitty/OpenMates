/** Words of a chat answered by an agent on the person's own computer. */
import { isAway, type LocalAgentChat, type LocalAgentQuestion, type LocalAgentState } from '@openmates/ui/src/services/localAgentChat';
import { AGENTS } from '../input/localAgents.svelte';

/** Chats that began before the names were kept have none. */
const nameOf = ({ computer }: LocalAgentChat): string => computer || 'computer';

export const S = {
	yesRun: 'Run once',
	yesChange: 'Change once',
	no: 'No',
	stop: 'Stop',
	goOnAt: (time: string): string => `Go on at ${time}`,
	goOnNow: 'Go on now',
	handOver: 'Let OpenMates do it',
	tryAgain: 'That did not work. Try again.'
} as const;

/** The question before something is run or changed; `where` names the only folder it can reach. */
export const askedOf = (chat: LocalAgentChat, { action }: LocalAgentQuestion): { title: string; where: string; yes: string } => ({
	title: `${action === 'run' ? 'Run' : 'Change'} this on your ${nameOf(chat)}?`,
	where: chat.folder ? `Only inside the folder ${chat.folder}.` : 'Only inside its folder.',
	yes: action === 'run' ? S.yesRun : S.yesChange
});

/** Names the program where no answer says which model it was. */
export const via = ({ agent }: LocalAgentChat): string => `via ${AGENTS[agent].name}`;

/** "18:00" today, "Mon 18:00" on another day. */
export function timeOf(seconds: number, now = new Date()): string {
	const at = new Date(seconds * 1000);
	const today = at.toDateString() === now.toDateString();
	return at.toLocaleString('en-GB', { ...(today ? {} : { weekday: 'short' }), hour: '2-digit', minute: '2-digit' });
}

/** The person's own plan is used up; null while it is not. Says that nothing was changed only when that is certain. */
export function limitOf(chat: LocalAgentChat, { outcome, resetsAt, later, changed, working }: LocalAgentState, clock = timeOf, now = Date.now() / 1000): string | null {
	if (working || outcome !== 'usage_limit') return !working && later ? `This goes on at ${clock(later)}.` : null;
	const over = resetsAt !== null && resetsAt <= now;
	const plan = `Your ${chat.agent === 'claude' ? 'Claude' : 'Codex'} plan ${over ? 'was' : 'is'} used up${resetsAt ? ` until ${clock(resetsAt)}` : ''}.`;
	return changed ? plan : `${plan} So far nothing was changed.`;
}

/** Why the agent does not go on; null when there is nothing to say. */
export function agentNotice(chat: LocalAgentChat, { error, outcome, waiting }: LocalAgentState): string | null {
	const computer = `Your ${nameOf(chat)}`;
	if (isAway(error) || (error === null && waiting.length)) return waiting.length ? `${computer} is not reachable. This starts as soon as it is back.` : `${computer} is not reachable.`;
	if (error === 'agent_run_not_found') return 'This chat cannot go on on your computer. Start a new chat there.';
	if (error === 'source_capability_denied' || error === 'source_not_found' || error === 'forbidden' || error === 'not_supported') return `${computer} no longer allows this.`;
	if (error === 'local_agent_not_saved') return 'This chat could not be saved. Trying again.';
	const program = AGENTS[chat.agent].name;
	if (error) return `${program} could not be reached. Trying again.`;
	if (outcome === 'rate_limited') return `${program} gets too many requests right now. Try again in a moment.`;
	if (outcome === 'signed_out') return `${program} is not signed in on your ${nameOf(chat)}. Sign in there, then send again.`;
	return outcome === 'failed' ? `${program} stopped with an error.` : null;
}
