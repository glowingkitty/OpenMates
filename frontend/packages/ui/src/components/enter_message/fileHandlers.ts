import type { Editor } from "@tiptap/core";
import {
  createCodeFileEmbedNode,
  createDelimitedTableFileEmbedNode,
  createEmailFileEmbedNode,
  createOfficeDocumentFileEmbedNode,
  createOfficeSpreadsheetFileEmbedNodes,
  insertFileEmbedNodes,
  insertImage,
  insertMindMapFile,
  insertPDF,
  type FileEmbedNodeContent,
} from "./embedHandlers"; // Only supported file types are accepted via the upload button
import { isCodeOrTextFile, isDelimitedTableFile, isEmailFile, isOfficeDocumentFile, isOfficeSpreadsheetFile } from "./utils"; // Import necessary utils
import { classifyDiagramHtmlUpload } from './services/diagramHtmlUploadDetection';
import { createDiagramHtmlEmbed } from './services/codeEmbedService';
import { get } from 'svelte/store';
import { text } from '../../i18n/translations';
import { notificationStore } from '../../stores/notificationStore';
import type { XlsxRemovedFeature } from './utils/xlsxSheetConverter';
import { nativeHaptic } from "../../services/nativeAppShell";

// File size limits (consider moving to a config file later)
const FILE_SIZE_LIMITS = {
  TOTAL_MAX_SIZE: 100, // MB
  PER_FILE_MAX_SIZE: 100, // MB
};
const MAX_TOTAL_SIZE = FILE_SIZE_LIMITS.TOTAL_MAX_SIZE * 1024 * 1024;
const MAX_PER_FILE_SIZE = FILE_SIZE_LIMITS.PER_FILE_MAX_SIZE * 1024 * 1024;

const PRESENTATION_EXTENSIONS = /\.(pptx|pptm|ppsx|potx|ppt|pps)$/i;

function warnAboutFile(key: string, filename: string): void {
  notificationStore.warning(get(text)(key, { values: { filename } }), 8000);
}

/** Tell the user which Excel features were not carried over into the sheet embeds. */
function warnAboutRemovedSpreadsheetFeatures(filename: string, removed: XlsxRemovedFeature[]): void {
  if (removed.length === 0) return;
  const tr = get(text);
  const features = removed.map((feature) => tr(`enter_message.xlsx_feature_${feature}`)).join(', ');
  notificationStore.warning(
    tr('enter_message.xlsx_features_removed', { values: { filename, features } }),
    12000,
  );
}

function isMindMapUploadFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith(".ommindmap") || lower.endsWith(".openmates-mindmap.json");
}

/**
 * Processes an array of files (from drop, paste, or input selection).
 * Inserts appropriate embeds into the editor.
 *
 * @param isAuthenticated - When false, images are inserted in demo mode (local preview
 *   only, no server upload). Authenticated users get the full upload pipeline.
 */
export async function processFiles(
  files: File[],
  editor: Editor,
  isAuthenticated: boolean = true,
): Promise<void> {
  const totalSize = files.reduce((sum, file) => sum + file.size, 0);
  if (totalSize > MAX_TOTAL_SIZE) {
    alert(`Total file size exceeds ${FILE_SIZE_LIMITS.TOTAL_MAX_SIZE}MB`);
    return;
  }
  if (files.length > 0) nativeHaptic("tap"); // Apple app web interface (TASK-6155)

  // No need to set initial content - the editor will handle empty state
  const pendingLocalEmbeds: FileEmbedNodeContent[] = [];
  const flushPendingLocalEmbeds = (): void => {
    if (!pendingLocalEmbeds.length) return;
    insertFileEmbedNodes(editor, pendingLocalEmbeds.splice(0));
  };

  for (const file of files) {
    const filenameLower = file.name.toLowerCase();
    if (file.size > MAX_PER_FILE_SIZE) {
      alert(
        `File ${file.name} exceeds the size limit of ${FILE_SIZE_LIMITS.PER_FILE_MAX_SIZE}MB`,
      );
      continue; // Skip this file
    }

    // Supported via the upload button: images, PDFs, docs/sheets, email, and code/text files.
    // Signed-out users get local-only previews marked with needsSignup; no bytes upload.
    // Mind maps currently require the authenticated EmbedStore path. PowerPoint
    // and all other unsupported file types are skipped with a visible notice.
    if (file.type.startsWith("image/")) {
      flushPendingLocalEmbeds();
      editor.commands.focus("end");
      // Pass isAuthenticated — unauthenticated users get demo mode (local preview only)
      await insertImage(
        editor,
        file,
        false,
        undefined,
        undefined,
        isAuthenticated,
      );
    } else if (file.type === "application/pdf" || filenameLower.endsWith(".pdf")) {
      flushPendingLocalEmbeds();
      editor.commands.focus("end");
      await insertPDF(editor, file, isAuthenticated);
    } else if (isMindMapUploadFile(file.name)) {
      if (!isAuthenticated) {
        console.warn(
          `[FileHandlers] Skipping anonymous mind map upload: ${file.name}`,
        );
        continue;
      }
      flushPendingLocalEmbeds();
      editor.commands.focus("end");
      await insertMindMapFile(editor, file);
    } else if (isDelimitedTableFile(file.name)) {
      const node = await createDelimitedTableFileEmbedNode(file, isAuthenticated);
      if (node) pendingLocalEmbeds.push(node);
    } else if (isEmailFile(file.name)) {
      const node = await createEmailFileEmbedNode(file, isAuthenticated);
      if (node) pendingLocalEmbeds.push(node);
    } else if (isOfficeDocumentFile(file.name)) {
      const node = await createOfficeDocumentFileEmbedNode(file, isAuthenticated);
      if (node) pendingLocalEmbeds.push(node);
      else warnAboutFile('enter_message.file_import_failed', file.name);
    } else if (isOfficeSpreadsheetFile(file.name)) {
      const result = await createOfficeSpreadsheetFileEmbedNodes(file, isAuthenticated);
      if (result) {
        pendingLocalEmbeds.push(...result.nodes);
        warnAboutRemovedSpreadsheetFeatures(file.name, result.removed);
      } else {
        warnAboutFile('enter_message.file_import_failed', file.name);
      }
    } else if (PRESENTATION_EXTENSIONS.test(file.name)) {
      warnAboutFile('enter_message.file_pptx_coming_soon', file.name);
    } else if (isCodeOrTextFile(file.name)) {
      if (isAuthenticated && filenameLower.endsWith('.html') && file.size <= 750_000) {
        const source = await file.text();
        const diagram = classifyDiagramHtmlUpload(file.name, source, file.size);
        if (diagram) {
          const embedId = await createDiagramHtmlEmbed(source, file.name, diagram);
          pendingLocalEmbeds.push({ type: 'embed', attrs: {
            id: embedId, type: 'diagrams-html', status: 'finished',
            contentRef: `embed:${embedId}`, title: diagram.title, diagram_kind: diagram.diagramKind,
          } });
          continue;
        }
      }
      const node = await createCodeFileEmbedNode(file, isAuthenticated);
      if (node) pendingLocalEmbeds.push(node);
    } else {
      console.warn(
        `[FileHandlers] Skipping unsupported file type: ${file.type || "unknown"} (${file.name})`,
      );
      warnAboutFile('enter_message.file_unsupported_type', file.name);
    }
  }

  flushPendingLocalEmbeds();
}

/**
 * Handles the drop event for files.
 */
export async function handleDrop(
  event: DragEvent,
  editorElement: HTMLElement | undefined,
  editor: Editor,
  isAuthenticated: boolean = true,
): Promise<void> {
  event.preventDefault();
  event.stopPropagation();
  editorElement?.classList.remove("drag-over");

  const droppedFiles = Array.from(event.dataTransfer?.files || []);
  if (!droppedFiles.length) return;

  await processFiles(droppedFiles, editor, isAuthenticated);
}

/**
 * Handles the dragover event.
 */
export function handleDragOver(
  event: DragEvent,
  editorElement: HTMLElement | undefined,
): void {
  event.preventDefault();
  event.stopPropagation();
  editorElement?.classList.add("drag-over");
}

/**
 * Handles the dragleave event.
 */
export function handleDragLeave(
  event: DragEvent,
  editorElement: HTMLElement | undefined,
): void {
  event.preventDefault();
  event.stopPropagation();
  editorElement?.classList.remove("drag-over");
}

/**
 * Extracts chat link from YAML content if present
 * Handles both raw YAML and YAML wrapped in markdown code blocks
 * Format: chat:\n  link: "https://domain/#chat-id=xxx"
 * @param text - The pasted text content
 * @returns The chat link if found, null otherwise
 */
export function extractChatLinkFromYAML(text: string): string | null {
  try {
    let yamlContent = text.trim();

    // Check if content is wrapped in a markdown code block (```yaml or ```)
    if (yamlContent.startsWith("```")) {
      console.debug("[FileHandlers] Detected markdown code block wrapper");

      // Extract content from code block
      // Remove opening ```yaml or ``` and closing ```
      const codeBlockMatch = yamlContent.match(
        /^```(?:yaml)?\s*\n([\s\S]*?)\n```$/,
      );
      if (codeBlockMatch && codeBlockMatch[1]) {
        yamlContent = codeBlockMatch[1].trim();
        console.debug("[FileHandlers] Unwrapped YAML from code block");
      } else {
        // Couldn't parse code block properly
        return null;
      }
    }

    // Check if this looks like our chat YAML format (starts with "chat:")
    if (!yamlContent.startsWith("chat:")) {
      return null;
    }

    // Extract the link field using a simple regex
    // Looking for: link: "url" or link: url (with or without quotes)
    const linkMatch = yamlContent.match(/^\s*link:\s*"?([^"\n]+)"?/m);

    if (linkMatch && linkMatch[1]) {
      const link = linkMatch[1].trim();

      // Verify it's actually a chat link (contains #chat-id=)
      if (link.includes("#chat-id=")) {
        console.debug("[FileHandlers] Extracted chat link from YAML:", link);
        return link;
      }
    }

    return null;
  } catch (error) {
    console.error(
      "[FileHandlers] Error extracting chat link from YAML:",
      error,
    );
    return null;
  }
}

/**
 * Handles pasting files into the editor.
 * Note: Text paste handling (chat YAML, multi-line code blocks) is done at the
 * ProseMirror level in MessageInput.svelte's editorProps.handlePaste
 */
export async function handlePaste(
  event: ClipboardEvent,
  editor: Editor,
  isAuthenticated: boolean = true,
): Promise<void> {
  // Handle file pasting (images, etc.)
  const files: File[] = [];
  const items = event.clipboardData?.items;
  if (items) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      // Check for image paste or generic file paste
      if (item.type.startsWith("image/") || item.kind === "file") {
        const file = item.getAsFile();
        if (file) files.push(file);
      }
    }
  }

  if (files.length > 0) {
    event.preventDefault(); // Prevent default paste behavior only if files are found
    await processFiles(files, editor, isAuthenticated);
  }
  // Allow default paste behavior for text, etc.
}

/**
 * Handles file selection from the hidden file input.
 */
export async function onFileSelected(
  event: Event,
  editor: Editor,
  isAuthenticated: boolean = true,
): Promise<void> {
  const input = event.target as HTMLInputElement;
  if (!input.files?.length) return;

  const files = Array.from(input.files);
  await processFiles(files, editor, isAuthenticated);

  input.value = ""; // Clear the input after processing
}
