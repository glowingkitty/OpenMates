// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat,projects.local-agents.limits
// figma-visual-proof: not-required (sentences only, nothing is drawn here)
import { describe, expect, it, vi } from 'vitest';
vi.mock('@openmates/ui/src/services/localAgentChat', () => ({ isAway: (code: string | null) => code === 'source_offline' }));
vi.mock('../input/localAgents.svelte', () => ({ AGENTS: { claude: { name: 'Claude Code' }, codex: { name: 'Codex' } } }));
import { agentNotice, askedOf, limitOf } from './agentStrings';
import { agentLine, stepSentence } from './steps';

const chat = { agent: 'claude' as const, projectId: 'p', sourceId: 's', runId: 'r', computer: 'Studio laptop', folder: 'garden-website' };
const quiet = { working: false, question: null, outcome: null, resetsAt: null, later: null, changed: true, waiting: [], error: null };
const clock = (): string => '18:00';

describe('a chat with an agent on the own computer', () => {
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.approval
	it('asks with the names of the computer and the folder', () => {
		const question = { part: 'question' as const, question: 'q', action: 'run', paths: [], detail: 'npm test', allowed: null };
		expect(askedOf(chat, question)).toEqual({ title: 'Run this on your Studio laptop?', where: 'Only inside the folder garden-website.', yes: 'Run once' });
		expect(askedOf(chat, { ...question, action: 'write' }).title).toBe('Change this on your Studio laptop?');
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.limits
	it('says until when the plan is used up, and that nothing was changed only when it is so', () => {
		const limit = { ...quiet, outcome: 'usage_limit' as const, resetsAt: 60 };
		expect(limitOf(chat, { ...limit, changed: false }, clock, 0)).toBe('Your Claude plan is used up until 18:00. So far nothing was changed.');
		expect(limitOf(chat, limit, clock, 0)).toBe('Your Claude plan is used up until 18:00.');
		expect(limitOf(chat, limit, clock, 100)).toBe('Your Claude plan was used up until 18:00.');
		expect(limitOf(chat, { ...limit, resetsAt: null }, clock, 0)).toBe('Your Claude plan is used up.');
		expect(limitOf(chat, quiet, clock, 0)).toBeNull();
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.limits
	it('says that a message starts by itself only while one waits', () => {
		const away = { ...quiet, error: 'source_offline' };
		expect(agentNotice(chat, { ...away, waiting: [{ id: 'c', action: 'send', text: 'hi' }] })).toBe('Your Studio laptop is not reachable. This starts as soon as it is back.');
		expect(agentNotice(chat, away)).toBe('Your Studio laptop is not reachable.');
		expect(agentNotice(chat, quiet)).toBeNull();
		expect(agentNotice(chat, { ...quiet, outcome: 'stopped' })).toBeNull();
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
	it('does not blame the computer when the chat could not be saved', () => {
		expect(agentNotice(chat, { ...quiet, error: 'local_agent_not_saved' })).toBe('This chat could not be saved. Trying again.');
		expect(agentNotice(chat, { ...quiet, error: 'local_agent_failed' })).toBe('Claude Code could not be reached. Trying again.');
	});
	// contract-test: supporting surface=gui.web assertions=projects.local-agents.regular-chat
	it('names the file or command of a step', () => {
		const step = (skill: string, state: 'running' | 'done' | 'failed', content: Record<string, unknown>): string =>
			stepSentence({ app: 'code', skill, state, content, appName: 'Code' });
		expect(step('read_file', 'done', { target: 'pages/contact.html' })).toBe('Read contact.html');
		expect(step('write_file', 'done', { target: 'contact.html' })).toBe('Changed contact.html');
		expect(step('run_command', 'running', { target: 'npm test', asks: true })).toBe('Wants to run npm test');
		expect(step('run_command', 'failed', { target: 'npm test', declined: true })).toBe('Did not run npm test');
		expect(step('run_command', 'failed', { target: 'npm test' })).toBe('npm test did not work');
		expect(agentLine([{ app: 'code', skill: 'read_file' }, { app: 'code', skill: 'run_command' }])).toBe('Worked on 2 steps');
		expect(agentLine([{ app: 'code', skill: 'run' }])).toBeUndefined();
	});
});
