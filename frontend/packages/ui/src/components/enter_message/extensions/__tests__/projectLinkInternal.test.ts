// figma-visual-proof: not-required (link classification logic; no visual change)
// A reply's "Open Project" link (/#project-id=…) is an in-app link: same tab, no new window.
import { describe, expect, it } from 'vitest';

import { isMarkdownInternalHashLink } from '../MarkdownExtensions';

describe('isMarkdownInternalHashLink', () => {
  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('treats a Project link as an in-app link', () => {
    expect(isMarkdownInternalHashLink('/#project-id=5f0c2a1e-1111-4222-8333-944455556666')).toBe(true);
    expect(isMarkdownInternalHashLink('#project-id=5f0c2a1e-1111-4222-8333-944455556666')).toBe(true);
  });

  // contract-test: supporting surface=gui.web assertions=projects.agentic.files-as-code-embeds
  it('keeps outside links external', () => {
    expect(isMarkdownInternalHashLink('https://example.org/#project-id=1')).toBe(false);
  });
});
