/**
 * The stored picture of an app, as the app's own preview keeps it (ApplicationEmbedPreview): taken
 * while its preview ran, encrypted, decrypted on this device. Reading it never starts a preview.
 */
export interface AppScreenshot {
	baseUrl: string;
	s3Key: string;
	aesKey: string;
	nonce: string;
	file: Record<string, unknown>;
}

const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Undefined while no preview of the app has run, or when its picture cannot be decrypted. */
export function appScreenshot(content: Record<string, unknown>): AppScreenshot | undefined {
	const shot = record(content.latest_screenshot);
	const file = record(record(shot.files).preview);
	const s3Key = text(file.s3_key);
	const aesKey = text(shot.aes_key);
	// Newer pictures carry their nonce in the file, so an empty one is stored; a missing one is a fault.
	if (!s3Key || !aesKey || typeof shot.aes_nonce !== 'string') return undefined;
	return { baseUrl: text(shot.s3_base_url), s3Key, aesKey, nonce: shot.aes_nonce, file };
}
