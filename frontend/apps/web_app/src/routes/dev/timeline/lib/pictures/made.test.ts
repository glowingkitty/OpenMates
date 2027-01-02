// contract-test-file: tooling
/** What an answer made goes before what was found, and an app shows only a picture that is stored. */
import { describe, expect, it } from 'vitest';
import type { OpenedEmbed } from '../card/result';
import type { DrawnPicture } from '../core/types';
import { isMade, madeFirst, withWords } from './made';
import { appScreenshot } from './real/appScreenshot';

const embed = (key: string, kind: OpenedEmbed['kind'], content: Record<string, unknown> = {}): OpenedEmbed => ({ embedId: 'e', key, kind, title: '', content });

describe('isMade', () => {
	it.each([
		['code-application', 'app'],
		['docs-doc', 'text'],
		['mail-email', 'text'],
		['sheets-sheet', 'list'],
		['images-image', 'image'],
		['design-embroidery', 'chart']
	] as const)('%s was made by the answer', (key, kind) => expect(isMade(embed(key, kind))).toBe(true));

	it('a page is made when its source is in the chat, found when it only has an address', () => {
		expect(isMade(embed('code-code', 'web_page', { code: '<p>Hello</p>' }))).toBe(true);
		expect(isMade(embed('code-code', 'list', { code: 'pi = 3' }))).toBe(true);
		expect(isMade(embed('web-website', 'web_page', { url: 'https://example.org' }))).toBe(false);
	});

	it('a stitch pattern without a stored picture does not take the place of the words', () => expect(isMade(embed('design-embroidery', 'list'))).toBe(false));

	it.each(['app:web:search', 'app:mail:search', 'events-event'])('%s was found', (key) => expect(isMade(embed(key, 'list'))).toBe(false));
});

describe('the order inside one answer', () => {
	it('puts what was made before what was found and keeps the order of each', () => {
		const embeds = [embed('app:web:search', 'list'), embed('docs-doc', 'text'), embed('maps-place', 'map'), embed('images-image', 'image')];
		expect(madeFirst(embeds).map(({ key }) => key)).toEqual(['docs-doc', 'images-image', 'app:web:search', 'maps-place']);
	});

	it('puts an app before its files and the command that starts it', () => {
		const embeds = [embed('code-code', 'list', { code: 'npm install' }), embed('code-application', 'app'), embed('code-code', 'web_page')];
		expect(madeFirst(embeds).map(({ key }) => key)).toEqual(['code-application', 'code-code', 'code-code']);
	});

	it('leaves code without an app in its place', () => {
		const embeds = [embed('code-code', 'list'), embed('docs-doc', 'text')];
		expect(madeFirst(embeds).map(({ key }) => key)).toEqual(['code-code', 'docs-doc']);
	});

	it('an app without a picture says what the answer says first; nothing else gets words', () => {
		const app: Pick<DrawnPicture, 'layout' | 'heading' | 'rows'> = { layout: 'app', heading: 'Focus timer' };
		expect(withWords(app, 'It counts 25 minutes. Then it rings.').rows).toEqual([{ cells: [expect.stringContaining('25 minutes')] }]);
		expect(withWords(app, '')).toEqual(app);
		expect(withWords({ layout: 'mail' as const }, 'Here it is.')).toEqual({ layout: 'mail' });
	});
});

describe('appScreenshot', () => {
	const stored = { files: { preview: { s3_key: 'k' } }, s3_base_url: 'https://example.org', aes_key: 'a', aes_nonce: '' };

	it('reads the stored picture, also when the nonce is kept in the file', () =>
		expect(appScreenshot({ latest_screenshot: stored })).toEqual({ baseUrl: 'https://example.org', s3Key: 'k', aesKey: 'a', nonce: '', file: { s3_key: 'k' } }));

	it.each([
		['no preview has run', {}],
		['the picture has no key', { latest_screenshot: { ...stored, aes_key: undefined } }],
		['the nonce is missing', { latest_screenshot: { ...stored, aes_nonce: undefined } }],
		['only an address outside is known', { latest_screenshot_url: 'https://example.org/x.png' }]
	])('has none when %s', (_, content) => expect(appScreenshot(content)).toBeUndefined());
});
