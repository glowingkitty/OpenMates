// playwright-account: not_required reason=isolated_component_preview
// The answer pictures of the timeline (/dev/timeline/pictures): every template with its invented
// examples, also with very long words, in all four sizes. A template that is added later is
// checked here without a change to this file. Words are never broken and never leave their place,
// nothing on a card looks operable, and the top right corner of the card stays free for the button on it.
import { expect, test } from '../helpers/cookie-audit';

/** What is wrong with the pictures on the page, one line each. */
function faults(): string[] {
	const out: string[] = [];
	for (const root of document.querySelectorAll<HTMLElement>('[data-testid=tl-info]')) {
		const size = root.dataset.size ?? '';
		const still = size === 'card' || size === 'watch';
		const name = `${root.closest<HTMLElement>('[data-example]')?.dataset.example ?? root.dataset.template} ${size}`;
		const box = root.getBoundingClientRect();
		if (!root.querySelector('.band, .ip-hero')) out.push(`${name}: nothing is drawn`);
		if (size !== 'large' && root.querySelector('button, a, [role=button]')) out.push(`${name}: something looks operable`);
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			if (!parent || parent.closest('svg, .emoji')) continue;
			const clipped = parent.closest('.clip');
			for (const match of (node.textContent ?? '').matchAll(/\S+/g)) {
				const range = document.createRange();
				range.setStart(node, match.index);
				range.setEnd(node, match.index + match[0].length);
				const lines = [...range.getClientRects()].filter((r) => r.width > 0);
				// A line may end after a hyphen that is part of the word, or at a place where the drawing allows one.
				const tops = new Set(lines.map((r) => Math.round(r.top)));
				if (tops.size > 1 + (match[0].match(/[-–—/\u00ad]/g)?.length ?? 0)) out.push(`${name}: "${match[0]}" is broken`);
				for (const r of lines) {
					if (size === 'card' && r.right > box.right - box.height * 0.2 && r.top < box.top + box.height * 0.16) out.push(`${name}: "${match[0]}" stands in the free corner`);
					for (let around: HTMLElement | null = parent; around && root.contains(around); around = around.parentElement) {
						if (getComputedStyle(around).display === 'inline') continue;
						const outer = around.getBoundingClientRect();
						if (r.left < outer.left - 1.5 || r.right > outer.right + 1.5) {
							out.push(`${name}: "${match[0]}" is wider than its place`);
							break;
						}
					}
					if (still && !clipped && (r.top < box.top - 1 || r.bottom > box.bottom + 1)) out.push(`${name}: "${match[0]}" is cut off`);
				}
			}
		}
		// Round buttons are round and stand on nothing else.
		for (const button of root.querySelectorAll('button')) {
			const at = button.getBoundingClientRect();
			if (Math.abs(at.width - at.height) > 1) out.push(`${name}: a button is not round`);
			const around = (button.closest('.tile, .band') ?? root).getBoundingClientRect();
			if (at.left < around.left || at.right > around.right) out.push(`${name}: a button leaves its place`);
		}
		// Both columns of a wide picture end together.
		const rest = root.querySelector('.rest');
		if (rest && Math.abs(rest.getBoundingClientRect().bottom - box.bottom) > 1.5) out.push(`${name}: a gap below the parts`);
		const last = rest?.lastElementChild?.getBoundingClientRect();
		if (last && Math.abs(last.bottom - box.bottom) > 1.5) out.push(`${name}: a gap below the last part`);
		// Black shows through where a colour is not known.
		for (const part of root.querySelectorAll<HTMLElement>('.band, .ip-hero > *, .ip-hero .ip-end')) {
			const style = getComputedStyle(part);
			if (part.matches('.band, .side, .ip-end') && style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.backgroundImage === 'none') out.push(`${name}: a part without a colour`);
		}
	}
	return [...new Set(out)];
}

for (const set of ['normal', 'hard'] as const) {
	// contract-test: tooling
	test(`every template fits in all four sizes with ${set === 'normal' ? 'ordinary' : 'very long'} words`, async ({ page }, testInfo) => {
		test.setTimeout(240_000);
		await page.setViewportSize({ width: 1130, height: 900 });
		await page.goto(`/dev/timeline/pictures?set=${set}`);
		const examples = page.locator('[data-example]');
		await expect(examples.first()).toBeVisible({ timeout: 120_000 });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		expect(await examples.count()).toBeGreaterThanOrEqual(5);
		for (const example of await examples.all()) {
			await testInfo.attach(`${await example.getAttribute('data-example')}`, { body: await example.screenshot(), contentType: 'image/png' });
		}
		expect(await page.evaluate(faults)).toEqual([]);
	});
}

// contract-test: tooling
test('words of the usual length stand whole on the small cards', async ({ page }, testInfo) => {
	test.setTimeout(240_000);
	await page.setViewportSize({ width: 1130, height: 900 });
	await page.goto('/dev/timeline/pictures?set=tight');
	const examples = page.locator('[data-example]');
	await expect(examples.first()).toBeVisible({ timeout: 120_000 });
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	expect(await examples.count()).toBeGreaterThanOrEqual(5);
	for (const example of await examples.all()) {
		await testInfo.attach(`${await example.getAttribute('data-example')}`, { body: await example.screenshot(), contentType: 'image/png' });
	}
	expect(await page.evaluate(faults)).toEqual([]);
	const cut = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-size=card] .clip, [data-size=watch] .clip')]
			.filter((el) => el.scrollHeight > el.clientHeight + 3 || el.textContent?.includes('…'))
			.map((el) => `${el.closest<HTMLElement>('[data-testid=tl-info]')?.dataset.template} ${el.closest<HTMLElement>('[data-size]')?.dataset.size}: ${el.textContent}`)
	);
	expect(cut).toEqual([]);
	// A number and its unit stand on one line, in all four sizes.
	const heights = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-template=number] .ip-big')]
			.filter((el) => el.textContent?.replace(/\s/g, ' ') === '8,848.86 m')
			.map((el) => {
				const range = document.createRange();
				range.selectNodeContents(el);
				return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
			})
	);
	expect(heights).toEqual([1, 1, 1, 1]);
	// Nothing runs to the edge: the words of a fact and of a verdict keep a margin above and below, too.
	const close = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-template=fact][data-size=card], [data-template=yesno][data-size=card]')].flatMap((root) => {
			const box = root.getBoundingClientRect();
			const least = (box.height / 250) * 17;
			return [...root.querySelectorAll<HTMLElement>('.ip-t, .ip-big')]
				.map((el) => ({ el, at: el.getBoundingClientRect() }))
				.filter(({ at }) => at.top - box.top < least || box.bottom - at.bottom < least)
				.map(({ el }) => `${root.dataset.template}: "${el.textContent}" stands at the edge`);
		})
	);
	expect(close).toEqual([]);
	// The bar of the number that was asked for is the bright one, also when it is not the first.
	// playwright-determinism: allow - the example is found by its own data attribute
	const bars = page.locator('[data-example=number-tightMonths] [data-size=card]').getByTestId('tl-info-bar');
	await expect(bars).toHaveCount(2);
	await expect(bars.nth(0)).toHaveAttribute('data-asked', 'false');
	await expect(bars.nth(1)).toHaveAttribute('data-asked', 'true');
});

// contract-test: tooling
test('a symbol is a coloured picture, never the outline a plain font has for it', async ({ page }, testInfo) => {
	await page.setViewportSize({ width: 1130, height: 900 });
	await page.goto('/dev/timeline/pictures?template=number&set=tightMoon');
	const example = page.locator('[data-example]').first();
	await expect(example).toBeVisible({ timeout: 120_000 });
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await testInfo.attach('symbol-moon', { body: await example.screenshot(), contentType: 'image/png' });
	// Written in red: a symbol from a plain font has no other colour then.
	const plain = await page.evaluate(() => {
		const symbol = document.querySelector('[data-testid=tl-info] .emoji');
		if (!symbol) return ['no symbol'];
		const family = getComputedStyle(symbol).fontFamily;
		return [symbol.textContent ?? '', '\u2600', '\u2764', '\u2708'].filter((sign) => {
			const canvas = document.createElement('canvas');
			canvas.width = canvas.height = 90;
			const pen = canvas.getContext('2d');
			if (!pen) return true;
			pen.font = `60px ${family}`;
			pen.fillStyle = '#f00';
			pen.fillText(sign, 5, 65);
			const dots = pen.getImageData(0, 0, 90, 90).data;
			return !dots.some((_, i) => i % 4 === 0 && dots[i + 3] > 200 && dots[i + 1] + dots[i + 2] > 60);
		});
	});
	expect(plain).toEqual([]);
});

// contract-test: tooling
test('the first words of every large picture are seen whole in the height of a usual laptop', async ({ page }, testInfo) => {
	test.setTimeout(240_000);
	// Between the title and the buttons, at 1440 by 900 and at 1280 by 800; the last 130 px of it fade.
	for (const [room, width] of [[690, 1076], [590, 1076]] as const) {
		await page.setViewportSize({ width: width + 40, height: 900 });
		for (const set of ['normal', 'hard', 'tight'] as const) {
			await page.goto(`/dev/timeline/pictures?size=large&set=${set}`);
			await expect(page.getByTestId('tl-info').first()).toBeVisible({ timeout: 120_000 });
			await page.evaluate((px) => document.documentElement.style.setProperty('--ip-room', `${px}px`), room);
			await page.evaluate(() => document.fonts.ready.then(() => undefined));
			const below = await page.getByTestId('tl-info').evaluateAll(
				(all, px) =>
					all.flatMap((el) => {
						const words = el.querySelector('.first .ip-big')?.getBoundingClientRect();
						const seen = words ? words.bottom - el.getBoundingClientRect().top : Infinity;
						return seen > px ? [`${el.getAttribute('data-template')}: ${Math.round(seen)}`] : [];
					}),
				room - 130
			);
			expect.soft(below, `${set} at ${room}`).toEqual([]);
			expect(await page.evaluate(faults)).toEqual([]);
			await testInfo.attach(`room-${room}-${set}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
		}
	}
});

// contract-test: tooling
test('the large picture unfolds on iPad and laptop, and another colour style changes every picture at once', async ({ page }, testInfo) => {
	test.setTimeout(240_000);
	for (const [device, width, height] of [['phone', 390, 844], ['ipad', 820, 1180], ['laptop', 1280, 800]] as const) {
		await page.setViewportSize({ width, height });
		await page.goto('/dev/timeline/pictures?size=large&set=normal');
		await expect(page.getByTestId('tl-info').first()).toBeVisible({ timeout: 120_000 });
		await page.evaluate(() => document.fonts.ready.then(() => undefined));
		expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
		expect(await page.evaluate(faults)).toEqual([]);
		await testInfo.attach(`large-${device}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
	}
	await page.setViewportSize({ width: 1130, height: 900 });
	await page.goto('/dev/timeline/pictures?set=normal');
	const pictures = page.getByTestId('tl-info');
	await expect(pictures.first()).toBeVisible({ timeout: 60_000 });
	const ground = () => page.locator('[data-size=card] .ip-hero').first().evaluate((el) => getComputedStyle(el.querySelector('.ip-end') ?? el).backgroundImage + getComputedStyle(el).backgroundColor);
	const seen = [await ground()];
	for (const style of ['soft', 'one', 'simple']) {
		await page.getByRole('button', { name: style, exact: true }).click();
		await expect(pictures.first()).toHaveAttribute('data-style', style);
		seen.push(await ground());
		expect(await page.evaluate(faults)).toEqual([]);
		await testInfo.attach(`style-${style}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
	}
	expect(new Set(seen).size).toBe(seen.length);
});

/** Words that are hard to read on the colour they stand on, as drawn. Grounds with a gradient are left to the unit test. */
function faint(): string[] {
	const parse = (color: string) => (color.match(/[\d.]+/g) ?? []).map(Number);
	const light = ([r, g, b]: number[]) => {
		const [x, y, z] = [r, g, b].map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
		return 0.2126 * x + 0.7152 * y + 0.0722 * z;
	};
	const out = new Set<string>();
	for (const root of document.querySelectorAll<HTMLElement>('[data-testid=tl-info]')) {
		const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const parent = node.parentElement;
			const text = node.textContent?.trim();
			if (!parent || !text || parent.closest('svg, .emoji')) continue;
			let ground: number[] | undefined;
			let shown = 1;
			for (let at: HTMLElement | null = parent; at && root.contains(at); at = at.parentElement) {
				const style = getComputedStyle(at);
				if (style.backgroundImage !== 'none') break;
				const color = parse(style.backgroundColor);
				if (color.length === 3 || color[3] === 1) {
					ground = color;
					break;
				}
				shown *= Number(style.opacity);
			}
			if (!ground) continue;
			const under = ground;
			const ink = parse(getComputedStyle(parent).color).slice(0, 3).map((v, i) => v * shown + under[i] * (1 - shown));
			const [a, b] = [light(ink), light(under)];
			const contrast = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
			if (contrast < 4.3) out.add(`${root.dataset.template} ${root.dataset.size} ${root.dataset.family} ${root.dataset.ground} ${root.dataset.style}: "${text.slice(0, 30)}" ${contrast.toFixed(1)}`);
		}
	}
	return [...out];
}

// contract-test: tooling
test('a project gives its colours to every picture, readable in all eight families', async ({ page }, testInfo) => {
	test.setTimeout(400_000);
	await page.setViewportSize({ width: 1130, height: 900 });
	await page.goto('/dev/timeline/pictures?set=normal');
	const pictures = page.getByTestId('tl-info');
	await expect(pictures.first()).toBeVisible({ timeout: 120_000 });
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	const words = () => pictures.allInnerTexts();
	const before = await words();
	const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
	for (const family of ['blue', 'berry', 'green', 'amber', 'violet', 'teal', 'orange', 'slate']) {
		await press(family);
		await expect(pictures.first()).toHaveAttribute('data-family', family);
		for (const ground of ['light', 'strong', 'dark', 'bright']) {
			await press(`${ground} ground`);
			await expect(pictures.first()).toHaveAttribute('data-ground', ground);
			for (const style of ['colourful', 'soft', 'one', 'simple']) {
				await press(style);
				await expect(pictures.first()).toHaveAttribute('data-style', style);
				expect.soft(await page.evaluate(faint)).toEqual([]);
			}
		}
		await press('colourful');
		await press('varied ground');
		await testInfo.attach(`family-${family}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
	}
	// Only the colours changed: a chat that moves into a project keeps its picture.
	expect(await words()).toEqual(before);
	expect(await page.evaluate(faults)).toEqual([]);
});
