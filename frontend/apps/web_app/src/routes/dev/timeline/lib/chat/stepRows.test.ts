// contract-test-file: tooling
/** The steps of an answer: what was done for the question, not the page that is only its picture. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ThreadMessage } from './thread.svelte';

const h = vi.hoisted(() => ({ embeds: new Map<string, { type: string; status: string; content: Record<string, unknown> }>() }));
vi.mock('@openmates/ui/src/message_parsing/voiceDeliveryCues', () => import('../../../../../../../../packages/ui/src/message_parsing/voiceDeliveryCues'));
vi.mock('@repo/ui', () => ({ embedStore: { resolveByRef: () => undefined } }));
vi.mock('@openmates/ui/src/data/embedRegistry.generated', () => ({ normalizeEmbedType: (type: string) => (type === 'code' ? 'code-code' : type) }));
vi.mock('@openmates/ui/src/services/embedFullscreenResolver', () => ({ hasFullscreenComponent: () => true, resolveRegistryKey: (type: string) => type }));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({
	resolveEmbed: async (id: string) => (h.embeds.has(id) ? { embed_id: id, createdAt: 1, ...h.embeds.get(id) } : null),
	resolveEmbedForOpen: async () => null,
	decodeToonContent: async (content: unknown) => content,
	extractEmbedReferences: (words: string) => [...words.matchAll(/```json\n([\s\S]*?)\n```/g)].map((m) => JSON.parse(m[1]))
}));
vi.mock('@openmates/ui/src/components/embeds/images/cardImageFile', () => ({ cardImageFile: () => undefined }));
vi.mock('@openmates/ui/src/components/embeds/images/imageEmbedCrypto', () => ({ fetchAndDecryptImage: vi.fn() }));
vi.mock('@openmates/ui/src/components/embeds/generatedMediaGroup', () => ({ generatedMediaChildIds: () => [], isGeneratedMediaSkill: () => false }));
vi.mock('@openmates/ui/src/services/encryption/mediaEncryption', () => ({ hasMediaEncryptionMetadata: () => false }));
vi.mock('../data/chatContent', () => ({ queued: vi.fn() }));
vi.mock('../pictures/foundImage', () => ({ foundImage: () => undefined }));

const { followSteps, hasSteps, stepsOf } = await import('./stepRows');

const block = (type: string, id: string): string => `\`\`\`json\n${JSON.stringify({ type, embed_id: id })}\n\`\`\``;
function answer(...embeds: [id: string, type: string, content: Record<string, unknown>, status?: string][]): ThreadMessage {
	for (const [id, type, content, status = 'finished'] of embeds) h.embeds.set(id, { type, status, content });
	return { id: 'a', role: 'assistant', content: `Here it is.\n\n${embeds.map(([id, type]) => block(type, id)).join('\n\n')}` } as ThreadMessage;
}
const page = { language: 'html', code: '<!doctype html><p>Engine</p>' };
const script = { language: 'python', code: 'print("ok")' };
const read = async (message: ThreadMessage) => {
	const { rows, known } = await stepsOf(message, (app) => app);
	return { ids: rows.map((r) => r.id), known };
};

describe('stepsOf', () => {
	beforeEach(() => h.embeds.clear());

	it('the page that is only the picture above the answer is no step, also while it is being written', async () => {
		expect(await read(answer(['page', 'code', page]))).toEqual({ ids: [], known: true });
		expect(await read(answer(['page', 'code', page, 'processing']))).toEqual({ ids: [], known: true });
	});
	it('code in the words and a real call of Code stay, beside such a page too', async () => {
		const run = { app_id: 'code', skill_id: 'run' };
		expect(await read(answer(['script', 'code', script]))).toEqual({ ids: ['script'], known: true });
		expect(await read(answer(['run', 'app_skill_use', run], ['script', 'code', script], ['page', 'code', page]))).toEqual({
			ids: ['run', 'script'],
			known: true
		});
	});
	it('only the last page is the picture, and one that failed is none', async () => {
		expect((await read(answer(['first', 'code', page], ['last', 'code', page]))).ids).toEqual(['first']);
		expect((await read(answer(['broken', 'code', page, 'error']))).ids).toEqual(['broken']);
	});
	it('room is kept only for what is surely a step', () => {
		expect(hasSteps(answer(['page', 'code', page]))).toBe(false);
		expect(hasSteps(answer(['run', 'app_skill_use', {}]))).toBe(true);
	});
	it('says so when something the answer names is not on this device yet', async () => {
		const message = answer(['script', 'code', script]);
		h.embeds.clear();
		expect(await read(message)).toEqual({ ids: [], known: false });
	});
});

describe('followSteps', () => {
	beforeEach(() => {
		h.embeds.clear();
		vi.useFakeTimers();
	});
	afterEach(() => vi.useRealTimers());

	it('a step that could not be read right after a reload is read again, and then no more', async () => {
		const run = { app_id: 'code', skill_id: 'run_command' };
		const message = answer(['run', 'app_skill_use', run]);
		h.embeds.clear();
		const told: number[] = [];
		const end = followSteps(message, (app) => app, ({ rows }) => told.push(rows.length));
		await vi.advanceTimersByTimeAsync(600);
		expect(told).toEqual([0, 0]);
		answer(['run', 'app_skill_use', run]);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(told).toEqual([0, 0, 1]);
		end();
	});
	it('a step that never comes is not asked for without end, and a closed chat reads nothing more', async () => {
		const message = answer(['gone', 'app_skill_use', {}]);
		h.embeds.clear();
		const told = vi.fn();
		followSteps(message, (app) => app, told);
		await vi.advanceTimersByTimeAsync(600_000);
		expect(told).toHaveBeenCalledTimes(6);
		followSteps(message, (app) => app, told)();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(told).toHaveBeenCalledTimes(6);
	});
});
