// Pins the TypeScript notification body twin to the shared contract vectors
// (packages/openmates-rust/src/notification_body_vectors.json), which the Rust core
// and the Python server formatter also replay.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { cutNotificationBody, notificationBodyText } from "../notificationBodyText";

const file = resolve(__dirname, "../../../../../../packages/openmates-rust/src/notification_body_vectors.json");
const vectors: { id: string; content: string; body: string }[] = JSON.parse(readFileSync(file, "utf8")).vectors;

describe("notificationBodyText", () => {
  // contract-test: supporting surface=gui.web assertions=notifications.body.embed-labels
  it("has vectors", () => expect(vectors.length).toBeGreaterThan(0));
  for (const vector of vectors) {
    // contract-test: supporting surface=gui.web assertions=notifications.body.embed-labels
    it(`matches vector ${vector.id}`, () => {
      expect(notificationBodyText(vector.content)).toBe(vector.body);
    });
    // contract-test: supporting surface=gui.web assertions=notifications.body.embed-labels
    it(`is idempotent on ${vector.id}`, () => {
      expect(notificationBodyText(vector.body)).toBe(vector.body);
    });
  }
  // contract-test: supporting surface=gui.web assertions=notifications.body.embed-labels
  it("returns empty for nullish input", () => {
    expect(notificationBodyText(undefined)).toBe("");
    expect(notificationBodyText(null)).toBe("");
  });
  // contract-test: supporting surface=gui.web assertions=notifications.body.embed-labels
  it("cuts like the notices do", () => {
    expect(cutNotificationBody("a".repeat(130), 120)).toBe(`${"a".repeat(120)}...`);
    expect(cutNotificationBody("short", 120)).toBe("short");
  });
});
