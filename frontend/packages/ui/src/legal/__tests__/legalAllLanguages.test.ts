// figma-visual-proof: not-required (legal copy test, no visual change)
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import YAML from "yaml";
import { describe, expect, it } from "vitest";

// A policy text that exists in only some languages shows English to every other visitor,
// so a missing language is reported here by key and language instead of staying unnoticed.
const languages = readdirSync(resolve(process.cwd(), "src/i18n/locales"))
  .filter((file) => file.endsWith(".json"))
  .map((file) => file.replace(/\.json$/, ""))
  .sort();

describe("legal source texts exist in every language", () => {
  for (const name of ["privacy", "terms", "imprint"]) {
    // contract-test: supporting surface=gui.web assertions=storage.privacy.ciphertext-boundary
    it(`${name} has every key in all ${languages.length} languages`, () => {
      const source = YAML.parse(readFileSync(resolve(process.cwd(), `src/i18n/sources/legal/${name}.yml`), "utf8")) as Record<string, Record<string, unknown>>;
      const missing: string[] = [];
      for (const [key, entry] of Object.entries(source)) {
        const absent = languages.filter((language) => typeof entry[language] !== "string" || !(entry[language] as string).trim());
        if (absent.length) missing.push(`${name}.${key}: ${absent.join(", ")}`);
      }
      expect(missing, `texts missing in a language:\n${missing.join("\n")}`).toEqual([]);
    });
  }
});
