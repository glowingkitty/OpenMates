<!--
  frontend/packages/ui/src/components/embeds/sheets/SheetEmbedFullscreen.svelte
  
  Fullscreen view for Sheet/Table embeds.
  Uses UnifiedEmbedFullscreen as base and provides table-specific content.
  
  Design: Excel/Google Sheets-like appearance
  - Always white background regardless of dark mode (like real spreadsheet software)
  - Thin grey grid lines on all cell borders
  - Light grey header row with bold text
  - Row numbers in a fixed left gutter column
  - Horizontal + vertical scrolling for wide/tall tables (no squeezing)
  - Column sorting (click headers to cycle asc → desc → none)
  - Per-column text filtering (toggle via filter button in the action bar)
  
  Copy/Download:
  - Copy button copies TSV (tab-separated) — pastes correctly into Excel/Sheets
  - Download button exports .xlsx (Office Open XML) — opens natively in Excel/Sheets
  - Both are wired through UnifiedEmbedFullscreen's onCopy/onDownload props
    (uses the standard top-bar icon buttons, no custom text toolbar)
-->

<script lang="ts">
  import { get } from 'svelte/store';
  import UnifiedEmbedFullscreen from '../UnifiedEmbedFullscreen.svelte';
  import EmbedIconButton from '../shared/EmbedIconButton.svelte';
  import SheetFormattedGrid from './SheetFormattedGrid.svelte';
  import SheetLiveGrid from './SheetLiveGrid.svelte';
  import SheetLiveFormattingControls from './SheetLiveFormattingControls.svelte';
  import { createSheetFormattingBridge } from './sheetFormattingBridge';
  import { cellKey, type LiveSheetAddress } from './sheetLiveTypes';
  import type { SheetFormatting } from './sheetFormattingTypes';
  import LiveHeaderStatus from '../shared/LiveHeaderStatus.svelte';
  import { isLiveCollaborationEnabled } from '../../../config/liveCollaborationFlag';
  import type { LivePeer, LiveStatus } from '../../../services/live/liveItemTypes';
  import { text } from '@repo/ui';
  import { notificationStore } from '../../../stores/notificationStore';
  import { 
    parseSheetEmbedContent, 
    formatTableDimensions, 
    tableToTSV,
    tableToCSV,
    tableToXlsx,
    colIndexToLetter,
    type TableCell,
    setMarkdownTableCell,
  } from './sheetEmbedContent';
  import { commitEmbedContentRevision } from '../../../services/embedDiffStore';
  import { EMBED_EDITS_ENABLED } from '../../../services/rustCore/embeds/embedEditSession';
  import { chatTeamOf, contentEditScope, saveContentEdit } from '../../../services/rustCore/embeds/embedContentEdit';
  import { restorePIIInText, replacePIIOriginalsWithPlaceholders } from '../../enter_message/services/piiDetectionService';
  import { includeOriginalPIIInDraftEmbed, loadEmbedPIIMappings } from '../../enter_message/services/codeEmbedService';
  import { piiVisibilityStore } from '../../../stores/piiVisibilityStore';
  import type { PIIMapping } from '../../../types/chat';
  import type { EmbedFullscreenRawData } from '../../../types/embedFullscreen';
  import { copyToClipboard } from '../../../utils/clipboardUtils';
  import { replaceInlineLinksInText, hydrateEmbedLinks, hydrateWikiLinks, stripEmbedLinks, stripWikiLinks } from '../../../utils/embedLinkUtils';
  import EmbedVersionTimeline from '../shared/EmbedVersionTimeline.svelte';

  /**
   * Props for sheet embed fullscreen
   */
  interface Props {
    /** Standardized raw embed data (decodedContent, attrs, embedData) */
    data: EmbedFullscreenRawData;
    /** Close handler */
    onClose: () => void;
    /** Optional: Embed ID for sharing */
    embedId?: string;
    /** Whether there is a previous embed to navigate to */
    hasPreviousEmbed?: boolean;
    /** Whether there is a next embed to navigate to */
    hasNextEmbed?: boolean;
    /** Handler to navigate to the previous embed */
    onNavigatePrevious?: () => void;
    /** Handler to navigate to the next embed */
    onNavigateNext?: () => void;
    /** Direction of navigation ('previous' | 'next') — set transiently during prev/next transitions */
    navigateDirection?: 'previous' | 'next';
    /** Whether to show the "chat" button */
    showChatButton?: boolean;
    /** Callback when user clicks the "chat" button */
    onShowChat?: () => void;
    /**
     * PII mappings from the parent chat — maps placeholder strings (e.g. "[EMAIL_com]")
     * to original values. When provided and piiRevealed is true, placeholder strings
     * in the table content are replaced with originals for display.
     */
    piiMappings?: PIIMapping[];
    /**
     * Whether PII originals are currently visible.
     * When false (default), placeholder strings like [EMAIL_com] are shown as-is.
     * When true, placeholders are replaced with original values.
     * This is the initial value — the user can toggle locally in fullscreen.
     */
    piiRevealed?: boolean;
    /** Current chat ID — required for piiVisibilityStore.toggle(chatId). See OPE-400. */
    chatId?: string;
    projectId?: string;
    teamId?: string | null;
  }

  let {
    data,
    onClose,
    embedId,
    hasPreviousEmbed = false,
    hasNextEmbed = false,
    onNavigatePrevious,
    onNavigateNext,
    navigateDirection,
    showChatButton = false,
    onShowChat,
    piiMappings = [],
    piiRevealed = false,
    chatId,
    projectId,
    teamId
  }: Props = $props();

  // ── Extract fields from data.decodedContent (with attrs fallback) ───────────

  let dc = $derived(data.decodedContent);
  let attrs = $derived(data.attrs);
  let includedOriginalTableContent = $state<string | null>(null);
  /** Optimistic content after a local cell edit; cleared once the embed data catches up. */
  let localTable = $state<string | null>(null);
  let localVersion = $state<number | null>(null);
  let latestTableContent = $derived(
      localTable !== null ? localTable
      : typeof dc.table === 'string' ? dc.table
      : typeof dc.code === 'string' ? dc.code
      : typeof attrs?.code === 'string' ? attrs.code as string
      : ''
    );
  let tableContent = $derived(
      includedOriginalTableContent !== null ? includedOriginalTableContent
      : latestTableContent
    );
  let title = $derived(
      typeof dc.title === 'string' ? dc.title
      : typeof attrs?.title === 'string' ? attrs.title as string
      : ''
    );
  let rowCount = $derived(
      typeof dc.row_count === 'number' ? dc.row_count
      : typeof dc.rows === 'number' ? dc.rows
      : typeof attrs?.rows === 'number' ? attrs.rows as number
      : 0
    );
  let colCount = $derived(
      typeof dc.col_count === 'number' ? dc.col_count
      : typeof dc.cols === 'number' ? dc.cols
      : typeof attrs?.cols === 'number' ? attrs.cols as number
      : 0
    );
  let focusSheetRange = $derived(data.focusSheetRange ?? null);
  let versionNumber = $derived(
      localVersion !== null ? localVersion
      : typeof dc.version_number === 'number' ? dc.version_number
      : data.embedData?.version_number ?? 1
    );

  // Single source of truth: piiRevealed flows down from piiVisibilityStore via
  // the parent (ActiveChat); togglePII() writes back to the same store so the
  // chat header and embed fullscreen stay in sync. See OPE-400.
  /** Whether there are any PII mappings to apply (controls button visibility) */
  let embedPIIMappings = $state<PIIMapping[]>([]);
  let originalPIIIncluded = $state(false);
  let allPIIMappings = $derived([...piiMappings, ...embedPIIMappings]);
  let hasPII = $derived(allPIIMappings.length > 0);
  let isDraftEmbed = $derived(!data.embedData?.encrypted_content && !data.embedData?.hashed_message_id);
  let canIncludeOriginalPII = $derived(!!embedId && isDraftEmbed && embedPIIMappings.length > 0 && !originalPIIIncluded);

  $effect(() => {
    if (!embedId) return;
    let cancelled = false;
    loadEmbedPIIMappings(embedId).then((mappings) => {
      if (!cancelled) embedPIIMappings = mappings;
    });
    return () => { cancelled = true; };
  });

  function togglePII() {
    if (!chatId) return;
    piiVisibilityStore.toggle(chatId);
  }

  async function includeOriginalPII() {
    if (!embedId) return;
    try {
      const count = await includeOriginalPIIInDraftEmbed(embedId);
      includedOriginalTableContent = restorePIIInText(tableContent, embedPIIMappings);
      embedPIIMappings = [];
      originalPIIIncluded = true;
      notificationStore.success($text('embeds.pii_include_original_success', { values: { count: String(count) } }));
    } catch (error) {
      console.error('[SheetEmbedFullscreen] Failed to include original PII:', error);
      notificationStore.error($text('embeds.pii_include_original_failed'));
    }
  }

  /**
   * Apply PII masking to the raw markdown table string before parsing.
   * When piiRevealed is true, restore originals; otherwise keep placeholders.
   */
  let piiProcessedTableContent = $derived.by(() => {
    if (!hasPII || !tableContent) return tableContent;
    if (piiRevealed) {
      return restorePIIInText(tableContent, allPIIMappings);
    } else {
      return replacePIIOriginalsWithPlaceholders(tableContent, allPIIMappings);
    }
  });
  
  // Parse table content (with PII masking applied)
  let parsedContent = $derived.by(() => parseSheetEmbedContent(piiProcessedTableContent, { title }));
  let renderTitle = $derived(parsedContent.title);
  let parsedTable = $derived(parsedContent.parsedTable);
  let formatting = $derived(parsedContent.formatting);
  
  // ── Cell editing (inputs + formulas) ───────────────────────────────
  // Editing writes raw cell text (numbers or "=formulas") into the markdown
  // table, re-evaluates the whole grid immediately and persists a new embed
  // version through embedDiffStore (client-side encrypted).
  let editMode = $state(false);
  let activeCell = $state<{ row: number; col: number } | null>(null);
  let cellDraft = $state('');
  let persistedTable = '';
  let persistedVersion = 0;
  let saveChain: Promise<void> = Promise.resolve();
  let pendingSaves = $state(0);
  let isViewingHistory = $derived(includedOriginalTableContent !== null && includedOriginalTableContent !== latestTableContent);
  // Editable where it is saved: in its chat, or as a Project file opened from its Project.
  let canEdit = $derived(!!embedId && (projectId ? true : !!chatId && !isDraftEmbed) && !hasPII && !isViewingHistory);
  let openedInEditMode = false;
  $effect(() => {
    if (!data.openInEditMode || !canEdit || openedInEditMode) return;
    openedInEditMode = true;
    editMode = true;
  });

  /** Original (unsorted/unfiltered) data-row index for every row object. */
  let rowOrigin = $derived(new Map(parsedTable.rows.map((r, i) => [r, i])));

  $effect(() => {
    const fromData = typeof dc.table === 'string' ? dc.table : typeof dc.code === 'string' ? dc.code : '';
    if (localTable !== null && fromData === localTable) {
      localTable = null;
      localVersion = null;
    }
  });

  function startCellEdit(row: number, col: number, cell: TableCell) {
    if (!editMode || !canEdit) return;
    activeCell = { row, col };
    cellDraft = cell.formula ?? cell.content;
  }

  let finishingEdit = $state(false);
  const liveMode = isLiveCollaborationEnabled();
  let liveStatus = $state<LiveStatus>('saving');
  let livePeers = $state<LivePeer[]>([]);
  let bridge = $state.raw<ReturnType<typeof createSheetFormattingBridge> | null>(null);
  let mergeStart = $state<LiveSheetAddress | null>(null);
  let liveActive = $derived(liveMode && editMode && canEdit && !!embedId && !!bridge);
  let showPlainGrid = $derived(!liveActive && (!formatting || (editMode && !liveMode)));

  $effect(() => {
    if (!liveMode || !embedId) return;
    const id = embedId;
    const next = createSheetFormattingBridge(id);
    bridge = next;
    const stop = next.client.on('liveVersion', (event) => {
      if (event.itemId !== id) return;
      localTable = event.text;
      localVersion = event.version;
      includedOriginalTableContent = null;
    });
    return () => { stop(); next.dispose(); };
  });

  function selectForFormatting(cell: LiveSheetAddress): boolean {
    if (!bridge) return false;
    bridge.select(cell);
    if (!mergeStart) return false;
    const anchor = mergeStart;
    mergeStart = null;
    if (anchor.rowId === cell.rowId && anchor.colId === cell.colId) return true;
    const view = get(bridge.view);
    if (!view) return true;
    const rowOrder = [null, ...view.rows];
    const rows = [rowOrder.indexOf(anchor.rowId), rowOrder.indexOf(cell.rowId)];
    const cols = [view.cols.indexOf(anchor.colId), view.cols.indexOf(cell.colId)];
    if (rows.includes(-1) || cols.includes(-1)) return true;
    const start = { rowId: rowOrder[Math.min(...rows)], colId: view.cols[Math.min(...cols)] };
    const end = { rowId: rowOrder[Math.max(...rows)], colId: view.cols[Math.max(...cols)] };
    bridge.select(start);
    void bridge.applyFormatting([{ kind: 'merge', start, end }]).catch(() => {
      notificationStore.error($text('embeds.sheets.sheet.formatting_failed'));
    });
    return true;
  }

  /**
   * The header Edit button: turns edit mode on; while editing it is the check
   * mark that commits the open cell, waits for the queued cell saves (each cell
   * is saved as its own version; persistEdit reports failures) and leaves edit mode.
   */
  async function toggleEditMode() {
    if (liveMode) {
      editMode = !editMode;
      mergeStart = null;
      if (!editMode) bridge?.select(null);
      return;
    }
    if (!editMode) { editMode = true; activeCell = null; return; }
    commitCellEdit();
    activeCell = null;
    finishingEdit = true;
    try {
      await saveChain;
    } finally {
      finishingEdit = false;
    }
    editMode = false;
  }

  function cellInputAction(node: HTMLInputElement) {
    node.focus();
    node.select();
  }

  /** Saves a cell edit as the next version: through the client core (which also notes it in the sheet's chat), else the earlier revision path. */
  async function saveRevision(baseVersion: number, baseContent: string, next: string): Promise<number> {
    const build = (content: string, newVersion: number) => ({
      ...dc,
      table: content,
      ...(typeof dc.code === 'string' ? { code: content } : {}),
      version_number: newVersion,
    });
    const scope = EMBED_EDITS_ENABLED ? contentEditScope({
      chatId, chatTeamId: projectId ? null : (teamId ?? await chatTeamOf(chatId)), projectId, projectTeamId: teamId,
    }) : null;
    if (scope) return (await saveContentEdit(embedId!, scope, baseVersion, (newVersion) => build(next, newVersion))).version;
    const result = await commitEmbedContentRevision(embedId!, next, {
      currentVersion: baseVersion,
      currentContent: baseContent,
      chatId,
      projectId,
      teamId,
      buildRestoredContent: build,
    });
    return result.version_number;
  }

  async function persistEdit(prev: string, next: string) {
    const baseVersion = persistedVersion || versionNumber;
    const baseContent = persistedTable || prev;
    try {
      const version = await saveRevision(baseVersion, baseContent, next);
      persistedTable = next;
      persistedVersion = version;
      localVersion = version;
    } catch (error) {
      console.error('[SheetEmbedFullscreen] Failed to save cell edit:', error);
      const code = EMBED_EDITS_ENABLED ? (error as { code?: unknown } | null)?.code : undefined;
      notificationStore.error(code === 'embed_version_conflict' ? $text('embed_user_edits.edit_conflict')
        : typeof code === 'string' ? $text('embed_user_edits.edit_failed')
        : error instanceof Error ? error.message : String(error));
      localTable = baseContent;
      persistedTable = baseContent;
    }
  }

  function commitCellEdit() {
    const cell = activeCell;
    if (!cell) return;
    activeCell = null;
    const prev = tableContent;
    let next: string;
    try {
      next = setMarkdownTableCell(prev, cell.row, cell.col, cellDraft);
    } catch (error) {
      notificationStore.error(error instanceof Error ? error.message : String(error));
      return;
    }
    if (next === prev) return;
    localTable = next;
    pendingSaves += 1;
    saveChain = saveChain
      .then(() => persistEdit(prev, next))
      .finally(() => { pendingSaves -= 1; });
  }

  function onCellKeydown(event: KeyboardEvent) {
    if (event.key === 'Enter') { event.preventDefault(); commitCellEdit(); }
    else if (event.key === 'Escape') { event.preventDefault(); activeCell = null; }
  }

  // Get actual dimensions
  let actualRowCount = $derived(rowCount > 0 ? rowCount : parsedTable.rowCount);
  let actualColCount = $derived(colCount > 0 ? colCount : parsedTable.colCount);
  
  // ── Sorting state ──────────────────────────────────────────────────
  let sortColumnIndex = $state(-1);
  let sortDirection = $state<'asc' | 'desc' | 'none'>('none');
  
  /**
   * Cycle sort direction for a column header click.
   * Same column: none → asc → desc → none. Different column: start at asc.
   */
  function handleSortClick(colIndex: number) {
    if (sortColumnIndex !== colIndex) {
      sortColumnIndex = colIndex;
      sortDirection = 'asc';
    } else {
      if (sortDirection === 'asc') sortDirection = 'desc';
      else if (sortDirection === 'desc') { sortDirection = 'none'; sortColumnIndex = -1; }
      else sortDirection = 'asc';
    }
  }
  
  // ── Filtering state ────────────────────────────────────────────────
  let showFilters = $state(false);
  let columnFilters = $state<string[]>([]);
  
  // Reset filters when table changes
  $effect(() => {
    const cols = parsedTable.headers.length;
    columnFilters = new Array(cols).fill('');
    sortColumnIndex = -1;
    sortDirection = 'none';
  });
  
  let hasActiveFilters = $derived(columnFilters.some(f => f.length > 0));
  
  function clearFilters() {
    columnFilters = columnFilters.map(() => '');
  }
  
  // ── Derived: filtered + sorted rows ────────────────────────────────
  let displayRows = $derived.by(() => {
    let rows = parsedTable.rows;
    
    // Filter
    if (hasActiveFilters) {
      rows = rows.filter(row =>
        columnFilters.every((filter, colIdx) => {
          if (!filter) return true;
          const cellContent = row[colIdx]?.content ?? '';
          return cellContent.toLowerCase().includes(filter.toLowerCase());
        })
      );
    }
    
    // Sort
    if (sortColumnIndex >= 0 && sortDirection !== 'none') {
      const col = sortColumnIndex;
      const dir = sortDirection === 'asc' ? 1 : -1;
      rows = [...rows].sort((a, b) => {
        const aVal = a[col]?.content ?? '';
        const bVal = b[col]?.content ?? '';
        const aNum = Number(aVal);
        const bNum = Number(bVal);
        if (!isNaN(aNum) && !isNaN(bNum) && aVal !== '' && bVal !== '') {
          return (aNum - bNum) * dir;
        }
        return aVal.localeCompare(bVal) * dir;
      });
    }
    
    return rows;
  });
  
  let filteredRowCount = $derived(displayRows.length);
  
  /**
   * Compute per-column pixel widths from content length.
   * Scans all display rows to find the longest value per column,
   * then maps char count → pixels (8px/char) clamped to [80, 320].
   * Applied via <colgroup> so the browser respects fixed widths while
   * still allowing the table to scroll horizontally for wide data.
   */
  let colWidths = $derived.by(() => {
    return parsedTable.headers.map((header, i) => {
      const headerLen = stripEmbedLinks(header.content).length;
      const maxDataLen = displayRows.reduce((max, row) => {
        const len = row[i]?.content?.length ?? 0;
        return len > max ? len : max;
      }, 0);
      const chars = Math.max(headerLen, maxDataLen);
      return Math.min(Math.max(chars * 8, 80), 320);
    });
  });

  /** Rendered grid width (cell padding included); sizes the pin cover to the full scrollable width. */
  let gridWidthPx = $state(0);

  // Build status text
  let statusText = $derived.by(() => {
    if (actualRowCount === 0 && actualColCount === 0) return '';
    const dims = formatTableDimensions(actualRowCount, actualColCount);
    if (showPlainGrid && hasActiveFilters && filteredRowCount !== actualRowCount) {
      return `${dims} (${filteredRowCount} shown)`;
    }
    return dims;
  });
  
  const skillIconName = 'table';
  
  // ── Inline link hydration ────────────────────────────
  // After the table DOM renders, find placeholder spans and mount
  // inline link Svelte components into them for interactivity.
  let tableContainerEl: HTMLDivElement | undefined = $state(undefined);
  let focusedCells = $state<Set<string>>(new Set());
  
  $effect(() => {
    // Re-run whenever displayRows or tableContainerEl changes
    void displayRows;
    const cleanupEmbedLinks = hydrateEmbedLinks(tableContainerEl);
    const cleanupWikiLinks = hydrateWikiLinks(tableContainerEl);
    return () => {
      cleanupEmbedLinks();
      cleanupWikiLinks();
    };
  });

  $effect(() => {
    void displayRows;
    const range = focusSheetRange;
    if (!tableContainerEl || !range) {
      focusedCells = new Set();
      return;
    }
    focusedCells = parseSheetRange(range);
    const raf = requestAnimationFrame(() => {
      tableContainerEl?.querySelector('.sheet-cell-highlight')?.scrollIntoView({
        behavior: 'smooth',
        block: 'center',
        inline: 'center',
      });
    });
    return () => cancelAnimationFrame(raf);
  });

  function columnLettersToIndex(letters: string): number {
    return letters.toUpperCase().split('').reduce((acc, char) => acc * 26 + char.charCodeAt(0) - 64, 0) - 1;
  }

  function parseCellRef(ref: string): { row: number; col: number } | null {
    const match = ref.trim().toUpperCase().match(/^([A-Z]+)(\d+)$/);
    if (!match) return null;
    return { col: columnLettersToIndex(match[1]), row: Number(match[2]) - 1 };
  }

  function parseSheetRange(range: string): Set<string> {
    const [startRaw, endRaw = startRaw] = range.split(':');
    const start = parseCellRef(startRaw);
    const end = parseCellRef(endRaw);
    if (!start || !end) return new Set();
    const cells = new Set<string>();
    const minRow = Math.min(start.row, end.row);
    const maxRow = Math.max(start.row, end.row);
    const minCol = Math.min(start.col, end.col);
    const maxCol = Math.max(start.col, end.col);
    for (let row = minRow; row <= maxRow; row += 1) {
      for (let col = minCol; col <= maxCol; col += 1) {
        cells.add(`${row}:${col}`);
      }
    }
    return cells;
  }
  
  function exportCells(includeAllFormattedRows = false) {
    const view = liveActive && bridge ? get(bridge.view) : null;
    const headers = view
      ? view.cols.map(col => ({ content: view.headers[col] ?? '' }))
      : parsedTable.headers;
    const savedRows = showPlainGrid && !(includeAllFormattedRows && formatting) ? displayRows : parsedTable.rows;
    const rows = view
      ? view.rows.map(row => view.cols.map(col => ({ content: view.cells[cellKey(row, col)]?.display ?? '' })))
      : savedRows;
    const stripLinks = (cell: TableCell) => ({
      ...cell, content: stripWikiLinks(stripEmbedLinks(cell.content)),
    });
    return {
      headers: headers.map(stripLinks),
      rows: rows.map(row => row.map(stripLinks)),
      formatting: view ? view.formatting as SheetFormatting | undefined : formatting,
    };
  }

  /** Copy the displayed values as TSV for pasting into a spreadsheet. */
  async function handleCopy() {
    try {
      const { headers, rows } = exportCells();
      const tsv = tableToTSV(headers, rows);
      const clipResult = await copyToClipboard(tsv);
      if (!clipResult.success) throw new Error(clipResult.error || 'Copy failed');
      console.warn('[SheetEmbedFullscreen] Copied table as TSV to clipboard');
      notificationStore.success('Table copied — paste into Excel or Google Sheets');
    } catch (error) {
      console.error('[SheetEmbedFullscreen] Failed to copy table:', error);
      notificationStore.error('Failed to copy table to clipboard');
    }
  }
  
  /**
   * Download table as .xlsx file.
   * Generates a minimal Office Open XML workbook using zero external dependencies.
   * XLSX keeps the order of formatted sheets so A1 styles stay with their cells.
   */
  async function handleDownload(fileType: 'xlsx' | 'csv' = 'xlsx') {
    try {
      const sheetName = renderTitle || 'Table';
      const { headers, rows, formatting } = exportCells(fileType === 'xlsx');
      const blob = fileType === 'csv'
        ? new Blob([tableToCSV(headers, rows)], { type: 'text/csv;charset=utf-8' })
        : await tableToXlsx(headers, rows, sheetName, formatting);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${renderTitle || 'table'}.${fileType}`;
      document.body.appendChild(link);
      try { link.click(); }
      finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 0); }
      notificationStore.success($text('embeds.sheets.sheet.downloaded'));
    } catch (error) {
      console.error('[SheetEmbedFullscreen] Failed to download table:', error);
      notificationStore.error($text('embeds.sheets.sheet.download_failed'));
    }
  }
</script>

<UnifiedEmbedFullscreen
  appId="sheets"
  skillId="sheet"
  {skillIconName}
  showSkillIcon={false}

  embedHeaderTitle={renderTitle || $text('embeds.table')}
  embedHeaderSubtitle={statusText}
  {onClose}
  onCopy={handleCopy}
  onDownload={() => handleDownload()}
  currentEmbedId={embedId}
  {hasPreviousEmbed}
  {hasNextEmbed}
  {onNavigatePrevious}
  {onNavigateNext}
  {navigateDirection}
  {showChatButton}
  {onShowChat}
  showPIIIncludeOriginal={canIncludeOriginalPII}
  onIncludeOriginalPII={includeOriginalPII}
  skipInitialScrollReset={!!focusSheetRange}
  onEdit={canEdit ? toggleEditMode : undefined}
  editActive={editMode}
  editBusy={finishingEdit}
  editTestId="sheet-edit-toggle"
  reportInMore={true}
>
  {#snippet headerActions()}
    <EmbedIconButton icon="download" label={$text('embeds.sheets.sheet.download_csv')}
      testId="sheet-download-csv" onclick={() => handleDownload('csv')} />
  {/snippet}

  {#snippet content()}
    <div class="sheet-fullscreen" data-testid="sheet-fullscreen" data-edit-mode={editMode ? 'true' : 'false'}>
      <!-- PII reveal toggle bar — shown when the table contains PII placeholders -->
      {#if hasPII}
        <div class="sheet-pii-bar">
          <button
            data-testid="embed-pii-toggle"
            data-pii-revealed={piiRevealed ? 'true' : 'false'}
            class="pii-toggle-btn"
            class:pii-toggle-active={piiRevealed}
            onclick={togglePII}
            aria-label={piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}
            title={piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}
          >
            {#if piiRevealed}
              <!-- Eye-off icon: click to hide -->
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94"/>
                <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/>
                <line x1="1" y1="1" x2="23" y2="23"/>
              </svg>
            {:else}
              <!-- Eye icon: click to reveal -->
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/>
                <circle cx="12" cy="12" r="3"/>
              </svg>
            {/if}
            <span>{piiRevealed ? $text('embeds.pii_hide') : $text('embeds.pii_show')}</span>
          </button>
        </div>
      {/if}
      
      <!-- Edit toggle lives in the shared top bar (round pen button before Share).
           The save status overlays the grid corner so it never shifts the table. -->
      {#if canEdit && !liveMode}
        {#if pendingSaves > 0}
          <span class="sheet-edit-status" data-testid="sheet-save-status" data-state="saving" role="status">{$text('common.save')}…</span>
        {:else}
          <span class="sheet-edit-status" data-testid="sheet-save-status" data-state="saved" role="status"></span>
        {/if}
      {/if}

      <!-- Filter action bar — only shown when filter is toggled on -->
      {#if showFilters && showPlainGrid}
        <div class="filter-bar">
          <div class="filter-bar-inner">
            {#each parsedTable.headers as header, i}
              <div class="filter-field">
                <input
                  type="text"
                  class="filter-input"
                  placeholder={stripEmbedLinks(header.content)}
                  bind:value={columnFilters[i]}
                />
              </div>
            {/each}
            {#if hasActiveFilters}
              <button class="filter-clear-btn" onclick={clearFilters} title="Clear all filters" aria-label="Clear all filters">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <line x1="18" y1="6" x2="6" y2="18"></line>
                  <line x1="6" y1="6" x2="18" y2="18"></line>
                </svg>
              </button>
            {/if}
          </div>
        </div>
      {/if}
      
      <!-- Masks scrolled rows in the band behind the floating top bar, above the pinned header row -->
      {#if showPlainGrid}
        <div class="sheet-pin-cover" data-testid="sheet-pin-cover" style:min-width="{gridWidthPx}px" aria-hidden="true"></div>
      {/if}

      <!-- Spreadsheet area — natural height; the fullscreen content area scrolls it -->
      <div class="spreadsheet-wrapper" bind:this={tableContainerEl}>
        {#if liveActive && embedId && bridge}
          <LiveHeaderStatus status={liveStatus} peers={livePeers} />
          <SheetLiveFormattingControls {bridge} status={liveStatus} bind:mergeStart />
          <SheetLiveGrid itemId={embedId} client={bridge.client} {projectId} teamId={teamId ?? undefined}
            bind:status={liveStatus} bind:peers={livePeers} onFormatSelect={selectForFormatting} />
        {:else if formatting && !showPlainGrid}
          <SheetFormattedGrid table={parsedTable} {formatting} />
        {:else if parsedTable.headers.length > 0}
          <table class="spreadsheet" bind:clientWidth={gridWidthPx}>
            <colgroup>
              <!-- Row-number gutter: fixed 40px -->
              <col style="width: 40px; min-width: 40px; max-width: 40px;" />
              {#each colWidths as w}
                <col style="width: {w}px; max-width: {w}px;" />
              {/each}
            </colgroup>
            <thead>
              <!-- Column letter row (A, B, C...) — Excel-style -->
              <tr class="col-letter-row">
                <th class="row-num-header col-letter-gutter">
                  <!-- Filter toggle lives in the gutter -->
                  <button
                    class="filter-toggle"
                    class:filter-toggle-active={showFilters}
                    onclick={() => { showFilters = !showFilters; if (!showFilters) clearFilters(); }}
                    title="Toggle column filters"
                    aria-label="Toggle column filters"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
                      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"></polygon>
                    </svg>
                  </button>
                </th>
                {#each Array.from({ length: parsedTable.headers.length }, (__, i) => i) as colIdx}
                  <th class="col-letter">{colIndexToLetter(colIdx)}</th>
                {/each}
              </tr>
              <!-- Data header row (actual column names) -->
              <tr>
                <th class="row-num-header"></th>
                {#each parsedTable.headers as header, i}
                  <th
                    class="col-header"
                    onclick={() => handleSortClick(i)}
                    title="Click to sort"
                  >
                    <span class="col-header-content">
                      <span class="col-header-text">{stripEmbedLinks(header.content)}</span>
                      <span class="sort-icon" class:sort-icon-active={sortColumnIndex === i && sortDirection !== 'none'}>
                        {#if sortColumnIndex === i && sortDirection === 'asc'}
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="18 15 12 9 6 15"></polyline></svg>
                        {:else if sortColumnIndex === i && sortDirection === 'desc'}
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="6 9 12 15 18 9"></polyline></svg>
                        {:else}
                          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" opacity="0.35"><polyline points="8 10 12 6 16 10"></polyline><polyline points="8 14 12 18 16 14"></polyline></svg>
                        {/if}
                      </span>
                    </span>
                  </th>
                {/each}
              </tr>
            </thead>
            <tbody>
              {#each displayRows as row}
                {@const rowIndex = rowOrigin.get(row) ?? 0}
                <tr>
                  <td class="row-num">{rowIndex + 1}</td>
                  {#each row as cell, colIndex}
                    {@const linkHtml = replaceInlineLinksInText(cell.content)}
                    {#if activeCell && activeCell.row === rowIndex && activeCell.col === colIndex}
                      <td class="sheet-cell-editing" data-testid="sheet-cell" data-cell={`${colIndexToLetter(colIndex)}${rowIndex + 1}`}>
                        <input
                          class="sheet-cell-input"
                          data-testid="sheet-cell-input"
                          type="text"
                          bind:value={cellDraft}
                          onkeydown={onCellKeydown}
                          onblur={commitCellEdit}
                          use:cellInputAction
                        />
                      </td>
                    {:else if editMode && canEdit}
                      <td
                        class:sheet-cell-highlight={focusedCells.has(`${rowIndex}:${colIndex}`)}
                        class:sheet-cell-editable={true}
                        class:sheet-cell-formula={!!cell.formula}
                        data-testid="sheet-cell"
                        data-cell={`${colIndexToLetter(colIndex)}${rowIndex + 1}`}
                        data-formula={cell.formula ?? undefined}
                        title={cell.formula ?? undefined}
                        role="gridcell"
                        tabindex="0"
                        onclick={() => startCellEdit(rowIndex, colIndex, cell)}
                        onkeydown={(e) => { if (e.key === 'Enter') startCellEdit(rowIndex, colIndex, cell); }}
                      >{cell.content}</td>
                    {:else if linkHtml}
                      <!-- Cell contains inline links — render as HTML with placeholders -->
                      <!-- eslint-disable-next-line svelte/no-at-html-tags -- Content is HTML-escaped via embedLinkUtils.escapeHtml() -->
                      <td class:sheet-cell-highlight={focusedCells.has(`${rowIndex}:${colIndex}`)} class:sheet-cell-formula={!!cell.formula} data-testid="sheet-cell" data-cell={`${colIndexToLetter(colIndex)}${rowIndex + 1}`} data-formula={cell.formula ?? undefined} title={cell.formula ?? undefined}>{@html linkHtml}</td>
                    {:else}
                      <td class:sheet-cell-highlight={focusedCells.has(`${rowIndex}:${colIndex}`)} class:sheet-cell-formula={!!cell.formula} data-testid="sheet-cell" data-cell={`${colIndexToLetter(colIndex)}${rowIndex + 1}`} data-formula={cell.formula ?? undefined} title={cell.formula ?? undefined} tabindex={cell.formula ? 0 : undefined}>{cell.content}</td>
                    {/if}
                  {/each}
                </tr>
              {/each}
              
              {#if displayRows.length === 0 && parsedTable.rows.length > 0}
                <tr>
                  <td colspan={parsedTable.headers.length + 1} class="no-results">
                    No rows match the current filters
                  </td>
                </tr>
              {/if}
            </tbody>
          </table>
        {:else}
          <div class="empty-state">
            <p>No table data available</p>
          </div>
        {/if}
      </div>
    </div>

    <!-- Version timeline (shown when embed has been edited via diff) -->
    {#if embedId && versionNumber > 1}
      <EmbedVersionTimeline
        {embedId}
        {chatId}
        {projectId}
        {teamId}
        currentVersion={versionNumber}
        currentContent={latestTableContent}
        buildRestoredContent={(content, newVersion) => ({ ...dc, table: content, version_number: newVersion })}
        onRestoreVersion={liveMode && bridge ? async (_text, selectedVersion) => {
          if (!bridge) throw new Error('live_restore_unavailable');
          const restored = await bridge.restoreVersion(selectedVersion, versionNumber, { projectId, teamId: teamId ?? undefined });
          localTable = restored.content;
          localVersion = restored.version;
          includedOriginalTableContent = null;
          return restored;
        } : undefined}
        onVersionSelect={(version, content) => {
          includedOriginalTableContent = content;
          console.log('[SheetEmbedFullscreen] Version selected:', version);
        }}
      />
    {/if}
  {/snippet}
</UnifiedEmbedFullscreen>

<style>
  /* ═══════════════════════════════════════════════════════════
     Sheet Fullscreen — Excel / Google Sheets inspired design
     Theme-adaptive: uses CSS custom properties for dark mode.
     ═══════════════════════════════════════════════════════════ */
  
  /* ── Override parent UnifiedEmbedFullscreen backgrounds to sheet bg ── */
  /* The parent overlay, content-area and bottom gradient default to
     var(--color-grey-20) (dark grey). For the spreadsheet look we match
     the page background colour so the table edge aligns cleanly.
     We target the parent classes via :global() from within this scope. */
  /* No fixed height and no overflow clipping: the table renders at its natural
     height and the shared .content-area (header banner + sheet) is the ONE
     scroll surface, so the banner scrolls away and edit mode keeps the full
     grid. Pinned header row and gutter column stick to that same scroller. */
  .sheet-fullscreen {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
  }

  /* Wide tables scroll horizontally in the same surface (the base content-area
     clips x). The banner stays pinned to the left edge while scrolling sideways. */
  :global(.unified-embed-fullscreen-overlay:has(.sheet-fullscreen) .content-area) {
    overflow-x: auto;
  }
  :global(.unified-embed-fullscreen-overlay:has(.sheet-fullscreen) .content-area > .embed-header) {
    position: sticky;
    left: 0;
  }
  
  /* The floating top bar (close, edit, share) overlays the top of the scroll
     surface, so the pinned header row sticks just below it. The zero-height
     sticky cover paints the surface colour over that band so scrolled rows never
     show above the pinned header. At scroll top it sits under the header row. */
  .sheet-fullscreen {
    --sheet-pin-top: var(--embed-header-overlay-height, 64px);
  }
  .sheet-pin-cover {
    position: sticky;
    top: 0;
    height: var(--sheet-pin-top);
    margin-bottom: calc(-1 * var(--sheet-pin-top));
    flex-shrink: 0;
    z-index: var(--z-index-raised-2);
    background: var(--embed-content-background);
  }

  /* Bottom gradient → fade to page background instead of grey */
  :global(.unified-embed-fullscreen-overlay:has(.sheet-fullscreen) .bottom-gradient) {
    background: linear-gradient(to bottom, transparent 0%, var(--color-grey-0) 100%) !important;
  }
  
  /* ── PII toggle bar ──────────────────────────────────── */

  .sheet-pii-bar {
    flex-shrink: 0;
    padding: var(--spacing-3) var(--spacing-6);
    background: var(--color-grey-10);
    border-bottom: 1px solid var(--color-grey-25);
    display: flex;
    align-items: center;
  }

  .pii-toggle-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-3);
    padding: var(--spacing-2) var(--spacing-5);
    border-radius: var(--radius-1);
    border: none;
    background: var(--color-grey-20);
    color: var(--color-font-secondary);
    cursor: pointer;
    font-size: var(--font-size-xxs);
    font-weight: 500;
    transition: background-color var(--duration-fast), color var(--duration-fast);
  }

  .pii-toggle-btn:hover {
    background: var(--color-grey-25);
    color: var(--color-font-primary);
  }

  .pii-toggle-btn.pii-toggle-active {
    background: var(--color-warning-bg);
    color: var(--color-warning);
  }

  .pii-toggle-btn.pii-toggle-active:hover {
    background: var(--color-warning-bg);
    opacity: 0.8;
  }

  /* ── Filter bar ────────────────────────────────────────── */
  
  .filter-bar {
    flex-shrink: 0;
    padding: var(--spacing-3) var(--spacing-6);
    background: var(--color-grey-10);
    border-bottom: 1px solid var(--color-grey-25);
  }
  
  .filter-bar-inner {
    display: flex;
    gap: var(--spacing-3);
    align-items: center;
    overflow-x: auto;
  }
  
  .filter-field {
    flex: 0 0 auto;
    min-width: 100px;
    max-width: 180px;
  }
  
  .sheet-edit-status {
    position: absolute;
    top: var(--spacing-2);
    right: var(--spacing-6);
    z-index: var(--z-index-raised-3);
    pointer-events: none;
    color: var(--color-font-secondary);
    font-size: var(--font-size-xxs);
  }
  .spreadsheet td.sheet-cell-editable {
    cursor: cell;
  }
  /* Calculated (formula) cells: dark-orange italic value so they stand apart
     from text and hard-coded numbers. Formula text: title + data-formula. */
  .spreadsheet tbody td.sheet-cell-formula {
    color: var(--color-sheet-formula);
    font-style: italic;
  }
  .spreadsheet td.sheet-cell-formula:focus-visible {
    outline: 2px solid var(--color-primary-start);
    outline-offset: -2px;
  }
  .spreadsheet td.sheet-cell-editing {
    padding: 0;
  }
  .sheet-cell-input {
    width: 100%;
    box-sizing: border-box;
    padding: var(--spacing-2) var(--spacing-4);
    border: 2px solid var(--color-primary-start);
    background: var(--color-grey-0);
    color: var(--color-font-primary);
    font: inherit;
  }

  .filter-input {
    width: 100%;
    padding: var(--spacing-2) var(--spacing-4);
    border: 1px solid var(--color-grey-30);
    border-radius: 3px;
    font-size: var(--font-size-xxs);
    background: var(--color-grey-0);
    color: var(--color-font-primary);
    box-sizing: border-box;
  }
  
  .filter-input:focus {
    border-color: var(--color-primary);
    box-shadow: 0 0 0 2px rgba(var(--color-primary-rgb, 74, 144, 226), 0.15);
  }
  
  .filter-input::placeholder {
    color: var(--color-font-tertiary);
  }
  
  .filter-clear-btn {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 24px;
    height: 24px;
    border: none;
    border-radius: 3px;
    background: transparent;
    color: var(--color-error);
    cursor: pointer;
  }
  
  .filter-clear-btn:hover {
    background: var(--color-error-light);
  }
  
  /* ── Spreadsheet wrapper — natural height, scrolled by .content-area ── */
  
  /* The grid starts below the gradient banner, which already clears the
     floating top bar. No padding-top here: sticky header offsets are measured
     from the scroll container's padding edge, so a top padding left a band in
     which scrolled rows showed ABOVE the sticky header rows. */
  .spreadsheet-wrapper {
    margin-top: var(--spacing-8);
  }
  
  /* ── Table: theme-adaptive, thin grid, no rounding ──────── */
  
  /* Separate (not collapsed) borders: Chromium mis-paints sticky header cells
     in collapsed-border tables inside an offset scroller — scrolled data rows
     showed through and above the sticky header. Each cell draws only its
     right/bottom edge; the outer top/left edges come from the header row and
     the row-number gutter, so the grid still looks single-lined. */
  .spreadsheet {
    border-collapse: separate;
    border-spacing: 0;
    font-size: var(--font-size-xs);
    line-height: 1.4;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    /* Do NOT set width: 100% — let columns size naturally so wide tables scroll */
    /* white-space is NOT set here — data cells wrap, header cells use nowrap below */
  }
  
  /* Headers never wrap — ellipsis is handled on .col-header-text */
  .spreadsheet thead th {
    white-space: nowrap;
  }
  
  /* All cells: thin grey border on every edge */
  .spreadsheet th,
  .spreadsheet td {
    border: 0;
    border-right: 1px solid var(--color-grey-25);
    border-bottom: 1px solid var(--color-grey-25);
    padding: var(--spacing-3) var(--spacing-6);
    text-align: left;
    vertical-align: top;
    color: var(--color-font-primary);
  }

  .spreadsheet td.sheet-cell-highlight {
    background: color-mix(in srgb, var(--color-button-primary) 24%, var(--color-grey-0));
    box-shadow: inset 0 0 0 2px var(--color-button-primary);
  }
  
  /* ── Header rows ─────────────────────────────────────── */
  
  /* The whole header block (letter row + name row) is ONE sticky unit with an
     opaque background. Per-cell sticky offsets drifted from the real row
     heights (gutter filter button, mobile padding) and let scrolled data rows
     show through the gaps between the two header rows. */
  .spreadsheet thead {
    position: sticky;
    top: var(--sheet-pin-top);
    z-index: var(--z-index-raised-2);
    background: var(--color-grey-10);
  }

  .spreadsheet thead th {
    background: var(--color-grey-10);
    font-weight: 600;
    color: var(--color-font-primary);
  }
  
  /* Column letter row (A, B, C...) — sits at the very top */
  .col-letter-row th {
    border-top: 1px solid var(--color-grey-25);
    border-bottom: 1px solid var(--color-grey-30);
    font-weight: 500;
    font-size: var(--font-size-tiny);
    color: var(--color-font-tertiary);
    padding: var(--spacing-1) var(--spacing-6);
    text-align: center;
  }
  
  .col-letter-gutter {
    /* Sticky in both directions (top + left) */
    z-index: var(--z-index-raised-3) !important;
  }
  
  .col-letter {
    user-select: none;
  }
  
  /* Data header row — directly below the column-letter row */
  .spreadsheet thead tr:nth-child(2) th {
    border-bottom: 2px solid var(--color-grey-30);
  }
  
  .col-header {
    cursor: pointer;
    user-select: none;
    min-width: 80px;
    max-width: 320px;
  }
  
  .col-header:hover {
    background: var(--color-grey-20);
  }
  
  .col-header-content {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-2);
  }
  
  .col-header-text {
    overflow: hidden;
    text-overflow: ellipsis;
    /* Allow header text to be selected/copied */
    user-select: text;
    -webkit-user-select: text;
    -moz-user-select: text;
    -ms-user-select: text;
  }
  
  .sort-icon {
    display: inline-flex;
    align-items: center;
    flex-shrink: 0;
    color: var(--color-font-secondary);
  }
  
  .sort-icon-active {
    color: var(--color-primary);
  }
  
  /* ── Row number gutter ──────────────────────────────── */
  
  .row-num-header,
  .row-num {
    background: var(--color-grey-10);
    color: var(--color-font-tertiary);
    text-align: center;
    font-size: var(--font-size-tiny);
    width: 40px;
    min-width: 40px;
    max-width: 40px;
    padding: var(--spacing-3) var(--spacing-2);
    user-select: none;
    border-left: 1px solid var(--color-grey-25);
    border-right: 2px solid var(--color-grey-30);
  }
  
  /* Keep gutter sticky on horizontal scroll */
  .row-num-header,
  .row-num {
    position: sticky;
    left: 0;
    z-index: var(--z-index-raised);
  }
  
  .row-num-header {
    z-index: var(--z-index-raised-3); /* Above both sticky header row and sticky gutter column */
  }
  
  /* Filter toggle button inside the row-number gutter header */
  .filter-toggle {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    /* Keep the gutter control independent of the global primary button rules. */
    padding: 0;
    min-width: 0;
    filter: none;
    border: none;
    border-radius: 3px;
    background: transparent;
    color: var(--color-font-tertiary);
    cursor: pointer;
    margin: 0 auto;
  }
  
  .filter-toggle:hover {
    scale: 1;
    background: var(--color-grey-20);
    color: var(--color-font-secondary);
  }

  .filter-toggle:active {
    scale: 1;
  }

  .filter-toggle:focus-visible {
    outline: 3px solid var(--color-primary-start);
    outline-offset: 3px;
  }
  
  .filter-toggle-active {
    background: rgba(var(--color-primary-rgb, 74, 144, 226), 0.12);
    color: var(--color-primary);
  }
  
  .filter-toggle-active:hover {
    background: rgba(var(--color-primary-rgb, 74, 144, 226), 0.22);
  }
  
  /* ── Data cells ─────────────────────────────────────── */
  
  .spreadsheet tbody td {
    color: var(--color-font-primary);
    /* Allow text selection so users can copy cell content */
    user-select: text;
    -webkit-user-select: text;
    -moz-user-select: text;
    -ms-user-select: text;
    /* Wrap long text — fullscreen has vertical space; don't truncate */
    white-space: normal;
    word-break: break-word;
    max-width: 320px;
  }
  
  /* Subtle alternating row colour for readability */
  .spreadsheet tbody tr:nth-child(even) td:not(.row-num) {
    background: var(--color-grey-10);
  }
  
  .spreadsheet tbody tr:hover td:not(.row-num) {
    background: rgba(var(--color-primary-rgb, 74, 144, 226), 0.07);
  }
  
  .spreadsheet tbody tr:nth-child(even):hover td:not(.row-num) {
    background: rgba(var(--color-primary-rgb, 74, 144, 226), 0.07);
  }
  
  /* ── No-results row ────────────────────────────────── */
  
  .no-results {
    text-align: center;
    padding: var(--spacing-12) var(--spacing-8);
    color: var(--color-font-tertiary);
    font-style: italic;
    background: var(--color-grey-0) !important;
  }
  
  /* ── Empty state ───────────────────────────────────── */
  
  .empty-state {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
    min-height: 200px;
    color: var(--color-font-tertiary);
    background: var(--color-grey-0);
  }
  
  .empty-state p {
    font-size: var(--font-size-small);
    margin: 0;
  }
  
  /* ── Inline embed links inside cells ───────────────── */
  
  .spreadsheet-wrapper :global(.embed-inline-link) {
    white-space: nowrap;
  }
  
  /* ── Responsive ────────────────────────────────────── */
  
  @media (max-width: 768px) {
    .spreadsheet {
      font-size: var(--font-size-xxs);
    }
    
    .spreadsheet th,
    .spreadsheet td {
      padding: 5px 8px;
    }
    
    .row-num-header,
    .row-num {
      width: 32px;
      min-width: 32px;
      max-width: 32px;
      font-size: null;
    }
    
    .filter-field {
      min-width: 80px;
    }
  }

  /* Dark mode: no overrides needed — base styles use CSS custom properties
     (such as var(--color-grey-0) and var(--color-font-primary)) that flip with
     [data-theme="dark"]. */
</style>
