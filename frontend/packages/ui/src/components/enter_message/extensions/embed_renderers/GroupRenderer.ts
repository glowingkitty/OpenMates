// figma-visual-proof: not-required (reuses the owner-approved Projects folder tile; checked on /dev/preview, owner approval 6 Dec)
// Generic group renderer - handles any '*-group' embed types
// Uses the group handler system to render groups dynamically

import { normalizeEventResult } from "../../../embeds/events/eventResult";
import EmbedsMapView from "../../../embeds/EmbedsMapView.svelte";
import { isResultsViewLanguage, parseEmbedsMapViewBlock } from "../../../../message_parsing/embedParsing";
import type { EmbedRenderer, EmbedRenderContext } from "./types";
import type { EmbedNodeAttributes } from "../../../../message_parsing/types";
import { groupHandlerRegistry } from "../../../../message_parsing/groupHandlers";
import {
  resolveEmbed,
  decodeToonContent,
  isEmbedKnownError,
  isLocalCodeDocPreviewRef,
  type EmbedData,
} from "../../../../services/embedResolver";
import { isExampleChat, resolveExampleFullscreenTarget } from "../../../../demo_chats/exampleChatStore";
import {
  dispatchEmbedFullscreen,
  resolveEmbedFullscreenTarget,
} from "../../../../services/embedFullscreenController";
import {
  hasFullscreenComponent,
  resolveRegistryKey,
} from "../../../../services/embedFullscreenResolver";
import { normalizeEmbedType as registryNormalizeEmbedType } from "../../../../data/embedRegistry.generated";
import {
  downloadCodeFilesAsZip,
  type CodeFileData,
} from "../../../../services/zipExportService";
import { mount, unmount, disposeEmbedTree, onEmbedCleanup, isEmbedTargetDisposed } from "./mountedEmbedLifecycle";
import { renderCodeGroupAsProjectFolder } from "./codeGroupProjectFolder";
import { attachEmbedLoadingPlaceholder } from "../../../embeds/embedLoadingPlaceholder";
import GroupPreviewNavigation from "../../../embeds/GroupPreviewNavigation.svelte";
import WebsiteEmbedPreview from "../../../embeds/web/WebsiteEmbedPreview.svelte";
import VideoEmbedPreview from "../../../embeds/videos/VideoEmbedPreview.svelte";
import CodeEmbedPreview from "../../../embeds/code/CodeEmbedPreview.svelte";
import InteractiveQuestionContainer from "../../../interactive_questions/InteractiveQuestionContainer.svelte";
import type { InteractiveQuestionPayload } from "../../../interactive_questions/types";
import { parseInteractiveQuestionPayloadCandidate } from "../../../interactive_questions/utils/questionState";
import NotebookEmbedPreview from "../../../embeds/code/NotebookEmbedPreview.svelte";
import ApplicationEmbedPreview from "../../../embeds/code/ApplicationEmbedPreview.svelte";
import { applicationProjectSource } from "../../../embeds/code/applicationProjectSource";
import CodeRepoEmbedPreview from "../../../embeds/code/CodeRepoEmbedPreview.svelte";
import CodeRepoSearchEmbedPreview from "../../../embeds/code/CodeRepoSearchEmbedPreview.svelte";
import WebSearchEmbedPreview from "../../../embeds/web/WebSearchEmbedPreview.svelte";
import MailSearchEmbedPreview from "../../../embeds/mail/MailSearchEmbedPreview.svelte";
import NewsSearchEmbedPreview from "../../../embeds/news/NewsSearchEmbedPreview.svelte";
import VideosSearchEmbedPreview from "../../../embeds/videos/VideosSearchEmbedPreview.svelte";
import MapsSearchEmbedPreview from "../../../embeds/maps/MapsSearchEmbedPreview.svelte";
import VideoTranscriptEmbedPreview from "../../../embeds/videos/VideoTranscriptEmbedPreview.svelte";
import WebReadEmbedPreview from "../../../embeds/web/WebReadEmbedPreview.svelte";
import BrowseEmbedPreview from "../../../embeds/web/BrowseEmbedPreview.svelte";
import CodeGetDocsEmbedPreview from "../../../embeds/code/CodeGetDocsEmbedPreview.svelte";
import DocsEmbedPreview from "../../../embeds/docs/DocsEmbedPreview.svelte";
import { mountSlidesDeckPreview } from "./slidesDeckMount";
import { docxModelToHtml } from "../../../embeds/docs/docsEmbedContent";
import SheetEmbedPreview from "../../../embeds/sheets/SheetEmbedPreview.svelte";
import ReminderEmbedPreview from "../../../embeds/reminder/ReminderEmbedPreview.svelte";
import TravelSearchEmbedPreview from "../../../embeds/travel/TravelSearchEmbedPreview.svelte";
import TravelPriceCalendarEmbedPreview from "../../../embeds/travel/TravelPriceCalendarEmbedPreview.svelte";
import TravelStaysEmbedPreview from "../../../embeds/travel/TravelStaysEmbedPreview.svelte";
import TravelConnectionEmbedPreview from "../../../embeds/travel/TravelConnectionEmbedPreview.svelte";
import TravelStayEmbedPreview from "../../../embeds/travel/TravelStayEmbedPreview.svelte";
import ImageGenerateEmbedPreview from "../../../embeds/images/ImageGenerateEmbedPreview.svelte";
import Model3DGenerateEmbedPreview from "../../../embeds/models3d/Model3DGenerateEmbedPreview.svelte";
import GeneratedMediaGroupEmbedPreview from "../../../embeds/GeneratedMediaGroupEmbedPreview.svelte";
import { isGeneratedMediaParent } from "../../../embeds/generatedMediaGroup";
import Model3DSearchEmbedPreview from "../../../embeds/models3d/Model3DSearchEmbedPreview.svelte";
import Model3DResultEmbedPreview from "../../../embeds/models3d/Model3DResultEmbedPreview.svelte";
import MusicGenerateEmbedPreview from "../../../embeds/music/MusicGenerateEmbedPreview.svelte";
import AudioGenerateEmbedPreview from "../../../embeds/audio/AudioGenerateEmbedPreview.svelte";
import VideoGenerateEmbedPreview from "../../../embeds/videos/VideoGenerateEmbedPreview.svelte";
import { videoGenerateCardProps } from "../../../embeds/videos/videoGenerateCard";
import VideoCreateEmbedPreview from "../../../embeds/videos/VideoCreateEmbedPreview.svelte";
import ImageViewEmbedPreview from "../../../embeds/images/ImageViewEmbedPreview.svelte";
import ImageResultEmbedPreview from "../../../embeds/images/ImageResultEmbedPreview.svelte";
import ImagesSearchEmbedPreview from "../../../embeds/images/ImagesSearchEmbedPreview.svelte";
import ShoppingSearchEmbedPreview from "../../../embeds/shopping/ShoppingSearchEmbedPreview.svelte";
import ShoppingResultEmbedPreview from "../../../embeds/shopping/ShoppingResultEmbedPreview.svelte";
import HostingSearchEmbedPreview from "../../../embeds/hosting/HostingSearchEmbedPreview.svelte";
import HostingDomainEmbedPreview from "../../../embeds/hosting/HostingDomainEmbedPreview.svelte";
import PcbSchematicEmbedPreview from "../../../embeds/electronics/PcbSchematicEmbedPreview.svelte";
import MermaidDiagramEmbedPreview from "../../../embeds/diagrams/MermaidDiagramEmbedPreview.svelte";
import DiagramHtmlEmbedPreview from "../../../embeds/diagrams/DiagramHtmlEmbedPreview.svelte";
import MindMapEmbedPreview from "../../../embeds/mindmaps/MindMapEmbedPreview.svelte";
import CalendarEventEmbedPreview from "../../../embeds/calendar/CalendarEventEmbedPreview.svelte";
import { renderCalendarEvent } from "../../../embeds/calendar/calendarEventEmbedText";
import { normalizeTaskResult } from "../../../embeds/tasks/taskEmbedData";
import { normalizeMindMapSource, toMindMapOutline } from "../../../embeds/mindmaps/mindMapContent";
import ElectronicsSearchEmbedPreview from "../../../embeds/electronics/ElectronicsSearchEmbedPreview.svelte";
import ElectronicsComponentEmbedPreview from "../../../embeds/electronics/ElectronicsComponentEmbedPreview.svelte";
import DesignIconSearchEmbedPreview from "../../../embeds/design/DesignIconSearchEmbedPreview.svelte";
import DesignIconResultEmbedPreview from "../../../embeds/design/DesignIconResultEmbedPreview.svelte";
import NutritionSearchEmbedPreview from "../../../embeds/nutrition/NutritionSearchEmbedPreview.svelte";
import NutritionRecipeEmbedPreview from "../../../embeds/nutrition/NutritionRecipeEmbedPreview.svelte";
import SocialMediaGetPostsEmbedPreview from "../../../embeds/social_media/SocialMediaGetPostsEmbedPreview.svelte";
import SocialMediaPostEmbedPreview from "../../../embeds/social_media/SocialMediaPostEmbedPreview.svelte";
import SocialMediaSearchEmbedPreview from "../../../embeds/social_media/SocialMediaSearchEmbedPreview.svelte";
import EventsSearchEmbedPreview from "../../../embeds/events/EventsSearchEmbedPreview.svelte";
import FitnessSearchEmbedPreview from "../../../embeds/fitness/FitnessSearchEmbedPreview.svelte";
import FitnessResultEmbedPreview from "../../../embeds/fitness/FitnessResultEmbedPreview.svelte";
import {
  asText as fitnessAsText,
  getFitnessResultAddress,
  getFitnessResultTitle,
  normalizeFitnessSearchContent,
  normalizeFitnessSkillId,
} from "../../../embeds/fitness/fitnessEmbedData";
import HealthSearchEmbedPreview from "../../../embeds/health/HealthSearchEmbedPreview.svelte";
import HealthAppointmentEmbedPreview from "../../../embeds/health/HealthAppointmentEmbedPreview.svelte";
import WeatherForecastEmbedPreview from "../../../embeds/weather/WeatherForecastEmbedPreview.svelte";
import WeatherRainRadarEmbedPreview from "../../../embeds/weather/WeatherRainRadarEmbedPreview.svelte";
import WeatherDayEmbedPreview from "../../../embeds/weather/WeatherDayEmbedPreview.svelte";
import BusinessCompanyFinancialsEmbedPreview from "../../../embeds/business/BusinessCompanyFinancialsEmbedPreview.svelte";
import BusinessTrademarkSearchEmbedPreview from "../../../embeds/business/BusinessTrademarkSearchEmbedPreview.svelte";
import BusinessInvestorSearchEmbedPreview from "../../../embeds/business/BusinessInvestorSearchEmbedPreview.svelte";
import BusinessCompanyOwnershipEmbedPreview from "../../../embeds/business/BusinessCompanyOwnershipEmbedPreview.svelte";
import BusinessCompanyFinancialResultEmbedPreview from "../../../embeds/business/BusinessCompanyFinancialResultEmbedPreview.svelte";
import FinanceCheckAccountsEmbedPreview from "../../../embeds/finance/FinanceCheckAccountsEmbedPreview.svelte";
import GenericAppSkillEmbedPreview from "../../../embeds/app_skill/GenericAppSkillEmbedPreview.svelte";
import { embedPreviewRegistry } from "../../../../services/embedPreviewRegistry";
import { authoredResultMetadata } from "../../../../utils/authoredResultPresentation";
import { EMBED_SOURCE_CHAT_CONTEXT } from "../../../../types/embedFullscreen";
import { normalizeFinanceOverview } from "../../../embeds/finance/financeCheckAccountsContent";
import PdfReadEmbedPreview from "../../../embeds/pdf/PdfReadEmbedPreview.svelte";
import PdfViewEmbedPreview from "../../../embeds/pdf/PdfViewEmbedPreview.svelte";
import PdfSearchEmbedPreview from "../../../embeds/pdf/PdfSearchEmbedPreview.svelte";
import MathCalculateEmbedPreview from "../../../embeds/math/MathCalculateEmbedPreview.svelte";
import MailEmbedPreview from "../../../embeds/mail/MailEmbedPreview.svelte";
import EventEmbedPreview from "../../../embeds/events/EventEmbedPreview.svelte";
import JobsSearchEmbedPreview from "../../../embeds/jobs/JobsSearchEmbedPreview.svelte";
import JobsResultEmbedPreview from "../../../embeds/jobs/JobsResultEmbedPreview.svelte";
import { normalizeJob } from "../../../embeds/jobs/jobsEmbedData";
import MapLocationEmbedPreview from "../../../embeds/maps/MapLocationEmbedPreview.svelte";
import HomeListingEmbedPreview from "../../../embeds/home/HomeListingEmbedPreview.svelte";
import HomeSearchEmbedPreview from "../../../embeds/home/HomeSearchEmbedPreview.svelte";
import {
  MAX_WIDTH_PREVIEW_THUMBNAIL,
  proxyFavicon,
  proxyImage,
} from "../../../../utils/imageProxy";
import { searchResultImageUrl } from "../../../../utils/searchPreviewImages";
import { resolveImageSourceDomain } from "../../../../utils/embedSourceDomain";
import { get } from "svelte/store";
import { text } from "@repo/ui";
import { normalizeNotebookContent, notebookTitle, sourceToText } from "../../../embeds/code/notebookContent";

// Track mounted components for cleanup
const mountedComponents = new WeakMap<HTMLElement, ReturnType<typeof mount>>();
const scrollIndicatorCleanups = new WeakMap<HTMLElement, () => void>();
const verticalWheelTargets = new WeakSet<HTMLElement>();
const WHEEL_LINE_HEIGHT_PX = 16;

/**
 * Safari can retain vertical wheel input on an overflow-x scroller whose
 * overflow-y is hidden. Forward only vertical gestures to a scrollable parent.
 * Horizontal/shift-wheel and pinch zoom retain their native browser behavior.
 */
function forwardGroupVerticalWheel(event: WheelEvent): void {
  if (event.defaultPrevented || event.ctrlKey || event.shiftKey ||
      Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
  const group = event.currentTarget as HTMLElement;
  const canScroll = (node: HTMLElement) => {
    const overflow = getComputedStyle(node).overflowY;
    return (overflow === "auto" || overflow === "scroll") &&
      node.scrollHeight > node.clientHeight + 1 &&
      (event.deltaY < 0 ? node.scrollTop > 0 :
        node.scrollTop + node.clientHeight < node.scrollHeight - 1);
  };
  // Respect vertically scrollable cards and the mobile column layout.
  let node = event.target instanceof HTMLElement ? event.target : null;
  while (node && group.contains(node)) {
    if (canScroll(node)) return;
    node = node.parentElement;
  }
  for (node = group.parentElement; node; node = node.parentElement) {
    if (!canScroll(node)) continue;
    const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? node.clientHeight :
      event.deltaMode === WheelEvent.DOM_DELTA_LINE ? WHEEL_LINE_HEIGHT_PX : 1;
    event.preventDefault();
    node.scrollBy({ top: event.deltaY * unit, behavior: "instant" });
    return;
  }
}

const INDICATOR_VISIBLE_RATIO = 0.12;
const INDICATOR_VISIBILITY_TOLERANCE_PX = 1;
const INTERACTIVE_QUESTION_LANGUAGE = "interactive_question";

function needsSignupForLocalPreview(item: EmbedNodeAttributes): boolean {
  return item.needsSignup === true;
}

function normalizedLanguage(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/**
 * Permissive record type for TOON-decoded embed content.
 * TOON serialisation produces dynamic objects whose shape depends on the embed type
 * (web, code, docs, mail, travel, etc.).  The decoded payload is intrinsically
 * schemaless — over 100 distinct field names are accessed across the various
 * embed renderers — so a single `Record<string, …>` is the correct representation.
 *
 * eslint-disable is applied only to this one-liner; every *usage* site is `any`-free.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- TOON-decoded content is genuinely schemaless (100+ dynamic fields across embed types)
type DecodedEmbedContent = Record<string, any>;

function normalizeEmbedIdList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.length > 0);
  }
  if (typeof value === "string") {
    return value.split(/[|,\s]+/).map((item) => item.trim()).filter(Boolean);
  }
  return [];
}

function firstStringField(
  content: Record<string, unknown> | null | undefined,
  fields: string[],
): string {
  if (!content) return "";
  for (const field of fields) {
    const value = content[field];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return "";
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getAppIdFromEmbedType(type: string): string {
  if (type === "app-skill-use") return "openmates";
  return type.split("-")[0] || "";
}

function normalizeAppIdForCss(appId: string | null | undefined): string {
  const normalized = appId?.trim() ?? "";
  return /^[a-z0-9_-]+$/.test(normalized) ? normalized : "";
}

function hasLearningModeShortenedNotice(decodedContent: DecodedEmbedContent | null): boolean {
  return decodedContent?.learning_mode_shortened === true;
}

/** Match result from PDF search skill (mirrors PdfSearchEmbedFullscreen.SearchMatch) */
interface PdfSearchMatch {
  page_num?: number;
  match_text?: string;
  context?: string;
  char_offset?: number;
}

/**
 * Safely extract a string[] from TOON-decoded content.
 *
 * TOON serialization can represent arrays in three ways:
 *   1. A proper JS array   → `{ carriers: ["LH", "BA"] }`
 *   2. TOON-flattened keys → `{ carriers_0: "LH", carriers_1: "BA" }`
 *   3. A bare string       → `{ carriers: "LH" }` (single-element array collapsed)
 *
 * This helper normalises all three forms into a `string[]`.
 * Pattern copied from TravelSearchEmbedFullscreen.svelte (lines 352-381).
 */
function extractToonArray(
  content: Record<string, unknown> | null | undefined,
  fieldName: string,
  maxItems = 20,
): string[] {
  if (!content) return [];

  const direct = content[fieldName];

  // Case 1: already an array
  if (Array.isArray(direct)) {
    return direct.filter((v): v is string => typeof v === "string");
  }

  // Case 3: bare string (single-element array collapsed by TOON)
  if (typeof direct === "string" && direct.length > 0) {
    return [direct];
  }

  // Case 2: TOON-flattened indexed keys (fieldName_0, fieldName_1, …)
  const result: string[] = [];
  for (let i = 0; i < maxItems; i++) {
    const val = content[`${fieldName}_${i}`];
    if (typeof val === "string") {
      result.push(val);
    } else {
      break;
    }
  }
  return result;
}

/**
 * Type signature for individual embed mounter functions.
 * Each registered mounter mounts a Svelte preview component for a specific embed type.
 * The mounter is responsible for:
 *   1. Extracting typed props from decodedContent / embedData / item attrs
 *   2. Unmounting any existing component on `content`
 *   3. Calling mount() and storing the result in mountedComponents
 *
 * Architecture: See docs/architecture/embed-rendering.md
 * To add a new direct embed type, register a new entry in individualMounters (GroupRenderer constructor).
 */
type IndividualMounter = (
  item: EmbedNodeAttributes,
  embedData: EmbedData | null,
  decodedContent: DecodedEmbedContent | null,
  content: HTMLElement,
) => Promise<void>;

/**
 * Generic renderer for group embeds (website-group, code-group, doc-group, etc.)
 * Delegates to individual renderers for each item in the group.
 *
 * IMPORTANT — Incremental rendering during streaming:
 * When a group grows (e.g., 2 → 3 items) the renderer preserves existing
 * Svelte components and only appends / prepends new items.  This avoids the
 * visible "flash" caused by destroying and re-mounting every component on
 * each streaming update.
 */
/** True when a group holds cards of more than one app skill (a call sequence). */
function isMixedSkillGroup(items: EmbedNodeAttributes[]): boolean {
  return new Set(items.map((item) => `${item.app_id ?? ""}/${item.skill_id ?? ""}`)).size > 1;
}

/**
 * Scrolls the horizontal group row so the processing card (else the newest,
 * last card) is visible without the user scrolling. Only the row scrolls, never the page.
 */
function revealActiveGroupItem(
  scrollContainer: HTMLElement,
  items: EmbedNodeAttributes[],
): void {
  const processing = items.findIndex((item) => item.status === "processing");
  const active = scrollContainer.children[processing >= 0 ? processing : items.length - 1] as HTMLElement | undefined;
  if (!active) return;
  // Measure against the row's padding box (where overflow clips): offsetLeft is
  // relative to the offset parent, not the row, and over-scrolled the card.
  const row = scrollContainer.getBoundingClientRect();
  const card = active.getBoundingClientRect();
  const visibleLeft = row.left + scrollContainer.clientLeft;
  const visibleRight = visibleLeft + scrollContainer.clientWidth;
  if (card.right > visibleRight) {
    // Never scroll so far that the card's own left edge leaves the row.
    scrollContainer.scrollLeft += Math.min(card.right - visibleRight, card.left - visibleLeft);
  }
}

export class GroupRenderer implements EmbedRenderer {
  type = "group"; // This is a generic type - actual matching happens in the registry

  /**
   * Registry of individual-embed mounter functions, keyed by frontend type string.
   *
   * When a non-group embed of a registered type arrives in render(), we look up the mounter
   * here and call it directly. This replaces the previous scattered `if (baseType === ...)` chain.
   *
   * To add a new direct embed type to GroupRenderer:
   *   1. Import the Preview component at the top of this file
   *   2. Add a `this.individualMounters.set(...)` call in the constructor below
   *   3. Write the corresponding private `mount{TypeName}Component()` method
   *   4. Add an HTML fallback method `render{TypeName}Item()` for group HTML rendering
   *   5. Add a case in renderItemContent() switch for the HTML fallback path
   *
   * See docs/contributing/guides/add-embed-type.md for the full registration checklist.
   */
  private readonly individualMounters: Map<string, IndividualMounter>;

  constructor() {
    this.individualMounters = new Map<string, IndividualMounter>([
      ["ai-authored-results", (item, row, decoded, target) => this.renderRegistryPreviewComponent(item, row, decoded, target)],
      ["tv-movie", (item, row, decoded, target) => this.renderRegistryPreviewComponent(item, row, decoded, target)],
      ["tv-series", (item, row, decoded, target) => this.renderRegistryPreviewComponent(item, row, decoded, target)],
      ["code-test-result", (item, row, decoded, target) => this.renderRegistryPreviewComponent(item, row, decoded, target)],
      ["images-generated-image", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      ["audio-generated-audio", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      ["music-generated-music", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      ["videos-generated-video", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      ["models3d-generated-model", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      ["design-embroidery", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      [
        "web-website",
        (item, embedData, decodedContent, content) =>
          this.renderWebsiteComponent(item, embedData, decodedContent, content),
      ],
      [
        "videos-video",
        (item, embedData, decodedContent, content) =>
          this.renderVideoComponent(item, embedData, decodedContent, content),
      ],
      [
        "code-code",
        (item, embedData, decodedContent, content) =>
          this.renderCodeComponent(item, embedData, decodedContent, content),
      ],
      [
        "code-notebook",
        (item, embedData, decodedContent, content) =>
          this.renderNotebookComponent(item, embedData, decodedContent, content),
      ],
      [
        "code-application",
        (item, embedData, decodedContent, content) =>
          this.renderApplicationComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "code-repo",
        (item, embedData, decodedContent, content) =>
          this.renderCodeRepoComponent(item, embedData, decodedContent, content),
      ],
      [
        "file-file",
        (item, embedData, decodedContent, content) =>
          this.renderFileComponent(item, embedData, decodedContent, content),
      ],
      [
        "docs-doc",
        (item, embedData, decodedContent, content) =>
          this.renderDocsComponent(item, embedData, decodedContent, content),
      ],
      ["design-document", (item, embedData, decodedContent, content) =>
        this.renderRegistryPreviewComponent(item, embedData, decodedContent, content)],
      [
        "slides-deck",
        (item, embedData, decodedContent, content) =>
          mountSlidesDeckPreview(item, decodedContent, content, () =>
            this.openFullscreen(item, embedData, decodedContent),
          ),
      ],
      [
        "slides-template",
        (item, embedData, decodedContent, content) =>
          mountSlidesDeckPreview(item, decodedContent, content, () =>
            this.openFullscreen(item, embedData, decodedContent),
            true,
          ),
      ],
      [
        "sheets-sheet",
        (item, embedData, decodedContent, content) =>
          this.renderSheetComponent(item, embedData, decodedContent, content),
      ],
      [
        "mail-email",
        (item, embedData, decodedContent, content) =>
          this.renderMailComponent(item, embedData, decodedContent, content),
      ],
      [
        "travel-connection",
        (item, embedData, decodedContent, content) =>
          this.renderTravelConnectionComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "travel-stay",
        (item, embedData, decodedContent, content) =>
          this.renderTravelStayComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "events-event",
        (item, embedData, decodedContent, content) =>
          this.renderEventComponent(item, embedData, decodedContent, content),
      ],
      [
        "fitness-location",
        (item, embedData, decodedContent, content) =>
          this.renderFitnessResultComponent(item, embedData, decodedContent, content),
      ],
      [
        "fitness-class",
        (item, embedData, decodedContent, content) =>
          this.renderFitnessResultComponent(item, embedData, decodedContent, content),
      ],
      [
        "maps-place",
        (item, embedData, decodedContent, content) =>
          this.renderMapsPlaceComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "images-image-result",
        (item, embedData, decodedContent, content) =>
          this.renderImageResultComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "models3d-model-result",
        (item, embedData, decodedContent, content) =>
          this.renderModel3DResultComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "business-company-financial-result",
        (item, embedData, decodedContent, content) =>
          this.renderBusinessCompanyFinancialResultComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "health-appointment",
        (item, embedData, decodedContent, content) =>
          this.renderHealthAppointmentComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "home-listing",
        (item, embedData, decodedContent, content) =>
          this.renderHomeListingComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "shopping-product",
        (item, embedData, decodedContent, content) =>
          this.renderShoppingProductComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      ["jobs-job-result", (item, embedData, decodedContent, content) =>
        this.renderJobResultComponent(item, embedData, decodedContent, content)],
      [
        "hosting-domain",
        (item, embedData, decodedContent, content) =>
          this.renderHostingDomainComponent(item, embedData, decodedContent, content),
      ],
      [
        "electronics-pcb-schematic",
        (item, embedData, decodedContent, content) =>
          this.renderPcbSchematicComponent(item, embedData, decodedContent, content),
      ],
      [
        "diagrams-mermaid",
        (item, embedData, decodedContent, content) =>
          this.renderMermaidDiagramComponent(item, embedData, decodedContent, content),
      ],
      [
        "diagrams-html",
        (item, embedData, decodedContent, content) =>
          this.renderDiagramHtmlComponent(item, embedData, decodedContent, content),
      ],
      [
        "mindmaps-mindmap",
        (item, embedData, decodedContent, content) =>
          this.renderMindMapComponent(item, embedData, decodedContent, content),
      ],
      [
        "calendar-event",
        (item, embedData, decodedContent, content) =>
          this.renderCalendarEventComponent(item, embedData, decodedContent, content),
      ],
      [
        "electronics-component",
        (item, embedData, decodedContent, content) =>
          this.renderElectronicsComponentComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "design-icon-result",
        (item, embedData, decodedContent, content) =>
          this.renderDesignIconResultComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "nutrition-recipe",
        (item, embedData, decodedContent, content) =>
          this.renderNutritionRecipeComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "weather-day",
        (item, embedData, decodedContent, content) =>
          this.renderWeatherDayComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "social-media-post",
        (item, embedData, decodedContent, content) =>
          this.renderSocialMediaPostComponent(
            item,
            embedData,
            decodedContent,
            content,
          ),
      ],
      [
        "tasks-task",
        (item, embedData, decodedContent, content) =>
          this.renderTaskChildComponent(item, embedData, decodedContent, content),
      ],
      [
        "workflows-workflow",
        (item, embedData, decodedContent, content) =>
          this.renderWorkflowChildComponent(item, embedData, decodedContent, content),
      ],
    ]);

    // Startup check: warn if EMBED_RENDERER_MAP contains GroupRenderer types
    // that are not registered in this.individualMounters (catches future omissions).
    // Import is deferred to avoid circular deps at module load time.
    // See docs/contributing/guides/add-embed-type.md for the full registration checklist.
    if (typeof window !== "undefined") {
      import("../../../../data/embedRegistry.generated")
        .then(({ EMBED_RENDERER_MAP }) => {
          const groupTypes = Object.entries(EMBED_RENDERER_MAP)
            .filter(([, renderer]) => renderer === "GroupRenderer")
            .map(([type]) => type)
            .filter(
              (type) => !type.endsWith("-group") && type !== "app-skill-use",
            );

          for (const type of groupTypes) {
            if (!this.individualMounters.has(type)) {
              console.warn(
                `[GroupRenderer] MISSING individual mounter for type "${type}". ` +
                  `Add it to GroupRenderer.individualMounters. See docs/contributing/guides/add-embed-type.md.`,
              );
            }
          }
        })
        .catch(() => {
          // Registry not available (e.g. in test environment) — skip check
        });
    }
  }

  private async renderRegistryPreviewComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const resolved = await embedPreviewRegistry.resolve({
      embedId,
      embedData: (embedData ?? { type: item.type, status: item.status }) as Record<string, unknown>,
      decodedContent: (decodedContent ?? {}) as Record<string, unknown>,
      onFullscreen: () => this.openFullscreen(item, embedData, decodedContent),
    });
    if (!resolved || !content.isConnected) return;
    const existing = mountedComponents.get(content);
    if (existing) unmount(existing);
    disposeEmbedTree(content, false);
    content.innerHTML = "";
    const component = mount(resolved.component as Parameters<typeof mount>[0], {
      target: content, props: resolved.props,
      context: item.sourceChatId ? new Map([[EMBED_SOURCE_CHAT_CONTEXT, { chatId: item.sourceChatId }]]) : undefined,
    });
    mountedComponents.set(content, component);
  }

  private appendLearningModeShortenedNotice(
    target: HTMLElement,
    decodedContent: DecodedEmbedContent | null,
  ): void {
    target.querySelectorAll('[data-learning-mode-shortened-notice="true"]').forEach((node) => node.remove());
    if (!hasLearningModeShortenedNotice(decodedContent)) return;

    const notice = document.createElement("div");
    notice.className = "learning-mode-shortened-notice";
    notice.dataset.learningModeShortenedNotice = "true";
    notice.style.cssText = "margin-top: var(--spacing-2); color: var(--color-grey-60); font-size: var(--font-size-xs); line-height: 1.4;";
    notice.textContent = get(text)("embeds.learning_mode_shortened_notice");
    target.appendChild(notice);
  }

  async render(context: EmbedRenderContext): Promise<void> {
    const { attrs, content } = context;
    content.dataset.embedPreviewType = attrs.type;

    // Load embed content from EmbedStore if contentRef is present
    let embedData = (context.embedData as EmbedData | null | undefined) ?? null;
    let decodedContent = (context.decodedContent as DecodedEmbedContent | null | undefined) ?? null;

    if (!embedData && attrs.contentRef && attrs.contentRef.startsWith("embed:")) {
      try {
        const { resolveEmbed, decodeToonContent } =
          await import("../../../../services/embedResolver");
        const embedId = attrs.contentRef.replace("embed:", "");
        embedData = await resolveEmbed(embedId, { chatId: attrs.sourceChatId });

        if (embedData && embedData.content) {
          decodedContent = await decodeToonContent(embedData.content);
          console.debug("[GroupRenderer] Loaded embed", { embedId, type: embedData.type });
        }
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading embed from EmbedStore:",
          error,
        );
      }
    }

    // Check if this is a group embed (has groupedItems or type ends with '-group')
    const isGroup =
      (attrs.groupedItems && attrs.groupedItems.length > 0) ||
      attrs.type.endsWith("-group");

    if (!isGroup) {
      if (decodedContent && (decodedContent.type === 'authored_results' || authoredResultMetadata(decodedContent))) {
        await this.renderRegistryPreviewComponent(attrs, embedData, decodedContent, content);
        return;
      }
      // This is an individual embed. Look up the mounter in the registry.
      // Architecture: individual type → mounter map replaces scattered if-chains.
      // To add a new type, register it in the constructor's individualMounters Map.
      const baseType = attrs.type;
      const mounter = this.individualMounters.get(baseType);

      if (mounter) {
        await mounter(attrs, embedData, decodedContent, content);
        this.appendLearningModeShortenedNotice(content, decodedContent);
        return;
      }

      // No registered mounter — fall back to HTML rendering
      const itemHtml = await this.renderIndividualItem(
        attrs,
        baseType,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = itemHtml;
      this.appendLearningModeShortenedNotice(content, decodedContent);
      return;
    }

    // This is a group embed - continue with existing group rendering logic
    // Extract the base type from the group type (e.g., 'web-website-group' -> 'web-website')
    const baseType = attrs.type.replace("-group", "");
    const groupedItems = attrs.groupedItems || [];
    const groupCount = attrs.groupCount || groupedItems.length;

    console.debug("[GroupRenderer] Rendering group:", {
      groupType: attrs.type,
      baseType,
      itemCount: groupCount,
      groupedItems: groupedItems.map(
        (item) => item.url || item.title || item.id,
      ),
      attrsKeys: Object.keys(attrs),
    });

    // Validate that we have the required data
    if (!groupedItems || groupedItems.length === 0) {
      console.error(
        "[GroupRenderer] No grouped items found for group type:",
        attrs.type,
      );
      console.error("[GroupRenderer] Full attrs object:", attrs);
      console.error("[GroupRenderer] groupedItems value:", groupedItems);
      disposeEmbedTree(content, false);
      content.innerHTML =
        '<div class="error">Error: No grouped items found</div>';
      return;
    }

    // Reverse the items so the most recently added appears on the left
    // Cards of different skills (e.g. View, then Generate) are a call sequence:
    // they stay in call order, left to right (the group node stores call order),
    // and the active card is scrolled into view after mounting. Same-skill
    // groups keep the newest-left layout.
    const reversedItems = isMixedSkillGroup(groupedItems)
      ? [...groupedItems]
      : [...groupedItems].reverse();

    // Determine the group display name
    const groupDisplayName = this.getGroupDisplayName(baseType, groupCount);

    // App skill groups must render each item using the existing embed preview components
    // (e.g. WebSearchEmbedPreview) so sizing and interactions match single-item rendering.
    if (baseType === "app-skill-use") {
      await this.renderAppSkillUseGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    // Code groups must render each item using CodeEmbedPreview component
    // so sizing and interactions match single-item rendering.
    if (baseType === "code-code") {
      await this.renderCodeGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    if (baseType === "code-notebook") {
      await this.renderNotebookGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    // Document groups must render each item using DocsEmbedPreview component
    // so sizing and interactions match single-item rendering.
    if (baseType === "docs-doc") {
      await this.renderDocsGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    // Sheet groups must render each item using SheetEmbedPreview component
    // so sizing and interactions match single-item rendering.
    if (baseType === "sheets-sheet") {
      await this.renderSheetGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    // Mail groups render each item using MailEmbedPreview component
    if (baseType === "mail-email") {
      await this.renderMailGroup({
        baseType,
        groupDisplayName,
        items: reversedItems,
        content,
      });
      return;
    }

    // Registered result groups use the same mounted cards as individual
    // results. HTML fallbacks omit shared sizing, tools and media behavior.
    const registeredMounter = this.individualMounters.get(baseType);
    if (registeredMounter) {
      await this.renderAppSkillUseGroup({
        baseType, groupDisplayName, items: reversedItems, content,
        mountItem: async (item, target) => {
          let row: EmbedData | null = null;
          let decoded: DecodedEmbedContent | null = null;
          if (item.contentRef?.startsWith("embed:")) {
            try {
              const { resolveEmbed, decodeToonContent } = await import("../../../../services/embedResolver");
              row = await resolveEmbed(item.contentRef.slice(6), { chatId: item.sourceChatId });
              if (isEmbedTargetDisposed(target)) return;
              if (row?.content) decoded = await decodeToonContent(row.content);
            } catch (error) {
              console.warn("[GroupRenderer] Could not resolve grouped result", error);
            }
          }
          if (!isEmbedTargetDisposed(target)) {
            if (decoded && authoredResultMetadata(decoded)) await this.renderRegistryPreviewComponent(item, row, decoded, target);
            else await registeredMounter(item, row, decoded, target);
          }
        },
      });
      return;
    }

    // Generate individual embed HTML for each grouped item (async)
    const groupItemsHtmlPromises = reversedItems.map((item) => {
      return this.renderIndividualItem(item, baseType);
    });
    const groupItemsHtml = (await Promise.all(groupItemsHtmlPromises)).join("");

    const finalHtml = `
      <div class="${baseType}-preview-group">
        <div class="group-header">${groupDisplayName}</div>
        <div class="group-scroll-container">
          ${groupItemsHtml}
        </div>
      </div>
    `;

    console.debug("[GroupRenderer] Final HTML:", finalHtml);
    disposeEmbedTree(content, false);
    content.innerHTML = finalHtml;
    const groupWrapper = content.querySelector<HTMLElement>(
      `.${CSS.escape(baseType)}-preview-group`,
    );
    const scrollContainer = groupWrapper?.querySelector<HTMLElement>(
      ".group-scroll-container",
    );
    if (groupWrapper && scrollContainer) {
      groupWrapper.dataset.embedGroupBaseType = baseType;
      this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
    }
  }

  private async renderIndividualItem(
    item: EmbedNodeAttributes,
    baseType: string,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    // Load embed content if not provided and contentRef is present
    if (!embedData && item.contentRef && item.contentRef.startsWith("embed:")) {
      try {
        const { resolveEmbed, decodeToonContent } =
          await import("../../../../services/embedResolver");
        const embedId = item.contentRef.replace("embed:", "");
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });

        if (embedData && embedData.content) {
          decodedContent = await decodeToonContent(embedData.content);
        }
      } catch (error) {
        console.error("[GroupRenderer] Error loading embed for item:", error);
      }
    }

    // Create a wrapper container for each item
    const itemHtml = await this.renderItemContent(
      item,
      baseType,
      embedData,
      decodedContent,
    );

    return itemHtml;
  }

  private async renderItemContent(
    item: EmbedNodeAttributes,
    baseType: string,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    switch (baseType) {
      case "app-skill-use":
        // App skill use embeds should be rendered via Svelte components for correct sizing.
        // This HTML path is kept as a last-resort fallback.
        return this.renderAppSkillUseItem(item, embedData, decodedContent);
      case "web-website":
        return this.renderWebsiteItem(item, embedData, decodedContent);
      case "videos-video":
        return this.renderVideoItem(item, embedData, decodedContent);
      case "code-code":
        return this.renderCodeItem(item, embedData, decodedContent);
      case "code-notebook":
        return this.renderNotebookItem(item, embedData, decodedContent);
      case "code-application":
        return this.renderApplicationItem(item, embedData, decodedContent);
      case "code-repo":
        return this.renderCodeRepoItem(item, embedData, decodedContent);
      case "docs-doc":
        return this.renderDocItem(item, embedData, decodedContent);
      case "sheets-sheet":
        return this.renderSheetItem(item, embedData, decodedContent);
      case "mail-email":
        return this.renderMailItem(item, embedData, decodedContent);
      case "travel-connection":
        return this.renderTravelConnectionItem(item, embedData, decodedContent);
      case "travel-stay":
        return this.renderTravelStayItem(item, embedData, decodedContent);
      case "events-event":
        return this.renderEventItem(item, embedData, decodedContent);
      case "fitness-location":
      case "fitness-class":
        return this.renderFitnessResultItem(item, embedData, decodedContent);
      case "maps-place":
        return this.renderMapsPlaceItem(item, embedData, decodedContent);
      case "images-image-result":
        return this.renderImageResultItem(item, embedData, decodedContent);
      case "models3d-model-result":
        return this.renderModel3DResultItem(item, embedData, decodedContent);
      case "business-company-financial-result":
        return this.renderBusinessCompanyFinancialResultItem(item, embedData, decodedContent);
      case "health-appointment":
        return this.renderHealthAppointmentItem(item, embedData, decodedContent);
      case "home-listing":
        return this.renderHomeListingItem(item, embedData, decodedContent);
      case "shopping-product":
        return this.renderShoppingProductItem(item, embedData, decodedContent);
      case "jobs-job-result":
        return this.renderJobResultItem(decodedContent);
      case "electronics-pcb-schematic":
        return this.renderPcbSchematicItem(item, embedData, decodedContent);
      case "diagrams-mermaid":
        return this.renderMermaidDiagramItem(item, embedData, decodedContent);
      case "diagrams-html":
        return this.renderDiagramHtmlItem(item, embedData, decodedContent);
      case "mindmaps-mindmap":
        return this.renderMindMapItem(item, embedData, decodedContent);
      case "calendar-event":
        return this.renderCalendarEventItem(decodedContent);
      case "electronics-component":
        return this.renderElectronicsComponentItem(item, embedData, decodedContent);
      case "design-icon-result":
        return this.renderDesignIconResultItem(item, embedData, decodedContent);
      case "nutrition-recipe":
        return this.renderNutritionRecipeItem(item, embedData, decodedContent);
      case "weather-day":
        return this.renderWeatherDayItem(item, embedData, decodedContent);
      case "social-media-post":
        return this.renderSocialMediaPostItem(item, embedData, decodedContent);
      default:
        console.error(
          `[GroupRenderer] No renderer found for embed type: ${baseType}`,
        );
        return `
          <div class="embed-unified-container" data-embed-type="${item.type}">
            <div class="embed-error">
              <div class="error-message">ERROR: No renderer for type "${baseType}"</div>
              <div class="error-details">Item: ${JSON.stringify(item)}</div>
            </div>
          </div>
        `;
    }
  }

  private async renderAppSkillUseItem(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const skillId = decodedContent?.skill_id || "";
    const appId = decodedContent?.app_id || "web";
    const query = decodedContent?.query || "";
    const provider = decodedContent?.provider || "Brave";

    // For web search skills
    if (skillId === "search" || appId === "web") {
      const childEmbedIds = embedData?.embed_ids || [];
      const embedId = item.contentRef?.replace("embed:", "") || "";

      return `
        <div class="embed-unified-container"
             data-embed-type="app-skill-use"
             data-embed-id="${embedId}"
             style="${embedId ? "cursor: pointer;" : ""}">
          <div class="embed-app-icon web">
            <span class="icon icon_web"></span>
          </div>
          <div class="embed-text-content">
            <div class="embed-text-line">Web Search: ${query}</div>
            <div class="embed-text-line">via ${provider}</div>
          </div>
          <div class="embed-extended-preview">
            <div class="web-search-preview">
              <div class="search-query">${query}</div>
              <div class="search-results-count">${childEmbedIds.length} result${childEmbedIds.length !== 1 ? "s" : ""}</div>
            </div>
          </div>
        </div>
      `;
    }

    // For other skill types
    return `
      <div class="embed-unified-container"
           data-embed-type="app-skill-use">
        <div class="embed-app-icon ${appId}">
          <span class="icon icon_${appId}"></span>
        </div>
        <div class="embed-text-content">
          <div class="embed-text-line">Skill: ${appId} | ${skillId}</div>
          <div class="embed-text-line">${item.status}</div>
        </div>
      </div>
    `;
  }

  private unmountMountedComponentsInSubtree(root: HTMLElement): void {
    const elements: HTMLElement[] = [
      root,
      ...Array.from(root.querySelectorAll<HTMLElement>("*")),
    ];
    for (const el of elements) {
      const existingComponent = mountedComponents.get(el);
      if (existingComponent) {
        try {
          unmount(existingComponent);
        } catch (e) {
          console.warn(
            "[GroupRenderer] Error unmounting existing component:",
            e,
          );
        }
      }
    }
  }

  /**
   * Recount the visible items in a group's scroll container and update the
   * header text to reflect the real visible count.
   *
   * Error embeds are now rendered inline (with error state) rather than removed,
   * so the count should match groupedItems.length. This method remains as a
   * safety net to reconcile any DOM-level discrepancies.
   */
  private reconcileGroupHeader(
    scrollContainer: HTMLElement,
    header: HTMLElement,
    baseType: string,
  ): void {
    const visibleItems =
      scrollContainer.querySelectorAll(".embed-group-item").length;
    const newDisplayName = this.getGroupDisplayName(baseType, visibleItems);

    // Update header text, preserving child elements (e.g. download icon)
    const textSpan = header.querySelector("span");
    if (textSpan) {
      textSpan.textContent = newDisplayName;
    } else if (
      header.childNodes.length >= 1 &&
      header.childNodes[0].nodeType === Node.TEXT_NODE
    ) {
      header.childNodes[0].textContent = newDisplayName;
    } else {
      header.textContent = newDisplayName;
    }
  }

  private syncGroupScrollIndicator(
    groupWrapper: HTMLElement,
    scrollContainer: HTMLElement,
  ): void {
    if (isEmbedTargetDisposed(scrollContainer)) return;
    if (!verticalWheelTargets.has(scrollContainer)) {
      scrollContainer.addEventListener("wheel", forwardGroupVerticalWheel, { passive: false });
      verticalWheelTargets.add(scrollContainer);
      // Message removal must release the latest observer, including after an
      // incremental group update replaced the original indicator callbacks.
      onEmbedCleanup(scrollContainer, () => {
        scrollIndicatorCleanups.get(scrollContainer)?.();
        scrollIndicatorCleanups.delete(scrollContainer);
        scrollContainer.removeEventListener("wheel", forwardGroupVerticalWheel);
        verticalWheelTargets.delete(scrollContainer);
      });
    }
    const explicitItems = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>(".embed-group-item"),
    );
    const items =
      explicitItems.length > 0
        ? explicitItems
        : Array.from(scrollContainer.children).filter(
            (child): child is HTMLElement => child instanceof HTMLElement,
          );
    let indicator = groupWrapper.querySelector<HTMLElement>(
      ".group-scroll-indicator",
    );

    if (items.length <= 1) {
      indicator?.remove();
      scrollIndicatorCleanups.get(scrollContainer)?.();
      scrollIndicatorCleanups.delete(scrollContainer);
      return;
    }

    if (!indicator) {
      indicator = document.createElement("div");
      indicator.className = "group-scroll-indicator";
      indicator.dataset.testid = "embed-group-scroll-indicator";
      indicator.setAttribute("role", "navigation");
      indicator.setAttribute("aria-label", "Embed group scroll position");
      groupWrapper.appendChild(indicator);
    }

    indicator.replaceChildren();

    // Replace navigation with the same lifetime as the indicator observer on
    // streaming updates, rather than retaining callbacks to removed siblings.
    scrollIndicatorCleanups.get(scrollContainer)?.();
    // Skill executions retain native row scrolling and the position indicator.
    // Per-card arrows belong only to grouped individual results.
    const navigation = groupWrapper.dataset.embedGroupBaseType === "app-skill-use" ? [] : items.map((item, index) => {
      const target = document.createElement("div");
      target.className = "group-preview-navigation-mount";
      item.appendChild(target);
      const showSibling = (offset: number) => {
        const sibling = items[(index + offset + items.length) % items.length];
        const bounds = scrollContainer.getBoundingClientRect();
        const siblingBounds = sibling.getBoundingClientRect();
        scrollContainer.scrollTo({
          left: scrollContainer.scrollWidth > scrollContainer.clientWidth + 1
            ? scrollContainer.scrollLeft + siblingBounds.left - bounds.left : scrollContainer.scrollLeft,
          top: scrollContainer.scrollHeight > scrollContainer.clientHeight + 1
            ? scrollContainer.scrollTop + siblingBounds.top - bounds.top : scrollContainer.scrollTop,
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
        });
      };
      const instance = mount(GroupPreviewNavigation, { target, props: {
        onPrevious: () => showSibling(-1), onNext: () => showSibling(1),
      } });
      return () => { void unmount(instance); target.remove(); };
    });

    for (let index = 0; index < items.length; index += 1) {
      const segment = document.createElement("button");
      segment.type = "button";
      segment.className = "group-scroll-indicator-segment";
      const itemAppId = normalizeAppIdForCss(
        items[index]?.dataset.embedAppId ||
          getAppIdFromEmbedType(
            items[index]?.dataset.embedType ||
              groupWrapper.dataset.embedGroupBaseType ||
              "",
          ),
      );
      if (itemAppId) {
        segment.style.setProperty(
          "--group-scroll-indicator-color",
          `var(--color-app-${itemAppId}-start, var(--color-grey-60))`,
        );
      }
      segment.setAttribute(
        "aria-label",
        `Show embed ${index + 1} of ${items.length}`,
      );
      segment.addEventListener("click", () => {
        const item = items[index];
        if (!item) return;

        const canScrollX =
          scrollContainer.scrollWidth > scrollContainer.clientWidth + 1;
        const canScrollY =
          scrollContainer.scrollHeight > scrollContainer.clientHeight + 1;
        const prefersReducedMotion = window.matchMedia(
          "(prefers-reduced-motion: reduce)",
        ).matches;
        scrollContainer.scrollTo({
          left: canScrollX
            ? item.offsetLeft - scrollContainer.offsetLeft
            : scrollContainer.scrollLeft,
          top: canScrollY
            ? item.offsetTop - scrollContainer.offsetTop
            : scrollContainer.scrollTop,
          behavior: prefersReducedMotion ? "auto" : "smooth",
        });
      });
      indicator.appendChild(segment);
    }

    const updateIndicator = () => {
      const containerRect = scrollContainer.getBoundingClientRect();
      const canScrollX =
        scrollContainer.scrollWidth >
        scrollContainer.clientWidth + INDICATOR_VISIBILITY_TOLERANCE_PX;
      const canScrollY =
        scrollContainer.scrollHeight >
        scrollContainer.clientHeight + INDICATOR_VISIBILITY_TOLERANCE_PX;
      const isVertical =
        scrollContainer.scrollHeight - scrollContainer.clientHeight >
        scrollContainer.scrollWidth - scrollContainer.clientWidth;
      let strongestVisibleIndex = -1;
      let strongestVisibility = 0;
      let hasOutOfViewItem = false;

      items.forEach((item, index) => {
        const itemRect = item.getBoundingClientRect();
        const fullyVisibleX =
          itemRect.left >=
            containerRect.left - INDICATOR_VISIBILITY_TOLERANCE_PX &&
          itemRect.right <=
            containerRect.right + INDICATOR_VISIBILITY_TOLERANCE_PX;
        const fullyVisibleY =
          itemRect.top >=
            containerRect.top - INDICATOR_VISIBILITY_TOLERANCE_PX &&
          itemRect.bottom <=
            containerRect.bottom + INDICATOR_VISIBILITY_TOLERANCE_PX;
        if ((canScrollX && !fullyVisibleX) || (canScrollY && !fullyVisibleY)) {
          hasOutOfViewItem = true;
        }
        const visibleWidth = Math.max(
          0,
          Math.min(itemRect.right, containerRect.right) -
            Math.max(itemRect.left, containerRect.left),
        );
        const visibleHeight = Math.max(
          0,
          Math.min(itemRect.bottom, containerRect.bottom) -
            Math.max(itemRect.top, containerRect.top),
        );
        const visibility = isVertical
          ? visibleHeight / Math.max(itemRect.height, 1)
          : visibleWidth / Math.max(itemRect.width, 1);
        const segment = indicator?.children[index] as HTMLElement | undefined;
        if (!segment) return;

        segment.classList.toggle(
          "is-visible",
          visibility > INDICATOR_VISIBLE_RATIO,
        );
        if (visibility > strongestVisibility) {
          strongestVisibility = visibility;
          strongestVisibleIndex = index;
        }
      });

      indicator.hidden = !hasOutOfViewItem;
      indicator.setAttribute("aria-hidden", hasOutOfViewItem ? "false" : "true");

      Array.from(indicator?.children ?? []).forEach((segment, index) => {
        const isCurrent =
          index === strongestVisibleIndex &&
          strongestVisibility > INDICATOR_VISIBLE_RATIO;
        segment.classList.toggle("is-current", isCurrent);
        if (isCurrent) {
          segment.setAttribute("aria-current", "true");
        } else {
          segment.removeAttribute("aria-current");
        }
      });
    };

    let animationFrame: number | null = null;
    const scheduleUpdate = () => {
      if (animationFrame !== null) return;
      animationFrame = requestAnimationFrame(() => {
        animationFrame = null;
        updateIndicator();
      });
    };
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleUpdate);

    resizeObserver?.observe(scrollContainer);
    items.forEach((item) => resizeObserver?.observe(item));

    const onScroll = scheduleUpdate;
    scrollContainer.addEventListener("scroll", onScroll, { passive: true });
    scrollIndicatorCleanups.set(scrollContainer, () => {
      if (animationFrame !== null) {
        cancelAnimationFrame(animationFrame);
        animationFrame = null;
      }
      scrollContainer.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      navigation.forEach((dispose) => dispose());
    });

    scheduleUpdate();
  }

  /**
   * Try to incrementally update an existing group DOM by only adding new items.
   *
   * During streaming, groups typically grow (new embeds appended) while existing
   * items stay the same.  Instead of tearing down every Svelte component and
   * recreating the entire group, we:
   *   1. Find the existing scroll-container.
   *   2. Build a set of IDs already rendered (from data-embed-item-id).
   *   3. Append only the items that are genuinely new.
   *   4. Update the header text (e.g. "3 app skills used:" → "4 app skills used:").
   *
   * Returns `true` if the incremental path succeeded. Returns `false` if a full
   * re-render is required (e.g. first render, items reordered, items removed).
   */
  async tryIncrementalGroupUpdate(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
    mountFn: (item: EmbedNodeAttributes, target: HTMLElement) => Promise<void>;
  }): Promise<boolean> {
    // Note: groupDisplayName is not used here — reconcileGroupHeader computes
    // the display name from the actual visible item count (accounting for hidden error embeds).
    const { baseType, items, content, mountFn } = args;

    // Find the existing group wrapper and scroll container
    const groupWrapper = content.querySelector<HTMLElement>(
      `.${CSS.escape(baseType)}-preview-group`,
    );
    if (!groupWrapper) return false;

    const scrollContainer = groupWrapper.querySelector<HTMLElement>(
      ".group-scroll-container",
    );
    if (!scrollContainer) return false;

    // Build a set of IDs already rendered in the DOM
    const existingItemElements = Array.from(
      scrollContainer.querySelectorAll<HTMLElement>(
        ".embed-group-item[data-embed-item-id]",
      ),
    );
    const existingIds = new Set<string>();
    for (let i = 0; i < existingItemElements.length; i++) {
      const id = existingItemElements[i].getAttribute("data-embed-item-id");
      if (id) existingIds.add(id);
    }

    // If items were removed or reordered we cannot do an incremental update.
    // Quick check: existing IDs must be a prefix-subset of the new items
    // (since items are reversed, new items appear at the beginning).
    // We allow both prepending (new items at start) and appending (new items at end).

    // Collect new item IDs in order
    const newItemIds = items.map(
      (item) => item.id || item.contentRef || "unknown",
    );

    // Find which items are genuinely new (not yet in DOM)
    const itemsToAdd: { item: EmbedNodeAttributes; index: number }[] = [];
    for (let i = 0; i < items.length; i++) {
      const itemId = newItemIds[i];
      if (!existingIds.has(itemId)) {
        itemsToAdd.push({ item: items[i], index: i });
      }
    }

    // If no new items, reconcile the header count (visible items may differ
    // from groupCount due to error embeds being removed from DOM) and return.
    if (itemsToAdd.length === 0) {
      this.reconcileGroupHeader(
        scrollContainer,
        groupWrapper.querySelector<HTMLElement>(".group-header")!,
        baseType,
      );
      this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
      return true;
    }

    // If ALL items are new (shouldn't happen for an update) or items were removed,
    // fall back to full re-render.
    if (itemsToAdd.length === items.length) return false;

    // Check for removed items - if any existing ID is not in the new set, fall back
    const existingIdsArray = Array.from(existingIds);
    for (let i = 0; i < existingIdsArray.length; i++) {
      if (!newItemIds.includes(existingIdsArray[i])) {
        console.debug(
          "[GroupRenderer] Item removed, falling back to full re-render",
        );
        return false;
      }
    }

    console.debug(
      `[GroupRenderer] Incremental update: adding ${itemsToAdd.length} new items to group (${existingIds.size} existing)`,
    );

    // Mount only the new items.
    // Since items are reversed (newest first), new items appear at the
    // beginning of the array.  We insert them at the correct position.
    for (const { item, index } of itemsToAdd) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      itemWrapper.style.flex = "0 0 auto";
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );

      // Insert at the correct position in the scroll container
      const referenceNode = scrollContainer.children[index] || null;
      scrollContainer.insertBefore(itemWrapper, referenceNode);

      await mountFn(item, itemWrapper);
    }

    // Reconcile header with actual visible count (error embeds may have been removed)
    const header = groupWrapper.querySelector<HTMLElement>(".group-header");
    if (header) {
      this.reconcileGroupHeader(scrollContainer, header, baseType);
    }
    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);

    console.debug(
      `[GroupRenderer] ✅ Incremental update complete: ${itemsToAdd.length} new items added`,
    );
    return true;
  }

  /**
   * Determine whether a finished embed has results by pre-resolving its data.
   *
   * For search-type skills (web, news, events, videos, maps, travel, health,
   * shopping), an embed "has results" if its decoded content contains a
   * non-empty `results` array or the embed record carries non-empty `embed_ids`
   * (child embeds). Processing/error embeds are not checked — they return
   * `null` so callers can skip them in the sort.
   *
   * Returns `true` (has results), `false` (finished but no results), or
   * `null` (not applicable — status is not 'finished').
   */
  private async checkEmbedHasResults(
    item: EmbedNodeAttributes,
  ): Promise<boolean | null> {
    // Only evaluate finished embeds — processing/error embeds are not sortable
    if (item.status !== "finished") return null;

    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";
    if (!embedId) return null;

    try {
      const embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
      const decodedContent = embedData?.content
        ? await decodeToonContent(embedData.content)
        : null;

      const results = decodedContent?.results;
      const embedIds = embedData?.embed_ids;

      // An embed has results if either:
      // 1. Its decoded content contains a non-empty results array
      // 2. Its embed record has non-empty embed_ids (child embeds)
      const hasResults =
        (Array.isArray(results) && results.length > 0) ||
        (Array.isArray(embedIds) && embedIds.length > 0);

      return hasResults;
    } catch {
      // If we can't resolve, don't penalise — treat as having results
      return true;
    }
  }

  /**
   * Sort finished app-skill-use group items so embeds with results appear
   * before embeds with no results. Processing and error embeds retain their
   * exact positions — only the finished items are reordered among themselves.
   *
   * Architecture: This runs at render time (not parse time) because embed
   * data is loaded asynchronously and may not be available during document
   * parsing. The sort is stable — finished items within the same has-results
   * tier keep their original relative order.
   *
   * The input `items` array has already been reversed by the caller
   * (newest-first for horizontal scroll), so "first" here means leftmost
   * in the carousel — the position the user sees first.
   */
  private async sortItemsByResults(
    items: EmbedNodeAttributes[],
  ): Promise<EmbedNodeAttributes[]> {
    // Pre-resolve result presence for all items in parallel
    const resultChecks = await Promise.all(
      items.map((item) => this.checkEmbedHasResults(item)),
    );

    // Separate finished items from non-finished items, preserving positions
    const finishedIndices: number[] = [];
    const finishedItems: { item: EmbedNodeAttributes; hasResults: boolean }[] =
      [];

    for (let i = 0; i < items.length; i++) {
      if (resultChecks[i] !== null) {
        finishedIndices.push(i);
        finishedItems.push({
          item: items[i],
          hasResults: resultChecks[i] as boolean,
        });
      }
    }

    // If there are no finished items or all have the same result status, skip sorting
    if (finishedItems.length <= 1) return items;
    const allSame = finishedItems.every(
      (fi) => fi.hasResults === finishedItems[0].hasResults,
    );
    if (allSame) return items;

    // Stable sort: items with results first, items without results after
    finishedItems.sort((a, b) => {
      if (a.hasResults === b.hasResults) return 0;
      return a.hasResults ? -1 : 1;
    });

    // Rebuild the items array: non-finished items stay in place,
    // finished items are placed back into their original slot positions
    // but in the new sorted order
    const sorted = [...items];
    for (let i = 0; i < finishedIndices.length; i++) {
      sorted[finishedIndices[i]] = finishedItems[i].item;
    }

    // Log the reordering for debugging
    const reordered = sorted.some((item, i) => item !== items[i]);
    if (reordered) {
      console.debug(
        "[GroupRenderer] Reordered finished group items by results presence:",
        finishedItems.map((fi, i) => ({
          position: finishedIndices[i],
          id: fi.item.id || fi.item.contentRef,
          hasResults: fi.hasResults,
        })),
      );
    }

    return sorted;
  }

  private async renderAppSkillUseGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
    mountItem?: (item: EmbedNodeAttributes, target: HTMLElement) => Promise<void>;
  }): Promise<void> {
    const { baseType, groupDisplayName, content } = args;
    const mountItem = args.mountItem ?? ((item, target) => this.mountAppSkillUsePreview(item, target));

    // Sort finished items so embeds with results appear before those without.
    // This ensures users see useful results first in the horizontal scroll row.
    // Mixed-skill call sequences keep call order; results-first sorting only
    // makes sense among cards of one skill.
    const items = isMixedSkillGroup(args.items)
      ? args.items
      : await this.sortItemsByResults(args.items);

    // DEBUG: Log incoming items to verify contentRef is set
    console.debug("[GroupRenderer] renderAppSkillUseGroup called:", {
      itemCount: items.length,
      items: items.map((item, idx) => ({
        idx,
        id: item.id,
        type: item.type,
        status: item.status,
        contentRef: item.contentRef,
        app_id: item.app_id,
        skill_id: item.skill_id,
        query: item.query,
      })),
    });

    // Try incremental update first — avoids destroying existing Svelte components
    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: mountItem,
    });
    if (updated) return;

    // Full re-render (first render or structural change)

    // Cleanup any mounted components inside this node before re-rendering
    this.unmountMountedComponentsInSubtree(content);

    // Build group DOM (avoid innerHTML for item rendering so we can mount Svelte components)
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;
    groupWrapper.dataset.testid = "app-skill-embed-group";

    const header = document.createElement("div");
    header.className = "group-header";
    header.textContent = groupDisplayName;

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";
    scrollContainer.dataset.testid = "app-skill-embed-group-scroll";

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    // Every item slot gets its card-sized loading placeholder before the first item mounts,
    // so the group keeps its final size while items resolve one after another (TASK-3650).
    const itemWrappers: HTMLElement[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      // Ensure items keep their intrinsic (fixed) preview size within the horizontal scroll container
      itemWrapper.style.flex = "0 0 auto";
      // Tag each item wrapper with its ID for incremental updates
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );

      scrollContainer.appendChild(itemWrapper);
      attachEmbedLoadingPlaceholder(itemWrapper);
      itemWrappers.push(itemWrapper);
    }

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const itemWrapper = itemWrappers[i];
      console.debug(`[GroupRenderer] Mounting item ${i + 1}/${items.length}:`, {
        id: item.id,
        contentRef: item.contentRef,
      });
      await mountItem(item, itemWrapper);
    }

    // Safety net: reconcile header count with actual rendered items.
    // Error embeds are now rendered inline, so count should match items.length.
    this.reconcileGroupHeader(scrollContainer, header, baseType);
    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
    if (isMixedSkillGroup(items)) revealActiveGroupItem(scrollContainer, items);

    console.debug(
      `[GroupRenderer] ✅ Finished mounting all ${items.length} items in group`,
    );
  }

  private async mountAppSkillUsePreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
  ): Promise<void> {
    // CRITICAL: Extract app_id, skill_id, query from item attrs FIRST
    // These are preserved from the original embed parsing and are available
    // even before embed data arrives from the server via WebSocket.
    // This allows proper rendering during streaming.
    const itemAppId = item.app_id || "";
    const itemSkillId = item.skill_id || "";
    const itemQuery = item.query || "";
    const itemProvider = item.provider || "";

    // Resolve content for this app-skill-use item from EmbedStore
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";

    let embedData: EmbedData | null = null;
    let decodedContent: DecodedEmbedContent | null = null;

    if (embedId) {
      try {
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        decodedContent = embedData?.content
          ? await decodeToonContent(embedData.content)
          : null;
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading app-skill-use embed for group item:",
          error,
        );
      }
    }

    // Determine app_id and skill_id by combining sources in priority order:
    // 1. decodedContent (from TOON content decoding) - most reliable for finished embeds
    // 2. embedData directly (from memory cache for processing embeds)
    // 3. item attrs (from grouped items - preserved from original parsing)
    const appId = decodedContent?.app_id || embedData?.app_id || itemAppId;
    const skillId =
      decodedContent?.skill_id || embedData?.skill_id || itemSkillId;
    const indicatorAppId = normalizeAppIdForCss(appId);
    target.dataset.embedPreviewRegistryKey = `app:${appId}:${skillId}`;
    if (indicatorAppId) {
      target.dataset.embedAppId = indicatorAppId;
    }
    target.dataset.embedType = "app-skill-use";
    const decodedStatus =
      decodedContent?.status === "processing" ||
      decodedContent?.status === "finished" ||
      decodedContent?.status === "error" ||
      decodedContent?.status === "cancelled"
        ? decodedContent.status
        : null;
    const hasFinishedDecodedContent =
      decodedStatus === "finished" ||
      (Array.isArray(decodedContent?.results) && decodedContent.results.length > 0) ||
      normalizeEmbedIdList(decodedContent?.embed_ids).length > 0;
    const status = ((decodedStatus === "error" || decodedStatus === "cancelled"
        ? decodedStatus : hasFinishedDecodedContent ? "finished" : decodedStatus) ||
      embedData?.status ||
      (embedId && isEmbedKnownError(embedId) ? "error" : null) ||
      item.status ||
      "processing") as "processing" | "finished" | "error";
    const taskId = decodedContent?.task_id;
    const skillTaskId = decodedContent?.skill_task_id || "";
    const resultCount =
      typeof decodedContent?.result_count === "number"
        ? decodedContent.result_count
        : undefined;
    const results = decodedContent?.results || decodedContent?.preview_results || [];
    const childEmbedIds = normalizeEmbedIdList(
      decodedContent?.embed_ids || embedData?.embed_ids,
    );

    // Error embeds are kept in the group and rendered with status: 'error'.
    // The individual preview components handle the error state display (dimmed,
    // with an error indicator). This preserves group stability during streaming
    // and gives users visibility into what failed.
    if (status === "error") {
      console.debug(
        `[GroupRenderer] Rendering error embed in group:`,
        embedId || item.id,
      );
      // Continue to the mounting logic below — the component will render in error state
    }

    // Merge query from multiple sources
    const query = decodedContent?.query || embedData?.query || itemQuery;
    const provider =
      decodedContent?.provider || embedData?.provider || itemProvider;
    const startDate = decodedContent?.start_date || embedData?.start_date || item.start_date || "";
    const endDate = decodedContent?.end_date || embedData?.end_date || item.end_date || "";
    const providers = Array.isArray(decodedContent?.providers)
      ? decodedContent.providers
      : Array.isArray(embedData?.providers)
        ? embedData.providers
        : [];

    console.debug("[GroupRenderer] mountAppSkillUsePreview:", {
      embedId, // CRITICAL: This is the ID used for embedUpdated event matching
      itemContentRef: item.contentRef, // The raw contentRef from item
      appId,
      skillId,
      status,
      query,
      provider,
      itemAppId,
      itemSkillId,
      hasEmbedData: !!embedData,
      hasDecodedContent: !!decodedContent,
    });

    // Cleanup any existing mounted component (in case this target is reused)
    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    const fullscreenContent = {
        ...(decodedContent ?? {}),
        app_id: appId,
        skill_id: skillId,
        query,
        provider,
        status,
        embed_ids: childEmbedIds,
      };
    const handleFullscreen = () => {
      this.openFullscreen(item, embedData, fullscreenContent);
    };
    const handleGenericFullscreen = () => this.openAppSkillOutputFullscreen(
      item,
      embedData,
      fullscreenContent,
    );

    try {
      if (isGeneratedMediaParent(appId, skillId, decodedContent)) {
        const parentStatus = decodedContent?.status === "error" ? "error" : status;
        const component = mount(GeneratedMediaGroupEmbedPreview, {
          target,
          props: {
            id: embedId, appId, skillId, status: parentStatus,
            resultCount, childEmbedIds,
            error: decodedContent?.error || "", taskId,
            isMobile: false,
            onFullscreen: () => this.openFullscreen(item, embedData, {
              ...fullscreenContent, status: parentStatus,
            }),
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "web" && skillId === "search") {
        const webResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : results.length || childEmbedIds.length;
        const component = mount(WebSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Brave Search",
            status,
            results,
            resultCount: webResultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "mail" && skillId === "search") {
        const component = mount(MailSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "Recent emails",
            provider: provider || "Proton Mail",
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "news" && skillId === "search") {
        const newsResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : results.length || childEmbedIds.length;
        const component = mount(NewsSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Brave Search",
            status,
            results,
            resultCount: newsResultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "jobs" && skillId === "search") {
        const component = mount(JobsSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            content: decodedContent ?? {},
            status,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "events" && skillId === "search") {
        const component = mount(EventsSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "",
            providers,
            start_date: startDate,
            end_date: endDate,
            status,
            results,
            result_count: resultCount ?? childEmbedIds.length,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "fitness" && (skillId === "search_locations" || skillId === "search_classes")) {
        const normalized = normalizeFitnessSearchContent(decodedContent, skillId);
        const component = mount(FitnessSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            skillId: normalized.skillId,
            query: query || normalized.query,
            provider: normalized.provider || provider || "",
            summary: normalized.summary,
            filters: normalized.filters,
            status,
            results: normalized.results,
            result_count: normalized.resultCount,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "code" && skillId === "run") {
        // Cloud command: the same Run card (command, status, exit, duration) as standalone.
        const { default: CodeRunEmbedPreview } = await import("../../../embeds/code/CodeRunEmbedPreview.svelte");
        const component = mount(CodeRunEmbedPreview, {
          target,
          props: {
            id: embedId,
            command: decodedContent?.command,
            argv: Array.isArray(decodedContent?.argv) ? decodedContent.argv.map(String) : undefined,
            cwd: decodedContent?.cwd,
            exitCode: decodedContent?.exit_code,
            durationSeconds: typeof decodedContent?.duration_seconds === "number" ? decodedContent.duration_seconds : undefined,
            outputTail: typeof decodedContent?.output_tail === "string" ? decodedContent.output_tail : undefined,
            error: decodedContent?.error,
            status: status as "processing" | "finished" | "error" | "cancelled",
            taskId: decodedContent?.task_id || decodedContent?.skill_task_id || "",
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "projects" && skillId === "change") {
        // Older chats' projects/change embeds show nothing: the reply's code embeds are the files.
        target.hidden = true;
        return;
      }

      if (appId === "projects" && (skillId === "search" || skillId === "read")) {
        const { default: ProjectReferenceEmbedPreview } = await import("../../../embeds/projects/ProjectReferenceEmbedPreview.svelte");
        const component = mount(ProjectReferenceEmbedPreview, {
          target,
          props: {
            id: embedId,
            content: { ...(decodedContent || {}), query, skill_id: skillId },
            skillId,
            status,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "plans" && (skillId === "specification" || skillId === "check" || skillId === "create")) {
        // Spec-driven flow drafts: same preview inside groups as standalone.
        const { default: Preview } = skillId === "specification"
          ? await import("../../../embeds/specifications/SpecificationSkillEmbedPreview.svelte")
          : skillId === "check"
            ? await import("../../../embeds/checks/CheckSkillEmbedPreview.svelte")
            : await import("../../../embeds/plans/PlanCreateEmbedPreview.svelte");
        const component = mount(Preview, {
          target,
          props: {
            id: embedId,
            data: decodedContent ?? {},
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "tasks" && skillId === "create") {
        const { default: TaskCreateEmbedPreview } = await import("../../../embeds/tasks/TaskCreateEmbedPreview.svelte");
        const component = mount(TaskCreateEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            instruction: decodedContent?.instruction || decodedContent?.title || "",
            status,
            results,
            resultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "tasks" && skillId === "search") {
        const { default: TaskSearchEmbedPreview } = await import("../../../embeds/tasks/TaskSearchEmbedPreview.svelte");
        const component = mount(TaskSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            status,
            results,
            resultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "workflows" && skillId === "create-or-modify") {
        const { default: WorkflowCreateEmbedPreview } = await import("../../../embeds/workflows/WorkflowCreateEmbedPreview.svelte");
        const component = mount(WorkflowCreateEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            instruction: decodedContent?.instruction || decodedContent?.title || "",
            status,
            results,
            resultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "workflows" && skillId === "search") {
        const { default: WorkflowSearchEmbedPreview } = await import("../../../embeds/workflows/WorkflowSearchEmbedPreview.svelte");
        const component = mount(WorkflowSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            status,
            results,
            resultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "videos" && skillId === "search") {
        const videosResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : results.length || childEmbedIds.length;
        const component = mount(VideosSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Brave Search",
            status,
            results,
            resultCount: videosResultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "maps" && skillId === "search") {
        const component = mount(MapsSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Google",
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "travel" && skillId === "search_connections") {
        const component = mount(TravelSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "",
            providers,
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "travel" && skillId === "price_calendar") {
        const component = mount(TravelPriceCalendarEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            status: status as "processing" | "finished" | "error",
            results,
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "travel" && skillId === "search_stays") {
        const component = mount(TravelStaysEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Google",
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (
        appId === "videos" &&
        (skillId === "get_transcript" || skillId === "get-transcript")
      ) {
        const component = mount(VideoTranscriptEmbedPreview, {
          target,
          props: {
            id: embedId,
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "web" && skillId === "browse") {
        const component = mount(BrowseEmbedPreview, {
          target,
          props: { id: embedId, content: decodedContent ?? {}, status, onFullscreen: handleFullscreen },
        });
        mountedComponents.set(target, component);
        return;
      }
      if (appId === "web" && skillId === "read") {
        const component = mount(WebReadEmbedPreview, {
          target,
          props: {
            id: embedId,
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle code.get_docs skill (documentation lookup)
      if (appId === "code" && skillId === "get_docs") {
        const library = decodedContent?.library || "";
        const skillTaskId = decodedContent?.skill_task_id || "";
        const component = mount(CodeGetDocsEmbedPreview, {
          target,
          props: {
            id: embedId,
            results,
            library,
            status,
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle code.search_repos skill (GitHub repository search)
      if (appId === "code" && skillId === "search_repos") {
        const repoSearchResults = results.length > 0 ? results : childEmbedIds;
        const component = mount(CodeRepoSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "GitHub",
            status,
            results: repoSearchResults,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle reminder.set-reminder skill
      if (
        appId === "reminder" &&
        (skillId === "set_reminder" ||
          skillId === "set-reminder" ||
          skillId === "list-reminders" ||
          skillId === "cancel-reminder")
      ) {
        const component = mount(ReminderEmbedPreview, {
          target,
          props: {
            id: embedId,
            reminderId: decodedContent?.reminder_id || "",
            triggerAtFormatted: decodedContent?.trigger_at_formatted || "",
            triggerAt: decodedContent?.trigger_at,
            targetType: decodedContent?.target_type,
            isRepeating: decodedContent?.is_repeating || false,
            prompt: decodedContent?.prompt || "",
            message: decodedContent?.message || "",
            emailNotificationWarning:
              decodedContent?.email_notification_warning || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle images.generate / images.generate_draft skill
      if (
        appId === "images" &&
        (skillId === "generate" || skillId === "generate_draft")
      ) {
        const inputEmbedIdsGroup: string[] = Array.isArray(
          decodedContent?.input_embed_ids,
        )
          ? decodedContent.input_embed_ids
          : [];
        const component = mount(ImageGenerateEmbedPreview, {
          target,
          props: {
            id: embedId,
            prompt: decodedContent?.prompt || embedData?.prompt || "",
            model: decodedContent?.model || embedData?.model || "",
            provider: decodedContent?.provider || embedData?.provider || "",
            s3BaseUrl:
              decodedContent?.s3_base_url || embedData?.s3_base_url || "",
            files: decodedContent?.files || embedData?.files || undefined,
            aesKey: decodedContent?.aes_key || embedData?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || embedData?.aes_nonce || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || embedData?.error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
            inputEmbedIds:
              inputEmbedIdsGroup.length > 0 ? inputEmbedIdsGroup : undefined,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "music" && skillId === "generate") {
        const component = mount(MusicGenerateEmbedPreview, {
          target,
          props: {
            id: embedId,
            prompt: decodedContent?.prompt || "",
            mode: decodedContent?.mode || "background",
            model: decodedContent?.model || "",
            durationSeconds: decodedContent?.duration_seconds,
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || "",
            previewVideoUrl: decodedContent?.previewVideoUrl || decodedContent?.preview_video_url || "",
            previewImageUrl: decodedContent?.previewImageUrl || decodedContent?.preview_image_url || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "audio" && (skillId === "generate" || skillId === "speak")) {
        const audioSkillId = skillId as "generate" | "speak";
        const component = mount(AudioGenerateEmbedPreview, {
          target,
          props: {
            id: embedId,
            skillId: audioSkillId,
            content: decodedContent,
            prompt: decodedContent?.prompt || decodedContent?.text_preview || "",
            mode:
              decodedContent?.mode ||
              (audioSkillId === "speak" ? decodedContent?.voice : decodedContent?.generation_type) ||
              (audioSkillId === "speak" ? "speech" : "sound_effect"),
            model: decodedContent?.model || "",
            durationSeconds: decodedContent?.duration_seconds,
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || "",
            previewAudioUrl: decodedContent?.previewAudioUrl || decodedContent?.preview_audio_url || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "models3d" && skillId === "generate") {
        const component = mount(Model3DGenerateEmbedPreview, {
          target,
          props: {
            id: embedId,
            prompt: decodedContent?.prompt || "",
            providerModel: decodedContent?.provider_model || decodedContent?.model || "",
            posterUrl: decodedContent?.posterUrl || decodedContent?.poster_url || "",
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "models3d" && skillId === "search") {
        const modelPreviewResults =
          decodedContent?.results ||
          decodedContent?.preview_results ||
          decodedContent?.preview_thumbnails ||
          [];
        const modelResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : (Array.isArray(modelPreviewResults) ? modelPreviewResults.length : 0) || childEmbedIds.length;
        const component = mount(Model3DSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "",
            status,
            results: modelPreviewResults,
            previewResultsJson: decodedContent?.preview_results_json || "",
            resultCount: modelResultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "business" && skillId === "company_financials") {
        const financialResults = decodedContent?.results || decodedContent?.preview_results || [];
        const financialResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : (Array.isArray(financialResults) ? financialResults.length : 0) || childEmbedIds.length;
        const component = mount(BusinessCompanyFinancialsEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "SEC EDGAR",
            period: decodedContent?.period || "latest_annual",
            metricGroup: decodedContent?.metric_group || "summary",
            status: status as "processing" | "finished" | "error" | "cancelled",
            resultCount: financialResultCount,
            results: financialResults,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "business" && skillId === "company_ownership") {
        const component = mount(BusinessCompanyOwnershipEmbedPreview, {
          target,
          props: {id: embedId, data: decodedContent || {}, query: query || "", status,
            taskId, onFullscreen: (updated?: Record<string, unknown>) => this.openFullscreen(item, embedData, {
              ...fullscreenContent, ...(updated ?? {}), app_id: "business", skill_id: "company_ownership",
            })},
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "business" && skillId === "search_investors") {
        const component = mount(BusinessInvestorSearchEmbedPreview, {
          target,
          props: {id: embedId, data: decodedContent || {}, query: query || "", status,
            taskId, onFullscreen: (updated?: Record<string, unknown>) => this.openFullscreen(item, embedData, {
              ...fullscreenContent, ...(updated ?? {}), app_id: "business", skill_id: "search_investors",
            })},
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "business" && skillId === "search_trademarks") {
        const component = mount(BusinessTrademarkSearchEmbedPreview, {
          target,
          props: {id: embedId, data: decodedContent || {}, query: query || "", status,
            taskId, onFullscreen: (updated?: Record<string, unknown>) => this.openFullscreen(item, embedData, {
              ...fullscreenContent, ...(updated ?? {}), app_id: "business", skill_id: "search_trademarks",
            })},
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "finance" && skillId === "check_accounts") {
        const overview = normalizeFinanceOverview(decodedContent) || null;
        const accountCount = typeof decodedContent?.account_count === "number"
          ? decodedContent.account_count
          : Array.isArray(overview?.accounts)
            ? overview.accounts.length
            : 0;
        const transactionCount = typeof decodedContent?.transaction_count === "number"
          ? decodedContent.transaction_count
          : Array.isArray(overview?.transactions)
            ? overview.transactions.length
            : 0;
        const component = mount(FinanceCheckAccountsEmbedPreview, {
          target,
          props: {
            id: embedId,
            period: decodedContent?.period || "monthly",
            accountCount,
            transactionCount,
            overview,
            results: Array.isArray(decodedContent?.results) ? decodedContent.results : [],
            summary: decodedContent?.summary || "",
            status: status as "processing" | "finished" | "error" | "cancelled",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "design" && skillId === "search_icons") {
        const designPreviewResults = decodedContent?.results || decodedContent?.preview_results || [];
        const designResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : (Array.isArray(designPreviewResults) ? designPreviewResults.length : 0) || childEmbedIds.length;
        const component = mount(DesignIconSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "Icons",
            provider: provider || "Iconify",
            result_count: designResultCount,
            status: status as "processing" | "finished" | "error" | "cancelled",
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "videos" && skillId === "generate") {
        const component = mount(VideoGenerateEmbedPreview, {
          target,
          props: {
            id: embedId,
            prompt: decodedContent?.prompt || "",
            model: decodedContent?.model || "",
            durationSeconds: decodedContent?.duration_seconds,
            resolution: decodedContent?.resolution || "",
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || "",
            previewImageUrl: decodedContent?.previewImageUrl || decodedContent?.preview_image_url || "",
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            ...videoGenerateCardProps(decodedContent),
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "videos" && skillId === "create") {
        const component = mount(VideoCreateEmbedPreview, {
          target,
          props: {
            id: embedId,
            remotionSource: decodedContent?.remotion_source || "",
            filename: decodedContent?.filename || "Composition.tsx",
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || "",
            videoUrl: decodedContent?.video_url || decodedContent?.public_video_url || "",
            thumbnailUrl: decodedContent?.thumbnail_url || decodedContent?.public_thumbnail_url || "",
            status: status as "processing" | "rendering" | "finished" | "error" | "cancelled" | "needs_rerender",
            errorMessage: decodedContent?.error || decodedContent?.render_metadata?.safe_error || "",
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle images.view skill — shows the original uploaded image.
      // The decoded content contains the original upload embed_id; we mount the
      // component first (shows a skeleton) and then resolve the original embed
      // asynchronously to populate the S3 preview data.
      if (appId === "images" && skillId === "view") {
        // embed_id in the skill-use content references the original uploaded image embed
        const originalEmbedId = decodedContent?.source_embed_id || decodedContent?.embed_id || "";
        const filename = decodedContent?.filename || "";

        const handleImageViewFullscreen = () => {
          if (!originalEmbedId) return;
          // Open the original uploaded image's fullscreen viewer
          resolveEmbed(originalEmbedId, { chatId: item.sourceChatId })
            .then(async (uploadEmbed) => {
              if (!uploadEmbed) return;
              const uploadContent = uploadEmbed.content
                ? await decodeToonContent(uploadEmbed.content)
                : null;
              const event = new CustomEvent("imagefullscreen", {
                detail: {
                  src: undefined,
                  filename:
                    uploadContent?.filename ||
                    ((uploadEmbed as Record<string, unknown>)
                      .filename as string) ||
                    "",
                  s3Files: uploadContent?.files || undefined,
                  s3BaseUrl: uploadContent?.s3_base_url || "",
                  aesKey: uploadContent?.aes_key || "",
                  aesNonce: uploadContent?.aes_nonce || "",
                  isAuthenticated: true,
                  fileSize: uploadContent?.file_size,
                  fileType: uploadContent?.file_type,
                  aiDetection: uploadContent?.ai_detection ?? null,
                },
                bubbles: true,
              });
              document.dispatchEvent(event);
            })
            .catch((err) => {
              console.error(
                "[GroupRenderer] Failed to open image upload fullscreen:",
                err,
              );
            });
        };

        const component = mount(ImageViewEmbedPreview, {
          target,
          props: {
            id: embedId,
            filename,
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            isMobile: false,
            onFullscreen:
              status === "finished" && originalEmbedId
                ? handleImageViewFullscreen
                : undefined,
          },
        });
        mountedComponents.set(target, component);

        // If finished: resolve the original upload embed asynchronously to
        // populate the S3 preview data in the component.
        if (status === "finished" && originalEmbedId) {
          this.resolveAndUpdateImageViewProps(
            target,
            originalEmbedId,
            handleImageViewFullscreen,
            item.sourceChatId,
          );
        }
        return;
      }

      // Handle images.search skill — image search results
      if (appId === "images" && skillId === "search") {
        const imagePreviewResults =
          decodedContent?.results ||
          decodedContent?.preview_results ||
          decodedContent?.preview_thumbnails ||
          [];
        const imageResultCount = typeof decodedContent?.result_count === "number"
          ? decodedContent.result_count
          : (Array.isArray(imagePreviewResults) ? imagePreviewResults.length : 0) || childEmbedIds.length;
        const component = mount(ImagesSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Brave",
            status,
            results: imagePreviewResults,
            previewResultsJson: decodedContent?.preview_results_json || "",
            resultCount: imageResultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle health.search_appointments skill
      if (appId === "health" && skillId === "search_appointments") {
        const component = mount(HealthSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "",
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle shopping.search_products skill
      if (appId === "shopping" && skillId === "search_products") {
        const component = mount(ShoppingSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "",
            status,
            results,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "hosting" && skillId === "search_domains") {
        const component = mount(HostingSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            content: decodedContent ?? {},
            status,
            taskId,
            skillTaskId: decodedContent?.skill_task_id,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "nutrition" && skillId === "search_recipes") {
        const component = mount(NutritionSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Edamam",
            status: status as "processing" | "finished" | "error",
            results,
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle electronics.search_components skill
      if (appId === "electronics" && skillId === "search_components") {
        const component = mount(ElectronicsSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "Power converters",
            provider: provider || "",
            status,
            results,
            embedIds: childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle home.search skill — German housing search
      if (appId === "home" && skillId === "search") {
        const component = mount(HomeSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Multi",
            providers,
            status,
            results,
            resultCount,
            childEmbedIds,
            taskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "weather" && skillId === "forecast") {
        const previewResults = Array.isArray(decodedContent?.preview_results)
          ? decodedContent.preview_results
          : [];
        const component = mount(WeatherForecastEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            locationName:
              decodedContent?.location?.name || decodedContent?.location_name || "",
            provider: provider || "Weather",
            status: status as
              | "processing"
              | "finished"
              | "error"
              | "cancelled",
            results: results.length > 0 ? results : previewResults,
            previewResults,
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "weather" && skillId === "rain_radar") {
        const component = mount(WeatherRainRadarEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            locationName:
              decodedContent?.location?.name || decodedContent?.location_name || "",
            provider: provider || "Weather",
            status: status as
              | "processing"
              | "finished"
              | "error"
              | "cancelled",
            summary: decodedContent?.summary || {},
            timeline: decodedContent?.timeline || [],
            s3BaseUrl: decodedContent?.s3_base_url || "",
            files: decodedContent?.files || undefined,
            aesKey: decodedContent?.aes_key || "",
            aesNonce: decodedContent?.aes_nonce || "",
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "social_media" && skillId === "get-posts") {
        const component = mount(SocialMediaGetPostsEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Social Media",
            result_count: resultCount,
            status: status as "processing" | "finished" | "error" | "cancelled",
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "social_media" && skillId === "search") {
        const component = mount(SocialMediaSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: query || "",
            provider: provider || "Social Media",
            result_count: resultCount,
            status: status as "processing" | "finished" | "error" | "cancelled",
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle pdf.read skill — dispatches pdfreadfullscreen to open PdfReadEmbedFullscreen
      if (appId === "pdf" && skillId === "read") {
        const filename = decodedContent?.filename || "";
        const pagesReturned: number[] = decodedContent?.pages_returned || [];
        const pagesSkipped: number[] = decodedContent?.pages_skipped || [];
        const pageCount: number | undefined =
          decodedContent?.page_count ?? undefined;
        // Extract text content from results[0].content
        const textContent =
          decodedContent?.results?.[0]?.content ||
          decodedContent?.content ||
          "";

        const handlePdfReadFullscreen = () => {
          this.openPdfReadFullscreen(
            embedId,
            filename,
            pagesReturned,
            pagesSkipped,
            textContent,
          );
        };

        const component = mount(PdfReadEmbedPreview, {
          target,
          props: {
            id: embedId,
            filename,
            pagesReturned,
            pagesSkipped,
            pageCount,
            textContent,
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            isMobile: false,
            onFullscreen:
              status === "finished" ? handlePdfReadFullscreen : undefined,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle pdf.view skill — opens original uploaded PDF fullscreen on click
      if (appId === "pdf" && skillId === "view") {
        const originalEmbedId = decodedContent?.source_embed_id || decodedContent?.embed_id || "";
        const filename = decodedContent?.filename || "";
        const pages: number[] = decodedContent?.pages || [];
        const pageCount: number | undefined =
          decodedContent?.page_count ?? undefined;

        const handlePdfViewFullscreen = () => {
          if (!originalEmbedId) return;
          this.openPdfUploadFullscreen(originalEmbedId, item.sourceChatId);
        };

        const component = mount(PdfViewEmbedPreview, {
          target,
          props: {
            id: embedId,
            filename,
            pages,
            pageCount,
            originalEmbedId,
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            isMobile: false,
            onFullscreen:
              status === "finished" && originalEmbedId
                ? handlePdfViewFullscreen
                : undefined,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      // Handle pdf.search skill — dispatches pdfsearchfullscreen to open PdfSearchEmbedFullscreen
      if (appId === "pdf" && skillId === "search") {
        const filename = decodedContent?.filename || "";
        const searchQuery = decodedContent?.query || query || "";
        const totalMatches: number | undefined =
          decodedContent?.total_matches ?? undefined;
        const truncated: boolean = decodedContent?.truncated ?? false;
        // Extract matches array from results[0].matches
        const matches: PdfSearchMatch[] =
          decodedContent?.results?.[0]?.matches ||
          decodedContent?.matches ||
          [];

        const handlePdfSearchFullscreen = () => {
          this.openPdfSearchFullscreen(
            embedId,
            filename,
            searchQuery,
            totalMatches,
            truncated,
            matches,
          );
        };

        const component = mount(PdfSearchEmbedPreview, {
          target,
          props: {
            id: embedId,
            filename,
            query: searchQuery,
            totalMatches,
            truncated,
            status: status as "processing" | "finished" | "error",
            error: decodedContent?.error || "",
            isMobile: false,
            onFullscreen:
              status === "finished" ? handlePdfSearchFullscreen : undefined,
          },
        });
        mountedComponents.set(target, component);
        return;
      }

      if (appId === "math" && skillId === "calculate") {
        const mathResults = Array.isArray(results) ? results : [];
        const mathQuery =
          query || decodedContent?.expression || mathResults[0]?.expression || "";
        const mathStatus = (mathResults.length > 0 ? "finished" : status) as
          | "processing"
          | "finished"
          | "error";
        const component = mount(MathCalculateEmbedPreview, {
          target,
          props: {
            id: embedId,
            query: mathQuery,
            status: mathStatus,
            results: mathResults,
            taskId,
            skillTaskId,
            isMobile: false,
            onFullscreen: handleFullscreen,
          },
        });
        mountedComponents.set(target, component);
        return;
      }
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting app-skill-use preview component:",
        error,
      );
    }

    const previewImageUrl = await this.resolveInputPreviewImageUrl(decodedContent, item.sourceChatId);
    const component = mount(GenericAppSkillEmbedPreview, {
      target,
      props: {
        id: embedId,
        appId: appId || "app",
        skillId: skillId || "skill",
        status,
        provider: status === "error" ? "" : provider,
        resultCount: status === "error" ? undefined : resultCount,
        previewImageUrl,
        taskId,
        isMobile: false,
        onFullscreen: handleGenericFullscreen,
      },
    });
    mountedComponents.set(target, component);
  }

  private async resolveInputPreviewImageUrl(
    decodedContent: DecodedEmbedContent | null,
    sourceChatId?: string,
  ): Promise<string> {
    const inputEmbedId = normalizeEmbedIdList(decodedContent?.input_embed_ids)[0];
    if (!inputEmbedId) return "";

    try {
      const inputEmbed = await resolveEmbed(inputEmbedId, { chatId: sourceChatId });
      const inputContent = inputEmbed?.content
        ? await decodeToonContent(inputEmbed.content)
        : null;
      const rawUrl = firstStringField(inputContent, [
        "src",
        "previewImageUrl",
        "preview_image_url",
        "thumbnail_url",
        "public_thumbnail_url",
        "image_url",
      ]);
      return proxyImage(rawUrl, MAX_WIDTH_PREVIEW_THUMBNAIL);
    } catch (error) {
      console.warn("[GroupRenderer] Failed to resolve app-skill input thumbnail:", error);
      return "";
    }
  }

  private async openAppSkillOutputFullscreen(
    attrs: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
  ): Promise<void> {
    const outputEmbedId = normalizeEmbedIdList(decodedContent?.output_embed_ids)[0] ||
      normalizeEmbedIdList(decodedContent?.embed_ids || embedData?.embed_ids)[0];

    if (!outputEmbedId) {
      await this.openFullscreen(attrs, embedData, decodedContent);
      return;
    }

    try {
      const outputEmbed = await resolveEmbed(outputEmbedId, { chatId: attrs.sourceChatId });
      const outputContent = outputEmbed?.content
        ? await decodeToonContent(outputEmbed.content)
        : null;
      const outputType = registryNormalizeEmbedType(outputEmbed?.type) || outputEmbed?.type || attrs.type;
      const registryKey = resolveRegistryKey(
        outputType,
        outputContent ?? undefined,
      );

      if (outputEmbed && registryKey && hasFullscreenComponent(registryKey)) {
        dispatchEmbedFullscreen({
          embedId: outputEmbedId,
          embedData: outputEmbed,
          decodedContent: outputContent,
          embedType: outputType,
          attrs: undefined,
        });
        return;
      }
    } catch (error) {
      console.warn("[GroupRenderer] Failed to open app-skill output fullscreen:", error);
    }

    await this.openFullscreen(attrs, embedData, decodedContent);
  }

  /**
   * Resolve the original image upload embed and re-mount ImageViewEmbedPreview
   * with the S3 data needed to display the image preview.
   *
   * Called asynchronously after the initial mount (which shows a skeleton) so
   * the group item is visible immediately during streaming.
   */
  private async resolveAndUpdateImageViewProps(
    target: HTMLElement,
    originalEmbedId: string,
    handleFullscreen: () => void,
    sourceChatId?: string,
  ): Promise<void> {
    try {
      const uploadEmbed = await resolveEmbed(originalEmbedId, { chatId: sourceChatId });
      if (!uploadEmbed) return;
      const uploadContent = uploadEmbed.content
        ? await decodeToonContent(uploadEmbed.content)
        : null;
      if (!uploadContent) return;

      // Re-mount with S3 data from the resolved upload embed.
      // We unmount + re-mount because Svelte 5 mount() props cannot be updated
      // after the initial mount.
      const existingComponent = mountedComponents.get(target);
      if (!existingComponent) return;

      try {
        unmount(existingComponent);
      } catch {
        // ignore
      }

      disposeEmbedTree(target, false);

      target.innerHTML = "";

      const s3Files = uploadContent.files as
        | Record<
            string,
            {
              s3_key: string;
              width: number;
              height: number;
              size_bytes: number;
              format: string;
            }
          >
        | undefined;

      const updated = mount(ImageViewEmbedPreview, {
        target,
        props: {
          id: originalEmbedId,
          filename: (uploadContent.filename as string) || "",
          status: "finished" as const,
          isMobile: false,
          onFullscreen: handleFullscreen,
          s3BaseUrl: (uploadContent.s3_base_url as string) || "",
          s3Files,
          aesKey: (uploadContent.aes_key as string) || "",
          aesNonce: (uploadContent.aes_nonce as string) || "",
        },
      });

      mountedComponents.set(target, updated);
      console.debug(
        "[GroupRenderer] Updated ImageViewEmbedPreview with S3 data for upload embed:",
        originalEmbedId,
      );
    } catch (err) {
      console.error(
        "[GroupRenderer] Error resolving original image embed for ImageViewEmbedPreview:",
        err,
      );
    }
  }

  /**
   * Open the ORIGINAL uploaded PDF's fullscreen viewer from a GroupRenderer context.
   *
   * Resolves the PDF upload embed by embed_id, decodes its TOON content, then
   * dispatches 'pdffullscreen' on document so ActiveChat mounts PDFEmbedFullscreen.
   *
   * This mirrors the same method in AppSkillUseRenderer — kept separate here so
   * GroupRenderer has no dependency on AppSkillUseRenderer.
   */
  private async openPdfUploadFullscreen(embedId: string, sourceChatId?: string): Promise<void> {
    if (!embedId) {
      console.warn("[GroupRenderer] openPdfUploadFullscreen: no embed_id");
      return;
    }
    try {
      const uploadEmbed = await resolveEmbed(embedId, { chatId: sourceChatId });
      if (!uploadEmbed) {
        console.warn(
          "[GroupRenderer] Could not resolve original PDF embed:",
          embedId,
        );
        return;
      }
      const uploadContent = uploadEmbed.content
        ? await decodeToonContent(uploadEmbed.content)
        : null;

      const event = new CustomEvent("pdffullscreen", {
        detail: {
          embedId,
          filename:
            uploadContent?.filename ||
            (uploadEmbed as Record<string, unknown>).filename ||
            "",
          pageCount:
            (uploadContent?.page_count as number | null | undefined) ??
            (uploadEmbed as Record<string, unknown>).page_count ??
            null,
        },
        bubbles: true,
      });
      document.dispatchEvent(event);
      console.debug(
        "[GroupRenderer] Dispatched pdffullscreen for upload embed:",
        embedId,
      );
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to open PDF upload fullscreen:",
        err,
      );
    }
  }

  /**
   * Dispatch 'pdfreadfullscreen' so ActiveChat mounts PdfReadEmbedFullscreen.
   * Carries the skill-use embed ID + extracted text content.
   */
  private openPdfReadFullscreen(
    embedId: string,
    filename: string,
    pagesReturned: number[],
    pagesSkipped: number[],
    textContent: string,
  ): void {
    const event = new CustomEvent("pdfreadfullscreen", {
      detail: {
        embedId,
        filename,
        pagesReturned,
        pagesSkipped,
        textContent,
      },
      bubbles: true,
    });
    document.dispatchEvent(event);
    console.debug("[GroupRenderer] Dispatched pdfreadfullscreen:", embedId);
  }

  /**
   * Dispatch 'pdfsearchfullscreen' so ActiveChat mounts PdfSearchEmbedFullscreen.
   * Carries the skill-use embed ID + search query + matches.
   */
  private openPdfSearchFullscreen(
    embedId: string,
    filename: string,
    query: string,
    totalMatches: number | undefined,
    truncated: boolean,
    matches: PdfSearchMatch[],
  ): void {
    const event = new CustomEvent("pdfsearchfullscreen", {
      detail: {
        embedId,
        filename,
        query,
        totalMatches,
        truncated,
        matches,
      },
      bubbles: true,
    });
    document.dispatchEvent(event);
    console.debug("[GroupRenderer] Dispatched pdfsearchfullscreen:", embedId);
  }

  /**
   * Render code embed group with horizontal scrolling
   * Similar to renderAppSkillUseGroup but for code embeds
   * Includes a download icon to download all code files as a zip
   */
  private async renderCodeGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
  }): Promise<void> {
    const { baseType, groupDisplayName, items, content } = args;

    // More than 5 files written to the chat's Project: the Projects folder tile instead of the row.
    const clearContent = () => {
      this.unmountMountedComponentsInSubtree(content);
      disposeEmbedTree(content, false);
      content.innerHTML = "";
    };
    if (await renderCodeGroupAsProjectFolder(items, content, clearContent)) return;

    // Try incremental update first — avoids destroying existing Svelte components
    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: (item, target) => this.mountCodePreview(item, target),
    });
    if (updated) return;

    // Full re-render (first render or structural change)

    // Cleanup any mounted components inside this node before re-rendering
    this.unmountMountedComponentsInSubtree(content);

    // Build group DOM (avoid innerHTML for item rendering so we can mount Svelte components)
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;

    // Create header with text and download icon
    const header = document.createElement("div");
    header.className = "group-header";

    // Text span for the count
    const headerText = document.createElement("span");
    headerText.textContent = groupDisplayName;
    header.appendChild(headerText);

    // Download icon for code groups
    const downloadIcon = document.createElement("span");
    downloadIcon.className = "clickable-icon icon_download group-download-icon";
    downloadIcon.title = "Download all code files";
    downloadIcon.setAttribute("role", "button");
    downloadIcon.setAttribute("tabindex", "0");

    // Add click handler to download all code files
    downloadIcon.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      await this.downloadAllCodeFiles(items);
    });

    // Also support keyboard activation
    downloadIcon.addEventListener("keydown", async (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        await this.downloadAllCodeFiles(items);
      }
    });

    header.appendChild(downloadIcon);

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    const itemWrappers: { item: EmbedNodeAttributes; itemWrapper: HTMLElement }[] = [];
    for (const item of items) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      // Ensure items keep their intrinsic (fixed) preview size within the horizontal scroll container
      itemWrapper.style.flex = "0 0 auto";
      // Tag each item wrapper with its ID for incremental updates
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );

      scrollContainer.appendChild(itemWrapper);
      // Every card holds its final size before the first one resolves, so the group
      // never grows on screen while its cards mount one after another (TASK-3650).
      attachEmbedLoadingPlaceholder(itemWrapper);
      itemWrappers.push({ item, itemWrapper });
    }

    for (const { item, itemWrapper } of itemWrappers) {
      await this.mountCodePreview(item, itemWrapper);
    }

    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
  }

  private async renderNotebookGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
  }): Promise<void> {
    const { baseType, groupDisplayName, items, content } = args;
    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: (item, target) => this.mountNotebookPreview(item, target),
    });
    if (updated) return;

    this.unmountMountedComponentsInSubtree(content);
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;

    const header = document.createElement("div");
    header.className = "group-header";
    const headerText = document.createElement("span");
    headerText.textContent = groupDisplayName;
    header.appendChild(headerText);

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";
    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    for (const item of items) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      itemWrapper.style.flex = "0 0 auto";
      itemWrapper.setAttribute("data-embed-item-id", item.id || item.contentRef || "unknown");
      scrollContainer.appendChild(itemWrapper);
      await this.mountNotebookPreview(item, itemWrapper);
    }

    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
  }

  /**
   * Downloads all code files from a code group as a zip
   * Resolves each embed, extracts code content, and creates a zip download
   */
  private async downloadAllCodeFiles(
    items: EmbedNodeAttributes[],
  ): Promise<void> {
    console.debug(
      "[GroupRenderer] Downloading all code files from group:",
      items.length,
    );

    const codeFiles: CodeFileData[] = [];

    for (const item of items) {
      try {
        // Resolve content for this code item
        const embedId = item.contentRef?.startsWith("embed:")
          ? item.contentRef.replace("embed:", "")
          : "";

        let decodedContent: DecodedEmbedContent | null = null;

        if (embedId) {
          const embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
          decodedContent = embedData?.content
            ? await decodeToonContent(embedData.content)
            : null;
        }

        // Get code content - for preview embeds use item.code, for real embeds use decodedContent
        let codeContent = "";
        if (item.contentRef?.startsWith("preview:")) {
          codeContent = item.code || "";
        } else {
          codeContent = decodedContent?.code || "";
        }

        if (codeContent) {
          codeFiles.push({
            code: codeContent,
            language: decodedContent?.language || item.language || "text",
            filename: decodedContent?.filename || item.filename,
          });
        }
      } catch (error) {
        console.warn(
          "[GroupRenderer] Error loading code embed for download:",
          error,
        );
      }
    }

    if (codeFiles.length > 0) {
      try {
        await downloadCodeFilesAsZip(codeFiles);
        console.debug(
          "[GroupRenderer] Code files download initiated:",
          codeFiles.length,
          "files",
        );
      } catch (error) {
        console.error("[GroupRenderer] Error downloading code files:", error);
      }
    } else {
      console.warn("[GroupRenderer] No code files found to download");
    }
  }

  /**
   * Render document embed group with horizontal scrolling
   * Similar to renderCodeGroup but for document embeds
   */
  private async renderDocsGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
  }): Promise<void> {
    const { baseType, groupDisplayName, items, content } = args;

    // Try incremental update first — avoids destroying existing Svelte components
    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: (item, target) => this.mountDocsPreview(item, target),
    });
    if (updated) return;

    // Full re-render (first render or structural change)

    // Cleanup any mounted components inside this node before re-rendering
    this.unmountMountedComponentsInSubtree(content);

    // Build group DOM
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;

    const header = document.createElement("div");
    header.className = "group-header";
    header.textContent = groupDisplayName;

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    for (const item of items) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      // Ensure items keep their intrinsic (fixed) preview size within the horizontal scroll container
      itemWrapper.style.flex = "0 0 auto";
      // Tag each item wrapper with its ID for incremental updates
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );

      scrollContainer.appendChild(itemWrapper);

      await this.mountDocsPreview(item, itemWrapper);
    }

    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
  }

  /**
   * Mount DocsEmbedPreview component for a single document embed item
   */
  private async mountDocsPreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
  ): Promise<void> {
    // Resolve content for this document item
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";
    const previewId = item.contentRef?.startsWith("preview:")
      ? item.contentRef.replace("preview:docs-doc:", "")
      : "";

    let embedData: EmbedData | null = null;
    let decodedContent: DecodedEmbedContent | null = null;

    if (embedId) {
      try {
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        decodedContent = embedData?.content
          ? await decodeToonContent(embedData.content)
          : null;
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading document embed for group item:",
          error,
        );
      }
    }

    // Use decoded content if available, otherwise fall back to item attributes
    const htmlContent =
      decodedContent?.html ||
      decodedContent?.code ||
      item.code ||
      docxModelToHtml(decodedContent?.docx_model);
    const title = decodedContent?.title || item.title;
    const filename = decodedContent?.filename || item.filename;
    const wordCount = decodedContent?.word_count || item.wordCount || 0;

    // Determine status
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";
    const taskId = decodedContent?.task_id;

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    const handleFullscreen = () => {
      const fullscreenContent =
        decodedContent ||
        (htmlContent
          ? {
              html: htmlContent,
              code: htmlContent,
              title,
              filename,
              word_count: wordCount,
            }
          : null);
      this.openFullscreen(item, embedData, fullscreenContent);
    };

    try {
      const component = mount(DocsEmbedPreview, {
        target,
        props: {
          id: embedId || previewId || item.id || "",
          title,
          filename,
          wordCount,
          status,
          taskId,
          isMobile: false,
          onFullscreen: handleFullscreen,
          htmlContent,
          needsSignup: needsSignupForLocalPreview(item),
        },
      });
      mountedComponents.set(target, component);
      this.appendLearningModeShortenedNotice(target, decodedContent);

      console.debug(
        "[GroupRenderer] Mounted DocsEmbedPreview component in group:",
        {
          embedId,
          title,
          wordCount,
          status,
        },
      );
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting DocsEmbedPreview component:",
        error,
      );
      // Fallback: render the legacy HTML view
      const fallbackHtml = await this.renderDocItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(target, false);
      target.innerHTML = fallbackHtml;
      this.appendLearningModeShortenedNotice(target, decodedContent);
    }
  }

  /**
   * Mount CodeEmbedPreview component for a single code embed item
   */
  private async mountCodePreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
  ): Promise<void> {
    // Resolve content for this code item
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";
    const previewId = item.contentRef?.startsWith("preview:")
      ? item.contentRef.replace("preview:code:", "")
      : "";

    let embedData: EmbedData | null = null;
    let decodedContent: DecodedEmbedContent | null = null;

    if (embedId) {
      try {
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        decodedContent = embedData?.content
          ? await decodeToonContent(embedData.content)
          : null;
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading code embed for group item:",
          error,
        );
      }
    }

    // Use decoded content if available, otherwise fall back to item attributes
    const language = decodedContent?.language || item.language || "text";
    const filename = decodedContent?.filename || item.filename;
    const lineCount = decodedContent?.lineCount || item.lineCount || 0;

    // For preview embeds (contentRef starts with 'preview:'), get code from item attributes
    // For real embeds, get code from decodedContent
    let codeContent = "";
    if (item.contentRef?.startsWith("preview:")) {
      // Preview embed - code is stored temporarily in item attributes
      codeContent = item.code || "";
      console.debug(
        "[GroupRenderer] mountCodePreview: preview embed code content",
        {
          hasCode: !!item.code,
          codeLength: item.code?.length || 0,
          codePreview: item.code?.substring(0, 100) || "NO CODE",
          itemKeys: Object.keys(item),
          contentRef: item.contentRef,
        },
      );
    } else {
      // Real embed - code comes from decodedContent (loaded from EmbedStore)
      codeContent = decodedContent?.code || "";
    }

    if (this.renderResultsViewCode(language, codeContent, target)) return;

    // Determine status
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";
    const taskId = decodedContent?.task_id;

    // Cleanup any existing mounted component (in case this target is reused)
    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    const handleFullscreen = () => {
      this.openFullscreen(item, embedData, decodedContent);
    };

    try {
      const component = mount(CodeEmbedPreview, {
        target,
        props: {
          id: embedId || previewId || item.id || "",
          chatId: item.sourceChatId,
          language,
          filename,
          lineCount,
          status,
          taskId,
          isMobile: false,
          onFullscreen: handleFullscreen,
          codeContent, // Pass full code content - component handles preview extraction
          codeRunOutput: typeof decodedContent?.code_run_output === "string" ? decodedContent.code_run_output : undefined,
          needsSignup: needsSignupForLocalPreview(item),
          presentationOnly: isLocalCodeDocPreviewRef(item.contentRef),
        },
      });
      mountedComponents.set(target, component);
      this.appendLearningModeShortenedNotice(target, decodedContent);

      console.debug(
        "[GroupRenderer] Mounted CodeEmbedPreview component in group:",
        {
          embedId: embedId || previewId,
          language,
          filename,
          lineCount,
          status,
        },
      );
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting CodeEmbedPreview component:",
        error,
      );
      // Fallback: render the legacy HTML view (better than a blank group item)
      const fallbackHtml = await this.renderCodeItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(target, false);
      target.innerHTML = fallbackHtml;
      this.appendLearningModeShortenedNotice(target, decodedContent);
    }
  }

  private async mountNotebookPreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<void> {
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";
    const previewId = item.contentRef?.startsWith("preview:")
      ? item.contentRef.replace("preview:code-notebook:", "")
      : "";

    let resolvedEmbedData = embedData;
    let resolvedContent = decodedContent;
    if (embedId && !resolvedContent) {
      try {
        resolvedEmbedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        resolvedContent = resolvedEmbedData?.content
          ? await decodeToonContent(resolvedEmbedData.content)
          : null;
      } catch (error) {
        console.error("[GroupRenderer] Error loading notebook embed:", error);
      }
    }

    const normalized = normalizeNotebookContent(resolvedContent ?? item as unknown as Record<string, unknown>);
    const status = (resolvedContent?.status || resolvedEmbedData?.status || item.status || "finished") as "processing" | "finished" | "error" | "cancelled";
    const targetEmbedId = embedId || previewId || item.id || "";
    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    try {
      const component = mount(NotebookEmbedPreview, {
        target,
        props: {
          id: targetEmbedId,
          notebook: normalized.notebook,
          filename: normalized.filename,
          cellCount: normalized.cellCount,
          language: normalized.language,
          sourceVersion: normalized.sourceVersion,
          status,
          taskId: typeof resolvedContent?.task_id === "string" ? resolvedContent.task_id : undefined,
          isMobile: false,
          onFullscreen: () => this.openFullscreen(item, resolvedEmbedData, resolvedContent),
          content: resolvedContent,
        },
      });
      mountedComponents.set(target, component);
      this.appendLearningModeShortenedNotice(target, resolvedContent);
    } catch (error) {
      console.error("[GroupRenderer] Error mounting NotebookEmbedPreview component:", error);
      const fallbackHtml = await this.renderNotebookItem(item, resolvedEmbedData, resolvedContent);
      disposeEmbedTree(target, false);
      target.innerHTML = fallbackHtml;
      this.appendLearningModeShortenedNotice(target, resolvedContent);
    }
  }

  /**
   * Render website embed using Svelte component
   */
  private async renderWebsiteComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    // Use decoded content if available, otherwise fall back to item attributes
    const websiteUrl = decodedContent?.url || item.url;
    const websiteTitle = decodedContent?.title || item.title;
    const websiteDescription = decodedContent?.description || item.description;
    const favicon =
      decodedContent?.meta_url_favicon ||
      decodedContent?.favicon ||
      item.favicon;
    const image =
      searchResultImageUrl(decodedContent) || searchResultImageUrl(item);

    // Determine status.
    // When embed data has been successfully decoded (e.g. metadata fetched by
    // urlMetadataService), override the node's "processing" status to "finished"
    // so the preview renders the full card (image, description) instead of just
    // the hostname. In compose mode, embedParsing.ts sets status="processing"
    // for all write-mode embeds, but by the time GroupRenderer runs, the data
    // is already available in EmbedStore.
    const hasResolvedData =
      decodedContent && (decodedContent.url || decodedContent.title);
    const status = hasResolvedData
      ? "finished"
      : item.status || (websiteUrl ? "finished" : "processing");

    // Get embed ID
    const embedId = item.contentRef?.replace("embed:", "") || "";

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Mount the Svelte component
    try {
      // Create a handler for fullscreen that receives metadata from preview
      // The preview passes its effective values (props or fetched from preview server)
      // so fullscreen can display the same data without re-fetching
      const handleFullscreen = (metadata?: {
        title?: string;
        description?: string;
        favicon?: string;
        image?: string;
      }) => {
        // Merge preview's fetched metadata with decoded content
        // Preview metadata takes priority since it may have been fetched fresh
        const enrichedContent = {
          ...decodedContent,
          // Override with preview's fetched metadata if provided
          title: metadata?.title || decodedContent?.title,
          description: metadata?.description || decodedContent?.description,
          favicon:
            metadata?.favicon ||
            decodedContent?.meta_url_favicon ||
            decodedContent?.favicon,
          image:
            metadata?.image ||
            searchResultImageUrl(decodedContent) ||
            searchResultImageUrl(item),
        };

        console.debug(
          "[GroupRenderer] Opening website fullscreen with metadata from preview:",
          {
            hasPreviewTitle: !!metadata?.title,
            hasPreviewDescription: !!metadata?.description,
            hasPreviewImage: !!metadata?.image,
          },
        );

        this.openFullscreen(item, embedData, enrichedContent);
      };

      const component = mount(WebsiteEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          url: websiteUrl || "",
          title: websiteTitle,
          description: websiteDescription,
          favicon: favicon,
          image: image,
          status: status as "processing" | "finished" | "error",
          isMobile: false, // Default to desktop in message view
          onFullscreen: handleFullscreen,
        },
      });

      // Store reference for cleanup
      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted WebsiteEmbedPreview component:", {
        embedId,
        url: websiteUrl?.substring(0, 50) + "...",
        status,
        hasTitle: !!websiteTitle,
        hasImage: !!image,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting WebsiteEmbedPreview component:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderWebsiteItemHTML(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /** Render GitHub repository embed using Svelte component. */
  private async renderCodeRepoComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || "";
    const hasResolvedData = decodedContent && (decodedContent.url || decodedContent.full_name);
    const status = hasResolvedData ? "finished" : item.status || "processing";

    disposeEmbedTree(content, false);

    content.innerHTML = "";
    try {
      const handleFullscreen = () => this.openFullscreen(item, embedData, decodedContent);
      const component = mount(CodeRepoEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          url: decodedContent?.url || item.url || "",
          fullName: decodedContent?.full_name,
          name: decodedContent?.name,
          ownerLogin: decodedContent?.owner_login,
          ownerAvatarUrl: decodedContent?.owner_avatar_url,
          description: decodedContent?.description,
          primaryLanguage: decodedContent?.primary_language,
          licenseName: decodedContent?.license_name,
          licenseSpdxId: decodedContent?.license_spdx_id,
          stars: decodedContent?.stars,
          forks: decodedContent?.forks,
          openIssues: decodedContent?.open_issues,
          updatedAt: decodedContent?.updated_at,
          status: status as "processing" | "finished" | "error" | "cancelled",
          isMobile: false,
          onFullscreen: handleFullscreen,
        },
      });
      mountedComponents.set(content, component);
    } catch (error) {
      console.error("[GroupRenderer] Error mounting CodeRepoEmbedPreview component:", error);
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderCodeRepoItem(item, embedData, decodedContent);
    }
  }

  private async renderCodeRepoItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const fullName = decodedContent?.full_name || item.title || "GitHub repository";
    const description = decodedContent?.description || "";
    const embedId = item.contentRef?.replace("embed:", "") || "";
    return `
      <div class="embed-unified-container" data-embed-type="code-repo" data-embed-id="${embedId}">
        <div class="embed-app-icon code"><span class="icon icon_code"></span></div>
        <div class="embed-text-content">
          <div class="embed-text-line">${fullName}</div>
          ${description ? `<div class="embed-text-line">${description}</div>` : ""}
        </div>
      </div>
    `;
  }

  /**
   * Fallback HTML rendering for websites (used when Svelte mount fails)
   */
  private async renderWebsiteItemHTML(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const _isProcessing = item.status === "processing";

    // Use decoded content if available, otherwise fall back to item attributes
    const websiteUrl = decodedContent?.url || item.url;
    const websiteTitle = decodedContent?.title || item.title;
    const websiteDescription = decodedContent?.description || item.description;
    const favicon =
      decodedContent?.meta_url_favicon ||
      decodedContent?.favicon ||
      item.favicon;
    const image =
      searchResultImageUrl(decodedContent) || searchResultImageUrl(item);

    const hasMetadata = websiteTitle || websiteDescription;

    if (hasMetadata && websiteUrl) {
      // SUCCESS STATE: Full design with metadata
      const displayTitle = websiteTitle || new URL(websiteUrl).hostname;
      const displayDescription = websiteDescription || "";
      const faviconUrl = favicon || proxyFavicon(websiteUrl);
      const imageUrl = image ? proxyImage(image, MAX_WIDTH_PREVIEW_THUMBNAIL) : null;

      // Add click handler for fullscreen
      const embedId = item.contentRef?.replace("embed:", "") || "";

      // Create a wrapper that will have the click handler attached
      const containerId = `embed-${embedId || Math.random().toString(36).substr(2, 9)}`;

      return `
        <div class="embed-unified-container" 
             data-embed-type="web-website" 
             data-embed-id="${embedId}"
             id="${containerId}"
             style="${embedId ? "cursor: pointer;" : ""}">
          <div class="embed-app-icon web">
            <span class="icon icon_web"></span>
          </div>
          <div class="embed-text-content">
            <div class="embed-favicon" style="background-image: url('${faviconUrl}')"></div>
            <div class="embed-text-line">${displayTitle}</div>
            <div class="embed-text-line">${new URL(websiteUrl).hostname}</div>
          </div>
          <div class="embed-extended-preview">
            <div class="website-preview">
              ${imageUrl ? `<img class="og-image" src="${imageUrl}" alt="Website preview" loading="lazy" onerror="this.style.display='none'" />` : ""}
              <div class="og-description">${displayDescription}</div>
            </div>
          </div>
        </div>
      `;
    } else {
      // FAILED STATE: Simple URL display
      const urlObj = websiteUrl ? new URL(websiteUrl) : null;
      const domain = urlObj ? urlObj.hostname : "Invalid URL";
      const path = urlObj ? urlObj.pathname + urlObj.search + urlObj.hash : "";
      const displayPath = path === "/" ? "" : path;

      return `
        <div class="embed-app-icon web">
          <span class="icon icon_web"></span>
        </div>
        <div class="embed-text-content">
          <div class="embed-text-line">${domain}</div>
          ${displayPath ? `<div class="embed-text-line">${displayPath}</div>` : ""}
        </div>
      `;
    }
  }

  /**
   * Legacy method for HTML rendering (kept for grouped items)
   */
  private async renderWebsiteItem(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    return this.renderWebsiteItemHTML(item, embedData, decodedContent);
  }

  /**
   * Render video embed using Svelte component
   */
  private async renderVideoComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    // Use decoded content if available, otherwise fall back to item attributes
    const videoUrl = decodedContent?.url || item.url;
    const videoTitle = decodedContent?.title || item.title;

    // Determine status
    const status = item.status || (videoUrl ? "finished" : "processing");

    // Get embed ID
    const embedId = item.contentRef?.replace("embed:", "") || "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Mount the Svelte component
    try {
      // Create a handler for fullscreen that receives metadata from VideoEmbedPreview
      // The preview passes its effective values (props or fetched from preview server)
      // so fullscreen can display the same data without re-fetching
      // VideoMetadata uses camelCase, but we convert to snake_case for backend TOON format
      const handleFullscreen = (metadata?: {
        videoId?: string;
        title?: string;
        description?: string;
        channelName?: string;
        channelId?: string;
        thumbnailUrl?: string;
        duration?: { totalSeconds: number; formatted: string };
        viewCount?: number;
        likeCount?: number;
        publishedAt?: string;
      }) => {
        // Merge preview's fetched metadata with decoded content
        // Convert VideoMetadata camelCase to backend TOON snake_case format
        // Extract thumbnail URL from various formats:
        // - metadata?.thumbnailUrl: string from preview server
        // - decodedContent?.thumbnail: TOON preserves as object {"original": "..."} or string
        // - decodedContent?.thumbnail_original: TOON-flattened (edge case)
        const thumbObj = decodedContent?.thumbnail;
        const thumbnailUrl =
          metadata?.thumbnailUrl ||
          (typeof thumbObj === "string" ? thumbObj : undefined) ||
          decodedContent?.thumbnail_original ||
          (typeof thumbObj === "object" && thumbObj != null
            ? (thumbObj as Record<string, unknown>).original
            : undefined) ||
          undefined;

        const enrichedContent = {
          ...decodedContent,
          // Override with preview's fetched metadata if provided (maps to backend format)
          // Also map camelCase TOON fields to snake_case that ActiveChat expects
          video_id: metadata?.videoId || decodedContent?.video_id,
          title: metadata?.title || decodedContent?.title,
          description: metadata?.description || decodedContent?.description,
          channel_name:
            metadata?.channelName ||
            decodedContent?.channel_name ||
            decodedContent?.channelTitle,
          channel_id:
            metadata?.channelId ||
            decodedContent?.channel_id ||
            decodedContent?.channelId,
          thumbnail: thumbnailUrl,
          duration_seconds:
            metadata?.duration?.totalSeconds ||
            decodedContent?.duration_seconds,
          duration_formatted:
            metadata?.duration?.formatted ||
            decodedContent?.duration_formatted,
          view_count:
            metadata?.viewCount ||
            decodedContent?.view_count ||
            decodedContent?.viewCount,
          like_count:
            metadata?.likeCount ||
            decodedContent?.like_count ||
            decodedContent?.likeCount,
          published_at:
            metadata?.publishedAt ||
            decodedContent?.published_at ||
            decodedContent?.publishedAt,
        };

        console.debug(
          "[GroupRenderer] Opening video fullscreen with metadata from preview:",
          {
            hasPreviewTitle: !!metadata?.title,
            hasPreviewChannel: !!metadata?.channelName,
            hasPreviewThumbnail: !!metadata?.thumbnailUrl,
            hasPreviewDuration: !!metadata?.duration,
          },
        );

        this.openFullscreen(item, embedData, enrichedContent);
      };

      const component = mount(VideoEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          url: videoUrl || "",
          title: videoTitle,
          status: status as "processing" | "finished" | "error",
          isMobile: false, // Default to desktop in message view
          onFullscreen: handleFullscreen,
          // Pass metadata from decodedContent (loaded from IndexedDB embed store)
          // Handle both snake_case (enriched by GroupRenderer) and camelCase (raw TOON) field names
          channelName: decodedContent?.channel_name || decodedContent?.channelTitle,
          channelId: decodedContent?.channel_id || decodedContent?.channelId,
          channelThumbnail: decodedContent?.channel_thumbnail || (typeof decodedContent?.meta_url === 'object' && decodedContent?.meta_url != null ? (decodedContent.meta_url as Record<string, unknown>).profile_image as string | undefined : undefined) || decodedContent?.meta_url_profile_image,
          thumbnail: (typeof decodedContent?.thumbnail === 'string' ? decodedContent.thumbnail : undefined) || decodedContent?.thumbnail_original || (typeof decodedContent?.thumbnail === 'object' && decodedContent?.thumbnail != null ? (decodedContent.thumbnail as Record<string, unknown>).original as string | undefined : undefined),
          durationSeconds: decodedContent?.duration_seconds,
          durationFormatted: decodedContent?.duration_formatted,
          viewCount: decodedContent?.view_count ?? decodedContent?.viewCount,
          likeCount: decodedContent?.like_count ?? decodedContent?.likeCount,
          publishedAt: decodedContent?.published_at ?? decodedContent?.publishedAt,
          videoId: decodedContent?.video_id,
        },
      });

      // Store reference for cleanup
      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted VideoEmbedPreview component:", {
        embedId,
        url: videoUrl?.substring(0, 50) + "...",
        status,
        hasTitle: !!videoTitle,
        hasChannelThumbnail: !!decodedContent?.channel_thumbnail,
        hasDuration: !!decodedContent?.duration_formatted,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting VideoEmbedPreview component:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderVideoItemHTML(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Fallback HTML rendering for videos (used when Svelte mount fails)
   */
  private async renderVideoItemHTML(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    return this.renderVideoItem(item, embedData, decodedContent);
  }

  /**
   * Render code embed using Svelte component
   * Uses CodeEmbedPreview for consistent sizing (300x200px desktop, 150x290px mobile)
   */
  /** Older saved protocol blocks can arrive as code embeds. Never show code chrome. */
  private renderResultsViewCode(language: string, code: string, target: HTMLElement): boolean {
    if (!isResultsViewLanguage(language)) return false;
    const existing = mountedComponents.get(target);
    if (existing) unmount(existing);
    disposeEmbedTree(target, false);
    target.innerHTML = "";
    const descriptor = parseEmbedsMapViewBlock(code);
    const component = mount(EmbedsMapView, { target, props: {
      id: descriptor.id,
      title: descriptor.title || "Results view",
      embedRefs: descriptor.mapEmbedRefs || [],
      sourceRefs: descriptor.mapSourceRefs || [],
      highlightRefs: descriptor.mapHighlightRefs || [],
    }});
    mountedComponents.set(target, component);
    return true;
  }

  private async renderCodeComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    // Use decoded content if available, otherwise fall back to item attributes
    const language = decodedContent?.language || item.language || "text";
    const filename = decodedContent?.filename || item.filename;
    const lineCount = decodedContent?.lineCount || item.lineCount || 0;

    // For preview embeds (contentRef starts with 'preview:'), get code from item attributes
    // For real embeds, get code from decodedContent
    let codeContent = "";
    if (item.contentRef?.startsWith("preview:")) {
      // Preview embed - code is stored temporarily in item attributes
      codeContent = item.code || "";
      console.debug(
        "[GroupRenderer] Rendering preview code embed with inline code content",
      );
    } else {
      // Real embed - code comes from decodedContent (loaded from EmbedStore)
      codeContent = decodedContent?.code || "";
    }

    if (this.renderResultsViewCode(language, codeContent, content)) return;

    if (normalizedLanguage(language) === INTERACTIVE_QUESTION_LANGUAGE) {
      const payload = parseInteractiveQuestionPayloadCandidate(decodedContent?.code) ||
        parseInteractiveQuestionPayloadCandidate(decodedContent?.content) ||
        parseInteractiveQuestionPayloadCandidate(decodedContent?.payload) ||
        parseInteractiveQuestionPayloadCandidate(item.code) ||
        parseInteractiveQuestionPayloadCandidate(decodedContent);

      if (payload) {
        this.renderInteractiveQuestionComponent(payload, content, item.sourceChatId);
        return;
      }

      console.warn(
        "[GroupRenderer] interactive_question code embed did not contain a valid question payload; falling back to code preview",
        { embedId: item.id, contentRef: item.contentRef },
      );
    }

    // Determine status
    const status = item.status || "finished";

    // Get embed ID (remove prefixes for preview embeds)
    const embedId =
      item.contentRef?.replace("embed:", "")?.replace("preview:code:", "") ||
      item.id ||
      "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Mount the Svelte component
    try {
      // Create a handler for fullscreen that dispatches the event
      const handleFullscreen = () => {
        this.openFullscreen(item, embedData, decodedContent);
      };

      const component = mount(CodeEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          chatId: item.sourceChatId,
          language,
          filename,
          lineCount,
          status: status as "processing" | "finished" | "error",
          isMobile: false, // Default to desktop in message view
          onFullscreen: handleFullscreen,
          codeContent, // Pass full code content - component handles preview extraction
          codeRunOutput: typeof decodedContent?.code_run_output === "string" ? decodedContent.code_run_output : undefined,
          presentationOnly: isLocalCodeDocPreviewRef(item.contentRef),
        },
      });

      // Store reference for cleanup
      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted CodeEmbedPreview component:", {
        embedId,
        language,
        filename,
        lineCount,
        status,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting CodeEmbedPreview component:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderCodeItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  private renderInteractiveQuestionComponent(
    payload: InteractiveQuestionPayload,
    content: HTMLElement,
    sourceChatId?: string,
  ): void {
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    disposeEmbedTree(content, false);

    content.innerHTML = "";
    const component = mount(InteractiveQuestionContainer, {
      target: content,
      props: {
        payload,
        chatId: sourceChatId ?? "",
      },
    });
    mountedComponents.set(content, component);
  }

  private async renderNotebookComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    await this.mountNotebookPreview(item, content, embedData, decodedContent);
  }

  /**
   * Render generated application embed using the Svelte preview component.
   */
  private async renderApplicationComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId =
      item.contentRef
        ?.replace("embed:", "")
        ?.replace("preview:docs-doc:", "") ||
      item.id ||
      "";
    const status = item.status === "cancelled" ? "error" : embedData?.status || decodedContent?.status || item.status || "finished";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    disposeEmbedTree(content, false);

    content.innerHTML = "";

    try {
      const handleFullscreen = () => {
        const fullscreenContent = decodedContent || {
          name: item.title,
          status,
        };
        this.openFullscreen(item, embedData, fullscreenContent);
      };

      const component = mount(ApplicationEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          name: decodedContent?.name || item.title,
          framework: decodedContent?.framework,
          runtime: decodedContent?.runtime,
          file_refs: Array.isArray(decodedContent?.file_refs)
            ? decodedContent.file_refs
            : [],
          entrypoints: Array.isArray(decodedContent?.entrypoints)
            ? decodedContent.entrypoints
            : [],
          latest_screenshot_url: decodedContent?.latest_screenshot_url,
          latest_screenshot: decodedContent?.latest_screenshot,
          status: status as "processing" | "finished" | "error",
          taskId: decodedContent?.task_id,
          chatId: item.sourceChatId,
          projectSource: applicationProjectSource(decodedContent),
          isMobile: false,
          onFullscreen: handleFullscreen,
        },
      });

      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted ApplicationEmbedPreview component:", {
        embedId,
        name: decodedContent?.name || item.title,
        status,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting ApplicationEmbedPreview component:",
        error,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderApplicationItem(
        item,
        embedData,
        decodedContent,
      );
    }
  }

  /**
   * Render document embed using Svelte component
   * Uses DocsEmbedPreview for consistent sizing (300x200px desktop, 150x290px mobile)
   */
  private async renderDocsComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    // Use decoded content if available, otherwise fall back to item attributes
    const htmlContent =
      decodedContent?.html ||
      decodedContent?.code ||
      item.code ||
      docxModelToHtml(decodedContent?.docx_model);
    const title = decodedContent?.title || item.title;
    const filename = decodedContent?.filename || item.filename;
    const wordCount = decodedContent?.word_count || item.wordCount || 0;

    // Determine status
    const status = item.status || (htmlContent ? "finished" : "processing");

    // Get embed ID
    const embedId =
      item.contentRef
        ?.replace("embed:", "")
        ?.replace("preview:docs-doc:", "") ||
      item.id ||
      "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Mount the Svelte component
    try {
      const handleFullscreen = () => {
        const fullscreenContent =
          decodedContent ||
          (htmlContent
            ? {
                html: htmlContent,
                code: htmlContent,
                title,
                filename,
                word_count: wordCount,
              }
            : null);
        this.openFullscreen(item, embedData, fullscreenContent);
      };

      const component = mount(DocsEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title,
          filename,
          wordCount,
          status: status as "processing" | "finished" | "error",
          isMobile: false,
          onFullscreen: handleFullscreen,
          htmlContent,
          needsSignup: needsSignupForLocalPreview(item),
        },
      });

      // Store reference for cleanup
      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted DocsEmbedPreview component:", {
        embedId,
        title,
        wordCount,
        status,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting DocsEmbedPreview component:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderDocItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Render sheet embed using Svelte component
   * Uses SheetEmbedPreview for consistent sizing (300x200px desktop, 150x290px mobile)
   */
  private async renderSheetComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    // Use decoded content if available, otherwise fall back to item attributes.
    // The TOON content from the backend uses field names: title, table, row_count, col_count.
    const title = decodedContent?.title || item.title;
    const rowCount =
      decodedContent?.row_count || decodedContent?.rows || item.rows || 0;
    const colCount =
      decodedContent?.col_count || decodedContent?.cols || item.cols || 0;

    // Get table content (raw markdown) from decoded TOON content or item attributes.
    // Real embeds (embed: ref) → table content from EmbedStore via decodedContent.
    // Legacy ephemeral refs (stream:/preview:) → fallback to item.code attribute.
    const tableContent =
      decodedContent?.table || decodedContent?.code || item.code || "";

    // Determine status
    const status = item.status || (tableContent ? "finished" : "processing");

    // Get embed ID
    const embedId =
      item.contentRef
        ?.replace("embed:", "")
        ?.replace("preview:sheets-sheet:", "")
        ?.replace("stream:", "") ||
      item.id ||
      "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }

    // Clear the content element
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Mount the Svelte component
    try {
      const handleFullscreen = () => {
        // For preview/stream embeds, construct synthetic decodedContent
        // so fullscreen has the table data without hitting EmbedStore
        const fullscreenContent =
          decodedContent ||
          (tableContent
            ? { code: tableContent, title, rows: rowCount, cols: colCount }
            : null);
        this.openFullscreen(item, embedData, fullscreenContent);
      };

      const component = mount(SheetEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title,
          rowCount,
          colCount,
          status: status as "processing" | "finished" | "error",
          isMobile: false,
          onFullscreen: handleFullscreen,
          tableContent,
          needsSignup: needsSignupForLocalPreview(item),
        },
      });

      // Store reference for cleanup
      mountedComponents.set(content, component);

      console.debug("[GroupRenderer] Mounted SheetEmbedPreview component:", {
        embedId,
        title,
        rowCount,
        colCount,
        status,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting SheetEmbedPreview component:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderSheetItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Render sheet embed group with horizontal scrolling
   * Similar to renderDocsGroup but for sheet embeds
   */
  private async renderSheetGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
  }): Promise<void> {
    const { baseType, groupDisplayName, items, content } = args;

    // Try incremental update first — avoids destroying existing Svelte components
    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: (item, target) => this.mountSheetPreview(item, target),
    });
    if (updated) return;

    // Full re-render (first render or structural change)

    // Cleanup any mounted components inside this node before re-rendering
    this.unmountMountedComponentsInSubtree(content);

    // Build group DOM
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;

    const header = document.createElement("div");
    header.className = "group-header";
    header.textContent = groupDisplayName;

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    for (const item of items) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      itemWrapper.style.flex = "0 0 auto";
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );

      scrollContainer.appendChild(itemWrapper);

      await this.mountSheetPreview(item, itemWrapper);
    }

    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
  }

  /**
   * Mount SheetEmbedPreview component for a single sheet embed item
   */
  private async mountSheetPreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
  ): Promise<void> {
    // Resolve content for this sheet item
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";
    const previewId = item.contentRef?.startsWith("preview:")
      ? item.contentRef.replace("preview:sheets-sheet:", "")
      : "";

    let embedData: EmbedData | null = null;
    let decodedContent: DecodedEmbedContent | null = null;

    if (embedId) {
      try {
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        decodedContent = embedData?.content
          ? await decodeToonContent(embedData.content)
          : null;
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading sheet embed for group item:",
          error,
        );
      }
    }

    // Use decoded content if available, otherwise fall back to item attributes
    const title = decodedContent?.title || item.title;
    const rowCount = decodedContent?.rows || item.rows || 0;
    const colCount = decodedContent?.cols || item.cols || 0;

    // For preview/stream embeds, get content from item attributes (code attr).
    // stream: refs are used after reload — content lives in item.code.
    let tableContent = "";
    if (
      item.contentRef?.startsWith("preview:") ||
      item.contentRef?.startsWith("stream:")
    ) {
      tableContent = item.code || "";
    } else {
      tableContent =
        decodedContent?.code || decodedContent?.table || item.code || "";
    }

    // Determine status
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";
    const taskId = decodedContent?.task_id;

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    const handleFullscreen = () => {
      // For preview/stream embeds, construct synthetic decodedContent
      // so fullscreen has the table data without hitting EmbedStore
      const fullscreenContent =
        decodedContent ||
        (tableContent
          ? { code: tableContent, title, rows: rowCount, cols: colCount }
          : null);
      this.openFullscreen(item, embedData, fullscreenContent);
    };

    try {
      const component = mount(SheetEmbedPreview, {
        target,
        props: {
          id: embedId || previewId || item.id || "",
          title,
          rowCount,
          colCount,
          status,
          taskId,
          isMobile: false,
          onFullscreen: handleFullscreen,
          tableContent,
          needsSignup: needsSignupForLocalPreview(item),
        },
      });
      mountedComponents.set(target, component);
      this.appendLearningModeShortenedNotice(target, decodedContent);

      console.debug(
        "[GroupRenderer] Mounted SheetEmbedPreview component in group:",
        {
          embedId: embedId || previewId,
          title,
          rowCount,
          colCount,
          status,
        },
      );
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting SheetEmbedPreview in group:",
        error,
      );
      // Fallback to HTML rendering
      const fallbackHtml = await this.renderSheetItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(target, false);
      target.innerHTML = fallbackHtml;
      this.appendLearningModeShortenedNotice(target, decodedContent);
    }
  }

  private async renderVideoItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    _decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const _isProcessing = item.status === "processing";
    const videoUrl = item.url;

    // Extract video ID for YouTube URLs
    let videoId = "";
    let videoTitle = item.title || "";
    let thumbnailUrl = "";

    if (videoUrl) {
      // YouTube URL patterns
      const youtubeMatch = videoUrl.match(
        /(?:youtube\.com\/watch\?v=|youtu\.be\/)([^&\n?#]+)/,
      );
      if (youtubeMatch) {
        videoId = youtubeMatch[1];
        thumbnailUrl = `https://img.youtube.com/vi/${videoId}/maxresdefault.jpg`;
        if (!videoTitle) {
          videoTitle = "YouTube Video";
        }
      }
    }

    if (videoId && thumbnailUrl) {
      // SUCCESS STATE: Video with thumbnail
      return `
        <div class="embed-app-icon videos">
          <span class="icon icon_video"></span>
        </div>
        <div class="embed-text-content">
          <div class="embed-text-line">${videoTitle}</div>
          <div class="embed-text-line">YouTube</div>
        </div>
        <div class="embed-extended-preview">
          <div class="video-preview">
            <img class="video-thumbnail" src="${thumbnailUrl}" alt="Video thumbnail" loading="lazy" 
                onerror="this.style.display='none'" />
            <div class="video-play-button">▶</div>
          </div>
        </div>
      `;
    } else {
      // FAILED STATE: Simple URL display
      const urlObj = videoUrl ? new URL(videoUrl) : null;
      const domain = urlObj ? urlObj.hostname : "Invalid URL";
      const path = urlObj ? urlObj.pathname + urlObj.search + urlObj.hash : "";
      const displayPath = path === "/" ? "" : path;

      return `
        <div class="embed-app-icon videos">
          <span class="icon icon_video"></span>
        </div>
        <div class="embed-text-content">
          <div class="embed-text-line">${domain}</div>
          ${displayPath ? `<div class="embed-text-line">${displayPath}</div>` : ""}
        </div>
      `;
    }
  }

  private async renderCodeItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    _decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const language = item.language || "text";
    const filename = item.filename || `code.${language}`;
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon code">
        <span class="icon icon_code"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${filename}</div>
        <div class="embed-text-line">${item.lineCount || 0} lines, ${language}</div>
      </div>
      <div class="embed-extended-preview">
        <div class="code-preview">
          <div class="code-snippet">// Code preview would be rendered here</div>
        </div>
      </div>
    `;
  }

  private async renderNotebookItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const normalized = normalizeNotebookContent(decodedContent ?? item as unknown as Record<string, unknown>);
    const title = escapeHtml(notebookTitle(normalized));
    const firstCell = normalized.notebook?.cells.find((cell) => sourceToText(cell.source).trim());
    const preview = escapeHtml(sourceToText(firstCell?.source).trim().split("\n").slice(0, 3).join("\n"));
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon code">
        <span class="icon icon_code"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${title}</div>
        <div class="embed-text-line">${normalized.cellCount} cells, Notebook</div>
      </div>
      <div class="embed-extended-preview">
        <div class="code-preview">
          <div class="code-snippet">${preview || "Notebook preview"}</div>
        </div>
      </div>
    `;
  }

  private async renderApplicationItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const name = decodedContent?.name || item.title || "Application";
    const fileCount = Array.isArray(decodedContent?.file_refs)
      ? decodedContent.file_refs.length
      : 0;
    const framework = decodedContent?.framework || "Application preview";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon code">
        <span class="icon icon_code"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${name}</div>
        <div class="embed-text-line">${fileCount} files, ${framework}</div>
      </div>
      <div class="embed-extended-preview">
        <div class="code-preview">
          <div class="code-snippet">Application preview</div>
        </div>
      </div>
    `;
  }

  private async renderDocItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    _decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = item.title || "Document";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon docs">
        <span class="icon icon_document"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${title}</div>
        <div class="embed-text-line">${item.wordCount || 0} words</div>
      </div>
      <div class="embed-extended-preview">
        <div class="doc-preview">
          <div class="doc-content">Document content preview would be rendered here</div>
        </div>
      </div>
    `;
  }

  private async renderSheetItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    _decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = item.title || "Spreadsheet";
    const rows = item.rows || 0;
    const cols = item.cols || 0;
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon sheets">
        <span class="icon icon_table"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${title}</div>
        <div class="embed-text-line">${item.cellCount || 0} cells, ${rows}×${cols}</div>
      </div>
      <div class="embed-extended-preview">
        <div class="sheet-preview">
          <div class="sheet-table">Spreadsheet preview would be rendered here</div>
        </div>
      </div>
    `;
  }

  // =========================================================================
  // Mail embed rendering — individual + group + mount
  // =========================================================================

  /**
   * Render a single mail embed using MailEmbedPreview Svelte component.
   */
  private async renderMailComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const receiver = decodedContent?.receiver || item.receiver || "";
    const subject = decodedContent?.subject || item.subject || "";
    const mailContent = decodedContent?.content || item.content || "";
    const footer = decodedContent?.footer || item.footer || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "processing") as "processing" | "finished" | "error" | "cancelled";
    const taskId = decodedContent?.task_id;

    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    try {
      const handleFullscreen = () => {
        this.openFullscreen(item, embedData, decodedContent);
      };

      const component = mount(MailEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          receiver,
          subject,
          content: mailContent,
          footer,
          status,
          taskId,
          isMobile: false,
          onFullscreen: handleFullscreen,
          needsSignup: needsSignupForLocalPreview(item),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted MailEmbedPreview component:", {
        embedId,
        subject,
        status,
      });
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting MailEmbedPreview component:",
        error,
      );
      const fallbackHtml = await this.renderMailItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Render a group of mail embeds using MailEmbedPreview for each item.
   */
  private async renderMailGroup(args: {
    baseType: string;
    groupDisplayName: string;
    items: EmbedNodeAttributes[];
    content: HTMLElement;
  }): Promise<void> {
    const { baseType, groupDisplayName, items, content } = args;

    const updated = await this.tryIncrementalGroupUpdate({
      baseType,
      groupDisplayName,
      items,
      content,
      mountFn: (item, target) => this.mountMailPreview(item, target),
    });
    if (updated) return;

    this.unmountMountedComponentsInSubtree(content);
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    const groupWrapper = document.createElement("div");
    groupWrapper.className = `${baseType}-preview-group`;
    groupWrapper.dataset.embedGroupBaseType = baseType;

    const header = document.createElement("div");
    header.className = "group-header";
    header.textContent = groupDisplayName;

    const scrollContainer = document.createElement("div");
    scrollContainer.className = "group-scroll-container";

    groupWrapper.appendChild(header);
    groupWrapper.appendChild(scrollContainer);
    content.appendChild(groupWrapper);

    for (const item of items) {
      const itemWrapper = document.createElement("div");
      itemWrapper.className = "embed-group-item";
      itemWrapper.dataset.embedType = baseType;
      itemWrapper.style.flex = "0 0 auto";
      itemWrapper.setAttribute(
        "data-embed-item-id",
        item.id || item.contentRef || "unknown",
      );
      scrollContainer.appendChild(itemWrapper);
      await this.mountMailPreview(item, itemWrapper);
    }

    this.syncGroupScrollIndicator(groupWrapper, scrollContainer);
  }

  /**
   * Mount MailEmbedPreview component for a single mail embed item (in groups).
   */
  private async mountMailPreview(
    item: EmbedNodeAttributes,
    target: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.startsWith("embed:")
      ? item.contentRef.replace("embed:", "")
      : "";

    let embedData: EmbedData | null = null;
    let decodedContent: DecodedEmbedContent | null = null;

    if (embedId) {
      try {
        embedData = await resolveEmbed(embedId, { chatId: item.sourceChatId });
        decodedContent = embedData?.content
          ? await decodeToonContent(embedData.content)
          : null;
      } catch (error) {
        console.error(
          "[GroupRenderer] Error loading mail embed for group item:",
          error,
        );
      }
    }

    const receiver = decodedContent?.receiver || item.receiver || "";
    const subject = decodedContent?.subject || item.subject || "";
    const mailContent = decodedContent?.content || item.content || "";
    const footer = decodedContent?.footer || item.footer || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error" | "cancelled";
    const taskId = decodedContent?.task_id;

    const existingComponent = mountedComponents.get(target);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(target, false);
    target.innerHTML = "";

    const handleFullscreen = () => {
      this.openFullscreen(item, embedData, decodedContent);
    };

    try {
      const component = mount(MailEmbedPreview, {
        target,
        props: {
          id: embedId || item.id || "",
          receiver,
          subject,
          content: mailContent,
          footer,
          status,
          taskId,
          isMobile: false,
          onFullscreen: handleFullscreen,
        },
      });
      mountedComponents.set(target, component);

      console.debug(
        "[GroupRenderer] Mounted MailEmbedPreview component in group:",
        {
          embedId,
          subject,
          status,
        },
      );
    } catch (error) {
      console.error(
        "[GroupRenderer] Error mounting MailEmbedPreview in group:",
        error,
      );
      disposeEmbedTree(target, false);
      target.innerHTML = `<div style="padding:8px;font-size:12px;color:var(--color-grey-50)">Mail embed unavailable</div>`;
    }
  }

  /**
   * Render a mail item as HTML fallback (for renderItemContent switch).
   */
  private async renderMailItem(
    item: EmbedNodeAttributes,
    _embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const subject = decodedContent?.subject || item.title || "Email Draft";
    const receiver = decodedContent?.receiver || "";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon mail">
        <span class="icon icon_mail"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${subject}</div>
        ${receiver ? `<div class="embed-text-subline">${receiver}</div>` : ""}
      </div>
    `;
  }

  // =========================================================================
  // Travel connection embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  /**
   * Render a single travel connection embed using TravelConnectionEmbedPreview.
   * Called from the render() individual embed path when baseType === 'travel-connection'.
   */
  private async renderTravelConnectionComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const price = (decodedContent?.total_price ?? decodedContent?.price)?.toString() || "";
    const currency = decodedContent?.currency || "EUR";
    const transportMethod =
      decodedContent?.transport_method ||
      decodedContent?.transportMethod ||
      "airplane";
    const tripType =
      decodedContent?.trip_type || decodedContent?.tripType || "one_way";
    const legs = Array.isArray(decodedContent?.legs) ? decodedContent.legs : [];
    const firstLeg = legs[0];
    const lastLeg = legs.length > 0 ? legs[legs.length - 1] : undefined;
    const firstSegments = Array.isArray(firstLeg?.segments) ? firstLeg.segments : [];
    const lastSegments = Array.isArray(lastLeg?.segments) ? lastLeg.segments : [];
    const firstSegment = firstSegments[0];
    const lastSegment =
      lastSegments.length > 0 ? lastSegments[lastSegments.length - 1] : undefined;
    const origin = decodedContent?.origin || firstLeg?.origin || "";
    const destination = decodedContent?.destination || lastLeg?.destination || "";
    const departure = decodedContent?.departure || firstLeg?.departure || firstSegment?.departure_time || "";
    const arrival = decodedContent?.arrival || lastLeg?.arrival || lastSegment?.arrival_time || "";
    const duration = decodedContent?.duration || firstLeg?.duration || "";
    const stops = decodedContent?.stops ?? 0;
    // TOON serialization can flatten arrays into indexed keys or bare strings.
    // Use extractToonArray() for safe extraction (handles all 3 TOON forms).
    // See TravelSearchEmbedFullscreen.svelte lines 352-381 for the canonical pattern.
    const carriers = extractToonArray(decodedContent, "carriers");
    const ccSnake = extractToonArray(decodedContent, "carrier_codes");
    const carrierCodes =
      ccSnake.length > 0
        ? ccSnake
        : extractToonArray(decodedContent, "carrierCodes");
    const bookableSeats =
      decodedContent?.bookable_seats ?? decodedContent?.bookableSeats;
    const bookingProvider =
      decodedContent?.booking_provider ?? decodedContent?.bookingProvider;
    const airlineLogo =
      decodedContent?.airline_logo ?? decodedContent?.airlineLogo ?? firstSegment?.airline_logo;
    const isCheapest =
      decodedContent?.is_cheapest ?? decodedContent?.isCheapest ?? false;
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    // Guard: target element must be attached to the DOM before mounting a Svelte component.
    // During streaming, TipTap may detach/recreate node views asynchronously.
    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping TravelConnectionEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(TravelConnectionEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          connection: decodedContent ?? undefined,
          fare: decodedContent?.fare,
          fareIsPartial: decodedContent?.fare_is_partial,
          arrivalDelayMinutes: decodedContent?.arrival_delay_minutes ?? lastLeg?.arrival_delay_minutes ?? lastSegment?.arrival_delay_minutes,
          hasCancellation: decodedContent?.has_cancellation ?? legs.some((leg: Record<string, unknown>) => Array.isArray(leg.segments) && leg.segments.some((segment: Record<string, unknown>) => segment.cancelled === true)),
          optimization: decodedContent?.optimization,
          price,
          currency,
          transportMethod,
          tripType,
          origin,
          destination,
          departure,
          arrival,
          duration,
          stops,
          carriers,
          bookingProvider,
          airlineLogo,
          carrierCodes,
          bookableSeats,
          isCheapest,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted TravelConnectionEmbedPreview component:",
        { embedId, origin, destination, status },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting TravelConnectionEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      // Guard: only fall back if content is still in DOM
      if (content.isConnected) {
        const fallbackHtml = await this.renderTravelConnectionItem(
          item,
          embedData,
          decodedContent,
        );
        disposeEmbedTree(content, false);
        content.innerHTML = fallbackHtml;
      }
    }
  }

  /**
   * HTML fallback for travel connection embeds (used by renderItemContent switch).
   */
  private async renderTravelConnectionItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const origin = decodedContent?.origin || "";
    const destination = decodedContent?.destination || "";
    const price = (decodedContent?.total_price ?? decodedContent?.price)?.toString() || "";
    const currency = decodedContent?.currency || "EUR";

    return `
      <div class="embed-app-icon travel">
        <span class="icon icon_travel"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${origin || "Origin"} → ${destination || "Destination"}</div>
        ${price ? `<div class="embed-text-subline">${price} ${currency}</div>` : ""}
      </div>
    `;
  }

  // =========================================================================
  // Travel stay embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  /**
   * Render a single travel stay embed using TravelStayEmbedPreview.
   * Called from the render() individual embed path when baseType === 'travel-stay'.
   */
  private async renderTravelStayComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const name = decodedContent?.name || "";
    const thumbnail = decodedContent?.thumbnail || "";
    const hotelClass =
      decodedContent?.hotel_class ?? decodedContent?.hotelClass;
    const overallRating =
      decodedContent?.overall_rating ?? decodedContent?.overallRating;
    const reviews = decodedContent?.reviews;
    const currency = decodedContent?.currency || "EUR";
    const ratePerNight =
      decodedContent?.rate_per_night ?? decodedContent?.ratePerNight;
    const totalRate = decodedContent?.total_rate ?? decodedContent?.totalRate;
    // TOON serialization can flatten arrays — use safe extraction
    const amenities = extractToonArray(decodedContent, "amenities");
    const isCheapest =
      decodedContent?.is_cheapest ?? decodedContent?.isCheapest ?? false;
    const ecoCertified =
      decodedContent?.eco_certified ?? decodedContent?.ecoCertified ?? false;
    const freeCancellation =
      decodedContent?.free_cancellation ??
      decodedContent?.freeCancellation ??
      false;
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    // Cleanup any existing mounted component
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping TravelStayEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(TravelStayEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          name,
          thumbnail,
          hotelClass,
          overallRating,
          reviews,
          currency,
          ratePerNight,
          totalRate,
          amenities,
          isCheapest,
          ecoCertified,
          freeCancellation,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(
              {
                ...item,
                id: embedId,
                type: "models3d-model-result",
                contentRef: item.contentRef || (embedId ? `embed:${embedId}` : item.contentRef),
              },
              embedData ? { ...embedData, type: embedData.type || "model_result" } : embedData,
              decodedContent ? { ...decodedContent, type: decodedContent.type || "model_result" } : decodedContent,
            ),
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted TravelStayEmbedPreview component:",
        { embedId, name, status },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting TravelStayEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        const fallbackHtml = await this.renderTravelStayItem(
          item,
          embedData,
          decodedContent,
        );
        disposeEmbedTree(content, false);
        content.innerHTML = fallbackHtml;
      }
    }
  }

  /**
   * HTML fallback for travel stay embeds (used by renderItemContent switch).
   */
  private async renderTravelStayItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const name = decodedContent?.name || "Accommodation";
    const ratePerNight =
      decodedContent?.rate_per_night ?? decodedContent?.ratePerNight;
    const currency = decodedContent?.currency || "EUR";

    return `
      <div class="embed-app-icon travel">
        <span class="icon icon_travel"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${name}</div>
        ${ratePerNight ? `<div class="embed-text-subline">${ratePerNight} ${currency}/night</div>` : ""}
      </div>
    `;
  }

  // =========================================================================
  // Events embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  /**
   * Render a single events-event embed using EventEmbedPreview.
   *
   * Note: EventEmbedPreview is designed as a drill-down child inside EventsSearchEmbedFullscreen.
   * When rendered standalone via [!](embed:ref) large preview, we reconstruct the EventResult
   * struct from the decoded TOON content.
   *
   * Fullscreen: not dispatched — EventEmbedFullscreen is only accessible as a child overlay
   * inside EventsSearchEmbedFullscreen. A top-level route in ActiveChat.svelte would be needed
   * to support individual-event fullscreen from the [!] large preview path.
   */
  private async renderEventComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    // Reconstruct EventResult from decoded TOON content.
    // Mirrors the transformer in EventsSearchEmbedFullscreen.svelte.
    const eventResult = normalizeEventResult(decodedContent ?? {}, embedId);

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping EventEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    if (status === "processing") {
      // Show plain HTML skeleton while loading — EventEmbedPreview requires a full EventResult
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderEventItem(
        item,
        embedData,
        decodedContent,
      );
      return;
    }

    try {
      const component = mount(EventEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          event: eventResult,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted EventEmbedPreview component:", {
        embedId,
        title: eventResult.title,
        status,
      });
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting EventEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderEventItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /**
   * HTML fallback for events-event embeds (used by renderItemContent switch).
   */
  private async renderEventItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = decodedContent?.title || "Event";
    const dateStart = decodedContent?.date_start || "";
    const venue =
      decodedContent?.venue?.city || decodedContent?.venue_city || "";

    return `
      <div class="embed-app-icon events">
        <span class="icon icon_events"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${title}</div>
        ${dateStart ? `<div class="embed-text-subline">${dateStart}${venue ? ` · ${venue}` : ""}</div>` : ""}
      </div>
    `;
  }

  // =========================================================================
  // Fitness result embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  private async renderFitnessResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const skillId = normalizeFitnessSkillId(decodedContent?.skill_id, item.type === "fitness-location" ? "search_locations" : "search_classes");
    const result = {
      ...(decodedContent || {}),
      embed_id: embedId,
      skill_id: skillId,
    };

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping FitnessResultEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(FitnessResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          result,
          skillId,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
    } catch (error) {
      console.error("[GroupRenderer] Error mounting FitnessResultEmbedPreview:", error);
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderFitnessResultItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  private async renderFitnessResultItem(
    item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const skillId = normalizeFitnessSkillId(decodedContent?.skill_id, item.type === "fitness-location" ? "search_locations" : "search_classes");
    const result = decodedContent || {};
    const title = getFitnessResultTitle(result);
    const subtitle = skillId === "search_classes"
      ? [result.date, result.time_range, result.venue_name].map(fitnessAsText).filter(Boolean).join(" · ")
      : getFitnessResultAddress(result);

    return `
      <div class="embed-app-icon fitness">
        <span class="icon icon_fitness"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${title}</div>
        ${subtitle ? `<div class="embed-text-subline">${subtitle}</div>` : ""}
      </div>
    `;
  }

  // =========================================================================
  // Maps place embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  /**
   * Render a single maps-place embed using MapLocationEmbedPreview.
   *
   * maps-place child embeds from a search result carry different data than
   * the user-inserted maps (direct "location" type). This component shows
   * a compact preview card (name, rating, address, type) that opens
   * MapLocationEmbedFullscreen on click via embedfullscreen event dispatch.
   */
  private async renderMapsPlaceComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    // Extract flat props from TOON content — field names follow the backend schema
    const displayName =
      (decodedContent?.displayName as string | undefined) ||
      (decodedContent?.name as string | undefined) ||
      "";
    const formattedAddress =
      (decodedContent?.formattedAddress as string | undefined) ||
      (decodedContent?.formatted_address as string | undefined) ||
      (decodedContent?.address as string | undefined) ||
      "";
    const rating = decodedContent?.rating as number | undefined;
    const userRatingCount = decodedContent?.userRatingCount as
      | number
      | undefined;
    const placeType = (decodedContent?.place_type as string | undefined) || "";

    const handleFullscreen = () => {
      this.openFullscreen(item, embedData, decodedContent);
    };

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping MapLocationEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(MapLocationEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          displayName,
          formattedAddress,
          rating,
          userRatingCount,
          placeType,
          status,
          isMobile: false,
          onFullscreen: handleFullscreen,
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted MapLocationEmbedPreview component:",
        {
          embedId,
          displayName,
          status,
        },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting MapLocationEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderMapsPlaceItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /**
   * HTML fallback for maps-place embeds (used by renderItemContent switch).
   */
  private async renderMapsPlaceItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const name =
      decodedContent?.name ||
      (decodedContent?.displayName as string | undefined) ||
      "Place";
    const address =
      decodedContent?.formatted_address ||
      (decodedContent?.formattedAddress as string | undefined) ||
      decodedContent?.address ||
      "";

    return `
      <div class="embed-app-icon maps">
        <span class="icon icon_maps"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${name}</div>
        ${address ? `<div class="embed-text-subline">${address}</div>` : ""}
      </div>
    `;
  }

  /**
   * Render a single images-image-result embed using ImageResultEmbedPreview.
   */
  private async renderImageResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    const title = (decodedContent?.title as string | undefined) || "";
    const sourceDomain = resolveImageSourceDomain(decodedContent);
    const rawImageUrl = (decodedContent?.image_url as string | undefined) || "";
    const rawThumbnailUrl =
      (decodedContent?.thumbnail_url as string | undefined) ||
      (decodedContent?.public_thumbnail_url as string | undefined) ||
      "";
    const rawFaviconUrl =
      (decodedContent?.favicon_url as string | undefined) || "";
    const imageUrl = rawImageUrl ? proxyImage(rawImageUrl) : undefined;
    const thumbnailUrl = rawThumbnailUrl
      ? proxyImage(rawThumbnailUrl)
      : undefined;
    const faviconUrl = rawFaviconUrl ? proxyImage(rawFaviconUrl) : undefined;

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping ImageResultEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(ImageResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title,
          sourceDomain,
          thumbnailUrl,
          imageUrl,
          faviconUrl,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted ImageResultEmbedPreview component:",
        {
          embedId,
          title,
          status,
        },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting ImageResultEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderImageResultItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /**
   * HTML fallback for images-image-result embeds (used by renderItemContent switch).
   */
  private async renderImageResultItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title =
      (decodedContent?.title as string | undefined) || "Image result";
    const sourceDomain = resolveImageSourceDomain(decodedContent);

    return `
      <div class="embed-app-icon images">
        <span class="icon icon_images"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${title}</div>
        ${sourceDomain ? `<div class="embed-text-subline">${sourceDomain}</div>` : ""}
      </div>
    `;
  }

  /** Render a single models3d-model-result embed using Model3DResultEmbedPreview. */
  private async renderModel3DResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping Model3DResultEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(Model3DResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: (decodedContent?.title as string | undefined) || "",
          provider: (decodedContent?.provider as string | undefined) || "",
          creatorName: (decodedContent?.creator_name as string | undefined) || "",
          sourcePageUrl: (decodedContent?.source_page_url as string | undefined) || "",
          previewImageUrl: (decodedContent?.preview_image_url as string | undefined) || "",
          thumbnailUrl: (decodedContent?.thumbnail_url as string | undefined) || "",
          license: (decodedContent?.license as string | undefined) || "",
          filesCount: (decodedContent?.files_count as number | null | undefined) ?? null,
          isFree: (decodedContent?.is_free as boolean | null | undefined) ?? null,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted Model3DResultEmbedPreview component:",
        {
          embedId,
          title: decodedContent?.title,
          status,
        },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting Model3DResultEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderModel3DResultItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /** HTML fallback for models3d-model-result embeds. */
  private async renderModel3DResultItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = (decodedContent?.title as string | undefined) || "3D model";
    const provider = (decodedContent?.provider as string | undefined) || "";

    return `
      <div class="embed-app-icon models3d">
        <span class="icon icon_3dmodels"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${escapeHtml(title)}</div>
        ${provider ? `<div class="embed-text-subline">${escapeHtml(provider)}</div>` : ""}
      </div>
    `;
  }

  /** Render a single business-company-financial-result embed using the Svelte preview. */
  private async renderBusinessCompanyFinancialResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error" | "cancelled";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping BusinessCompanyFinancialResultEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(BusinessCompanyFinancialResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          company: (decodedContent?.company as string | undefined) || "",
          ticker: (decodedContent?.ticker as string | undefined) || "",
          fiscalYear: (decodedContent?.fiscal_year as number | null | undefined) ?? null,
          fiscalQuarter: (decodedContent?.fiscal_quarter as string | null | undefined) ?? null,
          periodType: (decodedContent?.period_type as string | undefined) || "annual",
          currency: (decodedContent?.currency as string | undefined) || "USD",
          revenue: (decodedContent?.revenue as number | null | undefined) ?? null,
          netIncome: (decodedContent?.net_income as number | null | undefined) ?? null,
          filed: (decodedContent?.filed as string | undefined) || "",
          form: (decodedContent?.form as string | undefined) || "",
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted BusinessCompanyFinancialResultEmbedPreview component:",
        {
          embedId,
          company: decodedContent?.company,
          status,
        },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting BusinessCompanyFinancialResultEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderBusinessCompanyFinancialResultItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /** HTML fallback for business-company-financial-result embeds. */
  private async renderBusinessCompanyFinancialResultItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const company = (decodedContent?.company as string | undefined) ||
      (decodedContent?.ticker as string | undefined) ||
      "Company financial result";
    const ticker = (decodedContent?.ticker as string | undefined) || "";
    const revenue = typeof decodedContent?.revenue === "number" ? decodedContent.revenue : null;
    const currency = (decodedContent?.currency as string | undefined) || "USD";

    return `
      <div class="embed-app-icon business">
        <span class="icon icon_business"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${escapeHtml(company)}</div>
        ${ticker ? `<div class="embed-text-subline">${escapeHtml(ticker)}</div>` : ""}
        ${revenue !== null ? `<div class="embed-text-subline">${escapeHtml(currency)} ${revenue.toLocaleString()}</div>` : ""}
      </div>
    `;
  }

  private getGroupDisplayName(baseType: string, count: number): string {
    // App skill use groups use a distinct label format: "{count} app skills used:"
    if (baseType === "app-skill-use") {
      return `${count} app skill${count > 1 ? "s" : ""} used:`;
    }

    const typeDisplayNames: { [key: string]: string } = {
      "web-website": "website",
      "videos-video": "video",
      "code-code": "code file",
      "code-repo": "repository",
      "docs-doc": "document",
      "sheets-sheet": "spreadsheet",
      "mail-email": "email draft",
      "travel-connection": "flight",
      "travel-stay": "accommodation",
      "events-event": "event",
      "maps-place": "place",
      "images-image-result": "image",
      "models3d-model-result": "3D model",
      "business-company-financial-result": "company financial result",
      "home-listing": "listing",
      "shopping-product": "product",
      "jobs-job-result": "job",
      "electronics-component": "component",
      "weather-day": "weather day",
    };

    const displayName = typeDisplayNames[baseType] || baseType;
    return `${count} ${displayName}${count > 1 ? "s" : ""}`;
  }

  // =========================================================================
  // Health appointment embed rendering — individual Svelte component + HTML fallback
  // =========================================================================

  /**
   * Render a single health-appointment embed using HealthAppointmentEmbedPreview.
   * Each child embed represents one appointment slot with doctor metadata.
   */
  private async renderHealthAppointmentComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (decodedContent?.status ||
      embedData?.status ||
      item.status ||
      "finished") as "processing" | "finished" | "error";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping HealthAppointmentEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    if (status === "processing") {
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderHealthAppointmentItem(
        item,
        embedData,
        decodedContent,
      );
      return;
    }

    try {
      const component = mount(HealthAppointmentEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          slotDatetime: (decodedContent?.slot_datetime as string) || undefined,
          name: (decodedContent?.name as string) || undefined,
          speciality: (decodedContent?.speciality as string) || undefined,
          address: (decodedContent?.address as string) || undefined,
          insurance: (decodedContent?.insurance as string) || undefined,
          telehealth: (decodedContent?.telehealth as boolean) || false,
          providerPlatform: (decodedContent?.provider_platform as string) || undefined,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
          // Legacy backward-compat
          nextSlot: (decodedContent?.next_slot as string) || undefined,
          slotsCount: (decodedContent?.slots_count as number) || undefined,
        },
      });

      mountedComponents.set(content, component);
      console.debug(
        "[GroupRenderer] Mounted HealthAppointmentEmbedPreview component:",
        { embedId, slotDatetime: decodedContent?.slot_datetime, status },
      );
    } catch (error) {
      const err = error as Error;
      console.error(
        "[GroupRenderer] Error mounting HealthAppointmentEmbedPreview:",
        err?.name,
        err?.message,
        err?.stack,
      );
      if (content.isConnected) {
        disposeEmbedTree(content, false);
        content.innerHTML = await this.renderHealthAppointmentItem(
          item,
          embedData,
          decodedContent,
        );
      }
    }
  }

  /**
   * HTML fallback for health-appointment embeds (used by renderItemContent switch).
   */
  private async renderHealthAppointmentItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const slotDatetime =
      decodedContent?.slot_datetime || decodedContent?.next_slot || "";
    const name = decodedContent?.name || "Doctor";
    const speciality = decodedContent?.speciality || "";

    return `
      <div class="embed-app-icon health">
        <span class="icon icon_health"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${slotDatetime}</div>
        ${name ? `<div class="embed-text-subline">${name}${speciality ? ` · ${speciality}` : ""}</div>` : ""}
      </div>
    `;
  }

  /**
   * Render a Home listing child embed as a Svelte component (HomeListingEmbedPreview).
   * Used when a home-listing embed is rendered individually in a message.
   */
  private async renderHomeListingComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping HomeListingEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(HomeListingEmbedPreview, {
        target: content,
        props: {
          embed_id: embedId,
          title: decodedContent?.title as string | undefined,
          price_label: decodedContent?.price_label as string | undefined,
          size_sqm: typeof decodedContent?.size_sqm === "number"
            ? decodedContent.size_sqm
            : undefined,
          rooms: typeof decodedContent?.rooms === "number"
            ? decodedContent.rooms
            : undefined,
          address: decodedContent?.address as string | undefined,
          city: decodedContent?.city as string | undefined,
          location_exact_address: decodedContent?.location_exact_address === true || (decodedContent?.location as Record<string, unknown> | undefined)?.exact_address === true,
          image_url: decodedContent?.image_url as string | undefined,
          url: decodedContent?.url as string | undefined,
          provider: decodedContent?.provider as string | undefined,
          listing_type: decodedContent?.listing_type as string | undefined,
          available_from: decodedContent?.available_from as string | undefined,
          lat: typeof decodedContent?.latitude === "number" ? decodedContent.latitude
            : typeof decodedContent?.lat === "number" ? decodedContent.lat : undefined,
          lon: typeof decodedContent?.longitude === "number" ? decodedContent.longitude
            : typeof decodedContent?.lon === "number" ? decodedContent.lon : undefined,
          location_area: decodedContent?.location_area ?? (decodedContent?.location as Record<string, unknown> | undefined)?.area,
          location_precision: decodedContent?.location_precision as string | undefined,
          location_approximate: decodedContent?.location_approximate !== false,
          onSelect: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted HomeListingEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount HomeListingEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderHomeListingItem(
        item,
        embedData,
        decodedContent,
      );
    }
  }

  /**
   * Render a shopping product child embed using ShoppingResultEmbedPreview.
   * These are individual product cards from the shopping/search_products skill.
   */
  private async renderHostingDomainComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
    content: HTMLElement,
  ): Promise<void> {
    const id = item.contentRef?.replace("embed:", "") || item.id || "";
    const existing = mountedComponents.get(content);
    if (existing) unmount(existing);
    disposeEmbedTree(content, false);
    content.innerHTML = "";
    if (!content.isConnected) return;
    const component = mount(HostingDomainEmbedPreview, {
      target: content,
      props: {
        id,
        content: (decodedContent ?? {}) as Record<string, unknown>,
        onFullscreen: () => this.openFullscreen(item, embedData, decodedContent),
      },
    });
    mountedComponents.set(content, component);
  }

  private async renderShoppingProductComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping ShoppingResultEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(ShoppingResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          brand: decodedContent?.brand as string | undefined,
          price_cents: typeof decodedContent?.price_cents === "number"
            ? decodedContent.price_cents
            : null,
          price_eur: decodedContent?.price_eur as string | undefined,
          was_price_cents: typeof decodedContent?.was_price_cents === "number"
            ? decodedContent.was_price_cents
            : null,
          grammage: decodedContent?.grammage as string | undefined,
          image_url: decodedContent?.image_url as string | undefined,
          old_price: decodedContent?.old_price as string | undefined,
          old_price_amount: typeof decodedContent?.old_price_amount === "number"
            ? decodedContent.old_price_amount
            : null,
          price: decodedContent?.price as string | undefined,
          price_amount: typeof decodedContent?.price_amount === "number"
            ? decodedContent.price_amount
            : null,
          currency_symbol: decodedContent?.currency_symbol as string | undefined,
          attributes: decodedContent?.attributes as Record<string, boolean> | undefined,
          rating: typeof decodedContent?.rating === "number"
            ? decodedContent.rating
            : null,
          reviews: typeof decodedContent?.reviews === "number"
            ? decodedContent.reviews
            : null,
          prime: typeof decodedContent?.prime === "boolean"
            ? decodedContent.prime
            : null,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error",
          isMobile: false,
          variant: item.previewVariant === "large" ? "large" : "small",
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted ShoppingResultEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount ShoppingResultEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Product preview unavailable</div>`;
    }
  }

  /**
   * Render a PCB schematic embed using PcbSchematicEmbedPreview.
   */
  private async renderPcbSchematicComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (embedData?.status || item.status || "finished") as
      | "processing"
      | "finished"
      | "error";
    const lineCount = decodedContent?.line_count || decodedContent?.lineCount || item.lineCount || 0;
    const codeContent = decodedContent?.code || item.code || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping PcbSchematicEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(PcbSchematicEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          language: decodedContent?.language || item.language || "atopile",
          filename: decodedContent?.filename || item.filename || "board.ato",
          lineCount,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
          codeContent,
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted PcbSchematicEmbedPreview:", {
        embedId,
        filename: decodedContent?.filename,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount PcbSchematicEmbedPreview:",
        err,
      );
      const fallbackHtml = await this.renderPcbSchematicItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Render a Diagrams Mermaid embed using MermaidDiagramEmbedPreview.
   */
  private async renderMermaidDiagramComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (embedData?.status || decodedContent?.status || item.status || "finished") as
      | "processing"
      | "finished"
      | "error"
      | "cancelled";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping MermaidDiagramEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(MermaidDiagramEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          diagram_kind: decodedContent?.diagram_kind as string | undefined,
          diagram_code: decodedContent?.diagram_code as string | undefined,
          line_count: decodedContent?.line_count as number | undefined,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted MermaidDiagramEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount MermaidDiagramEmbedPreview:",
        err,
      );
      const fallbackHtml = await this.renderMermaidDiagramItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  private async renderDiagramHtmlComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace('embed:', '') || item.id || '';
    const status = (embedData?.status || decodedContent?.status || item.status || 'finished') as
      'processing' | 'finished' | 'error' | 'cancelled';
    const existing = mountedComponents.get(content);
    if (existing) {
      try { unmount(existing); } catch (error) { console.warn('[GroupRenderer] Could not unmount diagram preview', error); }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = '';
    if (!content.isConnected) return;
    try {
      const component = mount(DiagramHtmlEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          diagram_kind: decodedContent?.diagram_kind as string | undefined,
          html_source: decodedContent?.html_source as string | undefined,
          render_width: decodedContent?.render_width as number | undefined,
          render_height: decodedContent?.render_height as number | undefined,
          schema_version: decodedContent?.schema_version as number | undefined,
          version_number: decodedContent?.version_number as number | undefined,
          status,
          isMobile: false,
          onFullscreen: () => this.openFullscreen(item, embedData, decodedContent),
        },
      });
      mountedComponents.set(content, component);
    } catch (error) {
      console.error('[GroupRenderer] Could not mount HTML diagram preview', error);
      content.innerHTML = await this.renderDiagramHtmlItem(item, embedData, decodedContent);
    }
  }

  /**
   * Mount a standalone calendar event using the shared preview shell.
   */
  private async renderCalendarEventComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
    content: HTMLElement,
  ): Promise<void> {
    const existing = mountedComponents.get(content);
    if (existing) unmount(existing);
    disposeEmbedTree(content, false);
    content.innerHTML = "";
    if (!content.isConnected) return;
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (embedData?.status || decodedContent?.status || item.status || "processing") as "processing" | "finished" | "error" | "cancelled";
    try {
      const component = mount(CalendarEventEmbedPreview, {
        target: content,
        props: { id: embedId, content: decodedContent ?? {}, status,
          onFullscreen: () => this.openFullscreen(item, embedData, decodedContent) },
      });
      mountedComponents.set(content, component);
    } catch (error) {
      console.error("[GroupRenderer] Could not mount calendar event preview", error);
      content.innerHTML = this.renderCalendarEventItem(decodedContent);
    }
  }

  private renderCalendarEventItem(content: DecodedEmbedContent | null): string {
    const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<div class="embed-text-content">${escape(renderCalendarEvent(content ?? {})).replace(/\n/g, "<br>")}</div>`;
  }

  /** Render a Mind Maps embed using MindMapEmbedPreview. */
  private async renderMindMapComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const status = (embedData?.status || decodedContent?.status || item.status || "finished") as
      | "processing"
      | "finished"
      | "error"
      | "cancelled";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping MindMapEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(MindMapEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          sourceJson: decodedContent?.source_json as string | undefined,
          model: decodedContent?.model as Record<string, unknown> | null | undefined,
          status,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted MindMapEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount MindMapEmbedPreview:",
        err,
      );
      const fallbackHtml = await this.renderMindMapItem(
        item,
        embedData,
        decodedContent,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = fallbackHtml;
    }
  }

  /**
   * Render an electronics component child embed using ElectronicsComponentEmbedPreview.
   */
  private async renderElectronicsComponentComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping ElectronicsComponentEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(ElectronicsComponentEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          part_number: decodedContent?.part_number as string | undefined,
          base_part_number: decodedContent?.base_part_number as string | undefined,
          provider: decodedContent?.provider as string | undefined,
          topology: decodedContent?.topology as string | undefined,
          package: decodedContent?.package as string | undefined,
          regulator_type: decodedContent?.regulator_type as string | undefined,
          bom_cost_usd: typeof decodedContent?.bom_cost_usd === "number"
            ? decodedContent.bom_cost_usd
            : null,
          bom_count: typeof decodedContent?.bom_count === "number"
            ? decodedContent.bom_count
            : null,
          efficiency_percent: typeof decodedContent?.efficiency_percent === "number"
            ? decodedContent.efficiency_percent
            : null,
          footprint_mm2: typeof decodedContent?.footprint_mm2 === "number"
            ? decodedContent.footprint_mm2
            : null,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error",
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted ElectronicsComponentEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount ElectronicsComponentEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Component preview unavailable</div>`;
    }
  }

  /**
   * Render a design icon child embed using DesignIconResultEmbedPreview.
   */
  private async renderDesignIconResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping DesignIconResultEmbedPreview mount - target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(DesignIconResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          icon_id: decodedContent?.icon_id as string | undefined,
          prefix: decodedContent?.prefix as string | undefined,
          name: decodedContent?.name as string | undefined,
          display_name: decodedContent?.display_name as string | undefined,
          collection_name: decodedContent?.collection_name as string | undefined,
          license_title: decodedContent?.license_title as string | undefined,
          svg_path: decodedContent?.svg_path as string | undefined,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error",
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted DesignIconResultEmbedPreview:", {
        embedId,
        title: decodedContent?.display_name,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount DesignIconResultEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = await this.renderDesignIconResultItem(
        item,
        embedData,
        decodedContent,
      );
    }
  }

  /**
   * HTML fallback renderer for home-listing embeds (used in group rendering).
   */
  private async renderHomeListingItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = decodedContent?.title || "Listing";
    const priceLabel = decodedContent?.price_label || "";
    const address = decodedContent?.address || "";
    const provider = decodedContent?.provider || "";

    return `
      <div class="embed-app-icon home">
        <span class="icon icon_home"></span>
      </div>
      <div class="embed-text-content">
        ${priceLabel ? `<div class="embed-text-line">${priceLabel}</div>` : ""}
        <div class="embed-text-line">${title}</div>
        ${address ? `<div class="embed-text-subline">${address}</div>` : ""}
        ${provider ? `<div class="embed-text-subline">${provider}</div>` : ""}
      </div>
    `;
  }

  private async renderJobResultComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
    content: HTMLElement,
  ): Promise<void> {
    const existing = mountedComponents.get(content);
    if (existing) {
      try { unmount(existing); } catch (error) { console.warn('[GroupRenderer] Could not unmount Jobs result:', error); }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = '';
    if (!content.isConnected) return;
    const embedId = item.contentRef?.replace('embed:', '') || item.id || '';
    try {
      const component = mount(JobsResultEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          job: normalizeJob(embedId, decodedContent ?? {}),
          onFullscreen: () => this.openFullscreen(item, embedData, decodedContent),
        },
      });
      mountedComponents.set(content, component);
    } catch (error) {
      console.error('[GroupRenderer] Could not mount Jobs result:', error);
      content.innerHTML = await this.renderIndividualItem(item, 'jobs-job-result', embedData, decodedContent);
    }
  }

  /** Minimal HTML fallback for job results until the Jobs card is available. */
  private renderJobResultItem(decodedContent: DecodedEmbedContent | null): string {
    const title = typeof decodedContent?.title === "string" ? decodedContent.title : "Job listing";
    const company = typeof decodedContent?.company === "string" ? decodedContent.company : "";
    const location = typeof decodedContent?.location === "string" ? decodedContent.location : "";
    const provider = typeof decodedContent?.provider === "string" ? decodedContent.provider : "";
    return `
      <div class="embed-app-icon jobs"><span class="icon icon_jobs"></span></div>
      <div class="embed-text-content">
        <div class="embed-text-line">${escapeHtml(title)}</div>
        ${company ? `<div class="embed-text-subline">${escapeHtml(company)}</div>` : ""}
        ${location ? `<div class="embed-text-subline">${escapeHtml(location)}</div>` : ""}
        ${provider ? `<div class="embed-text-subline">${escapeHtml(provider)}</div>` : ""}
      </div>
    `;
  }

  /**
   * HTML fallback renderer for shopping-product embeds (used in group rendering).
   */
  private async renderShoppingProductItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const title = decodedContent?.title || "Product";
    const brand = decodedContent?.brand || "";
    const priceEur = decodedContent?.price_eur || decodedContent?.price || "";

    return `
      <div class="embed-app-icon shopping">
        <span class="icon icon_shopping"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${esc(String(title))}</div>
        ${brand ? `<div class="embed-text-subline">${esc(String(brand))}</div>` : ""}
        ${priceEur ? `<div class="embed-text-subline">${esc(String(priceEur))}</div>` : ""}
      </div>
    `;
  }

  /**
   * HTML fallback renderer for design-icon-result embeds.
   */
  private async renderDesignIconResultItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const title = escapeHtml(
      String(decodedContent?.display_name || decodedContent?.name || "Icon"),
    );
    const collection = decodedContent?.collection_name
      ? escapeHtml(String(decodedContent.collection_name))
      : "";

    return `
      <div class="embed-app-icon design">
        <span class="icon icon_design"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${title}</div>
        ${collection ? `<div class="embed-text-subline">${collection}</div>` : ""}
      </div>
    `;
  }

  /**
   * HTML fallback renderer for electronics-pcb-schematic embeds.
   */
  private async renderPcbSchematicItem(
    item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const filename = decodedContent?.filename || item.filename || "board.ato";
    const lineCount = decodedContent?.line_count || decodedContent?.lineCount || item.lineCount || 0;
    const language = decodedContent?.language || item.language || "atopile";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon electronics">
        <span class="icon icon_pcbdesign"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${esc(String(filename))}</div>
        <div class="embed-text-line">${esc(String(lineCount))} lines, ${esc(String(language))}</div>
      </div>
    `;
  }

  /**
   * HTML fallback renderer for diagrams-mermaid embeds.
   */
  private async renderMermaidDiagramItem(
    item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const title = decodedContent?.title || item.title || "Mermaid Diagram";
    const diagramKind = decodedContent?.diagram_kind || "mermaid";
    const code = decodedContent?.diagram_code || "";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon diagrams">
        <span class="icon icon_diagram"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${esc(String(title))}</div>
        <div class="embed-text-line">${esc(String(diagramKind))}</div>
        ${code ? `<div class="embed-text-subline">${esc(String(code)).slice(0, 120)}</div>` : ""}
      </div>
    `;
  }

  private async renderDiagramHtmlItem(
    item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const title = decodedContent?.title || item.title || 'Diagram';
    const kind = decodedContent?.diagram_kind || 'HTML / SVG';
    return `<div class="embed-app-icon diagrams"><span class="icon icon_diagram"></span></div>
      <div class="embed-text-content"><div class="embed-text-line">${escape(String(title))}</div>
      <div class="embed-text-subline">${escape(String(kind))}</div></div>`;
  }

  /**
   * HTML fallback renderer for mindmaps-mindmap embeds.
   */
  private async renderMindMapItem(
    item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const normalized = normalizeMindMapSource(
      typeof decodedContent?.source_json === "string"
        ? decodedContent.source_json
        : decodedContent?.model,
    );
    const title = decodedContent?.title || item.title || normalized.title || "Mind Map";
    const outline = normalized.model ? toMindMapOutline(normalized.model, 8) : "Invalid mind map JSON";
    const isProcessing = item.status === "processing";

    return `
      <div class="embed-app-icon mindmaps">
        <span class="icon icon_workflow"></span>
      </div>
      <div class="embed-text-content">
        ${isProcessing ? '<div class="embed-modify-icon"><span class="icon icon_edit"></span></div>' : ""}
        <div class="embed-text-line">${esc(String(title))}</div>
        <div class="embed-text-line">${esc(String(normalized.nodeCount))} nodes</div>
        ${outline ? `<div class="embed-text-subline">${esc(outline).slice(0, 160)}</div>` : ""}
      </div>
    `;
  }

  /**
   * HTML fallback renderer for electronics-component embeds (used in group rendering).
   */
  private async renderElectronicsComponentItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const title = decodedContent?.part_number || decodedContent?.title || "Component";
    const topology = decodedContent?.topology || "";
    const efficiency = typeof decodedContent?.efficiency_percent === "number"
      ? `${decodedContent.efficiency_percent.toFixed(1)}% efficiency`
      : "";

    return `
      <div class="embed-app-icon electronics">
        <span class="icon icon_search"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${esc(String(title))}</div>
        ${topology ? `<div class="embed-text-subline">${esc(String(topology))}</div>` : ""}
        ${efficiency ? `<div class="embed-text-subline">${esc(String(efficiency))}</div>` : ""}
      </div>
    `;
  }

  /**
   * Render a nutrition recipe child embed using NutritionRecipeEmbedPreview.
   */
  private async renderNutritionRecipeComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping NutritionRecipeEmbedPreview mount — target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(NutritionRecipeEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          title: decodedContent?.title as string | undefined,
          image_url: (decodedContent?.image_url as string | null | undefined) ?? null,
          total_time_minutes: typeof decodedContent?.total_time_minutes === "number"
            ? decodedContent.total_time_minutes
            : null,
          difficulty: (decodedContent?.difficulty as string | null | undefined) ?? null,
          rating: typeof decodedContent?.rating === "number"
            ? decodedContent.rating
            : null,
          rating_count: typeof decodedContent?.rating_count === "number"
            ? decodedContent.rating_count
            : null,
          dietary_tags: Array.isArray(decodedContent?.dietary_tags)
            ? (decodedContent.dietary_tags as string[])
            : [],
          servings: typeof decodedContent?.servings === "number"
            ? decodedContent.servings
            : null,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error",
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted NutritionRecipeEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount NutritionRecipeEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Recipe preview unavailable</div>`;
    }
  }

  /**
   * HTML fallback renderer for nutrition-recipe embeds (used in group rendering).
   */
  private async renderNutritionRecipeItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const title = decodedContent?.title || "Recipe";
    const totalTime = typeof decodedContent?.total_time_minutes === "number"
      ? `${decodedContent.total_time_minutes} min`
      : "";
    const difficulty = (decodedContent?.difficulty as string | undefined) || "";

    return `
      <div class="embed-app-icon nutrition">
        <span class="icon icon_nutrition"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${esc(String(title))}</div>
        ${totalTime ? `<div class="embed-text-subline">${esc(totalTime)}</div>` : ""}
        ${difficulty ? `<div class="embed-text-subline">${esc(difficulty)}</div>` : ""}
      </div>
    `;
  }

  /**
   * Render a weather-day child embed using WeatherDayEmbedPreview.
   */
  private async renderWeatherDayComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping WeatherDayEmbedPreview mount - target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(WeatherDayEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          date: decodedContent?.date as string | undefined,
          locationName: decodedContent?.location_name as string | undefined,
          provider: (decodedContent?.provider as string | undefined) || "Weather",
          condition: decodedContent?.condition as string | undefined,
          icon: decodedContent?.icon as string | undefined,
          temperatureMinC: decodedContent?.temperature_min_c as number | undefined,
          temperatureMaxC: decodedContent?.temperature_max_c as number | undefined,
          precipitationTotalMm: decodedContent?.precipitation_total_mm as number | undefined,
          precipitationProbabilityMaxPct: decodedContent?.precipitation_probability_max_pct as number | undefined,
          rainHours: decodedContent?.rain_hours as number | undefined,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error"
            | "cancelled",
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted WeatherDayEmbedPreview:", {
        embedId,
        date: decodedContent?.date,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount WeatherDayEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Weather preview unavailable</div>`;
    }
  }

  /**
   * Render a task child embed using TaskEmbedPreview.
   */
  private async renderTaskChildComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping TaskEmbedPreview mount - target detached from DOM",
      );
      return;
    }

    try {
      const { default: TaskEmbedPreview } = await import("../../../embeds/tasks/TaskEmbedPreview.svelte");
      const component = mount(TaskEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          taskId: (decodedContent?.task_id || decodedContent?.id || "") as string,
          shortId: (decodedContent?.short_id || "") as string,
          title: (decodedContent?.title || "") as string,
          description: (decodedContent?.description || "") as string,
          status: (decodedContent?.status || "todo") as string,
          assignee: (decodedContent?.assignee || decodedContent?.assignee_type || "") as string,
          dueDate: (decodedContent?.due_date || "") as string,
          projectName: (decodedContent?.project_name || "") as string,
          validation: normalizeTaskResult(embedId, decodedContent ?? {}).validation,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
    } catch (err) {
      console.error("[GroupRenderer] Failed to mount TaskEmbedPreview:", err);
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Task preview unavailable</div>`;
    }
  }

  /**
   * Render a workflow child embed using WorkflowEmbedPreview.
   */
  private async renderWorkflowChildComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping WorkflowEmbedPreview mount - target detached from DOM",
      );
      return;
    }

    try {
      const { default: WorkflowEmbedPreview } = await import("../../../embeds/workflows/WorkflowEmbedPreview.svelte");
      const component = mount(WorkflowEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          workflowId: (decodedContent?.workflow_id || decodedContent?.id || "") as string,
          title: (decodedContent?.title || "") as string,
          description: (decodedContent?.description || "") as string,
          status: (decodedContent?.status || "manual") as string,
          enabled: typeof decodedContent?.enabled === "boolean" ? decodedContent.enabled : true,
          triggerSummary: (decodedContent?.trigger_summary || "") as string,
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
    } catch (err) {
      console.error("[GroupRenderer] Failed to mount WorkflowEmbedPreview:", err);
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Workflow preview unavailable</div>`;
    }
  }

  /**
   * HTML fallback renderer for weather-day embeds.
   */
  private async renderWeatherDayItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const date = decodedContent?.date || "Weather day";
    const condition = decodedContent?.condition || "forecast";
    const min = decodedContent?.temperature_min_c;
    const max = decodedContent?.temperature_max_c;
    const temp = typeof min === "number" && typeof max === "number"
      ? `${Math.round(min)}° / ${Math.round(max)}°`
      : "";

    return `
      <div class="embed-app-icon weather">
        <span class="icon icon_weather"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${esc(String(date))}</div>
        <div class="embed-text-subline">${esc(String(condition))}${temp ? ` · ${esc(temp)}` : ""}</div>
      </div>
    `;
  }

  /**
   * Render a social media post child embed using SocialMediaPostEmbedPreview.
   */
  private async renderSocialMediaPostComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null = null,
    decodedContent: DecodedEmbedContent | null = null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";

    const existingComponent = mountedComponents.get(content);
    if (existingComponent) {
      try {
        unmount(existingComponent);
      } catch (e) {
        console.warn("[GroupRenderer] Error unmounting existing component:", e);
      }
    }
    disposeEmbedTree(content, false);
    content.innerHTML = "";

    if (!content.isConnected) {
      console.warn(
        "[GroupRenderer] Skipping SocialMediaPostEmbedPreview mount - target detached from DOM",
      );
      return;
    }

    try {
      const component = mount(SocialMediaPostEmbedPreview, {
        target: content,
        props: {
          id: embedId,
          platform: decodedContent?.platform as string | undefined,
          page: decodedContent?.page as string | undefined,
          title: decodedContent?.title as string | undefined,
          body: decodedContent?.body as string | undefined,
          author: decodedContent?.author as string | undefined,
          author_display_name: decodedContent?.author_display_name as string | undefined,
          author_avatar_url: decodedContent?.author_avatar_url as string | undefined,
          media_url: decodedContent?.media_url as string | undefined,
          thumbnail_url: decodedContent?.thumbnail_url as string | undefined,
          like_count: typeof decodedContent?.like_count === "number" ? decodedContent.like_count : undefined,
          reply_count: typeof decodedContent?.reply_count === "number" ? decodedContent.reply_count : undefined,
          repost_count: typeof decodedContent?.repost_count === "number" ? decodedContent.repost_count : undefined,
          status: (embedData?.status || item.status || "finished") as
            | "processing"
            | "finished"
            | "error",
          isMobile: false,
          onFullscreen: () =>
            this.openFullscreen(item, embedData, decodedContent),
        },
      });

      mountedComponents.set(content, component);
      console.debug("[GroupRenderer] Mounted SocialMediaPostEmbedPreview:", {
        embedId,
        title: decodedContent?.title,
      });
    } catch (err) {
      console.error(
        "[GroupRenderer] Failed to mount SocialMediaPostEmbedPreview:",
        err,
      );
      disposeEmbedTree(content, false);
      content.innerHTML = `<div style="padding:10px;color:var(--color-font-secondary)">Social post preview unavailable</div>`;
    }
  }

  /**
   * HTML fallback renderer for social-media-post embeds.
   */
  private async renderSocialMediaPostItem(
    _item: EmbedNodeAttributes,
    _embedData?: EmbedData | null,
    decodedContent: DecodedEmbedContent | null = null,
  ): Promise<string> {
    const esc = (s: string) =>
      s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const title = decodedContent?.title || "Social post";
    const author = decodedContent?.author || decodedContent?.page || decodedContent?.platform || "";
    const body = decodedContent?.body || "";

    return `
      <div class="embed-app-icon socialmedia">
        <span class="icon icon_socialmedia"></span>
      </div>
      <div class="embed-text-content">
        <div class="embed-text-line">${esc(String(title))}</div>
        ${author ? `<div class="embed-text-subline">${esc(String(author))}</div>` : ""}
        ${body ? `<div class="embed-text-subline">${esc(String(body)).slice(0, 140)}</div>` : ""}
      </div>
    `;
  }

  private async renderFileComponent(
    item: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
    content: HTMLElement,
  ): Promise<void> {
    const embedId = item.contentRef?.replace("embed:", "") || item.id || "";
    const existingComponent = mountedComponents.get(content);
    if (existingComponent) await unmount(existingComponent);
    disposeEmbedTree(content, false);
    content.innerHTML = "";
    if (!content.isConnected) return;

    const { default: FileEmbedPreview } = await import("../../../embeds/file/FileEmbedPreview.svelte");
    const component = mount(FileEmbedPreview, {
      target: content,
      props: {
        id: embedId,
        filename: decodedContent?.filename as string | undefined,
        path: (decodedContent?.normalized_path || decodedContent?.path) as string | undefined,
        mimeType: decodedContent?.mime_type as string | undefined,
        sizeBytes: decodedContent?.size_bytes as number | undefined,
        status: (embedData?.status || decodedContent?.status || "finished") as "processing" | "finished" | "error" | "cancelled",
        isMobile: false,
        onFullscreen: () => this.openFullscreen(item, embedData, decodedContent),
      },
    });
    mountedComponents.set(content, component);
  }

  /**
   * Open fullscreen view for an embed
   */
  private async openFullscreen(
    attrs: EmbedNodeAttributes,
    embedData: EmbedData | null,
    decodedContent: DecodedEmbedContent | null,
  ): Promise<void> {
    const sourceChatId = attrs.sourceChatId ?? null;
    // Determine embed type from attrs
    const embedType = attrs.type === "web-website" ? "website" : attrs.type;
    const normalizedEmbedType = registryNormalizeEmbedType(embedType) || embedType;

    // For preview embeds (contentRef starts with 'preview:'), decodedContent is
    // always null because preview embeds are not stored in EmbedStore. We
    // synthesise a minimal decodedContent object from the node attrs so that
    // ActiveChat.svelte's `{#if decodedContent?.code …}` condition is truthy
    // and the fullscreen component receives the code content correctly.
    let finalDecodedContent = decodedContent;
    if (!finalDecodedContent && attrs.contentRef?.startsWith("preview:")) {
      finalDecodedContent = {
        code: attrs.code || "",
        language: attrs.language || "text",
        filename: attrs.filename || "",
        lineCount: attrs.lineCount || 0,
      };
      console.debug(
        "[GroupRenderer] Built synthetic decodedContent for preview embed fullscreen",
        {
          contentRef: attrs.contentRef,
          codeLength: (attrs.code || "").length,
          language: attrs.language,
          filename: attrs.filename,
        },
      );
    }

    const fullscreenDecodedContent: DecodedEmbedContent = {
      ...(finalDecodedContent ?? {}),
    };
    const attrsRecord = attrs as unknown as Record<string, unknown>;
    fullscreenDecodedContent.app_id ||= embedData?.app_id || attrsRecord.app_id;
    fullscreenDecodedContent.skill_id ||= embedData?.skill_id || attrsRecord.skill_id;
    fullscreenDecodedContent.query ||= embedData?.query || attrsRecord.query;
    fullscreenDecodedContent.provider ||= embedData?.provider || attrsRecord.provider;
    fullscreenDecodedContent.embed_ids ||= embedData?.embed_ids || attrsRecord.embed_ids;
    finalDecodedContent = fullscreenDecodedContent;

    const rawEmbedId = attrs.contentRef?.startsWith("embed:")
      ? attrs.contentRef.replace("embed:", "")
      : attrs.id;
    let targetEmbedId = rawEmbedId;
    let focusChildEmbedId: string | undefined;
    let targetEmbedType = normalizedEmbedType;
    let targetEmbedData = embedData;
    let targetDecodedContent = finalDecodedContent;
    let targetAttrs: EmbedNodeAttributes | undefined = attrs;

    const directRegistryKey = resolveRegistryKey(
      normalizedEmbedType,
      finalDecodedContent ?? undefined,
    );
    const canOpenDirectly = !!directRegistryKey &&
      hasFullscreenComponent(directRegistryKey);

    if (rawEmbedId && attrs.contentRef?.startsWith("embed:") && !canOpenDirectly) {
      try {
        const resolvedTarget = await resolveEmbedFullscreenTarget(rawEmbedId, {
          embedType: normalizedEmbedType,
          decodedContent: finalDecodedContent ?? undefined,
          exampleResolver: (id) => resolveExampleFullscreenTarget(id, sourceChatId),
          exampleOnly: !!sourceChatId && isExampleChat(sourceChatId),
        });
        targetEmbedId = resolvedTarget.targetEmbedId;
        focusChildEmbedId = resolvedTarget.focusChildEmbedId;

        if (focusChildEmbedId) {
          targetEmbedType = "app-skill-use";
          targetEmbedData = null;
          targetDecodedContent = null;
          targetAttrs = undefined;
        }
      } catch (error) {
        console.warn("[GroupRenderer] Failed to resolve fullscreen target:", error);
      }
    }

    // Dispatch custom event to open fullscreen view. Child embeds with their
    // own fullscreen open directly; others route through a parent container.
    const detail = {
      embedId: targetEmbedId,
      embedData: targetEmbedData,
      decodedContent: targetDecodedContent,
      embedType: targetEmbedType,
      attrs: targetAttrs,
      focusChildEmbedId,
      sourceChatId,
    };
    dispatchEmbedFullscreen(detail);
    console.debug("[GroupRenderer] Dispatched fullscreen event:", detail);
  }

  toMarkdown(attrs: EmbedNodeAttributes): string {
    // Use the group handler to convert to markdown
    return groupHandlerRegistry.groupToMarkdown(attrs);
  }
}
