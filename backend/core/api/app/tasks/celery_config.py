from __future__ import annotations

from celery import Celery, signals
from celery.exceptions import Ignore, Reject, Retry, SoftTimeLimitExceeded, Terminated, TimeLimitExceeded
from kombu import Queue
import os
import logging
import sys
import importlib
import time
from typing import Optional, TYPE_CHECKING
from urllib.parse import quote
import asyncio
from contextvars import ContextVar
from datetime import timedelta
from celery.schedules import crontab
from backend.core.api.app.tasks.assistant_speech_routing import SPEECH_SEGMENT_QUEUE
from backend.core.api.app.tasks import celery_pool_startup as _pool_startup

from backend.core.api.app.utils.log_filters import SensitiveDataFilter
from backend.core.api.app.utils.logging_handlers import attach_stdout_handler
from pythonjsonlogger import jsonlogger  # Import the JSON formatter
from backend.core.api.app.utils.config_manager import ConfigManager
from backend.core.api.app.utils.request_context import set_request_id
from backend.core.api.app.services.translations import TranslationService
from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.core.api.app.services.cache import CacheService as _CacheService
from backend.core.api.app.tasks.push_worker_service import initialize_push_services
from backend.core.api.app.tasks.base_task import (
    AI_CHAT_TASK_NAME,
    ai_chat_failure_identity,
)
from backend.shared.python_utils.storage_archive_rollout_config import archive_feature_enabled
from backend.shared.python_utils.chat_failure_notifications import (
    notify_chat_failure_sync,
)

if TYPE_CHECKING:
    from backend.core.api.app.services.invoiceninja.invoiceninja import InvoiceNinjaService
    from backend.core.api.app.services.pdf.invoice import InvoiceTemplateService

# Set up logging with a direct approach for Celery
logger = logging.getLogger(__name__)


def _decoded_task_message_call(message: object) -> tuple[object, object, object, object]:
    """Read only decoded Celery metadata; never deserialize or log raw message bodies."""
    headers = getattr(message, "headers", None)
    task_name = headers.get("task") if isinstance(headers, dict) else None
    task_id = headers.get("id") if isinstance(headers, dict) else None
    args: object = []
    kwargs: object = {}
    try:
        payload = getattr(message, "payload", None)
    except Exception:
        payload = None
    if isinstance(payload, dict):
        task_name = task_name or payload.get("task")
        task_id = task_id or payload.get("id")
        args = payload.get("args", [])
        kwargs = payload.get("kwargs", {})
    elif isinstance(payload, (list, tuple)) and len(payload) >= 2:
        args, kwargs = payload[0], payload[1]
    return task_name, task_id, args, kwargs


def _notify_ai_task_boundary(
    *,
    task_name: object,
    task_id: object,
    args: object,
    kwargs: object,
    stage: str,
    category: str,
) -> None:
    if task_name != AI_CHAT_TASK_NAME:
        return
    identity = ai_chat_failure_identity(args, kwargs, task_id)
    if identity:
        notify_chat_failure_sync(identity, stage=stage, category=category)

# ---------------------------------------------------------------------------
# Celery Prometheus metrics
# ---------------------------------------------------------------------------
# celery_task_failures_total counts task_failure signal fires, keyed by
# (task_name, queue). This counter is scraped by Prometheus via the HTTP
# server started in worker_process_init below.
# The port is configurable via CELERY_METRICS_PORT env var (default: 9101).
# Each worker process listens on its own port so Prometheus can scrape all.
# See alert_rules.yml for the alert rule that uses this metric.
try:
    from prometheus_client import Counter, start_http_server as _prom_start_http_server
    _CELERY_TASK_FAILURES_COUNTER = Counter(
        "celery_task_failures_total",
        "Total number of Celery task failures",
        ["task_name", "queue"],
    )
    _PROM_CLIENT_AVAILABLE = True
except ImportError:
    _CELERY_TASK_FAILURES_COUNTER = None  # type: ignore[assignment]
    _prom_start_http_server = None  # type: ignore[assignment]
    _PROM_CLIENT_AVAILABLE = False
    logger.warning("prometheus_client not available — Celery metrics will not be exported")

# Global variable to hold the ConfigManager instance for the worker process
# Will be initialized lazily on first access via ConfigManager singleton pattern
# Use a class to make it a lazy property that initializes on first access
class _LazyConfigManager:
    """Lazy wrapper for ConfigManager that initializes on first access."""
    _instance: Optional[ConfigManager] = None
    
    def __getattr__(self, name):
        """Lazy initialization - create ConfigManager on first access."""
        if self._instance is None:
            self._instance = ConfigManager()  # Singleton pattern - only creates one instance per process
            logger.info(f"ConfigManager initialized on first access. Found {len(self._instance.get_provider_configs())} provider configurations.")
        return getattr(self._instance, name)
    
    def __bool__(self):
        """Support 'if config_manager:' checks."""
        if self._instance is None:
            self._instance = ConfigManager()
            logger.info(f"ConfigManager initialized on first access. Found {len(self._instance.get_provider_configs())} provider configurations.")
        return bool(self._instance)

# Create lazy config_manager that initializes on first access
config_manager = _LazyConfigManager()

invoice_ninja_service: Optional[InvoiceNinjaService] = None
invoice_template_service: Optional[InvoiceTemplateService] = None


# ===========================================================================
# WORKER-LEVEL SERVICE POOL for connection reuse across tasks
# ===========================================================================
# PERFORMANCE OPTIMIZATION: Reuse service connections across tasks instead of
# reinitializing them for every task. This eliminates ~200-500ms of initialization
# overhead per task.
#
# These services are initialized once per worker process and reused across tasks.
# They are NOT thread-safe, but Celery prefork workers use separate processes.

# Worker-level cache service instance (reused across tasks)
# The singleton is keyed on the event loop it was created in because
# redis.asyncio.Redis binds its connection pool to the first loop that
# touches it. Celery tasks that spawn fresh loops per run (via
# asyncio.new_event_loop() / asyncio.run()) would otherwise reuse a client
# bound to a closed loop and get 'Event loop is closed' errors on every
# cache operation. See OPE-385 investigation notes.
_worker_cache_service: Optional[_CacheService] = None
_worker_cache_service_loop: Optional[asyncio.AbstractEventLoop] = None

# A direct Project listener runs on a separate event loop in the same process.
# Its Redis pool must never replace a broker task's worker-loop singleton.
warm_worker_cache: ContextVar[Optional[_CacheService]] = ContextVar("warm_worker_cache", default=None)


async def get_worker_cache_service() -> _CacheService:
    """
    Get the worker-level CacheService instance, creating it if needed.

    This provides connection pooling for Redis/Dragonfly across tasks that
    share the same event loop. If the stored client was bound to a
    different (now-closed) loop, we drop it and create a fresh one so
    callers never see 'Event loop is closed' errors.

    Returns:
        CacheService: The worker-level cache service instance
    """
    global _worker_cache_service, _worker_cache_service_loop

    if (retained := warm_worker_cache.get()) is not None:
        return retained

    current_loop = asyncio.get_running_loop()

    # If the cached client is bound to a different loop, reset it. This
    # happens when Celery tasks use asyncio.new_event_loop() per run.
    if _worker_cache_service is not None and _worker_cache_service_loop is not current_loop:
        logger.info(
            "[PERF] Worker-level CacheService was bound to a stale event loop — "
            "recreating for the current loop to avoid 'Event loop is closed'."
        )
        # Best-effort cleanup of the stale client. We cannot await on it
        # because its loop is closed; just drop the reference.
        _worker_cache_service = None
        _worker_cache_service_loop = None

    if _worker_cache_service is None:
        logger.info("[PERF] Creating worker-level CacheService (first task in this loop)")
        _worker_cache_service = _CacheService()
        # Ensure the client is connected
        await _worker_cache_service.client
        _worker_cache_service_loop = current_loop
        logger.info("[PERF] Worker-level CacheService initialized and connected")

    return _worker_cache_service


# --- Centralized Task Configuration ---
# Define task groups, their modules, and associated queues in one place.
# This simplifies adding new task types.
TASK_CONFIG = [
    {'name': 'email', 'module': 'backend.core.api.app.tasks.apps_workspace_recommendations_tasks'},
    {'name': 'email',       'module': 'backend.core.api.app.tasks.email_tasks'},
    {'name': 'user_init',   'module': 'backend.core.api.app.tasks.user_cache_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.persistence_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.team_auto_topup_task'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.safety_review_tasks'},
    {'name': 'app_ai', 'module': 'backend.apps.ai.tasks.ask_skill_task'},
    {'name': 'app_ai', 'module': 'backend.apps.ai.tasks.chat_orchestration_interpretation_task'},
    {'name': 'app_ai', 'module': 'backend.apps.ai.tasks.runtime_health_probe_task'},
    {'name': 'app_ai', 'module': 'backend.apps.ai.tasks.focus_mode_auto_confirm_task'},
    {'name': 'app_ai', 'module': 'backend.apps.ai.tasks.warm_project_session_task'},
    {'name': 'app_ai_routing', 'module': 'backend.apps.ai.tasks.stage_one_task'},
    {'name': 'app_ai_routing', 'module': 'backend.apps.ai.tasks.focus_mode_auto_confirm_task'},
    {'name': 'app_code',    'module': 'backend.apps.web.tasks'},  # Browse shares the existing E2B execution worker
    {'name': 'health_check', 'module': 'backend.core.api.app.tasks.email_delivery_feedback_tasks'},
    {'name': 'health_check', 'module': 'backend.core.api.app.tasks.health_check_tasks'},  # Health check tasks
    {'name': 'usage',       'module': 'backend.core.api.app.tasks.usage_archive_tasks'},  # Usage archive tasks
    {'name': 'app_images',  'module': 'backend.apps.images.tasks'},  # Image generation tasks
    {'name': 'app_images',  'module': 'backend.apps.models3d.tasks'},  # 3D generation tasks share media worker resources
    {'name': 'app_images',  'module': 'backend.apps.design.tasks'},  # design.embroidery shares media worker resources
    {'name': 'app_music',   'module': 'backend.apps.music.tasks'},  # Music generation tasks
    {'name': 'app_music',   'module': 'backend.apps.audio.tasks.generate_task', 'app_id': 'audio'},
    {'name': 'app_music',   'module': 'backend.apps.audio.tasks.speak_task', 'app_id': 'audio'},
    {'name': 'app_music', 'module': 'backend.apps.audio.assistant_speech.segment_task'},
    {'name': 'app_speech', 'module': 'backend.apps.audio.assistant_speech.segment_task'},
    {'name': 'app_music',   'module': 'backend.apps.audio.assistant_speech.billing_task'},
    {'name': 'app_music',   'module': 'backend.apps.audio.assistant_speech.delete_task'},
    {'name': 'app_videos',  'module': 'backend.apps.videos.tasks'},  # Video generation tasks
    {'name': 'app_code',    'module': 'backend.apps.code.tasks'},  # Code Run sandbox execution tasks
    {'name': 'app_social_media', 'module': 'backend.apps.social_media.tasks'},  # Social media collection tasks
    {'name': 'server_stats', 'module': 'backend.core.api.app.tasks.server_stats_tasks'},  # Server stats
    {'name': 'leaderboard', 'module': 'backend.core.api.app.tasks.leaderboard_tasks'},  # Leaderboard aggregation tasks
    {'name': 'reminder',    'module': 'backend.apps.reminder.tasks'},  # Reminder app tasks
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.storage_billing_tasks'},  # Storage billing tasks (routed to persistence queue)
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.team_storage_billing_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.billing_settlement_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.web_browse_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.storage_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.embed_version_archive_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.embed_version_compaction_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.storage_rollout_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.project_sandbox_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.auto_delete_tasks'},  # Auto-delete tasks (routed to persistence queue)
    {'name': 'app_pdf',     'module': 'backend.apps.pdf.tasks'},  # PDF OCR + screenshot + TOC processing tasks
    {'name': 'app_docs',    'module': 'backend.apps.docs.tasks'},  # DOCX artifact + preview generation tasks
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.daily_inspiration_tasks'},  # Daily Inspiration generation tasks (routed to persistence queue)
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.default_inspiration_tasks'},  # Daily defaults selection from pool (replaces old admin-curated pipeline)
    {'name': 'server_stats', 'module': 'backend.core.api.app.tasks.web_analytics_tasks'},  # Web analytics flush tasks (privacy-preserving aggregate counters)
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.app_analytics_tasks'},  # App analytics daily aggregation tasks
    {'name': 'server_stats', 'module': 'backend.core.api.app.tasks.software_update_tasks'},  # Software update auto-check tasks
    {'name': 'push',        'module': 'backend.core.api.app.tasks.push_notification_task'},  # Browser Web Push notifications
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.ephemeral_log_promotion_tasks'},  # Promote ephemeral client logs on error to long-retention stream
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.workflow_tasks'},  # Workflows V1 scheduled/cleanup tasks
    {'name': 'workflow',    'module': 'backend.core.api.app.tasks.workflow_tasks'},  # Workflows V1 manual run tasks
    {'name': 'user_tasks', 'module': 'backend.core.api.app.tasks.user_task_scheduler'},  # Tasks V1 due AI task scheduler
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.user_task_archive_task'},  # Tasks V1 completed-task archival
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.project_file_operation_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.remote_command_tasks'},
    {'name': 'persistence', 'module': 'backend.core.api.app.tasks.bank_transfer_expiry_task'},  # beat: expire-stale-bank-transfers
    {'name': 'email',       'module': 'backend.core.api.app.tasks.email_tasks.daily_issue_digest_task'},  # Daily top issue digest
    {'name': 'email',       'module': 'backend.core.api.app.tasks.operational_monitoring_tasks'},  # Daily operational report
    {'name': 'email',       'module': 'backend.core.api.app.tasks.email_tasks.newsletter_campaign_task'},  # Scheduled newsletter campaign sender
 ]


# Force immediate logger configuration for Celery
def setup_celery_logging():
    """Configure logging for Celery workers directly."""
    # Create a handler that writes to stdout
    handler = logging.StreamHandler(sys.stdout)
    # Use JSON formatter to match API logs
    formatter = jsonlogger.JsonFormatter(
        '%(asctime)s %(name)s %(levelname)s %(message)s',
        rename_fields={
            'asctime': 'timestamp',
            'levelname': 'level'
        }
    )
    handler.setFormatter(formatter)
    
    # Set log level from environment or default to INFO
    # Convert string log level to logging constant (e.g., 'info' -> logging.INFO)
    log_level_str = os.getenv('LOG_LEVEL', 'INFO').upper()
    log_level = getattr(logging, log_level_str, logging.INFO)
    
    # Configure root logger with our handler
    root_logger = logging.getLogger()
    root_logger.setLevel(log_level)
    
    # Give our handler a unique name to avoid adding it multiple times.
    handler.name = "json_stdout_handler"
    
    # Avoid adding duplicate handlers.
    if not any(h.name == handler.name for h in root_logger.handlers):
        # Do not remove other handlers, as it can interfere with Celery's internal logging.
        # Just add our handler to the root logger.
        root_logger.addHandler(handler)
    
    # Add sensitive data filter to root logger
    sensitive_filter = SensitiveDataFilter()
    root_logger.addFilter(sensitive_filter)
    
    # Configure key application loggers directly
    # Start with base loggers
    loggers_to_configure = [
        'celery',
        'app', # Generic app logger
        'app.services', # Services used by the core app or tasks
        'app.tasks', # General core app tasks
        'backend.core', # Cover all core logs, including ConfigManager
        'backend.apps', # Catch-all for logs from any module under backend.apps.*
        'httpx', # HTTP client library
        'httpcore', # HTTP core library (used by httpx)
    ]
    # Add loggers for specific task modules defined in TASK_CONFIG
    # These will get specific handling; other backend.apps.* logs will be caught by 'backend.apps'
    loggers_to_configure.extend([config['module'] for config in TASK_CONFIG])

    for logger_name in loggers_to_configure:
        module_logger = logging.getLogger(logger_name)
        # Attach only where nothing writes to stdout yet: in the API process
        # dictConfig already gave loggers like httpx a console handler.
        attach_stdout_handler(module_logger, handler)
        # Ensure filter is attached
        if sensitive_filter not in module_logger.filters:
            module_logger.addFilter(sensitive_filter)
        # Set level (inherit from root or set explicitly)
        # Use the same log_level constant that was set for root logger
        module_logger.setLevel(log_level) # Match root logger level
        # Prevent duplicate logs by stopping propagation to root
        module_logger.propagate = False
    
    logger.info("Celery logging configured with JSON formatter, sensitive data filtering, and direct handler attachment")

# Run the setup immediately
setup_celery_logging()

# Get Redis password from environment variable and ensure it's URL-encoded for connection strings.
raw_password = os.getenv('DRAGONFLY_PASSWORD')
encoded_password = quote(raw_password) if raw_password else ''

# Build proper authenticated connection URLs
# Use the encoded password in the default URL to handle special characters safely.
broker_url = os.getenv('CELERY_BROKER_URL', f'redis://default:{encoded_password}@cache:6379/0')
result_backend = os.getenv('CELERY_RESULT_BACKEND', f'redis://default:{encoded_password}@cache:6379/0')

# Log the connection information (mask password for security)
def _mask_redis_url(url: str) -> str:
    """Replace password in Redis URL with '***' for safe logging."""
    import re
    return re.sub(r'(://[^:]*:)[^@]+(@)', r'\1***\2', url)

logger.info(f"Celery broker URL: {_mask_redis_url(broker_url)}")
logger.info(f"Celery result backend: {_mask_redis_url(result_backend)}")

# Explicitly configure Redis backend settings
broker_connection_retry_on_startup = True
broker_connection_max_retries = 10
redis_socket_timeout = 15  # Increased from 5
redis_socket_connect_timeout = 15  # Increased from 5
redis_retry_on_timeout = True



def _task_configs_for_worker_queues(worker_queues_env: str) -> list[dict[str, str]]:
    """Return task configs active for the current worker queue filter."""
    if not worker_queues_env:
        return TASK_CONFIG

    designated_queue_names = {q.strip() for q in worker_queues_env.split(',') if q.strip()}
    return [config for config in TASK_CONFIG if config['name'] in designated_queue_names]


def _task_modules_for_worker_queues(worker_queues_env: str) -> list[str]:
    """Return Celery task modules that should be imported by this process."""
    return [config['module'] for config in _task_configs_for_worker_queues(worker_queues_env)]

# =================================================================
# WORKER-SPECIFIC QUEUE FILTERING
# =================================================================
# When running as a worker, CELERY_QUEUES env var specifies which queues
# this worker should consume from. We filter task_queues accordingly.
#
# This fixes a critical bug where workers were consuming from ALL queues
# despite --queues flag being set. By filtering at the config level,
# workers only ever know about their designated queues.
#
# For API/scheduler processes, we need ALL queues for routing tasks.

worker_queues_env = os.getenv('CELERY_QUEUES', '')
active_task_config = _task_configs_for_worker_queues(worker_queues_env)
# Beat publishes fully routed task names and never executes task bodies.
beat_only = os.getenv("CELERY_BEAT_ONLY") == "1" and not worker_queues_env
include_modules = [] if beat_only else _task_modules_for_worker_queues(worker_queues_env)
if worker_queues_env:
    # Worker mode: Only include designated queues
    task_queues = tuple(
        Queue(config['name'], exchange=config['name'], routing_key=config['name'])
        for config in active_task_config
    )
    logger.info(f"[WORKER_QUEUE_FILTER] Worker mode - filtered queues to: {[q.name for q in task_queues]}")
else:
    # API/scheduler mode: Include all queues for routing
    task_queues = tuple(
        Queue(config['name'], exchange=config['name'], routing_key=config['name'])
        for config in TASK_CONFIG
    )
    logger.info(f"[WORKER_QUEUE_FILTER] API/scheduler mode - all queues available for routing: {[q.name for q in task_queues]}")

# Create Celery app.
#
# `task_cls=DedupedTask` makes every task that does not specify an explicit
# `base=` inherit from DedupedTask, which acquires a sync-redis SET-NX lock
# keyed on `task_id` BEFORE the task body runs. This is the global compensator
# for `task_acks_late=True` + `task_reject_on_worker_lost=True` (set further
# down): the broker is allowed to redeliver an unacked message on connection
# cycles, autoreload restarts, or kombu's `restore_unacked_once`, and consumer-
# side idempotency is the only correct way to prevent double execution.
#
# History: this line was previously reverted by hotfix e7b56 because the inline
# `_acquire_celery_task_dedup_lock` in `apps/ai/tasks/ask_skill_task.py` and
# `DedupedTask.__call__` were both claiming the same `celery_task_dedup:{task_id}`
# key, causing every AI task to skip its own body. The inline helper has now
# been removed (commit e245f1c), so the conflict cannot recur — DedupedTask is
# the single source of truth for per-task_id dedup. Do NOT re-add the inline
# helper to ask_skill_task.py.
app = Celery(
    'openmates',
    broker=broker_url,
    backend=result_backend,
    include=include_modules, # Dynamically include task modules
    task_cls='backend.core.api.app.tasks.base_task:DedupedTask',
)

# Explicitly import task modules to ensure tasks are registered
# This is important for tasks with custom names that might not be auto-discovered
for module_name in include_modules:
    try:
        importlib.import_module(module_name)
        logger.debug(f"Successfully imported task module: {module_name}")
    except Exception as e:
        logger.warning(f"Failed to import task module {module_name}: {e}")

# Configure Celery
celery_concurrency = int(os.environ.get("CELERY_AUTOSCALE_MAX", "2"))

app.conf.update(
    worker_concurrency=celery_concurrency,
    task_queues=task_queues, # Dynamically set queues
    # CRITICAL: Set task_default_queue to None to prevent fallback to default queue
    # This ensures tasks only go to explicitly routed queues
    task_default_queue=None,
    task_default_exchange=None,
    task_default_routing_key=None,
    result_expires=3600,  # Results expire after 1 hour
    task_serializer='json',
    accept_content=['json'],
    result_serializer='json',
    timezone='UTC',
    enable_utc=True,
    broker_connection_retry_on_startup=broker_connection_retry_on_startup,
    broker_connection_max_retries=broker_connection_max_retries,
    broker_transport_options={
        'socket_timeout': redis_socket_timeout,
        'socket_connect_timeout': redis_socket_connect_timeout,
        'retry_on_timeout': redis_retry_on_timeout,
    },
    redis_socket_timeout=redis_socket_timeout,
    redis_socket_connect_timeout=redis_socket_connect_timeout,
    redis_retry_on_timeout=redis_retry_on_timeout,
    
    # ===========================================================================
    # RELIABILITY SETTINGS - Ensures tasks are not lost
    # ===========================================================================
    
    # task_acks_late: Acknowledge tasks AFTER execution completes (not before)
    # This prevents task loss if worker crashes during execution
    # The task will be re-queued if the worker dies before acknowledging
    task_acks_late=True,
    
    # task_reject_on_worker_lost: Re-queue tasks if worker process dies abruptly
    # (e.g., SIGKILL, OOM kill, or container restart)
    # Combined with task_acks_late, ensures tasks are never lost
    # WARNING: Can cause message loops for tasks that always fail - ensure proper retry limits
    task_reject_on_worker_lost=True,
    
    # task_acks_on_failure_or_timeout: When True (default), tasks are ACKed even on failure
    # Set to False to re-queue failed tasks (useful with dead-letter queues)
    # We keep True because we handle retries explicitly per-task with max_retries
    task_acks_on_failure_or_timeout=True,
    
    # task_track_started: Track when tasks start execution (enables STARTED state)
    # Useful for monitoring - shows tasks that are currently being executed
    task_track_started=True,
    
    # worker_prefetch_multiplier: Number of messages to prefetch per worker process
    # Set to 1 for fair task distribution (prevents one worker from hogging tasks)
    # Important for long-running tasks like AI processing
    worker_prefetch_multiplier=1,
    
    # task_time_limit: Hard time limit in seconds (worker will be killed)
    # task_soft_time_limit: Soft time limit (raises SoftTimeLimitExceeded exception)
    # These are set per-task via decorators for more control
    
    # task_ignore_result: Whether to store task results
    # We want results for tracking and debugging
    task_ignore_result=False,
)

def _get_worker_queues() -> set:
    """
    Get the queues this worker is consuming from environment or command line.
    Workers are started with --queues argument in docker-compose.
    """
    worker_queues_str = os.getenv('CELERY_QUEUES', '')
    if not worker_queues_str:
        # Try to get from command line arguments if available
        for i, arg in enumerate(sys.argv):
            if arg == '--queues' and i + 1 < len(sys.argv):
                worker_queues_str = sys.argv[i + 1]
                break
    
    if worker_queues_str:
        return {q.strip() for q in worker_queues_str.split(',')}
    return set()


def _worker_tracing_service_name() -> str:
    """Return one of the reviewed low-cardinality worker service names."""
    return "worker-app-ai" if "app_ai" in _get_worker_queues() else "worker-celery"


def _worker_needs_invoice_services():
    """
    Check if this worker needs InvoiceNinjaService and InvoiceTemplateService.
    These services are only needed for workers that handle email, user_init, or persistence queues.
    They are NOT needed for app-specific workers (app_ai, app_web, etc.).
    """
    worker_queues = _get_worker_queues()
    
    if worker_queues:
        # Invoice services are only needed for these queues
        queues_needing_invoice_services = {'email', 'user_init', 'persistence'}
        return bool(worker_queues & queues_needing_invoice_services)
    
    # Default: assume invoice services are needed if we can't determine queues
    # This is safer than skipping initialization
    logger.warning("Could not determine worker queues, initializing invoice services by default")
    return True


def _worker_needs_ai_services():
    """
    Check if this worker needs AI provider services pre-warmed.
    Only the app-ai-worker (app_ai queue) needs AI services.
    """
    worker_queues = _get_worker_queues()
    return bool({'app_ai', 'app_ai_routing'} & worker_queues)


async def initialize_services():
    """
    Asynchronously initialize all required services for a worker.
    
    Only initializes services that are needed at worker startup.
    For app workers (app_ai, app_web), services are initialized per-task as needed,
    which is more memory efficient since SecretsManager is now a singleton per process.
    """
    global invoice_ninja_service, invoice_template_service

    # Only initialize services for task-worker that handles email/persistence tasks
    # App workers (app_ai, app_web) don't need pre-initialization - tasks create their own
    # SecretsManager instances, which now share the same singleton per process
    if not _worker_needs_invoice_services():
        logger.info("Skipping service initialization - app workers initialize services per-task as needed")
        return

    # Only task-worker needs SecretsManager pre-initialized for invoice services
    # Since SecretsManager is now a singleton, this will be reused by all tasks
    logger.info("Initializing SecretsManager for invoice services...")
    secrets_manager = SecretsManager()
    try:
        await secrets_manager.initialize()
        logger.info("SecretsManager initialized successfully.")

        # Now initialize services that depend on SecretsManager
        if invoice_ninja_service is None:
            from backend.core.api.app.services.invoiceninja.invoiceninja import InvoiceNinjaService

            logger.info("Initializing InvoiceNinjaService for worker process...")
            try:
                invoice_ninja_service = await InvoiceNinjaService.create(secrets_manager)
                logger.info("InvoiceNinjaService initialized successfully.")
            except Exception:
                logger.exception("Failed to initialize InvoiceNinjaService.")
        else:
            logger.info("InvoiceNinjaService already initialized for this worker process.")

        if invoice_template_service is None:
            from backend.core.api.app.services.pdf.invoice import InvoiceTemplateService

            logger.info("Initializing InvoiceTemplateService for worker process...")
            try:
                invoice_template_service = await InvoiceTemplateService.create(secrets_manager)
                logger.info("InvoiceTemplateService initialized successfully.")
            except Exception:
                logger.exception("Failed to initialize InvoiceTemplateService.")
        else:
            logger.info("InvoiceTemplateService already initialized for this worker process.")
    finally:
        # CRITICAL: Close the httpx client after initialization is complete.
        # This prevents the singleton SecretsManager from holding a stale client
        # tied to the event loop created by asyncio.run(initialize_services()).
        # Subsequent tasks will create a new client for their own event loops.
        await secrets_manager.aclose()
        logger.info("SecretsManager httpx client closed after worker service initialization.")


async def prewarm_ai_services():
    """
    PERFORMANCE OPTIMIZATION: Pre-warm AI provider clients at worker startup.
    
    This eliminates the cold-start delay on the first AI request after a restart.
    Without pre-warming, the first request must:
    1. Initialize SecretsManager and connect to Vault (~100-300ms)
    2. Fetch API keys for each provider (~50-100ms each)
    3. Initialize SDK clients (OpenAI, Anthropic, etc.) (~50-100ms each)
    
    By pre-warming, subsequent tasks can immediately use the initialized clients.
    
    Only runs on app-ai-worker (workers with app_ai queue).
    """
    if not _worker_needs_ai_services():
        logger.info("Skipping AI services pre-warming - not an app-ai-worker")
        return
    
    logger.info("[PERF] Pre-warming AI provider services for app-ai-worker...")
    warm_ai_tokenizers()
    start_time = asyncio.get_event_loop().time()
    secrets_manager = None
    
    try:
        # Initialize SecretsManager to fetch API keys
        secrets_manager = SecretsManager()
        await secrets_manager.initialize()
        logger.info("[PERF] SecretsManager initialized for AI pre-warming")
        
        # Import and initialize each AI provider client
        # These imports are done lazily to avoid circular imports and minimize memory
        # if this code path is never reached (e.g., on non-AI workers)
        providers_initialized = []
        providers_failed = []
        
        # OpenAI client
        try:
            from backend.apps.ai.llm_providers.openai_client import initialize_openai_client
            await initialize_openai_client(secrets_manager)
            providers_initialized.append("openai")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm OpenAI client: {e}")
            providers_failed.append("openai")
        
        # Anthropic direct API client
        try:
            from backend.apps.ai.llm_providers.anthropic_client import initialize_anthropic_client
            await initialize_anthropic_client(secrets_manager)
            providers_initialized.append("anthropic")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm Anthropic client: {e}")
            providers_failed.append("anthropic")

        # AWS Bedrock client (unified across all Bedrock providers)
        try:
            from backend.apps.ai.llm_providers.bedrock_client import _ensure_bedrock_client
            await _ensure_bedrock_client(secrets_manager)
            providers_initialized.append("aws_bedrock")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm AWS Bedrock client: {e}")
            providers_failed.append("aws_bedrock")

        # Google client (Vertex AI)
        try:
            from backend.apps.ai.llm_providers.google_client import initialize_google_client
            await initialize_google_client(secrets_manager)
            providers_initialized.append("google")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm Google client: {e}")
            providers_failed.append("google")

        # Google AI Studio uses a separate API key from Vertex. Warm that key as
        # well so the first foreground routing request does not spend its timeout
        # allowance on a Vault lookup.
        try:
            from backend.apps.ai.llm_providers.google_client import initialize_google_ai_studio_client
            await initialize_google_ai_studio_client(secrets_manager)
            providers_initialized.append("google_ai_studio")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm Google AI Studio client: {e}")
            providers_failed.append("google_ai_studio")
        
        # Mistral client
        try:
            from backend.apps.ai.llm_providers.mistral_client import initialize_mistral_client
            await initialize_mistral_client(secrets_manager)
            providers_initialized.append("mistral")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm Mistral client: {e}")
            providers_failed.append("mistral")
        
        # Groq client
        try:
            from backend.apps.ai.llm_providers.groq_client import initialize_groq_client
            await initialize_groq_client(secrets_manager)
            providers_initialized.append("groq")
        except Exception as e:
            logger.warning(f"[PERF] Failed to pre-warm Groq client: {e}")
            providers_failed.append("groq")
        
        elapsed = asyncio.get_event_loop().time() - start_time
        logger.info(
            f"[PERF] AI provider pre-warming completed in {elapsed:.3f}s. "
            f"Initialized: {providers_initialized}. Failed: {providers_failed}"
        )
        
    except Exception as e:
        logger.error(f"[PERF] AI services pre-warming failed: {e}", exc_info=True)
    finally:
        # Close the secrets manager httpx client - tasks will create their own
        if secrets_manager:
            await secrets_manager.aclose()
            logger.info("[PERF] SecretsManager closed after AI pre-warming")


def warm_ai_tokenizers() -> None:
    """Load token estimators before the first AI task pays their cold-start cost.

    Both Gemini and Mistral use the shared o200k fallback estimator; context
    budgeting also uses cl100k. Parent warmup lets prefork children inherit these
    immutable encodings, and the child call covers non-prefork worker pools.
    """
    if not _worker_needs_ai_services():
        return
    started = time.monotonic()
    try:
        import tiktoken

        for encoding_name in ("o200k_base", "cl100k_base"):
            tiktoken.get_encoding(encoding_name)
    except Exception:
        logger.warning("[PERF] AI tokenizer warmup failed; first use will retry", exc_info=True)
        return
    logger.info("[PERF] AI tokenizer warmup completed in %.3fs", time.monotonic() - started)


def warm_translation_cache() -> None:
    """Pre-load translations before Celery tasks can hit translation lookups."""
    start_time = time.perf_counter()
    try:
        translation_service = TranslationService()
        translation_service.warm_cache("en")
    except Exception as e:
        logger.error("[PERF] Translation cache warmup failed: %s", e, exc_info=True)
        return

    elapsed = time.perf_counter() - start_time
    logger.info("[PERF] Translation cache warmup completed in %.3fs", elapsed)


# ===========================================================================
# CELERY SIGNAL HANDLERS - Task lifecycle monitoring for reliability
# ===========================================================================
# These signal handlers provide visibility into task processing, ensuring
# we can detect and debug any issues with task routing or execution.
#
# request_id propagation:
#   Previously, manual signal handlers (before_task_publish / task_prerun)
#   injected/extracted request_id into Celery task headers for log correlation.
#   Replaced by opentelemetry-instrumentation-celery which propagates W3C
#   trace context via Celery headers automatically. The manual handlers are
#   kept commented out below for rollback safety.
#
# @signals.before_task_publish.connect
# def inject_request_id_header(headers=None, **kwargs):
#     """Propagate the current request_id into Celery task headers."""
#     if headers is not None:
#         request_id = get_request_id()
#         if request_id != "no-request-id":
#             headers["request_id"] = request_id
#
# @signals.task_prerun.connect — request_id restoration portion replaced by OTel.
# The task_prerun_handler below still logs TASK_STARTED for monitoring.


@signals.before_task_publish.connect
def inject_ai_queue_timestamp(sender=None, headers=None, **kwargs):
    """Timestamp AI task publication for a privacy-safe queue duration span."""
    if sender != "apps.ai.tasks.skill_ask" or headers is None:
        return
    from backend.shared.python_utils.tracing.ai_observability import (
        AI_QUEUE_ENQUEUED_AT_HEADER,
    )

    headers[AI_QUEUE_ENQUEUED_AT_HEADER] = time.time_ns()

@signals.task_prerun.connect
def task_prerun_handler(task_id, task, args, kwargs, **kw):
    """
    Called immediately before a task is executed.
    Logs task start for monitoring. OTel auto-instrumentation handles
    trace context propagation (previously manual request_id injection).
    """
    # OTel Celery instrumentation now propagates trace context automatically.
    # Fall back to manual request_id restoration if OTel is not active.
    try:
        from opentelemetry import trace
        span = trace.get_current_span()
        ctx = span.get_span_context()
        if ctx and ctx.trace_id != 0:
            # OTel is active — set request_id to match trace_id for log correlation
            set_request_id(format(ctx.trace_id, '032x'))
        else:
            # No OTel span — fall back to header-based request_id
            request_id = getattr(task.request, 'request_id', None)
            if request_id:
                set_request_id(request_id)
    except ImportError:
        # OTel not installed — use legacy request_id from headers
        request_id = getattr(task.request, 'request_id', None)
        if request_id:
            set_request_id(request_id)

    queue = getattr(task.request, 'delivery_info', {}).get('routing_key', 'UNKNOWN_QUEUE')
    worker = getattr(task.request, 'hostname', 'UNKNOWN_WORKER')
    logger.info(
        "[TASK_LIFECYCLE] TASK_STARTED: task_id=%s, task_name=%s, queue=%s, worker=%s",
        task_id, task.name, queue, worker,
    )

@signals.task_postrun.connect
def task_postrun_handler(task_id, task, args, kwargs, retval, state, **kw):
    """
    Called after a task has been executed (success or failure).
    Logs task completion with state for monitoring.
    """
    queue = getattr(task.request, 'delivery_info', {}).get('routing_key', 'UNKNOWN_QUEUE')
    worker = getattr(task.request, 'hostname', 'UNKNOWN_WORKER')
    logger.info(
        f"[TASK_LIFECYCLE] TASK_COMPLETED: task_id={task_id}, "
        f"task_name={task.name}, state={state}, queue={queue}, worker={worker}"
    )

@signals.task_failure.connect
def task_failure_handler(task_id, exception, args, kwargs, traceback, einfo, **kw):
    """
    Called when a task fails.
    Logs detailed failure information for debugging and alerting.
    CRITICAL: This helps identify tasks that are failing without being processed.
    """
    sender = kw.get('sender')
    task_name = sender.name if sender else 'UNKNOWN_TASK'
    queue = 'UNKNOWN_QUEUE'
    worker = 'UNKNOWN_WORKER'
    if sender and hasattr(sender, 'request'):
        queue = getattr(sender.request, 'delivery_info', {}).get('routing_key', 'UNKNOWN_QUEUE')
        worker = getattr(sender.request, 'hostname', 'UNKNOWN_WORKER')
    
    if task_name == AI_CHAT_TASK_NAME:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_FAILED: task_id={task_id}, "
            f"task_name={task_name}, queue={queue}, worker={worker}, "
            f"exception_type={type(exception).__name__}, exception_msg=redacted"
        )
        if not isinstance(exception, (Retry, Ignore, Reject, Terminated)):
            category = (
                "timeout"
                if isinstance(
                    exception,
                    (TimeoutError, SoftTimeLimitExceeded, TimeLimitExceeded),
                )
                else "unexpected_error"
            )
            _notify_ai_task_boundary(
                task_name=task_name,
                task_id=task_id,
                args=args,
                kwargs=kwargs,
                stage="inference",
                category=category,
            )
    else:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_FAILED: task_id={task_id}, "
            f"task_name={task_name}, queue={queue}, worker={worker}, "
            f"exception_type={type(exception).__name__}, exception_msg={str(exception)[:200]}"
        )

    # Increment the Prometheus failure counter (no-op if prometheus_client unavailable)
    if _PROM_CLIENT_AVAILABLE and _CELERY_TASK_FAILURES_COUNTER is not None:
        try:
            _CELERY_TASK_FAILURES_COUNTER.labels(
                task_name=task_name,
                queue=queue,
            ).inc()
        except Exception as metric_err:
            logger.debug(f"[TASK_LIFECYCLE] Failed to increment celery_task_failures_total: {metric_err}")

@signals.task_success.connect
def task_success_handler(sender, result, **kwargs):
    """
    Called when a task completes successfully.
    Logs success for monitoring task throughput.
    """
    task_name = sender.name if sender else 'UNKNOWN_TASK'
    task_id = sender.request.id if sender and hasattr(sender, 'request') else 'UNKNOWN'
    queue = 'UNKNOWN_QUEUE'
    if sender and hasattr(sender, 'request'):
        queue = getattr(sender.request, 'delivery_info', {}).get('routing_key', 'UNKNOWN_QUEUE')
    
    logger.info(
        f"[TASK_LIFECYCLE] TASK_SUCCESS: task_id={task_id}, "
        f"task_name={task_name}, queue={queue}"
    )

@signals.task_rejected.connect
def task_rejected_handler(message, exc, **kwargs):
    """
    Called when a task is rejected (e.g., unknown task, routing failure).
    CRITICAL: This catches tasks that could NOT be processed!
    This is the key signal to detect unrouted or unknown tasks.
    """
    task_name, task_id, args, task_kwargs = _decoded_task_message_call(message)
    if task_name == AI_CHAT_TASK_NAME:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_REJECTED: task_id={task_id}, "
            f"task_name={task_name}, exception_type={type(exc).__name__}, "
            "exception_msg=redacted. This task was NOT processed! "
            "Check task routing and worker queues."
        )
        _notify_ai_task_boundary(
            task_name=task_name,
            task_id=task_id,
            args=args,
            kwargs=task_kwargs,
            stage="dispatch",
            category="unexpected_error",
        )
    else:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_REJECTED: message={message}, "
            f"exception_type={type(exc).__name__}, exception_msg={str(exc)[:200]}. "
            f"This task was NOT processed! Check task routing and worker queues."
        )

@signals.task_revoked.connect
def task_revoked_handler(request, terminated, signum, expired, **kwargs):
    """
    Called when a task is revoked (cancelled).
    Logs revocation for tracking cancelled tasks.
    """
    task_id = request.id if hasattr(request, 'id') else 'UNKNOWN'
    task_name = request.name if hasattr(request, 'name') else 'UNKNOWN'
    logger.warning(
        f"[TASK_LIFECYCLE] TASK_REVOKED: task_id={task_id}, "
        f"task_name={task_name}, terminated={terminated}, "
        f"signum={signum}, expired={expired}"
    )

@signals.task_retry.connect
def task_retry_handler(request, reason, einfo, **kwargs):
    """
    Called when a task is being retried.
    Logs retry attempts for monitoring retry behavior.
    """
    sender = kwargs.get('sender')
    task_name = sender.name if sender else (request.name if hasattr(request, 'name') else 'UNKNOWN')
    task_id = request.id if hasattr(request, 'id') else 'UNKNOWN'
    
    logger.warning(
        f"[TASK_LIFECYCLE] TASK_RETRY: task_id={task_id}, "
        f"task_name={task_name}, reason={str(reason)[:200]}"
    )

@signals.task_unknown.connect
def task_unknown_handler(message, exc, name, id, **kwargs):
    """
    Called when an unknown task is received.
    CRITICAL: This means a task was sent but no worker knows how to execute it!
    This could indicate a misconfiguration or missing task registration.
    """
    _message_name, message_id, args, task_kwargs = _decoded_task_message_call(message)
    task_id = id or message_id
    if name == AI_CHAT_TASK_NAME:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_UNKNOWN: task_id={task_id}, "
            f"task_name={name}, exception=redacted. "
            f"CRITICAL: No worker can process this task! Check task registration and routing."
        )
        _notify_ai_task_boundary(
            task_name=name,
            task_id=task_id,
            args=args,
            kwargs=task_kwargs,
            stage="dispatch",
            category="unexpected_error",
        )
    else:
        logger.error(
            f"[TASK_LIFECYCLE] TASK_UNKNOWN: task_id={task_id}, "
            f"task_name={name}, exception={exc}. "
            f"CRITICAL: No worker can process this task! Check task registration and routing."
        )


# ===========================================================================
# WORKER QUEUE ENFORCEMENT
# ===========================================================================
# This signal handler ensures workers only consume from their designated queues.
# Despite setting --queues on the command line, Celery workers were consuming from
# ALL queues defined in task_queues. This caused race conditions where multiple
# workers would process the same task from the persistence queue.
#
# The fix: After the worker is ready, cancel consumers for any queues that the
# worker should NOT be consuming from (based on CELERY_QUEUES env var or --queues arg).

def _get_designated_queues() -> set:
    """
    Get the set of queues this worker should consume from.
    Checks CELERY_QUEUES environment variable first, then --queues command line arg.
    """
    # First check environment variable (set in docker-compose)
    worker_queues_str = os.getenv('CELERY_QUEUES', '')
    
    if not worker_queues_str:
        # Try to get from command line arguments
        for i, arg in enumerate(sys.argv):
            if arg == '--queues' and i + 1 < len(sys.argv):
                worker_queues_str = sys.argv[i + 1]
                break
            elif arg.startswith('--queues='):
                worker_queues_str = arg.split('=', 1)[1]
                break
    
    if worker_queues_str:
        return {q.strip() for q in worker_queues_str.split(',')}
    
    # If no queues specified, return empty set (will consume from all - original behavior)
    return set()


@signals.celeryd_after_setup.connect
def enforce_queue_restrictions(sender, instance, **kwargs):
    """
    Called after the worker is set up but before it starts processing tasks.
    Cancels consumers for queues this worker should NOT be consuming from.
    
    This fixes a bug where workers with --queues=app_ai were still consuming from
    ALL queues (email, persistence, etc.) causing race conditions in task processing.
    """
    logger.info("[QUEUE_ENFORCEMENT] Signal celeryd_after_setup received")
    
    designated_queues = _get_designated_queues()
    
    logger.info("[QUEUE_ENFORCEMENT] Designated queues from env/args: %s", designated_queues)
    
    if not designated_queues:
        logger.info("[QUEUE_ENFORCEMENT] No queue restrictions specified, worker will consume from all declared queues")
        return
    
    logger.info(f"[QUEUE_ENFORCEMENT] Worker designated queues: {designated_queues}")
    
    # Get the list of all declared queues from task_queues config
    all_declared_queues = {q.name for q in app.conf.task_queues} if app.conf.task_queues else set()
    
    logger.info("[QUEUE_ENFORCEMENT] All declared queues: %s", all_declared_queues)
    
    # Find queues to remove (declared but not designated for this worker)
    queues_to_remove = all_declared_queues - designated_queues
    
    if queues_to_remove:
        logger.info("[QUEUE_ENFORCEMENT] Cancelling consumers for non-designated queues: %s", queues_to_remove)
        
        # Cancel consumers for unwanted queues
        # Use the instance (which is the worker) to cancel consumers
        for queue_name in queues_to_remove:
            try:
                # Cancel consumer for this queue on this worker
                instance.app.control.cancel_consumer(queue_name, destination=[instance.hostname])
                logger.info("[QUEUE_ENFORCEMENT] Cancelled consumer for queue '%s'", queue_name)
            except Exception as e:
                logger.warning("[QUEUE_ENFORCEMENT] Failed to cancel consumer for queue '%s': %s", queue_name, e)
    else:
        logger.info("[QUEUE_ENFORCEMENT] Worker is already subscribed only to designated queues")


@signals.celeryd_after_setup.connect
def warm_parent_translation_cache(sender, instance, **kwargs):
    """
    Warm translations in the Celery parent before prefork children are created.

    The class-level translation cache is inherited by forked children, so this
    prevents every child from parsing YAML if generated locale JSON is missing.
    Child-process warmup remains below as a cheap safety net for non-prefork
    pools and recycled children.
    """
    logger.info("[PERF] Warming translation cache in Celery parent process")
    warm_translation_cache()
    warm_ai_tokenizers()


# Configure logging on worker start as well
@signals.worker_process_init.connect
def init_worker_process(*args, **kwargs):
    """
    Set up consistent logging and pre-load configurations for Celery worker processes.
    
    Uses lazy initialization for ConfigManager - it will be initialized on first access
    via the singleton pattern. This saves memory if the worker never needs it.
    
    PERFORMANCE OPTIMIZATION: For app-ai-worker, pre-warms AI provider clients to eliminate
    cold-start delay on the first AI request after a restart.
    """
    init_started_at = time.monotonic()
    setup_celery_logging()
    logger.info("Worker process initializing...")

    from backend.shared.python_utils.tracing import setup_tracing

    setup_tracing(service_name=_worker_tracing_service_name())

    # Don't initialize ConfigManager here - use lazy initialization
    # ConfigManager uses singleton pattern, so first access will initialize it
    # This saves memory if the worker never needs it (though most workers do)
    # The lazy wrapper will initialize it on first access
    logger.info("ConfigManager will be initialized lazily on first access (singleton pattern)")

    # Start Prometheus metrics HTTP server for this worker process.
    # The port is read from CELERY_METRICS_PORT (default 9101).
    # Each worker container should expose a unique port so Prometheus can scrape all.
    # See prometheus.yml for the scrape config and alert_rules.yml for alert rules.
    if _PROM_CLIENT_AVAILABLE and _prom_start_http_server is not None:
        metrics_port = int(os.getenv("CELERY_METRICS_PORT", "9101"))
        try:
            _prom_start_http_server(metrics_port)
            logger.info(f"[METRICS] Celery Prometheus metrics server started on port {metrics_port}")
        except OSError as e:
            # Port already in use (e.g. multiple forked processes on same host) — log and continue
            logger.warning(f"[METRICS] Could not start Prometheus metrics server on port {metrics_port}: {e}")
    else:
        logger.debug("[METRICS] prometheus_client unavailable — metrics server not started")

    # Only initialize services that are needed at worker startup
    # For app workers, services are initialized per-task as needed
    asyncio.run(initialize_services())

    # Push tasks use a process-local singleton. Initialize it in the child
    # process so delivery never depends on API-process startup state.
    asyncio.run(initialize_push_services(_get_worker_queues()))

    warm_translation_cache()

    # OPE-342: Build the in-process SkillRegistry for this worker process.
    # Workers used to HTTP-POST to app-{id}:8000 containers; now they import
    # skill classes via importlib and dispatch in-process via the registry.
    # This must run AFTER initialize_services() (some skills depend on shared
    # services being importable) and BEFORE the worker accepts any tasks.
    try:
        from backend.core.api.app.services.skill_registry import (
            build_skill_registry,
            set_global_registry,
        )

        worker_registry, worker_metadata = build_skill_registry(
            server_environment=os.getenv("SERVER_ENVIRONMENT", "development").lower(),
        )
        set_global_registry(worker_registry)
        # These are shipped public guides, not user Memory contents. Warm them
        # once per process/config revision before accepting inference work.
        from backend.shared.python_utils.memory_loader import warm_app_memories

        warm_app_memories(worker_metadata.keys())
        logger.info(
            f"[SkillRegistry] Worker registry initialized with {len(worker_metadata)} app(s): "
            f"{sorted(worker_metadata.keys())}"
        )
    except Exception as reg_e:
        logger.error(
            f"[SkillRegistry] FAILED to build worker skill registry: {reg_e}. "
            f"All in-process skill dispatches in this worker will return 404.",
            exc_info=True,
        )

    # Both inference and compact-routing workers use deployment-static model
    # policy. Load it after fork and before accepting tasks, without selecting a
    # model or calling any provider. BillingService's import graph is also
    # static; importing it here removes that graph from the first credit check.
    if _worker_needs_ai_services():
        try:
            from backend.apps.ai.utils.model_selector import warm_auto_select_settings
            warm_auto_select_settings()
            importlib.import_module("backend.core.api.app.services.billing_service")
            logger.info("[PERF] AI worker static routing policy and billing imports warmed")
        except Exception:
            # First use retains the existing import/read path and fail-closed
            # credit admission; startup warmup cannot grant turn authority.
            logger.warning("[PERF] AI static warmup failed; first task will retry", exc_info=True)

    # PERFORMANCE OPTIMIZATION: Pre-warm AI provider clients for app-ai-worker
    # This eliminates the cold-start delay on the first AI request after restart
    asyncio.run(prewarm_ai_services())
    if os.getenv("SERVER_ENVIRONMENT") in {"dev", "development"} and "app_ai" in _get_worker_queues():
        from backend.apps.ai.tasks.warm_project_runtime import start_warm_project_runtime

        start_warm_project_runtime()

    logger.info("Worker process initialized with JSON logging and sensitive data filtering")
    _pool_startup.report_child_init_duration(
        time.monotonic() - init_started_at, _POOL_PROC_ALIVE_TIMEOUT_SECONDS,
    )

@signals.worker_process_shutdown.connect
def shutdown_warm_project_runtime(**kwargs) -> None:
    if os.getenv("SERVER_ENVIRONMENT") in {"dev", "development"} and "app_ai" in _get_worker_queues():
        from backend.apps.ai.tasks.warm_project_runtime import stop_warm_project_runtime

        stop_warm_project_runtime()


# Dynamically generate task routes from TASK_CONFIG
# Note: Task names can be explicitly set (e.g., "apps.ai.tasks.skill_ask") which may not match module path patterns
# So we need both pattern-based routing and explicit task name routing
# IMPORTANT: Explicit routing must come FIRST to take precedence over pattern-based routing
task_routes = {
    "apps_workspace.*": {"queue": "email"},
    # Explicit routing for tasks with custom names that don't match module patterns
    # These must come first to ensure they take precedence over pattern-based routing
    "apps.ai.tasks.skill_ask": {'queue': 'app_ai'},
    "apps.ai.tasks.stage_one": {'queue': 'app_ai_routing'},
    "apps.audio.tasks.assistant_speech_segment": {'queue': SPEECH_SEGMENT_QUEUE},
    "apps.ai.tasks.warm_project_session": {'queue': 'app_ai'},
    "runtime_health.worker_probe": {'queue': 'app_ai'},
    "runtime_health.chat_plumbing_probe": {'queue': 'app_ai'},
    "runtime_health.scheduler_heartbeat": {'queue': 'health_check'},
    "email_delivery.poll_feedback": {'queue': 'health_check'},
    "health_check.check_all_providers": {'queue': 'health_check'},  # Explicit routing for health check task
    "health_check.check_all_apps": {'queue': 'health_check'},  # Explicit routing for app health check task
    "health_check.send_degraded_services_discord_report": {'queue': 'health_check'},
    "operational_monitoring.send_digest": {'queue': 'email'},
    "user_tasks.process_due_ai_tasks": {'queue': 'user_tasks'},
    "user_tasks.archive_completed_tasks": {'queue': 'persistence'},
    "billing.*": {'queue': 'persistence'},
    "storage.*": {'queue': 'persistence'},
    # Email tasks use custom names like "app.tasks.email_tasks.*" instead of full module paths
    # This pattern ensures all email tasks (verification, cleanup, notifications, etc.) route correctly
    "app.tasks.email_tasks.*": {'queue': 'email'},
    # Persistence tasks use custom names like "app.tasks.persistence_tasks.*" instead of full module paths
    # This pattern ensures all persistence tasks (user messages, chat metadata, AI responses, etc.) route correctly
    "app.tasks.persistence_tasks.*": {'queue': 'persistence'},
    # Demo tasks use custom names like "demo.*"
    "demo.*": {'queue': 'demo'},
    # Reminder tasks use custom names like "reminder.*"
    "reminder.*": {'queue': 'reminder'},
    # Workflow execution tasks must not wait behind persistence backlog.
    "workflows.run": {'queue': 'workflow'},
    "workflows.run_scheduled_trigger": {'queue': 'workflow'},
    "workflows.scan_due_triggers": {'queue': 'workflow'},
    "workflows.reconcile_stale_state": {'queue': 'workflow'},
    "workflows.dispatch_completion": {'queue': 'workflow'},
    "workflows.reconcile_completions": {'queue': 'workflow'},
    # Workflow tasks use custom names like "workflows.run" instead of module paths.
    "workflows.*": {'queue': 'persistence'},
    # Add other explicitly named tasks here as needed
}

# Add pattern-based routing AFTER explicit routing
# Pattern-based routing will only apply to tasks that don't have explicit routing
task_routes.update({
    f"{config['module']}.*": {'queue': config['name']} for config in TASK_CONFIG
})

app.conf.task_routes = task_routes

# Configure Celery Beat schedule for periodic tasks

# Health check runs every 5 minutes (for providers without health endpoints)
# Providers with health endpoints can be checked more frequently (1 minute) in the future
# IMPORTANT: Explicitly specify queue in Beat schedule to ensure tasks go to their intended workers.
# ===========================================================================
# TASK ROUTING VALIDATION HELPER
# ===========================================================================
# Helper function to validate that tasks are sent to the correct queue.
# This prevents silent failures where tasks are sent but never processed.

# Build a mapping of task name patterns to queues for validation
_TASK_QUEUE_MAPPING = {}
for config in TASK_CONFIG:
    queue_name = config['name']
    module_prefix = config['module']
    _TASK_QUEUE_MAPPING[module_prefix] = queue_name

# Add explicit task routes for custom-named tasks
# This comprehensive list ensures all tasks have known routing
_EXPLICIT_TASK_ROUTES = {
    # AI App tasks
    "apps.ai.tasks.skill_ask": "app_ai",
    "apps.ai.tasks.stage_one": "app_ai_routing",
    "apps.audio.tasks.assistant_speech_segment": SPEECH_SEGMENT_QUEUE,
    "apps.ai.tasks.rate_limit_followup": "app_ai",
    "apps.ai.tasks.focus_mode_auto_confirm": "app_ai_routing",
    "apps.ai.tasks.expire_focus_authority": "app_ai_routing",
    "apps.ai.tasks.chat_orchestration_interpretation": "app_ai",
    "apps.ai.tasks.warm_project_session": "app_ai",
    "runtime_health.worker_probe": "app_ai",
    "runtime_health.chat_plumbing_probe": "app_ai",
    "runtime_health.scheduler_heartbeat": "health_check",
    "user_tasks.process_due_ai_tasks": "user_tasks",
    "user_tasks.archive_completed_tasks": "persistence",
    
    # Health check tasks
    "email_delivery.poll_feedback": "health_check",
    "health_check.check_all_providers": "health_check",
    "health_check.check_all_apps": "health_check",
    "health_check.check_external_services": "health_check",
    "health_check.send_degraded_services_discord_report": "health_check",
    "operational_monitoring.send_digest": "email",
    
    # Usage archive tasks
    "usage.archive_old_entries": "persistence",
    
    # Server stats tasks
    "server_stats.flush_to_directus": "server_stats",
    
    # Email tasks (custom names starting with app.tasks.email_tasks.*)
    "app.tasks.email_tasks.verification_email_task.generate_and_send_verification_email": "email",
    "app.tasks.email_tasks.account_created_email_task.send_account_created_email": "email",
    "app.tasks.email_tasks.new_device_email_task.send_new_device_email": "email",
    "app.tasks.email_tasks.new_api_key_device_email_task.send_new_api_key_device_email": "email",
    "app.tasks.email_tasks.backup_code_email_task.send_backup_code_used_email": "email",
    "app.tasks.email_tasks.recovery_key_email_task.send_recovery_key_used_email": "email",
    "app.tasks.email_tasks.post_purchase_security_setup_email_task.send_post_purchase_security_setup_reminder": "email",
    "app.tasks.email_tasks.recovery_email_task.send_account_recovery_email": "email",
    "app.tasks.email_tasks.recovery_email_task.send_recovery_pending_email": "email",
    "app.tasks.email_tasks.purchase_confirmation_email_task.process_invoice_and_send_email": "email",
    "app.tasks.email_tasks.credit_note_email_task.process_credit_note_and_send_email": "email",
    "app.tasks.email_tasks.action_verification_email_task.generate_and_send_action_verification_email": "email",
    "app.tasks.email_tasks.issue_report_email_task.send_issue_report_email": "email",
    "app.tasks.email_tasks.issue_report_email_task.retry_issue_report_s3_upload": "email",
    "app.tasks.email_tasks.support_contribution_email_task.process_guest_support_contribution_receipt_and_send_email": "email",
    "app.tasks.email_tasks.bank_transfer_reminder_email_task.send_bank_transfer_reminder": "email",
    "app.tasks.email_tasks.bank_transfer_amount_notice_email_task.send_bank_transfer_amount_notice": "email",
    "app.tasks.email_tasks.bank_transfer_duplicate_reference_email_task.send_bank_transfer_duplicate_reference": "email",
    
    # Persistence tasks (custom names starting with app.tasks.persistence_tasks.*)
    "app.tasks.persistence_tasks.persist_chat_title": "persistence",
    "app.tasks.persistence_tasks.persist_chat_pinned": "persistence",
    "app.tasks.persistence_tasks.cleanup_expired_chat_recovery_jobs": "persistence",
    "app.tasks.persistence_tasks.cleanup_expired_account_exports": "persistence",
    "app.tasks.persistence_tasks.persist_user_draft": "persistence",
    "app.tasks.persistence_tasks.persist_new_chat_message": "persistence",
    "app.tasks.persistence_tasks.persist_chat_and_draft_on_logout": "persistence",
    "app.tasks.persistence_tasks.persist_delete_chat": "persistence",
    "app.tasks.persistence_tasks.persist_delete_message": "persistence",
    "app.tasks.persistence_tasks.persist_ai_response_to_directus": "persistence",
    "app.tasks.persistence_tasks.persist_encrypted_chat_metadata": "persistence",
    "app.tasks.persistence_tasks.persist_new_chat_suggestions": "persistence",
    "app.tasks.persistence_tasks.persist_embed_fallback": "persistence",
    "app.tasks.persistence_tasks.process_pending_embeds": "persistence",
    
    # User cache tasks
    "app.tasks.user_cache_tasks.warm_user_cache": "user_init",
    "delete_user_account": "user_init",
    "account_keys.retry_deletions": "user_init",
    "account_keys.lock_record": "user_init",

    # Demo tasks
    "demo.translate_chat": "demo",

    # Leaderboard tasks
    "leaderboard.update_daily": "leaderboard",
    "leaderboard.refresh_cache": "leaderboard",

    # Storage billing tasks
    "app.tasks.storage_billing_tasks.charge_storage_fees": "persistence",
    "app.tasks.storage_billing_tasks.retry_storage_warning_deliveries": "persistence",
    "app.tasks.team_storage_billing_tasks.charge_team_storage_fees": "persistence",
    "app.tasks.team_storage_billing_tasks.retry_team_storage_warnings": "persistence",

    # Auto-delete tasks
    "app.tasks.auto_delete_tasks.auto_delete_old_chats": "persistence",
    "app.tasks.auto_delete_tasks.auto_delete_old_issues": "persistence",
    "app.tasks.auto_delete_tasks.auto_expire_stale_devices": "persistence",

    # PDF processing tasks
    "apps.pdf.tasks.process_pdf": "app_pdf",

    # Daily Inspiration tasks
    "daily_inspiration.generate_daily": "persistence",
    "daily_inspiration.first_run": "persistence",

    # Daily defaults selection from pool (replaces old admin-curated pipeline)
    "daily_inspiration.select_defaults": "persistence",
    "daily_inspiration.audit_pool": "persistence",

    # Web analytics tasks (privacy-preserving first-party analytics)
    "web_analytics.flush_to_directus": "server_stats",

    # App analytics tasks (daily aggregation of raw app_analytics events)
    "app_analytics.aggregate_daily": "persistence",

     # Software update auto-check task
     "software_update.auto_check": "server_stats",

     # Browser Web Push notification task
     "app.tasks.push_notification_task.send_push_notification": "push",

      "apps_workspace.refresh_daily": "email",
      "apps_workspace.refresh_public": "email",
      "apps_workspace.cleanup_expired": "email",

      # Workflow tasks
      "workflows.run": "workflow",
      "workflows.run_scheduled_trigger": "workflow",
      "workflows.scan_due_triggers": "workflow",
      "workflows.reconcile_stale_state": "workflow",
  }

def get_expected_queue_for_task(task_name: str) -> Optional[str]:
    """
    Determine the expected queue for a task based on its name.
    
    Returns the queue name if a route is found, None otherwise.
    This is used to validate task routing and detect misconfigured tasks.
    
    Args:
        task_name: The full task name (e.g., 'app.tasks.persistence_tasks.persist_chat_title')
    
    Returns:
        Queue name (e.g., 'persistence') or None if no route found
    """
    # Check explicit routes first
    if task_name in _EXPLICIT_TASK_ROUTES:
        return _EXPLICIT_TASK_ROUTES[task_name]
    
    # Check pattern-based routes
    for route_pattern, route_config in task_routes.items():
        if route_pattern.endswith('.*'):
            prefix = route_pattern[:-2]  # Remove '.*'
            if task_name.startswith(prefix):
                return route_config['queue']
        elif route_pattern == task_name:
            return route_config['queue']
    
    return None


def send_task_validated(
    task_name: str,
    args: Optional[tuple] = None,
    kwargs: Optional[dict] = None,
    queue: Optional[str] = None,
    **options
):
    """
    Send a Celery task with routing validation.
    
    This wrapper ensures that:
    1. Tasks are always sent to a valid queue
    2. If no queue is specified, the expected queue is determined from routing rules
    3. A warning is logged if the specified queue doesn't match the expected queue
    4. An error is logged if no valid queue can be determined
    
    This prevents the silent failure mode where tasks are sent but never processed
    because they end up in a queue that no worker is consuming.
    
    Args:
        task_name: The full task name
        args: Positional arguments for the task
        kwargs: Keyword arguments for the task
        queue: Explicit queue name (optional - will be determined from routes if not provided)
        **options: Additional options for send_task (e.g., countdown, eta)
    
    Returns:
        AsyncResult from send_task
    
    Raises:
        ValueError: If no valid queue can be determined and none is specified
    """
    expected_queue = get_expected_queue_for_task(task_name)
    
    if queue is None:
        # No queue specified - use expected queue from routing
        if expected_queue is None:
            # CRITICAL: Task has no valid route!
            logger.error(
                f"[TASK_ROUTING] UNROUTED_TASK: task_name={task_name}. "
                f"No queue specified and no route found! This task will NOT be processed. "
                f"Add an explicit route in celery_config.py or specify a queue."
            )
            raise ValueError(
                f"Cannot send task '{task_name}': no queue specified and no route found. "
                f"Either specify queue= parameter or add a route in celery_config.py"
            )
        queue = expected_queue
        logger.debug(f"[TASK_ROUTING] Using expected queue '{queue}' for task '{task_name}'")
    elif expected_queue is not None and queue != expected_queue:
        # Queue specified but doesn't match expected - log warning
        logger.warning(
            f"[TASK_ROUTING] QUEUE_MISMATCH: task_name={task_name}, "
            f"specified_queue={queue}, expected_queue={expected_queue}. "
            f"Using specified queue, but verify this is intentional."
        )
    
    # Log the task dispatch for traceability
    logger.info(
        f"[TASK_ROUTING] TASK_DISPATCHED: task_name={task_name}, queue={queue}"
    )
    
    return app.send_task(
        name=task_name,
        args=args,
        kwargs=kwargs,
        queue=queue,
        **options
    )


app.conf.beat_schedule = {
    'chat-live-activity-updates': {
        'task': 'app.tasks.push_notification_task.deliver_chat_live_activities',
        'schedule': timedelta(seconds=12),
        'options': {'queue': 'push', 'expires': 12},
    },
    'account-key-deletion-retry': {
        'task': 'account_keys.retry_deletions',
        'schedule': timedelta(minutes=15),
        'options': {'queue': 'user_init', 'expires': 14 * 60},
    },
    'safety-review-reminder-hourly': {
        'task': 'safety.remind_stale_reviews',
        'schedule': crontab(minute=20),
        'options': {'queue': 'persistence'},
    },
    'safety-auto-restore-unappealed-daily': {
        'task': 'safety.auto_restore_unappealed',
        'schedule': crontab(hour=5, minute=10),
        'options': {'queue': 'persistence'},
    },
    'safety-purge-closed-cases-daily': {
        'task': 'safety.purge_closed_cases',
        'schedule': crontab(hour=5, minute=40),
        'options': {'queue': 'persistence'},
    },
    'refill-blank-browser-pool': {
        'task': 'web.browse.refill',
        'schedule': timedelta(seconds=15),
        'options': {'queue': 'app_code', 'expires': 25},
    },
    'sweep-idle-browser-sessions': {
        'task': 'web.browse.sweep',
        'schedule': timedelta(minutes=1),
        'options': {'queue': 'persistence', 'expires': 50},
    },
    # Image Enhance: refund and delete charged results never saved as a version
    # within 24 hours; reconcile charges whose outcome was unknown.
    'sweep-image-enhance-jobs': {
        'task': 'apps.images.tasks.enhance_sweep',
        'schedule': timedelta(minutes=10),
        'options': {'queue': 'app_images', 'expires': 540},
    },
    'sweep-assistant-speech-billing': {
        'task': 'apps.audio.tasks.assistant_speech_billing_sweep',
        'schedule': timedelta(minutes=10),
        'options': {'queue': 'app_music', 'expires': 540},
    },
    'sweep-assistant-speech-deletions': {
        'task': 'apps.audio.tasks.assistant_speech_delete_sweep',
        'schedule': timedelta(hours=1),
        'options': {'queue': 'app_music', 'expires': 3300},
    },
    'sweep-due-storage-jobs': {
        'task': 'storage.sweep_due_jobs',
        'schedule': timedelta(minutes=1),
        'options': {'queue': 'persistence', 'expires': 50},
    },
    'sweep-pending-billing-settlements': {
        'task': 'billing.sweep_pending_settlements',
        'schedule': timedelta(minutes=5),
        'options': {'queue': 'persistence', 'expires': 240},
    },
    'runtime-health-scheduler-heartbeat': {
        'task': 'runtime_health.scheduler_heartbeat',
        'schedule': timedelta(seconds=300),
        'options': {'queue': 'health_check'},
    },
    'cleanup-expired-chat-recovery-jobs': {
        'task': 'app.tasks.persistence_tasks.cleanup_expired_chat_recovery_jobs',
        'schedule': timedelta(hours=1),
        'options': {'queue': 'persistence'},
    },
    'cleanup-expired-account-exports': {
        'task': 'app.tasks.persistence_tasks.cleanup_expired_account_exports',
        'schedule': timedelta(hours=1),
        'options': {'queue': 'persistence'},
    },
    # --- Health checks that feed /v1/health (used by the Apps) ---
    # NOTE: The independent status service (backend/status/) handles the status PAGE,
    # but the core API's /v1/health endpoint reads from these Redis cache keys.
    # Removing these breaks app availability in the frontend Apps.
    'poll-email-delivery-feedback': {
        'task': 'email_delivery.poll_feedback',
        'schedule': timedelta(minutes=15),
        'options': {'queue': 'health_check'},
    },
    'health-check-all-providers': {
        'task': 'health_check.check_all_providers',
        'schedule': timedelta(minutes=30),
        'options': {'queue': 'health_check'},
    },
    'health-check-all-apps': {
        'task': 'health_check.check_all_apps',
        'schedule': timedelta(seconds=300),  # 5 minutes
        'options': {'queue': 'health_check'},
    },
    'health-check-external-services': {
        'task': 'health_check.check_external_services',
        'schedule': timedelta(seconds=300),  # 5 minutes
        'options': {'queue': 'health_check'},
    },
    'degraded-services-discord-report-weekdays': {
        'task': 'health_check.send_degraded_services_discord_report',
        'schedule': crontab(hour=8, minute=45, day_of_week='1-5'),  # Weekdays 08:45 UTC
        'options': {'queue': 'health_check'},
    },
    'archive-old-usage-entries': {
        'task': 'usage.archive_old_entries',
        'schedule': crontab(hour=2, minute=0, day_of_month=1),  # 1st of month at 2 AM UTC
        'options': {'queue': 'persistence'},  # Route to persistence queue
    },
    'flush-server-stats': {
        'task': 'server_stats.flush_to_directus',
        'schedule': timedelta(seconds=600),  # Every 10 minutes
        'options': {'queue': 'server_stats'},  # Route to server_stats queue
    },
    # Daily test run — replaced by a system crontab entry (see crontab -l).
    # The crontab runs scripts/run-tests-daily.sh directly on the host at 03:00 UTC,
    # eliminating the Celery Beat → Celery task → admin sidecar → docker+chroot
    # indirection that silently failed whenever any layer was down at trigger time.
    # 'cleanup-uncompleted-signups': {
    #     'task': 'app.tasks.persistence_tasks.cleanup_uncompleted_signups',
    #     'schedule': crontab(hour=3, minute=0),  # Every day at 3 AM UTC
    #     'options': {'queue': 'persistence'},  # Route to persistence queue
    # },
    # Reminder processing - checks for due reminders every minute
    'process-due-reminders': {
        'task': 'reminder.process_due_reminders',
        'schedule': timedelta(seconds=60),  # Every 60 seconds
        'options': {'queue': 'reminder'},  # Route to reminder queue
    },
    'process-due-ai-user-tasks': {
        'task': 'user_tasks.process_due_ai_tasks',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'user_tasks'},
    },
    'archive-completed-user-tasks-daily': {
        'task': 'user_tasks.archive_completed_tasks',
        'schedule': crontab(hour=4, minute=0),
        'options': {'queue': 'persistence'},
    },
    'password-security-reminders-daily': {
        'task': 'app.tasks.email_tasks.password_security_reminder_email_task.process_password_security_reminders',
        'schedule': crontab(hour=8, minute=0),  # Daily at 08:00 UTC
        'options': {'queue': 'email'},
    },
    'email-delivery-archive-daily': {
        'task': 'app.tasks.email_tasks.email_delivery_archive_task.archive_old_email_deliveries',
        'schedule': crontab(hour=4, minute=30),  # Daily at 04:30 UTC
        'options': {'queue': 'email'},
    },
    'incomplete-signup-deletion-daily': {
        'task': 'app.tasks.email_tasks.incomplete_signup_deletion_task.process_incomplete_signup_deletions',
        'schedule': crontab(hour=6, minute=0),  # Daily at 06:00 UTC
        'options': {'queue': 'email'},
    },
    # Webhook rate-limit digest — one email per affected user listing every
    # webhook of theirs that hit its rate limit in the last 24h. Runs at 07:00
    # UTC, slightly before the other daily email sweeps so the user sees
    # credit-protection signal first.
    'webhook-rate-limit-digest-daily': {
        'task': 'app.tasks.email_tasks.webhook_rate_limit_digest_email_task.process_webhook_rate_limit_digest',
        'schedule': crontab(hour=7, minute=0),  # Daily at 07:00 UTC
        'options': {'queue': 'email'},
    },
    # Unified daily notification dispatcher — single sweep that dispatches all per-user
    # notification emails (backup reminders, future: tips & tricks, etc.). Runs at 09:00 UTC
    # so it does not overlap with the password security reminder at 08:00.
    'daily-notification-dispatcher': {
        'task': 'app.tasks.email_tasks.daily_notification_dispatcher.run_daily_notifications',
        'schedule': crontab(hour=9, minute=0),  # Daily at 09:00 UTC
        'options': {'queue': 'email'},
    },
    # Latest-window recovery only; other daily notification handlers stay daily.
    'workflow-digest-recovery': {
        'task': 'app.tasks.email_tasks.daily_notification_dispatcher.recover_workflow_digests',
        'schedule': crontab(minute='*/15'),
        'options': {'queue': 'email', 'expires': 900},
    },
    # Newsletter campaign scheduler — sends only campaigns that were test-sent
    # to an admin and explicitly approved via the hidden admin API.
    'process-due-newsletter-campaigns': {
        'task': 'app.tasks.email_tasks.newsletter_campaign_task.process_due_newsletter_campaigns',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'email'},
    },
    # Pending delivery audit - logs users with undelivered messages (reminders + AI responses)
    # Redis handles TTL-based expiry (60 days); this task provides audit visibility
    'audit-pending-deliveries': {
        'task': 'reminder.audit_pending_deliveries',
        'schedule': crontab(hour='*/6', minute=15),  # Every 6 hours at :15
        'options': {'queue': 'reminder'},  # Route to reminder queue
    },
    # Reminder promotion: load near-term reminders from PostgreSQL into hot cache.
    # Runs twice daily to ensure reminders entering the 48h window are cached.
    # The 12h gap between runs is safe because the window is 48h (full overlap).
    'promote-reminders-to-hot-cache-morning': {
        'task': 'reminder.promote_to_hot_cache',
        'schedule': crontab(hour=3, minute=0),  # Daily at 03:00 UTC
        'options': {'queue': 'reminder'},
    },
    'promote-reminders-to-hot-cache-afternoon': {
        'task': 'reminder.promote_to_hot_cache',
        'schedule': crontab(hour=15, minute=0),  # Daily at 15:00 UTC
        'options': {'queue': 'reminder'},
    },
    # Pending embed encryption safety net - re-delivers pending embeds to connected clients
    # and refreshes cache TTLs to prevent data loss
    'process-pending-embeds': {
        'task': 'app.tasks.persistence_tasks.process_pending_embeds',
        'schedule': timedelta(seconds=300),  # Every 5 minutes
        'options': {
            'queue': 'persistence',
            'expires': 240,
        },
    },
    # Temporary workflows are retained for seven days after chat creation unless
    # the user keeps them as reusable workflows.
    'refresh-private-apps-recommendations': {
        'task': 'apps_workspace.refresh_daily',
        'schedule': timedelta(seconds=3600),
        'options': {'queue': 'email', 'expires': 3500},
    },
    'refresh-public-apps-recommendations': {
        'task': 'apps_workspace.refresh_public',
        'schedule': timedelta(seconds=3600),
        'options': {'queue': 'email', 'expires': 3500},
    },
    'cleanup-apps-recommendations': {
        'task': 'apps_workspace.cleanup_expired',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'email', 'expires': 55},
    },
    'cleanup-expired-temporary-workflows': {
        'task': 'workflows.cleanup_expired_temporary',
        'schedule': timedelta(seconds=3600),  # Every hour
        'options': {'queue': 'persistence'},
    },
    'scan-due-workflow-triggers': {
        'task': 'workflows.scan_due_triggers',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'workflow'},
    },
    'reconcile-stale-workflow-state': {
        'task': 'workflows.reconcile_stale_state',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'workflow'},
    },
    'reconcile-workflow-completions': {
        'task': 'workflows.reconcile_completions',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'workflow'},
    },
    'replay-queued-workflow-inputs': {
        'task': 'workflows.replay_queued_inputs',
        'schedule': timedelta(seconds=60),
        'options': {'queue': 'workflow'},
    },
    # Weekly storage billing - charges 3 credits/GB/week for storage above 1 GB free tier.
    # Runs Sunday at 03:00 UTC so it doesn't overlap with the daily auto-delete at 02:30 UTC.
    'charge-storage-fees-weekly': {
        'task': 'app.tasks.storage_billing_tasks.charge_storage_fees',
        'schedule': crontab(hour=3, minute=0, day_of_week=0),  # Sunday 03:00 UTC
        'options': {'queue': 'persistence'},
    },
    'retry-storage-warning-deliveries': {
        'task': 'app.tasks.storage_billing_tasks.retry_storage_warning_deliveries',
        'schedule': timedelta(minutes=2),
        'options': {'queue': 'persistence'},
    },
    'charge-team-storage-fees-weekly': {
        'task': 'app.tasks.team_storage_billing_tasks.charge_team_storage_fees',
        'schedule': crontab(hour=3, minute=0, day_of_week=0),
        'options': {'queue': 'persistence'},
    },
    'retry-team-storage-warnings': {
        'task': 'app.tasks.team_storage_billing_tasks.retry_team_storage_warnings',
        'schedule': timedelta(minutes=2),
        'options': {'queue': 'persistence'},
    },
    # Daily auto-delete - removes old chats for users who have configured a retention period.
    # Runs at 02:30 UTC before the weekly billing run so billing only charges for live data.
    'auto-delete-old-chats-daily': {
        'task': 'app.tasks.auto_delete_tasks.auto_delete_old_chats',
        'schedule': crontab(hour=2, minute=30),  # Daily 02:30 UTC
        'options': {'queue': 'persistence'},
    },
    # Daily issue auto-delete — removes all issue reports older than 14 days
    # (Directus record + S3 YAML report + S3 screenshot PNG).
    # Runs at 03:00 UTC, 30 minutes after the chat auto-delete to avoid overlap.
    'auto-delete-old-issues-daily': {
        'task': 'app.tasks.auto_delete_tasks.auto_delete_old_issues',
        'schedule': crontab(hour=3, minute=0),  # Daily 03:00 UTC
        'options': {'queue': 'persistence'},
    },
    # Note: usage record auto-delete was removed — retention is now enforced
    # by the S3 bucket lifecycle policy on `usage_archives` (3 years). See
    # backend/core/api/app/services/s3/config.py.
    # Daily device expiry — removes stale device fingerprints not seen in 90 days.
    # GDPR data minimization (Article 5(1)(c)): device hashes should not be stored indefinitely.
    # Runs at 04:00 UTC, staggered from other auto-delete tasks.
    'auto-expire-stale-devices-daily': {
        'task': 'app.tasks.auto_delete_tasks.auto_expire_stale_devices',
        'schedule': crontab(hour=4, minute=0),  # Daily 04:00 UTC
        'options': {'queue': 'persistence'},
    },
    # Ephemeral log promotion — promotes browser console logs from sessions that had
    # errors to the long-retention error-context stream (14d). Scans Redis for flagged
    # sessions and copies their full log context for debugging.
    'promote-ephemeral-error-logs': {
        'task': 'ephemeral_logs.promote_error_sessions',
        'schedule': timedelta(seconds=900),  # Every 15 minutes
        'options': {'queue': 'persistence'},
    },
    # Daily issue digest - aggregates sanitized prod/dev errors, default client
    # diagnostics, and latest test failures into durable email artifacts.
    'daily-issue-digest-weekdays': {
        'task': 'app.tasks.email_tasks.daily_issue_digest_task.send_daily_issue_digest',
        'schedule': crontab(hour=8, minute=30, day_of_week='1-5'),  # Weekdays 08:30 UTC
        'options': {'queue': 'email'},
    },
    # Dev only (the task exits on other editions): one summary of the last 24 hours of
    # chat failures. Fires at 06:00 and 07:00 UTC; the task sends only at 08:00 Berlin.
    'dev-chat-failure-daily-summary': {
        'task': 'app.tasks.email_tasks.chat_failure_summary_task.send_dev_chat_failure_summary',
        'schedule': crontab(hour='6,7', minute=0),
        'options': {'queue': 'email'},
    },
    # Daily Inspiration generation - generates personalized inspirations for active users.
    # Runs at 06:00 UTC (morning delivery before users start their day in most timezones).
    # Only generates for users who made a paid request in the last 24 hours and viewed
    # at least 1 inspiration. Count per user = number of inspirations they viewed (1-3).
    'generate-daily-inspirations': {
        'task': 'daily_inspiration.generate_daily',
        'schedule': crontab(hour=6, minute=0),  # Daily at 06:00 UTC
        'options': {'queue': 'persistence'},
    },
    # Daily Inspiration pool audit - scans pool for content policy violations
    # (religious, product reviews, political, corporate PR) using keyword matching
    # and auto-deletes violating entries. Runs at 06:15 UTC — after generation
    # (06:00) adds new entries and before defaults selection (06:30) picks them.
    'audit-daily-inspiration-pool': {
        'task': 'daily_inspiration.audit_pool',
        'schedule': crontab(hour=6, minute=15),  # Daily at 06:15 UTC
        'options': {'queue': 'persistence'},
    },
    # Daily Inspiration defaults selection - picks top 3 pool entries per language
    # based on interaction score (interaction_count / (age_hours + 1)).
    # Runs at 06:30 UTC (30 min after personalized generation at 06:00), so new
    # pool entries from that day's generation are available for scoring.
    # Results are written to daily_inspiration_defaults and served by the
    # public /v1/default-inspirations endpoint.
    'select-daily-inspiration-defaults': {
        'task': 'daily_inspiration.select_defaults',
        'schedule': crontab(hour=6, minute=30),  # Daily at 06:30 UTC
        'options': {'queue': 'persistence'},
    },
    # Web analytics flush - writes Redis aggregate counters to Directus every 10 minutes.
    # Privacy-preserving: only aggregate counts, no PII, no raw user data.
    'flush-web-analytics': {
        'task': 'web_analytics.flush_to_directus',
        'schedule': timedelta(seconds=600),  # Every 10 minutes (same as server stats flush)
        'options': {'queue': 'server_stats'},
    },
    # App analytics daily aggregation - rolls up raw app_analytics events into daily summaries.
    # Runs at 03:00 UTC before the 06:00 inspiration generation to avoid overlap.
    'aggregate-app-analytics-daily': {
        'task': 'app_analytics.aggregate_daily',
        'schedule': crontab(hour=3, minute=0),  # Daily at 03:00 UTC
        'options': {'queue': 'persistence'},
    },
    # Software update auto-check - periodically checks GitHub for new commits.
    # Runs every hour; the task itself enforces the user-configured interval
    # (default 6 hours) and skips if not enough time has passed.
    'software-update-auto-check': {
        'task': 'software_update.auto_check',
        'schedule': timedelta(seconds=3600),  # Every 1 hour
        'options': {'queue': 'server_stats'},
    },
    # Expire stale pending bank transfer orders past their 7-day deadline
    'expire-stale-bank-transfers': {
        'task': 'app.tasks.bank_transfer_expiry_task.expire_stale_bank_transfers',
        'schedule': crontab(hour='*/6', minute=30),  # Every 6 hours at :30
        'options': {'queue': 'persistence'},
    },
    # Weekly error digest — aggregates dev + prod ERROR/CRITICAL events from the past 7 days
    # and emails a summary to SERVER_OWNER_EMAIL. Also surfaces candidate_key_promoted events
    # from the encryption fallback system. Monday 08:00 UTC so it's waiting at start of week.
    'error-digest-weekly': {
        'task': 'app.tasks.email_tasks.error_digest_task.send_weekly_error_digest',
        'schedule': crontab(hour=8, minute=0, day_of_week=1),  # Monday 08:00 UTC
        'options': {'queue': 'email'},
    },
}

# Retry signed release gates after updates, network interruptions and client
# replacement. Durable per-unit copy/read/retention fences remain authoritative.
app.conf.beat_schedule['advance-automatic-storage-migration'] = {
    'task': 'storage.advance_automatic_migration',
    'schedule': timedelta(seconds=60),
    'options': {'queue': 'persistence', 'expires': 55},
}

# Copy jobs retain the source. Activation and pruning jobs recheck signed
# release eligibility and durable per-unit fences before advancing.
if archive_feature_enabled("EMBED_VERSION_ARCHIVE_COPY_ENABLED"):
    app.conf.beat_schedule['copy-older-embed-version-payloads'] = {
        'task': 'storage.copy_embed_version_payloads',
        'schedule': timedelta(minutes=30),
        'options': {'queue': 'persistence', 'expires': 1500},
    }
if (archive_feature_enabled("EMBED_VERSION_ARCHIVE_COPY_ENABLED")
        and archive_feature_enabled("EMBED_VERSION_ARCHIVE_READ_ENABLED")):
    app.conf.beat_schedule['activate-verified-embed-version-readers'] = {
        'task': 'storage.activate_embed_version_readers',
        'schedule': timedelta(minutes=30),
        'options': {'queue': 'persistence', 'expires': 1500},
    }
if (archive_feature_enabled("EMBED_VERSION_ARCHIVE_COPY_ENABLED")
        and archive_feature_enabled("EMBED_VERSION_ARCHIVE_READ_ENABLED")
        and archive_feature_enabled("EMBED_VERSION_ARCHIVE_PRUNE_ENABLED")):
    app.conf.beat_schedule['prune-verified-embed-version-payloads'] = {
        'task': 'storage.prune_embed_version_payloads',
        'schedule': timedelta(minutes=30),
        'options': {'queue': 'persistence', 'expires': 1500},
    }
# Metadata-only: hides old unnamed session versions behind the last one of their day; no ciphertext is touched.
app.conf.beat_schedule['compact-embed-session-versions'] = {
    'task': 'storage.compact_embed_session_versions',
    'schedule': timedelta(hours=6),
    'options': {'queue': 'persistence', 'expires': 5400},
}
# Hosted Project sandboxes: checkpoint idle workspaces and reap expired instances.
app.conf.beat_schedule['reap-project-sandboxes'] = {
    'task': 'project_sandbox.reap',
    'schedule': timedelta(minutes=2),
    'options': {'queue': 'persistence', 'expires': 110},
}
app.conf.timezone = 'UTC'

# Pool children must finish worker_process_init before Celery's start-up
# allowance or the parent SIGKILLs them (prod outage 2026-11-14, TASK-832).
_POOL_PROC_ALIVE_TIMEOUT_SECONDS = _pool_startup.apply_pool_startup_settings(app)
signals.worker_init.connect(_pool_startup.surface_pool_kill_reasons, weak=False)
signals.after_setup_logger.connect(_pool_startup.surface_pool_kill_reasons, weak=False)
