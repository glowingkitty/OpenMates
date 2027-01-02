// figma-visual-proof: not-required. Tests a function that returns a word; nothing on screen changes.
import { describe, expect, it } from 'vitest';
import { CATEGORY_GRADIENTS } from '../categoryUtils';
import { PROJECT_FAMILIES, projectFamily } from '../projectFamily';

describe('the colour family of a Project', () => {
  // contract-test: supporting surface=gui.web assertions=projects.presentation.colour-family
  it('is the stored word', () => {
    for (const color of PROJECT_FAMILIES) expect(projectFamily({ color, category: 'finance' })).toBe(color);
  });

  // contract-test: supporting surface=gui.web assertions=projects.presentation.colour-family
  it.each([undefined, null, '', 'default', '#4d73ff', 'Violet', 'toString'])('follows the category when %s is stored', (color) => {
    expect(projectFamily({ color, category: 'finance' })).toBe('green');
    expect(projectFamily({ color, category: 'design' })).toBe('slate');
    expect(projectFamily({ color })).toBe('blue');
  });

  // contract-test: supporting surface=gui.web assertions=projects.presentation.colour-family
  it('exists for every category a Project can have', () => {
    for (const category of Object.keys(CATEGORY_GRADIENTS)) expect(PROJECT_FAMILIES).toContain(projectFamily({ category }));
  });
});
