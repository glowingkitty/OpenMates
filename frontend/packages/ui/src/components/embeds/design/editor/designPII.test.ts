import { describe, expect, it } from 'vitest';
import type { PIIMapping } from '../../../../types/chat';
import type { DesignPage } from './designDocument';
import { displayDesignPage } from './designPII';

const placeholder = '[PERSON_NAME_1_db744ecf012e430f]';
const mappings = [{ placeholder, original: 'Claude', type: 'PERSON_NAME' }] as PIIMapping[];
const page: DesignPage = {
  id: 'front', name: 'Front', width: 794, height: 1123, background: '#031202',
  layers: [{ kind: 'text', id: 'sub', name: 'Subline', x: 40, y: 40, width: 600, height: 60, rotation: 0,
    text: `Self-host an open alternative to ChatGPT and ${placeholder}`, font: 'Mono', fontSize: 24, weight: 400, color: '#75b54b' }]
};

describe('displayDesignPage', () => {
  // contract-test: supporting surface=gui.web assertions=design-editor.assistant.print
  it('prints the original when the chat reveals it and a short label otherwise', () => {
    const text = (shown: DesignPage) => (shown.layers[0] as { text: string }).text;
    expect(text(displayDesignPage(page, mappings, true))).toBe('Self-host an open alternative to ChatGPT and Claude');
    expect(text(displayDesignPage(page, mappings, false))).toBe('Self-host an open alternative to ChatGPT and [PERSON_NAME_1]');
    expect(text(page)).toContain(placeholder);
  });
});
