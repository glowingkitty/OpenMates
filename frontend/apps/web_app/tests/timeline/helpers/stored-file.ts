/* eslint-disable @typescript-eslint/no-require-imports -- Playwright helpers expose CommonJS exports. */
/**
 * Encrypted files for seeded results: a picture is encrypted as a client stores it, its result names
 * the key, and the encrypted bytes are handed out at the address the server would give for them. The
 * page asks, decrypts and draws as always.
 */
import type { Page, Route } from '@playwright/test';

const { createCipheriv, randomBytes, randomUUID } = require('node:crypto');

export interface StoredFile {
	key: string;
	body: Buffer;
	/** The fields of the result that lead to the file. */
	fields: Record<string, unknown>;
}

/** Encrypts one picture; `size` in its own pixels. `like`: another file of the same result, whose key it shares. */
export function storedPicture(picture: Buffer, size: { width: number; height: number }, like?: StoredFile): StoredFile {
	const [aesKey, nonce, key] = [like ? Buffer.from(String(like.fields.aes_key), 'base64') : randomBytes(32), randomBytes(12), `test/${randomUUID()}-preview.png`];
	const cipher = createCipheriv('aes-256-gcm', aesKey, nonce);
	const body = Buffer.concat([cipher.update(picture), cipher.final(), cipher.getAuthTag()]);
	const file = { s3_key: key, format: 'png', ...size };
	return {
		key, body,
		fields: { files: { preview: file, full: file, original: file }, s3_base_url: 'https://files.example.org', aes_key: aesKey.toString('base64'), aes_nonce: nonce.toString('base64') }
	};
}

/** Hands the files out to every page of this browser. */
export async function serveFiles(page: Page, files: StoredFile[]): Promise<void> {
	await page.context().route('**/v1/embeds/presigned-url**', (route: Route) => {
		const asked = decodeURIComponent(route.request().url());
		const at = files.findIndex(({ key }) => asked.includes(key));
		return at < 0 ? route.continue() : route.fulfill({ json: { url: `${new URL(page.url()).origin}/test-stored-file-${at}`, expires_in: 600 } });
	});
	await page.context().route(/\/test-stored-file-\d+$/, (route: Route) =>
		route.fulfill({ body: files[Number(route.request().url().split('-').at(-1))].body, contentType: 'application/octet-stream' })
	);
}
