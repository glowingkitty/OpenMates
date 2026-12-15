// figma-visual-proof: not-required (diff applier logic; no design reference)
import { describe, expect, it } from "vitest";
import { applyProjectFilePatch } from "../projectFilePatch";

const SOURCE = ["# Habits", "", "Track daily habits.", "", "## Run", "", "npm test", ""].join("\n");
const diff = (oldStart: number, newStart: number, body: string[]) =>
  ["--- a/README.md", "+++ b/README.md", `@@ -${oldStart},${body.filter((l) => !l.startsWith("+")).length} +${newStart},${body.filter((l) => !l.startsWith("-")).length} @@`, ...body, ""].join("\n");

describe("applyProjectFilePatch", () => {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it("applies a hunk at its declared line", () => {
    const result = applyProjectFilePatch(SOURCE, diff(3, 3, [" Track daily habits.", "+Open weekly.html for a weekly view."]), "README.md");
    expect(result.content).toContain("Track daily habits.\nOpen weekly.html for a weekly view.\n");
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it("moves a hunk with a wrong line number to the exact match of its old lines", () => {
    const result = applyProjectFilePatch(SOURCE, diff(1, 1, [" ## Run", " ", "-npm test", "+npm test -- --watch"]), "README.md");
    expect(result.content).toBe(SOURCE.replace("npm test", "npm test -- --watch"));
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it("never matches content loosely", () => {
    expect(() => applyProjectFilePatch(SOURCE, diff(5, 5, [" ## Run ", "+x"]), "README.md")).toThrow(/does not match/);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it("refuses a moved hunk that fits two equally near places", () => {
    const twice = ["a", "x", "b", "x", "c", ""].join("\n");
    const patch = ["--- a/f.txt", "+++ b/f.txt", "@@ -3,1 +3,1 @@", "-x", "+y", ""].join("\n");
    expect(() => applyProjectFilePatch(twice, patch, "f.txt")).toThrow(/more than one place/);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it("picks the nearest exact match and keeps hunks in order", () => {
    const twice = ["x", "a", "b", "c", "x", ""].join("\n");
    const patch = ["--- a/f.txt", "+++ b/f.txt", "@@ -4,1 +4,1 @@", "-x", "+y", ""].join("\n");
    expect(applyProjectFilePatch(twice, patch, "f.txt").content).toBe(["x", "a", "b", "c", "y", ""].join("\n"));
  });
});
