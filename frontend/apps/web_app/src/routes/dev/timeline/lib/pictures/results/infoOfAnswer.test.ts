// contract-test-file: tooling
/** The templates filled from the published example chats: real results as they are stored. */
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { creativityDrawingMeetupsBerlinChat as meetups } from '../../../../../../../../../packages/ui/src/demo_chats/data/example_chats/creativity-drawing-meetups-berlin';
import { flightsBerlinBangkokChat as flights } from '../../../../../../../../../packages/ui/src/demo_chats/data/example_chats/flights-berlin-to-bangkok';
import { quietCafesTempelhoferFeldChat as cafes } from '../../../../../../../../../packages/ui/src/demo_chats/data/example_chats/quiet-cafes-tempelhofer-feld';
import { ragExplainedVideosChat as videos } from '../../../../../../../../../packages/ui/src/demo_chats/data/example_chats/rag-explained-videos';
import { vegetarianRecipesFromFridgeVegetablesChat as recipes } from '../../../../../../../../../packages/ui/src/demo_chats/data/example_chats/vegetarian-recipes-from-fridge-vegetables';
import type { ExampleChat } from '@openmates/ui/src/demo_chats/types';

vi.mock('@openmates/ui/src/message_parsing/voiceDeliveryCues', () => import('../../../../../../../../../packages/ui/src/message_parsing/voiceDeliveryCues'));
vi.mock('@repo/ui', () => ({ embedStore: { resolveByRef: (ref: string) => (/^[0-9a-f-]{36}$/.test(ref) ? ref : null) } }));
vi.mock('@openmates/ui/src/components/embeds/images/cardImageFile', () => ({ cardImageFile: () => undefined }));
vi.mock('@openmates/ui/src/components/embeds/images/imageEmbedCrypto', () => ({}));
vi.mock('@openmates/ui/src/components/embeds/generatedMediaGroup', () => ({ generatedMediaChildIds: () => [], isGeneratedMediaSkill: () => false }));
vi.mock('@openmates/ui/src/services/encryption/mediaEncryption', () => ({}));
vi.mock('@openmates/ui/src/components/enter_message/services/piiDetectionService', () => ({ restorePIIInText: (text: string) => text }));
vi.mock('@openmates/ui/src/services/embedFullscreenResolver', () => ({
	resolveRegistryKey: (type: string, c: Record<string, unknown>) => (type === 'app_skill_use' ? `app:${c.app_id}:${c.skill_id}` : { video: 'videos-video', event: 'events-event', place: 'maps-place', recipe: 'nutrition-recipe', connection: 'travel-connection' }[type])
}));
vi.mock('@openmates/ui/src/services/embedResolver', () => ({
	decodeToonContent: async (content: string) => decode(content, { strict: false }),
	extractEmbedReferences: (text: string) => [...text.matchAll(/"embed_id": "([^"]+)"/g)].map((m) => ({ embed_id: m[1] }))
}));

/** The decoder belongs to the packages of the shared interface, not to this app. */
const { decode } = createRequire(new URL('../../../../../../../../../packages/ui/package.json', import.meta.url))('@toon-format/toon') as {
	decode: (text: string, options: { strict: boolean }) => Record<string, unknown>;
};
const { infoOfAnswer } = await import('./infoOfAnswer');

/** The answer with its searches, and the entries it names. */
const infoFrom = (chat: ExampleChat, ...named: string[]) => {
	const content = [
		...chat.embeds.filter((e) => e.type === 'app_skill_use').map((e) => `\`\`\`json\n{"embed_id": "${e.embed_id}"}\n\`\`\``),
		...named.map((id) => `[one](embed:${id})`)
	].join('\n');
	const read = async (id: string) => {
		const found = chat.embeds.find((e) => e.embed_id === id);
		return found ? ({ embed_id: id, type: found.type, content: found.content, status: 'finished' } as never) : null;
	};
	return infoOfAnswer({ role: 'assistant', content, streaming: false }, read, undefined, 'en-GB');
};
const entries = (chat: ExampleChat) => chat.embeds.filter((e) => e.parent_embed_id);

describe('pictures of answers from stored results', () => {
	it.each([
		['flight', flights],
		['videos', videos],
		['recipe', recipes],
		['place', cafes],
		['timetable', meetups]
	])('%s', async (template, chat) => {
		const info = await infoFrom(chat);
		expect(info?.template).toBe(template);
		expect(info?.shows?.length).toBeGreaterThan(1);
	});

	it('puts the result first that the answer names', async () => {
		const third = entries(flights)[2].embed_id;
		const info = await infoFrom(flights, third);
		expect(info?.shows?.[1]).toEqual({ id: third });
	});

	it('shows every place the answer names, also when each was looked up by itself', async () => {
		const places = entries(cafes).filter((one) => /^type: place_result/.test(one.content)).slice(0, 4);
		expect(places).toHaveLength(4);
		const nameOf = (one: (typeof places)[number]) => /^name: "?([^"\n]+)/m.exec(one.content)?.[1] ?? '';
		const [a, b, c, unsaid] = places;
		const all = Object.fromEntries(places.map((one) => [one.embed_id, one]));
		const search = (id: string, ...ids: string[]) => ({ embed_id: id, type: 'app_skill_use', content: `app_id: maps\nskill_id: search\nembed_ids: ${ids.join('|')}` });
		const stored: Record<string, { embed_id: string; type: string; content: string }> = { ...all, s1: search('s1', unsaid.embed_id, c.embed_id), s2: search('s2', b.embed_id), s3: search('s3', a.embed_id) };
		const read = async (id: string) => (stored[id] ? ({ ...stored[id], status: 'finished' } as never) : null);
		const content = ['s1', 's2', 's3'].map((id) => `\`\`\`json\n{"embed_id": "${id}"}\n\`\`\``).join('\n') + `\nSee ${nameOf(a)}, then ${nameOf(b)}, and [this one](embed:${c.embed_id}).`;
		const info = await infoOfAnswer({ role: 'assistant', content, streaming: false }, read, undefined, 'en-GB');
		expect(info).toMatchObject({ template: 'place', name: nameOf(a), others: [{ name: nameOf(b) }, { name: nameOf(c) }] });
		expect(info?.shows).toEqual([a, b, c].map(({ embed_id }) => ({ id: embed_id })));
	});

	it('finds a named result by its short name before the app has read the names', async () => {
		const thai = entries(recipes).find((e) => e.content.includes('title: Thai Chopped')) as (typeof recipes.embeds)[number];
		const name = /^embed_ref: (\S+)/m.exec(thai.content)?.[1];
		expect(name).toMatch(/^thai-chopped-spinach-/);
		const info = await infoFrom(recipes, name as string);
		expect(info).toMatchObject({ template: 'recipe', title: expect.stringMatching(/^Thai Chopped/) });
	});

	it('shows only the dates the answer speaks of', async () => {
		const [, second, , fourth] = entries(meetups).map((e) => e.embed_id);
		const info = await infoFrom(meetups, second, fourth);
		expect(info).toMatchObject({ template: 'timetable', items: [{}, {}] });
		expect(info?.shows?.slice(1).map(({ id }) => id).sort()).toEqual([second, fourth].sort());
	});

	it('reads what these results store in other forms', async () => {
		// One that takes long, as a slow cooker does.
		const slow = { ...recipes, embeds: recipes.embeds.map((e) => ({ ...e, content: e.content.replace(/total_time_minutes: \d+/, 'total_time_minutes: 795') })) };
		expect(await infoFrom(slow)).toMatchObject({
			template: 'recipe',
			time: { value: '13 h', unit: '15 min', minutes: 795 },
			parts: expect.objectContaining({ length: expect.any(Number) })
		});
		expect((await infoFrom(cafes))?.more?.[0]).toMatchObject({ kind: 'list', items: expect.arrayContaining([{ title: expect.stringMatching(/^Monday: /) }]) });
	});
});
