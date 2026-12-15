/**
 * Chat embed file regression tests (`chats files --download`, `chats download`).
 * Covers slug embed-ref resolution, encrypted file selection, local decryption
 * of nonce-prefixed chatfiles objects and the outdated-CLI notice.
 * Uses synthetic embeds and in-memory ciphertext; the live dev CLI run against
 * a real embroidery chat is the end-to-end proof.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCipheriv, randomBytes } from "node:crypto";
import { collectChatEmbeds, collectMessageEmbedRefs } from "../src/chatEmbedCollection.js";
import { createUniqueNamer, decryptEmbedFileBytes, filenameForBytes, listEmbedFiles, MEDIA_ENCRYPTION_V2 } from "../src/embedFileDownload.js";
import { outdatedNoticeText } from "../src/cliOutdatedNotice.js";
import type { DecryptedEmbed } from "../src/client.js";

const PARENT = "2553caef-611a-4f1e-8dc7-974337b81e3b";
const CHILD = "4c076013-094a-55d7-aba8-73cd94633a71";
const UPLOAD = "7e0901a7-e8d2-43ed-a440-d28cb1041f89";
const key = randomBytes(32);
const variant = (format: string, filename?: string) => ({
  s3_key: `owner/${format}.enc`, format, size_bytes: 10, encryption: MEDIA_ENCRYPTION_V2, ...(filename ? { filename } : {}),
});
const embed = (embedId: string, content: Record<string, unknown>): DecryptedEmbed => ({
  id: embedId, embedId, type: String(content.type ?? "app_skill_use"), textPreview: null, content,
  appId: null, skillId: null, createdAt: 1,
});
const embeds: Record<string, DecryptedEmbed> = {
  [PARENT]: embed(PARENT, {
    app_id: "design", skill_id: "embroidery", embed_ref: "generated-media-design-2553caef611a",
    embed_ids: [CHILD], output_embed_refs: ["generated-design-4c076013094a"], input_embed_ids: [UPLOAD],
  }),
  [CHILD]: embed(CHILD, {
    type: "embroidery_design", title: "Cat face", aes_key: key.toString("base64"), aes_nonce: "",
    embed_ref: "generated-design-4c076013094a",
    files: { dst: variant("dst", "cat-face.dst"), pes: variant("pes", "cat-face.pes"), preview: variant("webp", "cat-face-preview.webp") },
  }),
  [UPLOAD]: embed(UPLOAD, {
    type: "image", filename: "cat-face.svg", aes_key: key.toString("base64"), embed_ref: "cat-face-svg-3a65bfc9",
    files: { original: variant("webp"), full: variant("webp"), preview: variant("webp") },
  }),
};

function source(cachedByRef: Record<string, string> = {}) {
  const loaded: string[] = [];
  return {
    loaded,
    getEmbed: async (id: string) => {
      loaded.push(id);
      const found = embeds[id];
      if (!found) throw new Error(`Embed '${id}' not found in local cache.`);
      return found;
    },
    findChatEmbedByRef: async (ref: string) => (cachedByRef[ref] ? embeds[cachedByRef[ref]] : null),
  };
}

function seal(plaintext: Buffer): Uint8Array {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  return new Uint8Array(Buffer.concat([nonce, cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]));
}

// contract-test: supporting surface=cli assertions=cli.chat-files.slug-refs
test("slug embed refs resolve through output_embed_refs without errors", async () => {
  const messages = [
    { content: `[!](embed:cat-face-svg-3a65bfc9)\n\`\`\`json\n{"type":"app_skill_use","embed_id":"${PARENT}"}\n\`\`\``, embedIds: [] },
    { content: "[!](embed:generated-design-4c076013094a)", embedIds: [] },
  ];
  assert.deepEqual(collectMessageEmbedRefs(messages).sort(), ["cat-face-svg-3a65bfc9", "generated-design-4c076013094a", PARENT].sort());
  const result = await collectChatEmbeds(source(), "chat-1", messages);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.embeds.map((item) => item.embedId).sort(), [PARENT, CHILD, UPLOAD].sort());
});

// contract-test: supporting surface=cli assertions=cli.chat-files.slug-refs
test("a slug with no UUID context resolves from the chat's cached embeds", async () => {
  const result = await collectChatEmbeds(source({ "generated-design-4c076013094a": CHILD }), "chat-1",
    [{ content: "[!](embed:generated-design-4c076013094a)", embedIds: [] }]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.embeds.map((item) => item.embedId), [CHILD]);
});

// contract-test: supporting surface=cli assertions=cli.chat-files.slug-refs
test("an unknown slug is reported once, never looked up as an embed id", async () => {
  const lookup = source();
  const result = await collectChatEmbeds(lookup, "chat-1", [{ content: "[!](embed:missing-ref-abc)", embedIds: [] }]);
  assert.equal(result.errors.length, 1);
  assert.match(result.errors[0].message, /missing-ref-abc/);
  assert.deepEqual(lookup.loaded, []);
});

// contract-test: supporting surface=cli assertions=cli.chat-files.download
test("embroidery results yield every machine file; uploads only their original", () => {
  assert.deepEqual(listEmbedFiles(embeds[CHILD]).map((entry) => entry.filename), ["cat-face.dst", "cat-face.pes", "cat-face-preview.webp"]);
  const upload = listEmbedFiles(embeds[UPLOAD]);
  assert.deepEqual(upload.map((entry) => [entry.variant, entry.filename]), [["original", "cat-face.svg"]]);
  assert.deepEqual(listEmbedFiles(embeds[PARENT]), []);
});

// contract-test: supporting surface=cli assertions=cli.chat-files.download
test("nonce-prefixed chatfiles objects decrypt locally and keep their real extension", () => {
  const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>");
  const [entry] = listEmbedFiles(embeds[UPLOAD]);
  const plain = decryptEmbedFileBytes(seal(svg), key.toString("base64"), entry, "");
  assert.equal(Buffer.from(plain).toString(), svg.toString());
  assert.equal(filenameForBytes(entry, plain), "cat-face.svg");
  const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]);
  assert.equal(filenameForBytes(entry, webp), "cat-face.webp");
  const dst = listEmbedFiles(embeds[CHILD])[0];
  assert.equal(filenameForBytes(dst, Buffer.from("LA:cat")), "cat-face.dst");
  const tampered = seal(svg);
  tampered[tampered.length - 1] ^= 1;
  assert.throws(() => decryptEmbedFileBytes(tampered, key.toString("base64"), entry, ""));
});

// contract-test: supporting surface=cli assertions=cli.chat-files.download
test("file names stay unique and inside the output folder", () => {
  const unique = createUniqueNamer(["cat.dst"]);
  assert.equal(unique("cat.dst"), "cat-2.dst");
  assert.equal(unique("cat.dst"), "cat-3.dst");
  const traversal = listEmbedFiles(embed("e1", { aes_key: "k", files: { a: { s3_key: "x", filename: "../../etc/passwd" } } }));
  assert.equal(traversal[0].filename, "passwd");
});

// contract-test: supporting surface=cli assertions=cli.update.outdated-warning
test("outdated notice appears only for an older release", () => {
  assert.match(outdatedNoticeText("0.27.0-alpha.61", "0.36.0-alpha.0") ?? "", /outdated.*openmates upgrade/);
  assert.equal(outdatedNoticeText("0.36.0-alpha.0", "0.36.0-alpha.4"), null);
  assert.equal(outdatedNoticeText("0.37.0-alpha.1", "0.36.0-alpha.4"), null);
  assert.equal(outdatedNoticeText("unknown", "0.36.0"), null);
  assert.equal(outdatedNoticeText("0.35.0", null), null);
});
