// figma-visual-proof: not-required. Text substitution only; the Design renderer is unchanged.
/**
 * Design text as shown and exported: the chat's privacy placeholders become the
 * originals when the chat reveals them, otherwise short `[TYPE_N]` labels (as in
 * Docs). Presentation only, in the client; the saved scene keeps its placeholders.
 */
import type { PIIMapping } from '../../../../types/chat';
import { displayPIIEmbedText } from '../../../../services/piiEmbedDisplay';
import type { DesignDocument, DesignPage } from './designDocument';

export function displayDesignPage(page: DesignPage, mappings: readonly PIIMapping[], revealed: boolean): DesignPage {
  if (!page.layers.some((layer) => layer.kind === 'text' && layer.text.includes('['))) return page;
  return {
    ...page,
    layers: page.layers.map((layer) => layer.kind === 'text'
      ? { ...layer, text: displayPIIEmbedText(layer.text, mappings, revealed) }
      : layer)
  };
}

export function displayDesign(document: DesignDocument, mappings: readonly PIIMapping[], revealed: boolean): DesignDocument {
  return {
    ...document,
    title: displayPIIEmbedText(document.title, mappings, revealed),
    pages: document.pages.map((page) => displayDesignPage(page, mappings, revealed))
  };
}
