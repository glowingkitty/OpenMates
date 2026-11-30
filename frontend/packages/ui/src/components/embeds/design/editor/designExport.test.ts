// figma-visual-proof: not-required. Unit test of the print bleed geometry; no visual change.
// Print bleed for paper-sized artboards in the PDF export.
import { describe, expect, it } from 'vitest';
import type { DesignLayer, DesignPage } from './designDocument';
import { printBleed, withBleed } from './designExport';

const MM = 96 / 25.4;

function page(width: number, height: number, layers: DesignLayer[] = []): DesignPage {
  return { id: 'front', name: 'Front', width, height, background: '#ffffff', layers };
}

function rect(id: string, x: number, y: number, width: number, height: number): DesignLayer {
  return { kind: 'shape', id, name: id, x, y, width, height, rotation: 0, shape: 'rectangle', color: '#75b54b' } as DesignLayer;
}

describe('printBleed', () => {
  // contract-test: supporting surface=gui.web assertions=design-editor.export.pdf
  it('adds 3 mm bleed to paper sizes in either orientation and none to screen sizes', () => {
    expect(printBleed(page(794, 1123))).toBeCloseTo(3 * MM);
    expect(printBleed(page(1587, 1123))).toBeCloseTo(3 * MM);
    expect(printBleed(page(1920, 1080))).toBe(0);
  });
});

describe('withBleed', () => {
  // contract-test: supporting surface=gui.web assertions=design-editor.export.pdf
  it('extends only rectangles that touch a trim edge', () => {
    const bleed = 3 * MM;
    const result = withBleed(page(794, 1123, [rect('band', 0, 0, 794, 300), rect('card', 57, 400, 300, 200)]), bleed);
    const band = result.layers[0];
    expect(band.x).toBeCloseTo(-bleed);
    expect(band.y).toBeCloseTo(-bleed);
    expect(band.width).toBeCloseTo(794 + 2 * bleed);
    expect(band.height).toBeCloseTo(300 + bleed);
    expect(result.layers[1]).toMatchObject({ x: 57, y: 400, width: 300, height: 200 });
  });
});
