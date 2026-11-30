// figma-visual-proof: not-required. Encodes the validated scene. Browser file and pixel tests cover the outputs.
/** Local file encoders for approved artboards and their decoded image layers. */
import { jsPDF } from 'jspdf';
import { designFonts, type DesignDocument, type DesignLayer, type DesignPage } from './designDocument';
import { drawDesignPage, imageLayerKey, type DecodedImages } from './designRenderer';
import { designFont, designTextLines } from './designText';

const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';
// One page raster stays below the iOS Safari canvas area limit (16,777,216 pixels).
const MAX_PDF_PAGE_PIXELS = 16 * 1000 * 1000;
const PRINT_SCALE = 300 / 96; // scene units are CSS px at 96 dpi; print at 300 dpi
const UNITS_PER_MM = 96 / 25.4;
const BLEED_MM = 3;
const PAPER_MM: ReadonlyArray<readonly [number, number]> = [
  [105, 148], [148, 210], [210, 297], [297, 420], [420, 594], [594, 841], [215.9, 279.4]
];
const MAX_IMAGE_PIXELS = 16 * 1024 * 1024;
export type DesignExportFormat = 'svg' | 'png' | 'pdf';
interface PageImages {
  readAsset?: (assetId: string) => Promise<ImageBitmap | null>;
  previewImages?: DecodedImages;
}

export class DesignExportImageError extends Error {}

async function withPageImages<T>(page: DesignPage, source: PageImages, write: (images: DecodedImages) => T): Promise<T> {
  const images = new Map(source.previewImages);
  const owned: ImageBitmap[] = [];
  let pixels = 0;
  try {
    for (const layer of page.layers) {
      if (layer.kind !== 'image' || layer.hidden) continue;
      const key = imageLayerKey(layer);
      if (images.get(key)) continue;
      const bitmap = layer.assetId && source.readAsset ? await source.readAsset(layer.assetId) : null;
      if (!bitmap) throw new DesignExportImageError('The image is unavailable on this device.');
      owned.push(bitmap);
      pixels += bitmap.width * bitmap.height;
      if (pixels > MAX_IMAGE_PIXELS) throw new DesignExportImageError('The page exceeds the image decoding limit.');
      images.set(key, bitmap);
    }
    return write(images);
  } finally {
    for (const bitmap of owned) bitmap.close();
  }
}

function canvasAt(width: number, height: number): CanvasRenderingContext2D {
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width);
  canvas.height = Math.ceil(height);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('The browser could not create an export surface.');
  return context;
}

/** Bleed in scene units for artboards that match a paper size (either orientation), else 0. */
export function printBleed(page: DesignPage): number {
  const sides = [page.width, page.height].sort((a, b) => a - b);
  const paper = PAPER_MM.some(([short, long]) =>
    Math.abs(sides[0] - short * UNITS_PER_MM) <= 4 && Math.abs(sides[1] - long * UNITS_PER_MM) <= 4);
  return paper ? BLEED_MM * UNITS_PER_MM : 0;
}

/** Extend unrotated shapes and images that touch a trim edge into the bleed, so no white line shows after cutting. */
export function withBleed(page: DesignPage, bleed: number): DesignPage {
  if (!bleed) return page;
  const layers = page.layers.map((layer) => {
    if (layer.rotation || (layer.kind !== 'shape' && layer.kind !== 'image')
      || (layer.kind === 'shape' && layer.shape !== 'rectangle')) return layer;
    const left = layer.x <= 0.5 ? bleed : 0;
    const top = layer.y <= 0.5 ? bleed : 0;
    const right = layer.x + layer.width >= page.width - 0.5 ? bleed : 0;
    const bottom = layer.y + layer.height >= page.height - 0.5 ? bleed : 0;
    if (!left && !top && !right && !bottom) return layer;
    return { ...layer, x: layer.x - left, y: layer.y - top, width: layer.width + left + right,
      height: layer.height + top + bottom };
  });
  return { ...page, layers };
}

function pageRaster(page: DesignPage, source: PageImages, scale = 1, bleed = 0): Promise<HTMLCanvasElement> {
  return withPageImages(page, source, (images) => {
    const context = canvasAt((page.width + 2 * bleed) * scale, (page.height + 2 * bleed) * scale);
    context.scale(context.canvas.width / (page.width + 2 * bleed), context.canvas.height / (page.height + 2 * bleed));
    context.translate(bleed, bleed);
    drawDesignPage(context, withBleed(page, bleed), images, null, bleed);
    return context.canvas;
  });
}

function pngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((blob) => {
    if (blob) resolve(blob);
    else reject(new Error('The browser could not create a PNG.'));
  }, 'image/png'));
}

function svgNode(parent: Element | null, name: string, attributes: Record<string, string | number>): SVGElement {
  const node = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  parent?.appendChild(node);
  return node;
}

function appendSvgImage(node: SVGElement, definition: SVGElement, assets: Map<string, string>,
  layer: Extract<DesignLayer, { kind: 'image' }>, image: HTMLImageElement | ImageBitmap) {
  const key = imageLayerKey(layer);
  const imageWidth = 'naturalWidth' in image ? image.naturalWidth : image.width;
  const imageHeight = 'naturalHeight' in image ? image.naturalHeight : image.height;
  let id = assets.get(key);
  if (!id) {
    id = `design-image-${assets.size}`;
    assets.set(key, id);
    const surface = canvasAt(imageWidth, imageHeight);
    surface.drawImage(image, 0, 0);
    try {
      svgNode(definition, 'image', { id, width: imageWidth, height: imageHeight })
        .setAttributeNS(XLINK_NS, 'xlink:href', surface.canvas.toDataURL('image/png'));
    } finally {
      surface.canvas.width = 0;
    }
  }
  const viewport = svgNode(node, 'svg', { width: layer.width, height: layer.height, overflow: 'hidden',
    viewBox: `0 0 ${imageWidth} ${imageHeight}`, preserveAspectRatio: 'xMidYMid slice' });
  svgNode(viewport, 'use', {}).setAttributeNS(XLINK_NS, 'xlink:href', `#${id}`);
}

function svgPage(page: DesignPage, images: DecodedImages): Blob {
  const svg = svgNode(null, 'svg', { width: page.width, height: page.height, viewBox: `0 0 ${page.width} ${page.height}` });
  const assets = new Map<string, string>();
  const definitions = svgNode(svg, 'defs', {});
  const bounds = svgNode(definitions, 'clipPath', { id: 'artboard' });
  svgNode(bounds, 'rect', { width: page.width, height: page.height });
  const paint = svgNode(svg, 'g', { 'clip-path': 'url(#artboard)' });
  svgNode(paint, 'rect', { width: page.width, height: page.height, fill: page.background });
  const measure = canvasAt(1, 1);
  for (const [index, layer] of page.layers.entries()) {
    if (layer.hidden) continue;
    const { x, y, width, height, rotation } = layer;
    const node = svgNode(paint, 'g', { transform: `translate(${x} ${y}) rotate(${rotation} ${width / 2} ${height / 2})` });
    if (layer.kind === 'shape' && layer.shape === 'ellipse') {
      svgNode(node, 'ellipse', { cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2, fill: layer.color });
    } else if (layer.kind === 'shape') {
      svgNode(node, 'rect', { width, height, rx: Math.min(layer.radius ?? 0, width / 2, height / 2), fill: layer.color });
    } else if (layer.kind === 'path') {
      svgNode(node, 'path', { d: layer.path, fill: layer.color, transform: `scale(${width / layer.viewWidth} ${height / layer.viewHeight})` });
    } else if (layer.kind === 'image') {
      const image = images.get(imageLayerKey(layer));
      if (!image) throw new DesignExportImageError('The image is unavailable on this device.');
      appendSvgImage(node, definitions, assets, layer, image);
    } else {
      appendSvgText(node, layer, index, measure);
    }
  }
  return new Blob([new XMLSerializer().serializeToString(svg)], { type: 'image/svg+xml' });
}

function appendSvgText(node: SVGElement, layer: Extract<DesignLayer, { kind: 'text' }>, index: number, measure: CanvasRenderingContext2D) {
  const clip = `design-text-${index}`;
  const clipPath = svgNode(node, 'clipPath', { id: clip });
  svgNode(clipPath, 'rect', { width: layer.width, height: layer.height });
  const text = svgNode(node, 'text', {
    fill: layer.color, 'font-family': designFonts[layer.font], 'font-size': layer.fontSize,
    'font-weight': layer.weight, 'clip-path': `url(#${clip})`,
  });
  measure.font = designFont(layer);
  for (const line of designTextLines(layer, (value) => measure.measureText(value).width)) {
    svgNode(text, 'tspan', { x: 0, y: line.baseline, 'white-space': 'pre' }).textContent = line.text;
  }
}

async function pdfPages(design: DesignDocument, source: PageImages, signal: AbortSignal): Promise<Blob> {
  // Each page is rasterised at up to 300 dpi, one page at a time, and capped so phones can
  // draw it. Paper-sized pages get a 3 mm bleed with TrimBox and BleedBox for print shops.
  const box = (page: DesignPage) => {
    const bleed = printBleed(page);
    return { bleed, width: (page.width + 2 * bleed) * 0.75, height: (page.height + 2 * bleed) * 0.75 };
  };
  const orientation = (page: DesignPage) => page.width > page.height ? 'landscape' as const : 'portrait' as const;
  const first = box(design.pages[0]);
  const pdf = new jsPDF({ unit: 'pt', format: [first.width, first.height], orientation: orientation(design.pages[0]), compress: true });
  pdf.setProperties({ title: design.title });
  for (const [index, page] of design.pages.entries()) {
    signal.throwIfAborted();
    const { bleed, width, height } = box(page);
    if (index) pdf.addPage([width, height], orientation(page));
    const area = (page.width + 2 * bleed) * (page.height + 2 * bleed);
    const scale = Math.min(PRINT_SCALE, Math.sqrt(MAX_PDF_PAGE_PIXELS / area));
    if (bleed) {
      const context = pdf.getCurrentPageInfo().pageContext as Record<string, unknown>;
      const inset = bleed * 0.75;
      context.trimBox = { bottomLeftX: inset, bottomLeftY: inset, topRightX: width - inset, topRightY: height - inset };
      context.bleedBox = { bottomLeftX: 0, bottomLeftY: 0, topRightX: width, topRightY: height };
    }
    const canvas = await pageRaster(page, source, scale, bleed);
    try {
      pdf.addImage(canvas, 'PNG', 0, 0, width, height, `artboard-${index}`, 'FAST');
    } finally {
      canvas.width = 0;
    }
  }
  return pdf.output('blob');
}

export async function exportDesign(format: DesignExportFormat, design: DesignDocument, activePage: DesignPage,
  source: PageImages, signal: AbortSignal): Promise<Blob> {
  if (format === 'svg') return withPageImages(activePage, source, (images) => svgPage(activePage, images));
  if (format === 'pdf') return pdfPages(design, source, signal);
  const canvas = await pageRaster(activePage, source);
  try {
    return await pngBlob(canvas);
  } finally {
    canvas.width = 0;
  }
}
