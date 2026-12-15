// contract-test-file: tooling
// Guards the OpenMates cloud key helpers of `openmates server ai key openmates`
// and `openmates server ai status`: prefix validation, .env write (0600) and
// status formatting for each backend state.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, chmodSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OPENMATES_CLOUD_KEY_ENV,
  cloudKeyBearerPart,
  formatCloudKeyStatus,
  isOpenMatesApiKey,
  listLocalProviderKeys,
  parseCloudKeyStatus,
} from "../src/serverCloudKey.ts";
import { upsertEnvValue } from "../src/serverPlanning.ts";

describe("OpenMates cloud key", () => {
  it("validates the sk-api- prefix", () => {
    assert.equal(isOpenMatesApiKey("sk-api-abc123"), true);
    assert.equal(isOpenMatesApiKey("sk-api-"), false);
    assert.equal(isOpenMatesApiKey("sk-or-abc"), false);
    assert.equal(isOpenMatesApiKey("sk-api-a b"), false);
    assert.equal(isOpenMatesApiKey("sk-api-abc123.localSetupSuffix"), true);
  });

  it("saves only the bearer part, never the local decryption suffix", () => {
    assert.equal(cloudKeyBearerPart("sk-api-abc123.localSetupSuffix"), "sk-api-abc123");
    assert.equal(cloudKeyBearerPart(" sk-api-abc123 "), "sk-api-abc123");
  });

  it("writes the key to .env with the right variable and 0600", () => {
    const dir = mkdtempSync(join(tmpdir(), "om-cloudkey-"));
    const envPath = join(dir, ".env");
    writeFileSync(envPath, "FOO=bar\n");
    writeFileSync(envPath, upsertEnvValue(readFileSync(envPath, "utf-8"), OPENMATES_CLOUD_KEY_ENV, "sk-api-test"));
    chmodSync(envPath, 0o600);
    assert.equal(OPENMATES_CLOUD_KEY_ENV, "SECRET__OPENMATES_CLOUD__API_KEY");
    assert.match(readFileSync(envPath, "utf-8"), /^SECRET__OPENMATES_CLOUD__API_KEY=sk-api-test$/m);
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
  });

  it("formats each state from the JSON contract", () => {
    for (const state of ["ok", "device_not_approved", "invalid_key", "missing_scope", "unavailable", "not_configured"]) {
      const status = parseCloudKeyStatus(`noise\n${JSON.stringify({ configured: state !== "not_configured", state, message: `msg ${state}`, credits: null, key: null })}\n`);
      const lines = formatCloudKeyStatus(status, []);
      assert.equal(lines[0], `OpenMates cloud key: ${state}`);
      assert.ok(lines.includes(`msg ${state}`));
      assert.ok(!lines.some((l) => l.startsWith("Balance")));
    }
  });

  it("shows balance, key budget and local keys taking precedence", () => {
    const status = parseCloudKeyStatus(JSON.stringify({ configured: true, state: "ok", message: "Ready", credits: 1200, key: { credit_limit: { credits: 500, period: "monthly" }, spent_credits: 80, remaining_credits: 420 } }));
    const lines = formatCloudKeyStatus(status, ["SECRET__OPENROUTER__API_KEY"]);
    assert.equal(lines[1], "Balance: 1200 credits");
    assert.equal(lines[2], "Key budget: 420 of 500 credits remaining");
    assert.match(lines[4], /take precedence.*SECRET__OPENROUTER__API_KEY/);
  });

  it("lists only real local provider keys", () => {
    const env = "SECRET__OPENAI__API_KEY=sk-x\nSECRET__MISTRAL_AI__API_KEY=IMPORTED_TO_VAULT\n# SECRET__TOGETHER__API_KEY=x\nOTHER=1\n";
    const known = new Set(["SECRET__OPENAI__API_KEY", "SECRET__MISTRAL_AI__API_KEY", "SECRET__TOGETHER__API_KEY"]);
    assert.deepEqual(listLocalProviderKeys(env, known), ["SECRET__OPENAI__API_KEY"]);
  });

  it("rejects output without a status line", () => {
    assert.throws(() => parseCloudKeyStatus("nothing"));
  });
});
