// contract-test-file: infrastructure
// Unit tests for embed resolver decoding behavior.
// Code embeds can contain arbitrary multiline source text.
// These tests cover the defensive recovery path used when the TOON decoder
// misinterprets multiline code as a malformed key instead of a `code` field.
// The test keeps the fixture close to the failing dev issue payload shape.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { authStore } from "../../stores/authState";
import { userProfile } from "../../stores/userProfile";
import {
  beginAuthBootstrapReadiness,
  settleAuthBootstrapReadiness,
} from "../../stores/authBootstrapReadiness";
import {
	decodeToonContent,
  recoverCodeEmbedFromToon,
  requestEmbedFromServerOnce,
} from "../embedResolver";

const ws = vi.hoisted(() => ({
  handlers: new Map<string, (payload: Record<string, unknown>) => void>(),
  sendMessage: vi.fn(),
}));
const mockSendMessage = ws.sendMessage;

// An embed without a known source chat first asks the server for its source
// (source_only request); the mock answers like the server: source unknown.
vi.mock("../websocketService", () => ({
  webSocketService: {
    sendMessage: ws.sendMessage,
    on: (type: string, handler: (payload: Record<string, unknown>) => void) => ws.handlers.set(type, handler),
    off: (type: string) => ws.handlers.delete(type),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  },
}));

beforeEach(() => {
  ws.handlers.clear();
  mockSendMessage.mockReset().mockImplementation(async (_type: string, payload: Record<string, unknown>) => {
    ws.handlers.get("embed_source")?.({
      embed_id: payload.embed_id, request_id: payload.request_id, user_id: "owner-1", chat_id: null,
    });
  });
  userProfile.update((profile) => ({ ...profile, user_id: "owner-1" }));
  settleAuthBootstrapReadiness(beginAuthBootstrapReadiness());
  authStore.set({ isAuthenticated: true, isInitialized: true });
});

describe("recoverCodeEmbedFromToon", () => {
	it("decodes JSON fallback content without logging a TOON error", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			const decoded = await decodeToonContent(
				JSON.stringify({ app_id: "web", skill_id: "search", result_count: 1 }),
			);

			expect(decoded).toMatchObject({
				app_id: "web",
				skill_id: "search",
				result_count: 1,
			});
			expect(consoleError).not.toHaveBeenCalled();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("decodes JSON array fallback content without logging a TOON error", async () => {
		const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

		try {
			const decoded = await decodeToonContent(JSON.stringify([{ id: "result-1" }]));

			expect(decoded).toEqual([{ id: "result-1" }]);
			expect(consoleError).not.toHaveBeenCalled();
		} finally {
			consoleError.mockRestore();
		}
	});

	it("recovers multiline code and lineCount from malformed decoded TOON", () => {
    const toonContent = `type: code
language: python
code: "# Sample list
numbers = [5, 2, 9]
print(f"sorted list: {sorted(numbers)}")"
filename: sorting_basics.py
status: finished
line_count: 3`;
    const malformedDecoded = {
      type: "code",
      language: "python",
      'code: "# Sample list\nnumbers =': "",
      filename: "sorting_basics.py",
      status: "finished",
    };

    const recovered = recoverCodeEmbedFromToon(
      toonContent,
      malformedDecoded,
    ) as Record<string, unknown>;

    expect(recovered.code).toContain("numbers = [5, 2, 9]");
    expect(recovered.code).toContain("sorted list");
    expect(recovered.filename).toBe("sorting_basics.py");
    expect(recovered.lineCount).toBe(3);
  });
});

describe("requestEmbedFromServerOnce", () => {
  it("suppresses repeated requests for the same embed during cooldown", async () => {
    const embedId = "11111111-1111-4111-8111-111111111111";

    const firstRequest = await requestEmbedFromServerOnce(embedId, "test-first");
    const secondRequest = await requestEmbedFromServerOnce(embedId, "test-second");

    expect(firstRequest).toBe(true);
    expect(secondRequest).toBe(false);
    expect(mockSendMessage).toHaveBeenCalledTimes(1);
    expect(mockSendMessage).toHaveBeenCalledWith(
      "request_embed",
      expect.objectContaining({ embed_id: embedId, chat_id: null, source_only: true }),
    );
  });

  it("does not request synthetic embed IDs from the server", async () => {
    const requested = await requestEmbedFromServerOnce(
      "youtube-XK4yjmApcHo",
      "test-synthetic",
    );

    expect(requested).toBe(false);
    expect(mockSendMessage).not.toHaveBeenCalled();
  });
});
