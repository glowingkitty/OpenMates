/**
 * Encrypted embed file downloads for the CLI (`chats files --download`,
 * `chats download`, `embeds download`).
 *
 * Uploaded and generated files (embroidery machine files, generated images,
 * audio, PDFs) live in the private chatfiles bucket as AES-256-GCM ciphertext.
 * The decrypted embed content carries `files` (variant -> s3_key metadata) and
 * the per-embed `aes_key`; the CLI asks the API for a short-lived presigned URL,
 * fetches the ciphertext and decrypts it locally. Same format as the web
 * client's decryptMediaPayload (ui/src/services/encryption/mediaEncryption.ts):
 * "aes-gcm-nonce-prefixed-v1" stores the 12-byte nonce before the ciphertext;
 * older objects use an external `aes_nonce` or (when it is "") the same prefix.
 */
import { createDecipheriv } from "node:crypto";
import { basename, extname } from "node:path";

export const MEDIA_ENCRYPTION_V2 = "aes-gcm-nonce-prefixed-v1";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const DOWNLOAD_TIMEOUT_MS = 5 * 60 * 1000;
/** Variant order for single-output embeds (uploads, generated images). */
const PRIMARY_VARIANTS = ["original", "master", "full"];

type RecordValue = Record<string, unknown>;

export interface EmbedFileEntry {
  embedId: string;
  variant: string;
  s3Key: string;
  filename: string;
  format: string | null;
  mimeType: string | null;
  sizeBytes: number | null;
  encryption: string | null;
  aesNonce: string | null;
}

export interface EmbedFileSource {
  embedId: string;
  content: RecordValue | null;
  textPreview?: string | null;
}

export interface EmbedFileFetcher {
  getEmbedFilePresignedUrl(s3Key: string): Promise<string>;
}

const record = (value: unknown): RecordValue | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as RecordValue) : undefined;
const text = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value.trim() : null);

/** Keep a plain file name: no directories, control or reserved characters. */
export function safeFilename(name: string, fallback: string): string {
  const cleaned = Array.from(basename(name.replace(/\\/g, "/")))
    .filter((char) => char.charCodeAt(0) >= 0x20 && !'<>:"|?*'.includes(char))
    .join("")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function stemOf(name: string): string {
  const ext = extname(name);
  return ext ? name.slice(0, -ext.length) : name;
}

/**
 * Downloadable files of one decrypted embed. Embeds whose variants name their
 * own files (embroidery: dst, pes, exp, …) yield every variant; single-output
 * embeds (image uploads with original/full/preview renditions) yield only the
 * best original rendition so a chat download does not duplicate thumbnails.
 */
export function listEmbedFiles(embed: EmbedFileSource): EmbedFileEntry[] {
  const content = embed.content;
  if (!content || !text(content.aes_key)) return [];
  const files = record(content.files);
  if (!files) return [];
  const variants = Object.entries(files)
    .map(([variant, value]) => [variant, record(value)] as const)
    .filter((entry): entry is readonly [string, RecordValue] => !!entry[1] && !!text(entry[1].s3_key));
  if (variants.length === 0) return [];

  const baseName = text(content.filename) ?? text(content.title) ?? text(embed.textPreview) ?? embed.embedId.slice(0, 8);
  const toEntry = (variant: string, value: RecordValue, defaultName: string): EmbedFileEntry => {
    const format = text(value.format);
    const named = text(value.filename);
    const fallback = format && !extname(defaultName) ? `${defaultName}.${format}` : defaultName;
    return {
      embedId: embed.embedId,
      variant,
      s3Key: String(value.s3_key),
      filename: safeFilename(named ?? fallback, `${embed.embedId.slice(0, 8)}-${variant}`),
      format,
      mimeType: text(value.mime_type),
      sizeBytes: typeof value.size_bytes === "number" ? value.size_bytes : null,
      encryption: text(value.encryption),
      aesNonce: text(value.aes_nonce),
    };
  };

  if (variants.some(([, value]) => text(value.filename))) {
    return variants.map(([variant, value]) =>
      toEntry(variant, value, `${stemOf(baseName)}-${variant}`));
  }
  const primary = PRIMARY_VARIANTS.map((name) => variants.find(([variant]) => variant === name)).find(Boolean)
    ?? [...variants].sort((a, b) => Number(b[1].size_bytes ?? 0) - Number(a[1].size_bytes ?? 0))[0];
  return [toEntry(primary[0], primary[1], baseName)];
}

/** Decrypt one chatfiles object (pure; exported for tests). */
export function decryptEmbedFileBytes(
  encrypted: Uint8Array,
  aesKeyBase64: string,
  entry: Pick<EmbedFileEntry, "encryption" | "aesNonce">,
  legacyNonceBase64: string | null,
): Uint8Array {
  const key = Buffer.from(aesKeyBase64, "base64");
  if (key.byteLength !== 32) throw new Error("Embed file key must be 32 bytes.");
  const externalNonce = entry.aesNonce ?? legacyNonceBase64;
  let nonce: Uint8Array;
  let body: Uint8Array;
  if (entry.encryption === MEDIA_ENCRYPTION_V2 || (!entry.encryption && !externalNonce)) {
    if (encrypted.byteLength < NONCE_BYTES + TAG_BYTES) throw new Error("Encrypted file is too short.");
    nonce = encrypted.subarray(0, NONCE_BYTES);
    body = encrypted.subarray(NONCE_BYTES);
  } else if (!entry.encryption && externalNonce) {
    nonce = Buffer.from(externalNonce, "base64");
    body = encrypted;
  } else {
    throw new Error(`Unsupported file encryption '${entry.encryption}'.`);
  }
  if (body.byteLength < TAG_BYTES) throw new Error("Encrypted file is too short.");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce);
  decipher.setAuthTag(body.subarray(body.byteLength - TAG_BYTES));
  return new Uint8Array(Buffer.concat([decipher.update(body.subarray(0, body.byteLength - TAG_BYTES)), decipher.final()]));
}

/** Extension from the decrypted bytes when the stored name has none or disagrees with the content. */
export function sniffExtension(bytes: Uint8Array): string | null {
  const head = Buffer.from(bytes.subarray(0, 64));
  if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "jpg";
  if (head.subarray(0, 4).toString("latin1") === "RIFF" && head.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (head.subarray(0, 5).toString("latin1") === "%PDF-") return "pdf";
  const start = head.toString("utf8").trimStart().toLowerCase();
  if (start.startsWith("<svg") || (start.startsWith("<?xml") && Buffer.from(bytes.subarray(0, 4096)).toString("utf8").includes("<svg"))) return "svg";
  return null;
}

const RASTER_OR_DOC = new Set(["png", "jpg", "jpeg", "webp", "pdf", "svg"]);

/** Give single-rendition files the extension of their real bytes (an SVG upload can be stored as WebP). */
export function filenameForBytes(entry: EmbedFileEntry, bytes: Uint8Array): string {
  const sniffed = sniffExtension(bytes);
  const current = extname(entry.filename).slice(1).toLowerCase();
  if (!sniffed || current === sniffed || (current === "jpeg" && sniffed === "jpg")) return entry.filename;
  if (current && !RASTER_OR_DOC.has(current)) return entry.filename;
  return `${current ? stemOf(entry.filename) : entry.filename}.${sniffed}`;
}

/** Fetch and decrypt one embed file. */
export async function fetchEmbedFile(
  fetcher: EmbedFileFetcher,
  embed: EmbedFileSource,
  entry: EmbedFileEntry,
): Promise<{ filename: string; bytes: Uint8Array }> {
  const aesKey = text(embed.content?.aes_key);
  if (!aesKey) throw new Error(`Embed ${embed.embedId} has no file key.`);
  const url = await fetcher.getEmbedFilePresignedUrl(entry.s3Key);
  const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`Downloading ${entry.filename} failed (HTTP ${response.status}).`);
  const encrypted = new Uint8Array(await response.arrayBuffer());
  const legacyNonce = typeof embed.content?.aes_nonce === "string" ? embed.content.aes_nonce : null;
  const bytes = decryptEmbedFileBytes(encrypted, aesKey, entry, legacyNonce);
  return { filename: filenameForBytes(entry, bytes), bytes };
}

/** Name files uniquely inside one output folder ("a.png", "a-2.png", …). */
export function createUniqueNamer(taken: Iterable<string> = []): (name: string) => string {
  const used = new Set(Array.from(taken, (name) => name.toLowerCase()));
  return (name: string) => {
    const ext = extname(name);
    const stem = ext ? name.slice(0, -ext.length) : name;
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n += 1) candidate = `${stem}-${n}${ext}`;
    used.add(candidate.toLowerCase());
    return candidate;
  };
}
