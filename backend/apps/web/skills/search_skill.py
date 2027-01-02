# backend/apps/web/skills/search_skill.py
#
# Web search skill implementation.
# Provides web search functionality using the Brave Search API.
#
# This skill supports multiple search queries in a single request,
# processing them in parallel (up to 5 parallel requests).

import logging
import os
import yaml
import re
import html
from typing import Dict, Any, List, Optional, Tuple
from pydantic import BaseModel, Field
from celery import Celery  # For Celery type hinting

from backend.apps.base_skill import BaseSkill
from backend.shared.providers.brave.brave_search import SEARCH_QUOTA_USED_UP, BraveSearchKeyMissing, search_web
from backend.shared.python_utils.domain_filter import load_tabloid_blocklist, filter_results_by_domain
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.python_utils.internal_llm_policy import InternalLlmPolicy, policy_from_skill_kwargs
from backend.shared.python_utils.app_skill_helpers import check_rate_limit, wait_for_rate_limit
from backend.shared.python_utils.app_skill_output_safety import (
    APP_SKILL_SURFACE_REST,
    AppSkillOutputSafetyContext,
    is_central_app_skill_dispatch,
    sanitize_app_skill_output,
)
from backend.shared.python_utils.search_relevance import (
    MAX_RELEVANCE_CRITERIA_CHARS,
    normalize_relevance_criteria,
    normalize_url_for_deduplication,
    rank_search_candidates,
    stable_deduplicate_candidates,
)
# RateLimitScheduledException is no longer caught here - it bubbles up to route handler
from backend.core.api.app.services.cache import CacheService
from backend.shared.providers.youtube.youtube_metadata import (
    extract_youtube_id_from_url,
    get_video_metadata_batched,
    get_channel_thumbnails_batched,
)
from backend.apps.web.skills.search_fixture import (
    build_e2e_web_fixture_results,
    is_e2e_web_fixture_query,
    wait_camera_search_provider_fixture,
    wait_throttled_search_provider_fixture,
)

logger = logging.getLogger(__name__)

# Contract: contracts/features/app-skills/web-search/contract.yml
MAX_SEARCH_REQUESTS = 5
MAX_SEARCH_QUERY_LENGTH = 400
MIN_SEARCH_RESULT_COUNT = 1
MAX_SEARCH_RESULT_COUNT = 20
SAFE_PROVIDER_ERROR = "Search provider request failed. Please try again."
# A setup state, not a transient failure: retrying cannot help, so the model must
# say plainly that search is not configured on this server.
NO_SEARCH_KEY_ERROR = (
    "Web search is not set up on this server: no search provider key is configured. "
    "Do not retry. Tell the user that web search needs a Brave Search API key, which the "
    "server admin adds as SECRET__BRAVE__API_KEY in the .env file before running "
    "'openmates server start' again."
)

# When tabloid filtering is active, request more results from the API to compensate
# for results that will be filtered out. This ensures users still get their requested count.
TABLOID_FILTER_OVER_REQUEST_COUNT = 15
# Default number of results to return to the user after filtering
DEFAULT_RESULT_COUNT = 10


def strip_html_tags(text: str) -> str:
    """
    Strip HTML tags from text to produce clean plain text.
    
    This function removes all HTML tags (like <strong>, <em>, <b>, <i>, <a>, etc.)
    and decodes HTML entities to produce clean text for storage and rendering.
    
    Benefits of server-side stripping:
    - Reduces data size (smaller encrypted payloads)
    - Simplifies client-side rendering (no HTML parsing needed)
    - Ensures consistent display across all platforms
    - Prevents potential XSS vectors
    
    Args:
        text: Text that may contain HTML tags
        
    Returns:
        Clean text with all HTML tags removed and entities decoded
    """
    if not text:
        return text
    
    # Decode first so provider-encoded tags cannot reappear after stripping.
    cleaned = html.unescape(text)
    cleaned = re.sub(r'<[^>]*>', '', cleaned)
    
    # Clean up extra whitespace that might result from removed tags
    cleaned = re.sub(r'\s+', ' ', cleaned).strip()
    
    return cleaned


def _allowlisted_object(value: Any, *fields: str) -> Optional[Dict[str, Any]]:
    """Preserve only UI metadata fields that cannot carry provider-owned extras."""
    if not isinstance(value, dict):
        return None
    allowed = {field: value[field] for field in fields if value.get(field) is not None}
    return allowed or None


class WebSearchRequestItem(BaseModel):
    """A single web search request."""

    id: Optional[Any] = Field(
        default=None,
        description="Optional caller-supplied ID for correlating responses to requests. "
            "Auto-generated as a sequential integer if not provided.",
    )

    query: str = Field(description="Search query string (e.g. 'Python async', 'FastAPI best practices').")
    count: int = Field(default=10, description="Number of results for this request (max 20, default 10).")
    relevance_criteria: Optional[str] = Field(
        default=None,
        max_length=MAX_RELEVANCE_CRITERIA_CHARS,
        description=(
            "Optional concise natural-language purpose or preference used to rank a larger "
            "candidate pool. Populate it when the user states a material goal that should "
            "change ordering; omit it for a plain search and never invent preferences."
        ),
    )
    country: Optional[str] = Field(
        default=None,
        description="Country code for localized results (e.g. 'US', 'DE', 'GB'). Defaults to 'us'.",
    )
    search_lang: Optional[str] = Field(
        default=None,
        description="Language code for search (e.g. 'en', 'de', 'fr'). Defaults to 'en'.",
    )
    safesearch: Optional[str] = Field(
        default=None,
        description="Safe search setting: 'off', 'moderate', or 'strict'.",
    )
    freshness: Optional[str] = Field(
        default=None,
        description="Filter by recency: 'pd' (past day), 'pw' (past week), 'pm' (past month), "
        "'py' (past year), or a custom date range 'YYYY-MM-DDtoYYYY-MM-DD' "
        "(e.g. '2026-01-01to2026-01-31' for January 2026).",
    )


class SearchRequest(BaseModel):
    """
    Request model for web search skill.
    Always uses 'requests' array format for consistency and parallel processing support.
    Each request specifies its own parameters with defaults defined in the tool_schema.
    """
    requests: List[WebSearchRequestItem] = Field(
        ...,
        description="Array of web search request objects. Each object must contain 'query' and can include optional parameters (count, country, search_lang, safesearch)."
    )


class SearchResult(BaseModel):
    """Individual search result model."""
    title: str
    url: str
    description: str
    age: Optional[str] = None
    page_age: Optional[str] = None
    meta_url: Optional[Dict[str, Any]] = None
    language: Optional[str] = None
    family_friendly: Optional[bool] = True


class SearchResponse(BaseModel):
    """Response model for web search skill."""
    # Results are grouped by request id - each entry contains 'id' and 'results' array
    # This structure allows clients to match responses to original requests without redundant data
    results: List[Dict[str, Any]] = Field(
        default_factory=list,
        description="List of request results. Each entry contains 'id' (matching request id) and 'results' array with actual search results for that request."
    )
    provider: str = Field(
        default="Brave Search",
        description="The search provider used (e.g., 'Brave Search')"
    )
    suggestions_follow_up_requests: Optional[List[str]] = Field(
        None,
        description="Suggested follow-up actions based on search results"
    )
    error: Optional[str] = Field(None, description="Error message if search failed")
    ignore_fields_for_inference: Optional[List[str]] = Field(
        default_factory=lambda: [
            "type",
            "hash",
            "meta_url.favicon",
            "thumbnail.original"
        ],
        description="List of field paths (supports dot notation) that should be excluded from LLM inference to reduce token usage. These fields are preserved in chat history for UI rendering but filtered out before sending to LLM."
    )
    # preview_data removed: redundant metadata that can be derived from results and input
    # preview_data: Optional[Dict[str, Any]] = Field(
    #     None,
    #     description="Preview data for frontend rendering. This is skill-specific metadata for UI display (e.g., query, result_count, etc.). Does NOT include actual results - those are in 'results' field."
    # )


class SearchSkill(BaseSkill):
    """
    Web search skill that uses Brave Search API to search the web.
    
    Supports multiple search queries in a single request, processing them in parallel.
    Each query is executed independently and results are combined.
    
    ARCHITECTURE DECISION: Direct Async Execution vs Celery Tasks
    ==============================================================
    
    This skill executes directly in the FastAPI route handler (app-web container) using
    async/await, rather than dispatching to a Celery task in app-web-worker. This is an
    intentional architectural decision for the following reasons:
    
    1. **Performance & Latency**
       - Web search is a quick operation (typically 0.5-2 seconds)
       - Direct async execution has ~0ms overhead vs Celery's ~50-200ms overhead
         (task dispatch + queue wait + result retrieval)
       - Users expect immediate results for search queries
    
    2. **Non-Blocking Concurrency**
       - The execute() method uses async/await, making it non-blocking
       - FastAPI's event loop can handle thousands of concurrent requests efficiently
       - During I/O operations (HTTP calls to Brave API, content sanitization), the
         event loop yields control, allowing other requests to be processed
       - This is NOT blocking - multiple requests are processed concurrently
    
    3. **I/O-Bound Nature**
       - Web search is primarily I/O-bound (network calls, not CPU-intensive)
       - Async I/O is perfectly suited for this use case
       - No CPU-bound work that would benefit from separate worker processes
    
    4. **Simplicity**
       - Direct execution is simpler: no task queue, no polling, no result storage
       - Easier to debug and monitor (logs appear directly in app-web)
       - Fewer moving parts = fewer failure points
    
    When to Use Celery Instead:
    ---------------------------
    Celery tasks are appropriate for:
    - Long-running operations (>5 seconds)
    - CPU-intensive work that would block the event loop
    - Operations requiring retry mechanisms and task queuing
    - Operations that need to be processed in background (fire-and-forget)
    - Operations requiring independent worker scaling
    
    Examples of skills that SHOULD use Celery:
    - AI chat processing (long-running, complex)
    - Image generation (CPU-intensive, long-running)
    - Large data processing tasks
    
    Examples of skills that should use direct async (like this one):
    - Web search (quick, I/O-bound)
    - Quick API lookups
    - Simple data transformations
    - Fast external service calls
    
    Current Implementation:
    ----------------------
    - Executes in: app-web (FastAPI container)
    - Execution model: Direct async execution via async/await
    - Concurrency: Handled by FastAPI's async event loop
    - Blocking: NO - async I/O operations yield control to event loop
    - Scalability: Excellent - FastAPI handles thousands of concurrent requests
    """
    
    def __init__(self,
                 app,  # BaseApp instance - required by BaseSkill
                 app_id: str,
                 skill_id: str,
                 skill_name: str,  # Changed from 'name' to match BaseSkill
                 skill_description: str,  # Changed from 'description' to match BaseSkill
                 full_model_reference: Optional[str] = None,  # From skill's app.yml definition
                 pricing_config: Optional[Dict[str, Any]] = None,  # From skill's app.yml definition
                 celery_producer: Optional[Celery] = None,  # Added to match BaseSkill
                 # This is for SearchSkill's specific operational defaults from its 'default_config' block in app.yml
                 skill_operational_defaults: Optional[Dict[str, Any]] = None
                 ):
        """
        Initialize SearchSkill.
        
        Args:
            app: BaseApp instance - required by BaseSkill
            app_id: The ID of the app this skill belongs to
            skill_id: Unique identifier for this skill
            skill_name: Display name for the skill
            skill_description: Description of what the skill does
            full_model_reference: Optional model reference if skill uses a specific model
            pricing_config: Optional pricing configuration for this skill
            celery_producer: Optional Celery instance for async task processing
            skill_operational_defaults: Optional skill-specific operational defaults from app.yml
        """
        # Call BaseSkill constructor with all required parameters (excluding skill_operational_defaults)
        super().__init__(
            app=app,
            app_id=app_id,
            skill_id=skill_id,
            skill_name=skill_name,
            skill_description=skill_description,
            full_model_reference=full_model_reference,
            pricing_config=pricing_config,
            celery_producer=celery_producer
        )
        
        # Store skill_operational_defaults if provided (for future use if needed)
        # Currently SearchSkill doesn't use operational defaults, but we accept it for consistency
        if skill_operational_defaults:
            logger.debug(f"SearchSkill '{self.skill_name}' received operational_defaults: {skill_operational_defaults}")
            # Future: Parse and use skill_operational_defaults if SearchSkill needs specific config
        
        # Load follow-up suggestions from app.yml
        # The app.yml file is located in the same directory as this skill's parent app
        self.suggestions_follow_up_requests: List[str] = []
        self._load_suggestions_from_app_yml()
        
        self.secrets_manager: Optional[SecretsManager] = None
    
    def _load_suggestions_from_app_yml(self) -> None:
        """
        Load follow-up suggestions from app.yml file.
        
        The suggestions are defined in app.yml under:
        skills[].suggestions_follow_up_requests
        
        If the suggestions cannot be loaded from YAML, the list will remain empty.
        """
        try:
            # Get the app directory (parent of skills directory)
            current_file_dir = os.path.dirname(os.path.abspath(__file__))
            app_dir = os.path.dirname(current_file_dir)  # Go up from skills/ to app/
            app_yml_path = os.path.join(app_dir, "app.yml")
            
            if not os.path.exists(app_yml_path):
                logger.error(f"app.yml not found at {app_yml_path}, suggestions_follow_up_requests will be empty")
                self.suggestions_follow_up_requests = []
                return
            
            with open(app_yml_path, 'r', encoding='utf-8') as f:
                app_config = yaml.safe_load(f)
            
            if not app_config:
                logger.error(f"app.yml is empty at {app_yml_path}, suggestions_follow_up_requests will be empty")
                self.suggestions_follow_up_requests = []
                return
            
            # Find the search skill in the skills list
            skills = app_config.get("skills", [])
            for skill in skills:
                if skill.get("id", "").strip() == "search":
                    suggestions = skill.get("suggestions_follow_up_requests", [])
                    if suggestions and isinstance(suggestions, list):
                        self.suggestions_follow_up_requests = [str(s) for s in suggestions]
                        logger.debug(f"Loaded {len(self.suggestions_follow_up_requests)} follow-up suggestions from app.yml")
                        return
                    else:
                        logger.warning("Follow-up suggestions not found or invalid in app.yml for search skill, suggestions_follow_up_requests will be empty")
                        self.suggestions_follow_up_requests = []
                        return
            
            # If search skill not found
            logger.error("Search skill not found in app.yml, suggestions_follow_up_requests will be empty")
            self.suggestions_follow_up_requests = []
            
        except Exception as e:
            logger.error(f"Error loading follow-up suggestions from app.yml: {e}", exc_info=True)
            self.suggestions_follow_up_requests = []

    def _partition_contract_valid_requests(
        self,
        requests: List[Dict[str, Any]],
    ) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]], List[str], Optional[str]]:
        """Validate Web Search contract constraints not covered by BaseSkill."""
        if not isinstance(requests, list):
            return ([], [], [], "Web search 'requests' must be an array.")
        if len(requests) > MAX_SEARCH_REQUESTS:
            return (
                [],
                [],
                [],
                f"Web search accepts at most {MAX_SEARCH_REQUESTS} requests per invocation.",
            )
        if any(not isinstance(req, dict) for req in requests):
            return ([], [], [], "Every web search request must be an object.")

        validated_requests, invalid_grouped_results, validation_errors, error = self._partition_requests_by_required_fields(
            requests=requests,
            required_fields=["query"],
            field_display_names={"query": "query"},
            empty_error_message="No search requests provided. 'requests' array must contain at least one request with a 'query' field.",
            logger=logger,
        )
        if error:
            return ([], [], [], error)

        contract_valid_requests: List[Dict[str, Any]] = []
        for req in validated_requests:
            request_id = req.get("id")
            query = req.get("query")
            count = req.get("count", DEFAULT_RESULT_COUNT)
            raw_relevance_criteria = req.get("relevance_criteria")
            item_errors: List[str] = []

            if not isinstance(query, str) or not query.strip():
                item_errors.append("query must be a non-blank string")
            elif len(query.strip()) > MAX_SEARCH_QUERY_LENGTH:
                item_errors.append(f"query must be at most {MAX_SEARCH_QUERY_LENGTH} characters")

            if isinstance(count, bool) or not isinstance(count, int):
                item_errors.append("count must be an integer")
            elif count < MIN_SEARCH_RESULT_COUNT or count > MAX_SEARCH_RESULT_COUNT:
                item_errors.append(
                    f"count must be between {MIN_SEARCH_RESULT_COUNT} and {MAX_SEARCH_RESULT_COUNT}"
                )

            try:
                relevance_criteria = normalize_relevance_criteria(raw_relevance_criteria)
            except ValueError as exc:
                item_errors.append(str(exc))
                relevance_criteria = None

            if item_errors:
                error_message = f"Request id {request_id} is invalid: {', '.join(item_errors)}"
                invalid_grouped_results.append({
                    "id": request_id,
                    "results": [],
                    "error": error_message,
                })
                validation_errors.append(error_message)
                continue

            req["query"] = query.strip()
            req["count"] = count
            if relevance_criteria:
                req["relevance_criteria"] = relevance_criteria
            else:
                req.pop("relevance_criteria", None)
            contract_valid_requests.append(req)

        return (contract_valid_requests, invalid_grouped_results, validation_errors, None)

    @staticmethod
    def _normalize_result_age(result: Dict[str, Any]) -> Optional[str]:
        age = result.get("age", result.get("page_age"))
        return age if age else None
    
    async def _process_single_search_request(
        self,
        req: Dict[str, Any],
        request_id: Any,
        secrets_manager: SecretsManager,
        cache_service: CacheService,
        policy: Optional[InternalLlmPolicy] = None,
    ) -> Tuple[Any, List[Dict[str, Any]], Optional[str]]:
        """
        Process a single search request.
        
        This method handles all the logic for processing one search request:
        - Parameter extraction and validation
        - Rate limit checking
        - API call to Brave Search
        - Content sanitization
        - Result formatting
        
        Args:
            req: Request dictionary with query and optional parameters
            request_id: The id of this request (for matching in response)
            secrets_manager: SecretsManager instance
            cache_service: CacheService instance for rate limiting
        
        Returns:
            Tuple of (request_id, results_list, error_string_or_none)
            - request_id: The id of the request (for grouping in response)
            - results_list: List of search result previews (empty if error)
            - error_string_or_none: Error message if processing failed, None if successful
        """
        # Extract query and parameters from request
        search_query = req.get("query") or req.get("q")
        if not search_query:
            return (request_id, [], "Missing 'query' parameter")
        
        # Extract request-specific parameters (with defaults from schema).
        # NOTE: Pydantic model_dump() serialises Optional[str] = None as None (not the
        # string "None"). req.get(key, default) returns None (not default) when the key
        # is present with value None. We therefore use "or <default>" to treat both None
        # and empty-string the same as "not provided", preventing httpx from sending
        # None/empty values to the Brave API (which rejects them with 422).
        req_count = req.get("count") or DEFAULT_RESULT_COUNT
        req_country_raw = req.get("country") or "us"
        req_lang = req.get("search_lang") or "en"
        _raw_safesearch = req.get("safesearch") or None
        # Validate safesearch — Brave Web API rejects anything except 'off', 'moderate', 'strict'.
        VALID_SAFESEARCH_VALUES = {"off", "moderate", "strict"}
        if _raw_safesearch and _raw_safesearch in VALID_SAFESEARCH_VALUES:
            req_safesearch = _raw_safesearch
        else:
            if _raw_safesearch:
                logger.warning(
                    f"Invalid safesearch value '{_raw_safesearch}' for web search '{search_query}' "
                    f"(id: {request_id}). Valid values: {sorted(VALID_SAFESEARCH_VALUES)}. Falling back to 'moderate'."
                )
            req_safesearch = "moderate"
        req_freshness = req.get("freshness") or None
        # Default to web articles only (excludes news, videos, discussions, etc.)
        req_result_filter = req.get("result_filter") or "web"
        # Tabloid/boulevard domain filtering — enabled by default
        req_filter_tabloids = req.get("filter_tabloids", True)
        relevance_criteria = req.get("relevance_criteria")
        
        # When tabloid filtering is active, over-request from the API to compensate
        # for results that will be removed. This ensures users still get their requested count.
        api_count = (
            20
            if relevance_criteria
            else TABLOID_FILTER_OVER_REQUEST_COUNT if req_filter_tabloids else req_count
        )
        
        # CRITICAL: Validate and correct country code to ensure it's valid for Brave Search API
        # Valid codes: AR, AU, AT, BE, BR, CA, CL, DK, FI, FR, DE, GR, HK, IN, ID, IT, JP, KR, MY, MX, NL, NZ, NO, CN, PL, PT, PH, RU, SA, ZA, ES, SE, CH, TW, TR, GB, US, ALL
        VALID_BRAVE_COUNTRY_CODES = {
            "AR", "AU", "AT", "BE", "BR", "CA", "CL", "DK", "FI", "FR", "DE", "GR", "HK", 
            "IN", "ID", "IT", "JP", "KR", "MY", "MX", "NL", "NZ", "NO", "CN", "PL", "PT", 
            "PH", "RU", "SA", "ZA", "ES", "SE", "CH", "TW", "TR", "GB", "US", "ALL"
        }
        req_country_upper = req_country_raw.upper() if req_country_raw else "US"
        if req_country_upper not in VALID_BRAVE_COUNTRY_CODES:
            # Invalid country code - log warning and fallback to "us"
            logger.warning(
                f"Invalid country code '{req_country_raw}' for search '{search_query}' (id: {request_id}). "
                f"Valid codes: {sorted(VALID_BRAVE_COUNTRY_CODES)}. Falling back to 'us'."
            )
            req_country = "us"
        else:
            req_country = req_country_upper
        
        logger.debug(f"Executing search (id: {request_id}): query='{search_query}', country='{req_country}', result_filter='{req_result_filter}'")
        if is_e2e_web_fixture_query(search_query):
            await wait_camera_search_provider_fixture(search_query)
            await wait_throttled_search_provider_fixture(search_query, cache_service)
            fixture_results = build_e2e_web_fixture_results(req_count)
            logger.info(
                "Web search (id: %s) using dev/test fixture results for query '%s'",
                request_id,
                search_query,
            )
            return (request_id, fixture_results, None)
        
        try:
            # Check and enforce rate limits before calling external API
            # According to app_skills.md: "Requests are never rejected due to rate limits.
            # Instead, they're queued and processed when limits allow."
            provider_id = "brave"  # Brave Search provider
            skill_id = "search"
            
            # Check rate limit
            is_allowed, retry_after = await check_rate_limit(
                provider_id=provider_id,
                skill_id=skill_id,
                cache_service=cache_service
            )
            
            # If rate limited, wait for the limit to reset
            if not is_allowed:
                logger.info(f"Rate limit hit for search '{search_query}' (id: {request_id}), waiting for reset...")
                try:
                    # Try to get celery_producer from app if available
                    celery_producer = None
                    celery_task_context = None
                    if hasattr(self.app, 'celery_producer') and self.app.celery_producer:
                        celery_producer = self.app.celery_producer
                        celery_task_context = {
                            "app_id": self.app_id,
                            "skill_id": self.skill_id,
                            "arguments": {
                                "query": search_query,
                                "count": req_count,
                                "country": req_country,
                                "search_lang": req_lang,
                                "safesearch": req_safesearch
                            },
                            # Include chat context for followup message generation
                            "chat_id": self._current_chat_id,
                            "message_id": self._current_message_id
                        }
                    
                    # Wait for rate limit - if rate limit requires long wait, this will raise
                    # RateLimitScheduledException which should bubble up to route handler
                    await wait_for_rate_limit(
                        provider_id=provider_id,
                        skill_id=skill_id,
                        cache_service=cache_service,
                        celery_producer=celery_producer,
                        celery_task_context=celery_task_context
                    )
                except Exception:
                    # Re-raise exceptions from wait_for_rate_limit (e.g., RateLimitScheduledException)
                    # These should bubble up to the route handler
                    raise
            
            async def _search_page(offset: int) -> Dict[str, Any]:
                return await search_web(
                    query=search_query,
                    secrets_manager=secrets_manager,
                    count=api_count,
                    country=req_country,
                    search_lang=req_lang,
                    safesearch=req_safesearch,
                    extra_snippets=True,
                    freshness=req_freshness,
                    result_filter=req_result_filter,
                    offset=offset,
                )

            # Ranked web search uses exactly two bounded Brave pages. Sequential
            # calls avoid a needless rate-limit burst and preserve page order for
            # deterministic fallback. A second-page shortfall keeps page one.
            search_result = await _search_page(0)
            
            if search_result.get("error"):
                logger.warning(
                    "Search provider failure for request id %s: %s",
                    request_id,
                    search_result.get("error"),
                )
                quota_used_up = search_result["error"] == SEARCH_QUOTA_USED_UP
                return (request_id, [], SEARCH_QUOTA_USED_UP if quota_used_up else SAFE_PROVIDER_ERROR)
            
            results = list(search_result.get("results", []))
            if relevance_criteria:
                try:
                    second_page = await _search_page(1)
                except Exception as exc:
                    logger.warning(
                        "Second Brave web candidate page raised for request id %s error_type=%s",
                        request_id,
                        type(exc).__name__,
                    )
                    second_page = {"results": []}
                if second_page.get("error"):
                    logger.warning(
                        "Second Brave web candidate page unavailable for request id %s",
                        request_id,
                    )
                else:
                    results.extend(second_page.get("results", []))
            
            # Apply tabloid/boulevard domain filtering if enabled
            if req_filter_tabloids:
                blocked_domains = load_tabloid_blocklist()
                if blocked_domains:
                    results = filter_results_by_domain(results, blocked_domains)

            if relevance_criteria:
                results = stable_deduplicate_candidates(
                    results,
                    key=lambda item: normalize_url_for_deduplication(item.get("url")),
                )[:40]
                projections = []
                for result in results:
                    raw_extra_snippets = result.get("extra_snippets", [])
                    if not isinstance(raw_extra_snippets, list):
                        raw_extra_snippets = []
                    projections.append({
                        "title": strip_html_tags(result.get("title", "")),
                        "description": strip_html_tags(result.get("description", "")),
                        "extra_snippets": [strip_html_tags(item) for item in raw_extra_snippets[:4]],
                        "url": result.get("url", ""),
                        "source": _allowlisted_object(result.get("profile"), "name"),
                        "age": self._normalize_result_age(result),
                        "language": result.get("language"),
                    })
                ranking = await rank_search_candidates(
                    candidates=results,
                    candidate_projections=projections,
                    relevance_criteria=relevance_criteria,
                    search_parameters={
                        "query": search_query,
                        "country": req_country,
                        "search_lang": req_lang,
                        "freshness": req_freshness,
                        "result_filter": req_result_filter,
                    },
                    profile="web",
                    secrets_manager=secrets_manager,
                    policy=policy,
                )
                results = ranking.candidates

            # Trim after optional ranking so only selected results are enriched.
            if len(results) > req_count:
                results = results[:req_count]
            previews: List[Dict[str, Any]] = []
            task_id = f"search_{request_id}_{search_query[:50]}"
            for result in results:
                raw_extra_snippets = result.get("extra_snippets", [])
                if not isinstance(raw_extra_snippets, list):
                    raw_extra_snippets = []

                previews.append({
                    "type": "search_result",
                    "title": strip_html_tags(result.get("title", "")),
                    "url": result.get("url", ""),
                    "description": strip_html_tags(result.get("description", "")),
                    "age": self._normalize_result_age(result),
                    "page_age": self._normalize_result_age(result),
                    "language": result.get("language"),
                    "family_friendly": result.get("family_friendly", True),
                    "profile": _allowlisted_object(result.get("profile"), "name"),
                    "meta_url": _allowlisted_object(result.get("meta_url"), "favicon"),
                    "thumbnail": _allowlisted_object(result.get("thumbnail"), "src", "original"),
                    "extra_snippets": [strip_html_tags(s) for s in raw_extra_snippets if s],
                    "hash": self._generate_result_hash(result.get("url", "")),
                })
            
            # ── YouTube metadata enrichment ──────────────────────────────────
            # Detect YouTube URLs among web search results and enrich them with
            # YouTube API metadata (views, duration, channel info, etc.) so they
            # render properly as video embeds on the frontend.
            # Uses snake_case field names matching the frontend video embed schema.
            youtube_previews: Dict[str, Dict[str, Any]] = {}  # video_id → preview ref
            for preview in previews:
                vid = extract_youtube_id_from_url(preview.get("url", ""))
                if vid:
                    youtube_previews[vid] = preview

            if youtube_previews:
                logger.info(
                    f"[{task_id}] Enriching {len(youtube_previews)} YouTube result(s) "
                    f"with YouTube API metadata"
                )
                try:
                    yt_metadata = await get_video_metadata_batched(
                        video_ids=list(youtube_previews.keys()),
                        secrets_manager=secrets_manager,
                        batch_size=50,
                    )
                except Exception as e:
                    logger.warning(
                        f"[{task_id}] YouTube metadata fetch failed: {e}. "
                        f"Video embeds will render with basic data only."
                    )
                    yt_metadata = {}

                # Collect channel IDs for thumbnail fetch
                channel_ids = []
                for vid, meta in yt_metadata.items():
                    ch_id = meta.get("snippet", {}).get("channelId")
                    if ch_id:
                        channel_ids.append(ch_id)

                channel_thumbs: Dict[str, str] = {}
                if channel_ids:
                    try:
                        ch_data = await get_channel_thumbnails_batched(
                            channel_ids=channel_ids,
                            secrets_manager=secrets_manager,
                            batch_size=50,
                        )
                        for ch_id, ch_info in ch_data.items():
                            thumbs = ch_info.get("snippet", {}).get("thumbnails", {})
                            channel_thumbs[ch_id] = (
                                thumbs.get("high", {}).get("url")
                                or thumbs.get("medium", {}).get("url")
                                or thumbs.get("default", {}).get("url")
                                or ""
                            )
                    except Exception as e:
                        logger.warning(f"[{task_id}] Channel thumbnail fetch failed: {e}")

                # Merge YouTube metadata into previews using snake_case field names
                # (matching frontend video embed schema used by GroupRenderer / VideoEmbedPreview)
                for vid, preview in youtube_previews.items():
                    meta = yt_metadata.get(vid, {})
                    if not meta:
                        # Even without API metadata, add video_id so the frontend
                        # can derive a thumbnail from the video ID
                        preview["video_id"] = vid
                        continue

                    snippet = meta.get("snippet", {})
                    stats = meta.get("statistics", {})
                    content_d = meta.get("contentDetails", {})

                    ch_id = snippet.get("channelId", "")
                    yt_thumbs = snippet.get("thumbnails", {})
                    yt_thumb = (
                        yt_thumbs.get("maxres", {}).get("url")
                        or yt_thumbs.get("standard", {}).get("url")
                        or yt_thumbs.get("high", {}).get("url")
                        or yt_thumbs.get("medium", {}).get("url")
                        or ""
                    )

                    # Override thumbnail with higher-quality YouTube thumbnail
                    if yt_thumb:
                        preview["thumbnail"] = {"original": yt_thumb}

                    # Add YouTube-specific fields (snake_case for frontend compat)
                    preview["video_id"] = vid
                    preview["channel_name"] = snippet.get("channelTitle", "")
                    preview["channel_id"] = ch_id
                    preview["channel_thumbnail"] = channel_thumbs.get(ch_id, "")
                    preview["view_count"] = int(stats.get("viewCount", 0)) if stats.get("viewCount") else 0
                    preview["like_count"] = int(stats.get("likeCount", 0)) if stats.get("likeCount") else 0
                    preview["published_at"] = snippet.get("publishedAt", "")

                    # Parse ISO 8601 duration (e.g. "PT17M8S") into seconds + formatted
                    raw_dur = content_d.get("duration", "")
                    if raw_dur:
                        preview["duration"] = raw_dur
                        dur_secs = self._parse_iso_duration(raw_dur)
                        preview["duration_seconds"] = dur_secs
                        preview["duration_formatted"] = self._format_duration(dur_secs)
                    else:
                        preview["duration_seconds"] = 0
                        preview["duration_formatted"] = ""

                    logger.debug(
                        f"[{task_id}] Enriched YouTube result {vid}: "
                        f"views={preview.get('view_count')}, "
                        f"channel={preview.get('channel_name')}, "
                        f"duration={preview.get('duration_formatted')}"
                    )

                logger.info(
                    f"[{task_id}] YouTube enrichment complete: "
                    f"{sum(1 for v in youtube_previews if yt_metadata.get(v))} enriched, "
                    f"{sum(1 for v in youtube_previews if not yt_metadata.get(v))} basic-only"
                )
            # ── End YouTube enrichment ─────────────────────────────────────

            logger.info(f"Search (id: {request_id}) completed: {len(previews)} results for '{search_query}'")
            return (request_id, previews, None)
            
        except BraveSearchKeyMissing:
            logger.warning("Web search %s skipped: no search provider configured on this server", request_id)
            return (request_id, [], NO_SEARCH_KEY_ERROR)
        except Exception as e:
            logger.error("Web search %s failed unexpectedly: %s", request_id, e, exc_info=True)
            return (request_id, [], SAFE_PROVIDER_ERROR)
    
    async def execute(
        self,
        requests: List[Dict[str, Any]],
        secrets_manager: Optional[SecretsManager] = None,
        **kwargs
    ) -> SearchResponse:
        """
        Execute web search skill.
        
        Always uses 'requests' array format for consistency and parallel processing support.
        Each request in the array specifies its own parameters with defaults defined in the schema.
        
        NOTE: This method executes directly in the FastAPI route handler (not via Celery).
        This is intentional - see class docstring for architecture decision rationale.
        The async/await pattern ensures non-blocking execution and excellent concurrency.
        
        Args:
            requests: Array of search request objects. Each object must contain 'query' and can include optional parameters (count, country, search_lang, safesearch).
            secrets_manager: SecretsManager instance (injected by app)
        
        Returns:
            SearchResponse with previews and optional follow-up suggestions
        
        Execution Flow:
        --------------
        1. Request received in FastAPI route handler (app-web container)
        2. This async method is called directly (no Celery dispatch)
        3. I/O operations (Brave API calls, content sanitization) use await
        4. During await, FastAPI event loop processes other requests (non-blocking)
        5. Results returned directly to client (no task polling needed)
        
        This approach provides:
        - Lowest latency (no queue overhead)
        - Excellent concurrency (async event loop)
        - Simple architecture (direct execution)
        - Immediate results (no polling required)
        """
        requests = [
            {"query": req} if isinstance(req, str) else req
            for req in requests
        ]

        # Get or create SecretsManager using BaseSkill helper
        secrets_manager, error_response = await self._get_or_create_secrets_manager(
            secrets_manager=secrets_manager,
            skill_name="SearchSkill",
            error_response_factory=lambda msg: SearchResponse(results=[], error=msg),
            logger=logger
        )
        if error_response:
            return error_response
        
        validated_requests, invalid_grouped_results, validation_errors, error = self._partition_contract_valid_requests(requests)
        if error:
            return SearchResponse(results=[], error=error)
        if not validated_requests:
            return self._build_response_with_errors(
                response_class=SearchResponse,
                grouped_results=invalid_grouped_results,
                errors=validation_errors,
                provider="Brave Search",
                suggestions=self.suggestions_follow_up_requests,
                logger=logger
            )
        
        # Initialize cache service for rate limiting (shared across all requests)
        cache_service = CacheService()
        
        # Process all search requests in parallel using BaseSkill helper
        results = await self._process_requests_in_parallel(
            requests=validated_requests,
            process_single_request_func=self._process_single_search_request,
            logger=logger,
            secrets_manager=secrets_manager,
            cache_service=cache_service,
            policy=policy_from_skill_kwargs(kwargs),
        )
        
        # Group results by request ID using BaseSkill helper
        grouped_results, errors = self._group_results_by_request_id(
            results=results,
            requests=requests,
            logger=logger
        )
        grouped_results = self._merge_grouped_results_preserving_request_order(
            grouped_results,
            invalid_grouped_results,
            requests,
        )
        
        # Build response with errors using BaseSkill helper
        response = self._build_response_with_errors(
            response_class=SearchResponse,
            grouped_results=grouped_results,
            errors=errors,
            provider="Brave Search",
            suggestions=self.suggestions_follow_up_requests,
            logger=logger
        )
        
        if is_central_app_skill_dispatch():
            return response
        sanitized = await sanitize_app_skill_output(
            response.model_dump(mode="json"),
            AppSkillOutputSafetyContext(
                app_id=self.app_id,
                skill_id=self.skill_id,
                surface=APP_SKILL_SURFACE_REST,
                request_body=kwargs,
                external_data=True,
                secrets_manager=secrets_manager,
                cache_service=cache_service,
                log_prefix="[WebSearch direct execute] ",
            ),
        )
        return SearchResponse.model_validate(sanitized)
    
    # _generate_result_hash is now provided by BaseSkill

    @staticmethod
    def _parse_iso_duration(iso_duration: str) -> int:
        """
        Parse ISO 8601 duration string (e.g. "PT17M8S", "PT1H3M45S") to total seconds.
        YouTube API returns duration in this format.
        """
        if not iso_duration:
            return 0
        d = iso_duration.replace("PT", "")
        hours = minutes = seconds = 0
        if "H" in d:
            parts = d.split("H")
            hours = int(parts[0])
            d = parts[1]
        if "M" in d:
            parts = d.split("M")
            minutes = int(parts[0])
            d = parts[1]
        if "S" in d:
            seconds = int(d.replace("S", ""))
        return hours * 3600 + minutes * 60 + seconds

    @staticmethod
    def _format_duration(total_seconds: int) -> str:
        """
        Format total seconds to video duration string (e.g. "17:08", "1:03:45").
        Matches the format used by YouTube and the VideoEmbedPreview component.
        """
        if total_seconds <= 0:
            return ""
        hours = total_seconds // 3600
        minutes = (total_seconds % 3600) // 60
        secs = total_seconds % 60
        if hours > 0:
            return f"{hours}:{minutes:02d}:{secs:02d}"
        return f"{minutes}:{secs:02d}"
