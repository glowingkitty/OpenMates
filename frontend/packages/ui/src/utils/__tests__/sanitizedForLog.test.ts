import { describe, expect, it } from "vitest";
import { sanitizedForLog } from "../sanitizedForLog";

describe("sanitizedForLog", () => {
  // contract-test: supporting surface=gui.web assertions=issue-reporting.logs.role-aware-forwarding
  it("keeps ids, numbers and states, and never a text", () => {
    const line = sanitizedForLog({
      chat_id: "c-1", task_id: "t-1", status: "done", created_at: 5, stopped: false, recovery_job_id: null,
      gift_card_code: "SYNTH-CODE", full_content: "Synthetic answer", question: "Synthetic", reason: "Two synthetic words",
      sub_chats: [{ prompt: "Synthetic prompt" }], embed: { content: "Synthetic" },
    });
    expect(line).toEqual({
      chat_id: "c-1", task_id: "t-1", status: "done", created_at: 5, stopped: false, recovery_job_id: null,
      gift_card_code: "text(10)", full_content: "text(16)", question: "text(9)", reason: "text(19)", sub_chats: "list(1)", embed: "object(1)",
    });
    expect(JSON.stringify(line)).not.toMatch(/ynthetic|SYNTH/);
  });

  // contract-test: supporting surface=gui.web assertions=issue-reporting.logs.role-aware-forwarding
  it("describes anything that is no message", () => {
    expect(sanitizedForLog("Synthetic words")).toBe("text(15)");
    expect(sanitizedForLog(undefined)).toBeUndefined();
    expect(sanitizedForLog([1, 2])).toBe("list(2)");
  });
});
