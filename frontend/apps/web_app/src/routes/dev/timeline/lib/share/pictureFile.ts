/**
 * Turns a part of the page into a PNG, on this device: the element is copied with the look the
 * browser computed for it, its pictures and the font are put into the copy, and the browser draws
 * that copy. Nothing is uploaded.
 */
const FONT = '/fonts/lexend-deca.woff2';
/** Width of the file in pixels. */
const WIDTH = 1200;
/** Not about how it looks now, or already contained in the measured width and height. */
const LEFT_OUT = /^(animation|transition|view-transition|will-change|container|cursor|pointer-events|content-visibility|contain|user-select|-webkit-user|-webkit-tap|scroll|overscroll)|(^|-)(inline|block)(-|$)/;
const ADDRESS = /url\("([^"#]+)"\)/g;

const dataUrl = (blob: Blob): Promise<string> =>
	new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => resolve(String(reader.result));
		reader.onerror = () => reject(reader.error);
		reader.readAsDataURL(blob);
	});

class Inside {
	private readonly read = new Map<string, Promise<string>>();

	/** The file behind an address as text that can stand in the copy. */
	of(address: string): Promise<string> {
		if (address.startsWith('data:')) return Promise.resolve(address);
		let found = this.read.get(address);
		if (!found) {
			found = fetch(address).then(async (r) => {
				if (!r.ok) throw new Error(`A picture answered with status ${r.status}`);
				return dataUrl(await r.blob());
			});
			this.read.set(address, found);
		}
		return found;
	}

	async css(value: string): Promise<string> {
		let out = value;
		for (const [whole, address] of value.matchAll(ADDRESS)) out = out.replace(whole, `url("${await this.of(address)}")`);
		return out;
	}
}

async function lookOf(style: CSSStyleDeclaration, inside: Inside): Promise<string> {
	const out: string[] = [];
	for (const name of style) {
		if (LEFT_OUT.test(name)) continue;
		const value = style.getPropertyValue(name);
		if (value) out.push(`${name}:${value.includes('url(') ? await inside.css(value) : value}`);
	}
	return out.join(';');
}

/** The copy of `from`, with its look written into every element. */
async function copy(from: Element, inside: Inside, rules: string[]): Promise<Element> {
	const to = from.cloneNode(false) as Element;
	for (const { name } of [...to.attributes]) if (name !== 'viewBox' && /^(class|id$|srcset|loading|data-|aria-|on)/i.test(name) && !(name === 'id' && from.closest('svg'))) to.removeAttribute(name);
	to.setAttribute('style', await lookOf(getComputedStyle(from), inside));
	if (from instanceof HTMLImageElement) to.setAttribute('src', await inside.of(from.currentSrc || from.src));
	for (const part of ['::before', '::after']) {
		const style = getComputedStyle(from, part);
		const content = style.content;
		if (!content || content === 'none' || content === 'normal') continue;
		const name = `p${rules.length}`;
		to.classList.add(name);
		rules.push(`.${name}${part}{${await lookOf(style, inside)}}`);
	}
	for (const child of from.childNodes) {
		if (child instanceof Element) to.append(await copy(child, inside, rules));
		else if (child instanceof Text) to.append(child.cloneNode());
	}
	return to;
}

/** Rejects when this browser cannot draw it. */
export async function pictureFile(element: HTMLElement): Promise<Blob> {
	const inside = new Inside();
	const { width, height } = element.getBoundingClientRect();
	if (!width || !height) throw new Error('There is nothing to draw');
	const font = await inside.of(FONT);
	const rules = ['Lexend Deca Variable', 'Lexend Deca'].map((name) => `@font-face{font-family:"${name}";src:url("${font}");font-weight:100 900}`);
	const page = (await copy(element, inside, rules)) as HTMLElement;
	page.style.margin = '0';
	const root = document.createElement('div');
	const style = document.createElement('style');
	style.textContent = rules.join('\n');
	root.append(style, page);
	// Control characters are not allowed in the picture's format.
	// eslint-disable-next-line no-control-regex -- exactly these characters are taken out
	const words = new XMLSerializer().serializeToString(root).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
	const image = new Image();
	image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><foreignObject width="100%" height="100%">${words}</foreignObject></svg>`
	)}`;
	await image.decode();
	const canvas = document.createElement('canvas');
	canvas.width = WIDTH;
	canvas.height = Math.round((WIDTH / width) * height);
	const context = canvas.getContext('2d');
	if (!context) throw new Error('This browser has no canvas');
	// Safari's engine has the font and the pictures inside only from the second drawing on.
	for (let i = 0; i < 3; i++) {
		context.clearRect(0, 0, canvas.width, canvas.height);
		context.drawImage(image, 0, 0, canvas.width, canvas.height);
		await new Promise((done) => setTimeout(done, 60));
	}
	const file = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
	if (!file) throw new Error('The picture could not be written');
	return file;
}

/** Hands a file to the browser's download. */
export function save(file: Blob, name: string): void {
	const url = URL.createObjectURL(file);
	const link = document.createElement('a');
	link.href = url;
	link.download = name;
	link.click();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
