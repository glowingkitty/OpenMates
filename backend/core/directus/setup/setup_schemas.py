import os
import time
import yaml
import secrets
import requests
import glob
import hashlib
import argparse
from dotenv import load_dotenv
try:
    from backend.core.directus.setup.accountability_policy import configured_accountability, REDUCED_ACCOUNTABILITY
except ModuleNotFoundError:
    # The setup image runs this file as a standalone script.
    from accountability_policy import configured_accountability, REDUCED_ACCOUNTABILITY

# Load environment variables from .env file
load_dotenv()

# Configuration from environment variables
CMS_URL = 'http://cms:8055'
ADMIN_EMAIL = os.getenv('DATABASE_ADMIN_EMAIL')
ADMIN_PASSWORD = os.getenv('DATABASE_ADMIN_PASSWORD')
DIRECTUS_TOKEN = os.getenv('DIRECTUS_TOKEN')
INTERNAL_API_SHARED_TOKEN = os.getenv('INTERNAL_API_SHARED_TOKEN')
CI_FAST_SCHEMA_SETUP = os.getenv('CI_FAST_SCHEMA_SETUP') == '1'
CI_PREPARED_SCHEMA = os.getenv('CI_PREPARED_SCHEMA') == '1'
CI_PREPARED_SCHEMA_ADMIN_PASSWORD = os.getenv('CI_PREPARED_SCHEMA_ADMIN_PASSWORD')


def settle(delay):
    """Retain production settling delays while avoiding redundant CI sleeps.

    Directus mutation responses are synchronous. Isolated CI uses a tiny yield
    instead of accumulating several minutes of defensive production delays.
    Readiness retries remain unchanged.
    """
    time.sleep(min(delay, 0.01) if CI_FAST_SCHEMA_SETUP else delay)

# Print environment variables for debugging
print("Environment variables loaded.")
print(f"ADMIN_EMAIL: {'*****' if ADMIN_EMAIL else 'Not set'}")
print(f"ADMIN_PASSWORD: {'*****' if ADMIN_PASSWORD else 'Not set'}")
print(f"DIRECTUS_TOKEN: {'*****' if DIRECTUS_TOKEN else 'Not set'}")

# Schema directories - use environment variable or default
SCHEMAS_DIR = os.getenv('SCHEMAS_DIR', '/usr/src/app/schemas')
CHAT_RECOVERY_MIGRATION_PATH = os.getenv(
    'CHAT_RECOVERY_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_chat_recovery_unique_indexes.sql',
)
CHAT_RECOVERY_INDEXES = (
    'chat_turn_preflights_owner_chat_turn_uq',
    'chat_turn_preflights_user_message_uq',
    'chat_turn_preflights_task_uq',
    'chat_turn_preflights_billing_uq',
    'chat_inference_outbox_preflight_uq',
    'chat_inference_outbox_task_uq',
    'chat_inference_outbox_billing_uq',
    'chat_recovery_jobs_owner_chat_turn_uq',
    'chat_recovery_jobs_preflight_uq',
    'chat_recovery_jobs_task_uq',
    'chat_recovery_jobs_assistant_message_uq',
    'chat_recovery_chat_deletion_owner_chat_uq',
    'chat_recovery_message_deletion_owner_message_uq',
    'chat_recovery_output_producer_child_ordinal_uq',
    'chat_recovery_output_producer_child_subject_uq',
    'chat_recovery_output_producer_output_ordinal_uq',
    'chat_recovery_output_producer_preflight_idx',
    'chat_recovery_authorized_rerender_owner_chat_idx',
    'chat_recovery_authorized_direct_skill_owner_chat_idx',
    'chat_recovery_authorized_direct_skill_embed_idx',
    'chat_recovery_authorized_rerender_embed_idx',
    'chat_recovery_authorized_direct_skill_pending_idx',
    'chat_recovery_authorized_rerender_pending_idx',
    'chat_recovery_legacy_producer_identity_idx',
    'chat_recovery_legacy_producer_owner_embed_idx',
    'chat_recovery_legacy_batch_task_uq',
    'chat_recovery_legacy_batch_active_idx',
    'chat_recovery_legacy_batch_owner_chat_idx',
)
STORAGE_REPLICATION_MIGRATION_PATH = os.getenv(
    'STORAGE_REPLICATION_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_storage_replication_indexes.sql',
)
STORAGE_REPLICATION_INDEXES = (
    'storage_replication_jobs_identity_uq',
    'storage_replication_jobs_due_idx',
    'storage_deletion_tombstones_identity_uq',
    'storage_deletion_tombstones_due_idx',
    'storage_region_health_region_uq',
)
STORAGE_QUERY_MIGRATION_PATH = os.getenv(
    'STORAGE_QUERY_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_storage_query_indexes.sql',
)
STORAGE_QUERY_INDEXES = (
    'messages_chat_created_client_id_idx',
    'embeds_hashed_chat_created_cursor_idx',
    'embed_keys_hashed_chat_type_embed_idx',
    'embed_keys_user_type_embed_cursor_idx',
    'code_run_outputs_sync_cursor_idx',
    'notebook_run_outputs_sync_cursor_idx',
    'chat_key_wrappers_user_cursor_idx',
    'chat_key_wrappers_team_cursor_idx',
    'chats_owner_main_hot_recency_idx',
)
STORAGE_BILLING_MIGRATION_PATH = os.getenv(
    'STORAGE_BILLING_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_storage_billing_indexes.sql',
)
STORAGE_BILLING_INDEXES = (
    'storage_billing_periods_owner_debt_idx',
    'storage_billing_periods_charge_uq',
    'email_deliveries_storage_warning_retry_idx',
    'email_deliveries_storage_receipt_pending_idx',
    'storage_billing_owner_dunning_due_idx',
    'storage_billing_warning_units_episode_unit_uq',
    'storage_billing_warning_units_owner_page_idx',
    'team_storage_billing_period_uq',
    'team_storage_billing_charge_uq',
    'team_storage_billing_debt_idx',
    'team_storage_billing_unit_uq',
    'team_storage_billing_units_owner_idx',
)
STORAGE_USAGE_METERING_MIGRATION_PATH = os.getenv(
    'STORAGE_USAGE_METERING_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_storage_usage_metering_indexes.sql',
)
STORAGE_USAGE_METERING_INDEXES = (
    'cold_archive_manifests_metering_resource_idx',
    'chat_recovery_outputs_metering_root_idx',
    'embed_diffs_metering_archive_idx',
)
CHAT_MESSAGE_ARCHIVE_MIGRATION_PATH = os.getenv(
    'CHAT_MESSAGE_ARCHIVE_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_chat_message_archive_indexes.sql',
)
CHAT_MESSAGE_ARCHIVE_INDEXES = (
    'chat_message_archive_segments_checkpoint_uq',
    'chat_message_archive_segments_state_idx',
    'chat_message_archive_segments_prune_due_idx',
    'chat_message_archive_pages_number_uq',
    'chat_message_archive_pages_window_idx',
    'chat_message_archive_pages_first_window_idx',
    'chat_message_archive_pages_position_missing_idx',
    'chat_message_archive_pages_owner_idx',
    'chat_message_archive_pages_team_owner_idx',
    'chat_message_archive_segments_team_owner_idx',
    'chat_message_archive_pages_ids_idx',
    'chat_message_archive_pages_reader_pending_idx',
    'chat_message_archive_pages_prune_pending_idx',
    'chat_compression_checkpoints_archive_pending_idx',
    'chats_storage_hashed_id_idx',
    'project_items_chat_target_guard_idx',
    'upload_files_storage_hashed_id_idx',
    'upload_files_storage_hashed_embed_idx',
    'project_items_upload_target_guard_idx',
    'embeds_storage_hashed_id_idx',
    'project_items_embed_target_guard_idx',
    'embed_keys_storage_reference_guard_idx',
)
CHAT_RECOVERY_OUTPUTS_MIGRATION_PATH = os.getenv(
    'CHAT_RECOVERY_OUTPUTS_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_chat_recovery_outputs_indexes.sql',
)
CHAT_RECOVERY_OUTPUTS_INDEXES = (
    'chat_recovery_outputs_owner_pending_idx',
    'chat_recovery_outputs_root_state_idx',
    'chat_recovery_outputs_target_state_idx',
    'chat_recovery_outputs_identity_uq',
    'chat_recovery_outputs_s3_locator_idx',
    'chat_recovery_outputs_pending_target_chat_idx',
    'chat_recovery_outputs_pending_root_chat_idx',
    'chat_completion_recovery_jobs_pending_chat_idx',
    'chat_turn_preflights_active_chat_idx',
    'chat_recovery_outputs_owner_active_idx',
    'chat_recovery_jobs_owner_active_idx',
    'chat_recovery_preflights_owner_active_idx',
)
WORKFLOW_RUNTIME_MIGRATION_PATH = os.getenv(
    'WORKFLOW_RUNTIME_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_workflow_runtime_indexes.sql',
)
WORKFLOW_RUNTIME_INDEXES = (
    'workflow_triggers_due_claim_idx',
    'workflow_triggers_due_owner_idx',
    'workflow_versions_version_id_uq',
    'workflow_runs_acceptance_identity_uq',
    'workflow_completion_notifications_run_id_uq',
    'workflow_completion_notifications_pending_idx',
    'workflow_chat_notifications_message_uq',
    'workflow_chat_notifications_pending_idx',
    'workflow_runs_digest_owner_order_idx',
    'workflow_event_receipts_trigger_event_uq',
    'workflow_template_projections_workflow_uq',
    'workflow_input_events_session_event_uq',
    'workflow_input_sessions_owner_updated_idx',
    'workflow_input_mutations_session_created_idx',
    'workflow_authoring_operations_operation_id_uq',
    'workflow_input_mutations_operation_idx',
    'workflow_input_mutations_authoring_expiry_idx',
    'workflow_assistant_proposals_proposal_id_uq',
    'workflow_assistant_proposals_pending_expiry_idx',
)
USER_TASK_MIGRATION_PATH = os.getenv(
    'USER_TASK_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_user_task_indexes.sql',
)
USER_TASK_INDEXES = (
    'user_tasks_owner_status_position_idx',
    'user_tasks_owner_priority_idx',
    'user_tasks_team_admission_idx',
    'user_tasks_openmates_admission_idx',
    'user_tasks_owner_completed_idx',
    'user_tasks_due_openmates_idx',
    'user_tasks_owner_chat_idx',
    'user_tasks_project_hashes_gin_idx',
    'user_tasks_label_hashes_gin_idx',
    'user_task_key_wrappers_task_owner_idx',
    'user_task_activity_task_entry_uq',
    'user_task_activity_personal_created_idx',
    'user_task_activity_team_created_idx',
    'user_task_archives_owner_archived_idx',
)
CHAT_SYNC_FEED_MIGRATION_PATH = os.getenv(
    'CHAT_SYNC_FEED_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_chat_sync_feed.sql',
)
CHAT_SYNC_FEED_TRIGGERS = (
    ('chats', 'chat_sync_chat_trigger'),
    ('chats', 'chat_sync_chat_update_trigger'),
    ('messages', 'chat_sync_message_trigger'),
    ('messages', 'chat_sync_message_update_trigger'),
    ('drafts', 'chat_sync_draft_trigger'),
    ('chat_key_wrappers', 'chat_sync_wrapper_trigger'),
    ('embeds', 'chat_sync_embed_trigger'),
    ('embeds', 'chat_sync_embed_update_trigger'),
    ('embed_keys', 'chat_sync_embed_key_trigger'),
    ('chat_recovery_chat_deletion_fences', 'chat_sync_deletion_fence_trigger'),
    ('directus_users', 'chat_sync_last_opened_trigger'),
    ('reminders', 'chat_sync_reminder_trigger'),
    ('reminders', 'chat_sync_reminder_update_trigger'),
    ('user_app_settings_and_memories', 'chat_sync_saved_item_trigger'),
)
USER_WORK_CONTROL_MIGRATION_PATH = os.getenv(
    'USER_WORK_CONTROL_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_user_work_control_indexes.sql',
)
USER_WORK_CONTROL_INDEXES = ('user_work_dependencies_source_target_uq',)
USER_SPECIFICATION_MIGRATION_PATH = os.getenv(
    'USER_SPECIFICATION_MIGRATION_PATH', '/usr/src/app/migrations/migrate_user_specification_indexes.sql',
)
USER_SPECIFICATION_INDEXES = (
    'user_specification_revision_number_uq', 'user_specification_personal_project_idx',
    'user_specification_team_project_idx', 'user_specification_revision_owner_idx',
)
USAGE_OVERVIEW_MIGRATION_PATH = os.getenv(
    'USAGE_OVERVIEW_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_usage_overview_indexes.sql',
)
USAGE_OVERVIEW_INDEXES = (
    'usage_period_rollups_user_granularity_period_idx',
    'usage_period_rollups_user_period_start_idx',
    'usage_user_created_idx',
    'usage_monthly_chat_user_month_idx',
    'usage_monthly_app_user_month_idx',
    'usage_monthly_api_key_user_month_idx',
    'usage_daily_chat_user_date_idx',
    'usage_daily_app_user_date_idx',
    'usage_daily_api_key_user_date_idx',
    'usage_monthly_chat_user_chat_month_uq',
    'usage_monthly_app_user_app_month_uq',
    'usage_monthly_api_key_user_api_key_month_uq',
    'usage_daily_chat_user_chat_date_uq',
    'usage_daily_app_user_app_date_uq',
    'usage_daily_api_key_user_api_key_date_uq',
)
PROJECT_OWNER_CONTEXT_MIGRATION_PATH = os.getenv(
    'PROJECT_OWNER_CONTEXT_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_project_owner_context.sql',
)
PROJECT_OWNER_CONTEXT_INDEXES = (
    'project_sources_personal_source_uq',
    'project_sources_team_source_uq',
    'project_folders_team_project_idx',
    'project_items_team_project_idx',
    'project_settings_team_project_idx',
    'project_commits_team_project_idx',
)
ENCRYPTED_SLUG_MIGRATION_PATH = os.getenv(
    'ENCRYPTED_SLUG_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_encrypted_slug_indexes.sql',
)
ENCRYPTED_SLUG_INDEXES = (
    'workflows_personal_slug_hash_uq',
    'workflows_team_slug_hash_uq',
    'projects_personal_slug_hash_uq',
    'projects_team_slug_hash_uq',
    'user_tasks_personal_slug_hash_uq',
    'user_tasks_team_slug_hash_uq',
    'user_plans_personal_slug_hash_uq',
    'user_plans_team_slug_hash_uq',
    'chats_personal_slug_hash_uq',
    'chats_team_slug_hash_uq',
)
SUB_CHAT_ORCHESTRATION_MIGRATION_PATH = os.getenv(
    'SUB_CHAT_ORCHESTRATION_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_sub_chat_orchestration_indexes.sql',
)
USER_CHAT_PREFERENCE_MIGRATION_PATH = os.getenv(
    'USER_CHAT_PREFERENCE_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_user_chat_preferences_indexes.sql',
)
ACCOUNT_CHAT_KEYS_MIGRATION_PATH = os.getenv(
    'ACCOUNT_CHAT_KEYS_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_account_chat_keys.sql',
)
NOTIFICATION_EMAIL_MIGRATION_PATH = os.getenv(
    'NOTIFICATION_EMAIL_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_notification_email_preferences.sql',
)
APPS_WORKSPACE_RESULT_MIGRATION_PATH = os.getenv(
    'APPS_WORKSPACE_RESULT_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_apps_workspace_result_indexes.sql',
)
APPS_WORKSPACE_RESULT_INDEXES = (
    'embeds_apps_personal_catalog_idx',
    'embeds_apps_team_catalog_idx',
    'embeds_apps_root_graph_idx',
)
AI_MEMORY_REMOVAL_MIGRATION_PATH = os.getenv(
    'AI_MEMORY_REMOVAL_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_remove_ai_memories.sql',
)
QUICK_TIPS_REMOVAL_MIGRATION_PATH = os.getenv(
    'QUICK_TIPS_REMOVAL_MIGRATION_PATH',
    '/usr/src/app/migrations/migrate_remove_quick_tips.sql',
)
SUB_CHAT_ORCHESTRATION_INDEXES = (
    'sub_chat_orchestrations_owner_root_turn_uq',
    'sub_chat_orchestrations_owner_status_idx',
    'sub_chat_children_chat_uq',
    'sub_chat_children_orchestration_token_uq',
    'sub_chat_children_inference_task_uq',
    'sub_chat_children_orchestration_state_idx',
    'sub_chat_batches_orchestration_parent_id_uq',
    'sub_chat_batches_orchestration_claim_idx',
    'sub_chat_operations_identity_uq',
    'sub_chat_operations_orchestration_state_idx',
    'sub_chat_operations_charge_idx',
    'usage_charge_id_uq',
    'usage_user_root_created_idx',
    'usage_orchestration_created_idx',
    'billing_charge_identities_charge_uq',
    'billing_charge_identities_user_created_idx',
    'billing_reservations_charge_uq',
    'billing_reservations_subject_state_idx',
    'billing_reservations_review_due_idx',
    'billing_settlement_outbox_owner_open_idx',
    'billing_refund_identities_refund_uq',
    'billing_settlement_outbox_due_idx',
    'team_credit_events_event_uq',
    'team_usage_events_event_uq',
)
EMBED_HASH_INDEXES = ('embeds_hashed_embed_id_idx',)
USER_CHAT_PREFERENCE_INDEXES = (
    'user_chat_preferences_owner_chat_uq',
    'user_chat_preferences_owner_updated_idx',
)
EMBED_HASH_BACKFILL_BATCH_SIZE = 500

BACKEND_PERMISSION_COLLECTIONS = (
    'apps_workspace_libraries',
    'account_export_jobs',
    'account_export_parts',
    'anonymous_free_usage_budget',
    'anonymous_free_usage_identity_daily',
    'anonymous_free_usage_reservations',
    'free_testing_credit_grants',
    'free_testing_credits_budget',
    'user_plan_key_wrappers',
    'user_task_key_wrappers',
    'user_chat_preferences',
    'user_plan_revisions',
    'user_work_dependencies',
    'chat_message_archive_segments',
    'chat_message_archive_pages',
    'chat_message_archive_rollout',
    'embed_version_archive_rollout',
    'chat_recovery_outputs',
    'chat_recovery_account_fences',
    'storage_billing_periods',
    'storage_billing_owner_state',
    'storage_billing_warning_units',
    'team_storage_billing_periods',
    'team_storage_billing_owner_state',
    'team_storage_billing_warning_units',
)
BACKEND_PERMISSION_ACTIONS = ('create', 'read', 'update', 'delete')
BACKEND_PERMISSION_POLICY_NAMES = ('Backend API', 'Administrator')

# Print information about the schemas directory
print(f"Using schemas from: {SCHEMAS_DIR}")
if os.path.exists(SCHEMAS_DIR):
    print(f"Directory contents: {os.listdir(SCHEMAS_DIR)}")
else:
    print(f"Directory not found: {SCHEMAS_DIR}")
    # Try to find schemas in parent directories
    for parent_dir in ['/usr/src/app', '/usr/src', '/usr']:
        print(f"Looking for schemas in {parent_dir}...")
        if os.path.exists(parent_dir):
            print(f"Found directory: {parent_dir}")
            print(f"Contents: {os.listdir(parent_dir)}")

def wait_for_directus():
    """Wait until Directus is ready and responsive."""
    print('Waiting for Directus to be ready...')
    
    # At least 10 minutes, like the health check's start period: the first start
    # takes longer than two minutes on a slow computer.
    max_retries = 150
    retry_count = 0
    
    while retry_count < max_retries:
        try:
            # Try direct connection first
            response = requests.get(f"{CMS_URL}")
            if response.status_code == 200:
                print('Directus is ready! (Main page accessible)')
                return
                
            # Try health check endpoint
            health_response = requests.get(f"{CMS_URL}/server/health")
            if health_response.status_code == 200:
                print('Directus is ready! (Health check passed)')
                return
                
            # Try ping endpoint as a last resort
            ping_response = requests.get(f"{CMS_URL}/server/ping")
            if ping_response.status_code == 200:
                print('Directus is ready! (Ping successful)')
                return
                
        except Exception:
            pass
        
        retry_count += 1
        if retry_count % 5 == 0:
            print(f'Waiting for Directus to be available... (attempt {retry_count}/{max_retries})')
        
        time.sleep(4)
    
    print("Directus did not become ready in the allowed time, but we'll try to continue anyway...")

def login(password=None):
    """Login to Directus and get access token."""
    try:
        response = requests.post(f"{CMS_URL}/auth/login", json={
            "email": ADMIN_EMAIL,
            "password": password or ADMIN_PASSWORD
        })
        response.raise_for_status()
        return response.json()['data']['access_token']
    except Exception as e:
        print(f'Login failed: {str(e)}')
        raise


# Directus access tokens expire after ACCESS_TOKEN_TTL (15 minutes by default). A
# first install on a small machine needs longer than that for the schema pass,
# so the setup logs in again before a token gets close to expiry.
TOKEN_REFRESH_AFTER_SECONDS = 10 * 60


class AdminToken:
    """An admin access token that is renewed before Directus expires it."""

    def __init__(self, clock=time.monotonic):
        self._clock = clock
        self._token = login()
        self._issued_at = clock()

    def current(self):
        if self._clock() - self._issued_at >= TOKEN_REFRESH_AFTER_SECONDS:
            self._token = login()
            self._issued_at = self._clock()
        return self._token


def verify_login_rejected(password):
    """Fail unless a superseded prepared-schema credential is unusable."""
    response = requests.post(
        f"{CMS_URL}/auth/login",
        json={"email": ADMIN_EMAIL, "password": password},
        timeout=15,
    )
    if response.status_code not in (400, 401):
        raise RuntimeError(
            "Prepared schema bootstrap credential remained usable after rotation"
        )


def activate_prepared_schema():
    """Rotate the synthetic bundle credential and verify the restored contract."""
    if not CI_PREPARED_SCHEMA_ADMIN_PASSWORD:
        raise RuntimeError('Prepared schema activation requires its bootstrap password')
    wait_for_directus()
    bootstrap_token = login(CI_PREPARED_SCHEMA_ADMIN_PASSWORD)
    response = requests.patch(
        f"{CMS_URL}/users/me",
        headers={"Authorization": f"Bearer {bootstrap_token}"},
        json={"password": ADMIN_PASSWORD},
        timeout=15,
    )
    response.raise_for_status()
    token = login()
    verify_login_rejected(CI_PREPARED_SCHEMA_ADMIN_PASSWORD)
    for collection_name in ('invite_codes', 'chats', 'directus_users'):
        if not collection_exists(token, collection_name):
            raise RuntimeError(
                f'Prepared schema is missing required collection {collection_name}'
            )
    verify_chat_recovery_endpoint()
    verify_sub_chat_orchestration_endpoint()
    verify_anonymous_usage_endpoint()
    print('Prepared schema activated with fresh runtime credentials')

def collection_exists(token, collection_name):
    """Check if a collection exists in Directus."""
    try:
        response = requests.get(
            f"{CMS_URL}/collections/{collection_name}",
            headers={"Authorization": f"Bearer {token}"}
        )
        return response.status_code == 200
    except Exception:
        return False

def field_exists(token, collection_name, field_name):
    """Check if a field exists in a collection."""
    try:
        response = requests.get(
            f"{CMS_URL}/fields/{collection_name}/{field_name}",
            headers={"Authorization": f"Bearer {token}"}
        )
        return response.status_code == 200
    except Exception:
        return False


def _directus_id(value):
    if isinstance(value, dict):
        return value.get('id')
    return value


def map_type(type_name, length=None):
    """Map Directus types to SQL types."""
    type_map = {
        'string': 'varchar' + (f'({length})' if length else '(255)'),
        'text': 'text',
        'integer': 'integer',
        'boolean': 'boolean',
        'datetime': 'timestamp with time zone',
        'uuid': 'uuid'
    }
    return type_map.get(type_name, 'varchar(255)')

def normalize_directus_type(type_name):
    """Convert schema types to valid Directus types."""
    type_map = {
        'datetime': 'dateTime',  # Note the capital T for Directus
        'date': 'date',
        'time': 'time',
        'string': 'string',
        'textfield': 'text',  # Map textfield to text for longer content
        'text': 'text',
        'integer': 'integer',
        'boolean': 'boolean',
        'float': 'float',
        'decimal': 'decimal',
        'json': 'json',
        'uuid': 'uuid',
        'hash': 'hash',
        'array': 'json',  # Array fields should be stored as JSON
    }
    
    # Handle array notation (e.g. "string[]")
    if isinstance(type_name, str) and type_name.endswith('[]'):
        return 'json'
        
    return type_map.get(type_name, 'string')  # Default to string if type not found

def check_field_type(token, collection_name, field_name):
    """Check the type of a field in a collection."""
    try:
        response = requests.get(
            f"{CMS_URL}/fields/{collection_name}/{field_name}",
            headers={"Authorization": f"Bearer {token}"}
        )
        
        if response.status_code == 200:
            data = response.json().get('data', {})
            return data.get('type'), data.get('schema', {}).get('data_type')
        
        return None, None
    except Exception:
        return None, None


def read_existing_fields(token, collection_name):
    """Every field of a collection from one request, by name; empty when it cannot be read.

    The setup runs on every start and update. Asking per field takes thousands of
    requests; a field that is missing here is still looked up on its own.
    """
    try:
        response = requests.get(
            f"{CMS_URL}/fields/{collection_name}",
            headers={"Authorization": f"Bearer {token}"}
        )
        if response.status_code != 200:
            return {}
        return {field['field']: field for field in response.json().get('data') or []}
    except (requests.RequestException, ValueError, KeyError, TypeError) as error:
        print(f"Could not read the fields of {collection_name} at once: {type(error).__name__}")
        return {}


def primary_field_special(field_type):
    """Return Directus special metadata for a primary field type."""
    return ["uuid"] if normalize_directus_type(field_type) == "uuid" else []


def repair_primary_field_metadata(token, collection_name, field_name, field_config):
    """Align existing primary field metadata with the YAML schema.

    Older setup runs marked every primary key as a UUID, even when the YAML
    schema declared a string ID column. Directus uses that metadata when writing
    rows, so repair it whenever schemas are processed.
    """
    desired_type = normalize_directus_type(field_config.get('type', 'uuid'))
    desired_special = primary_field_special(field_config.get('type', 'uuid'))

    try:
        response = requests.get(
            f"{CMS_URL}/fields/{collection_name}/{field_name}",
            headers={"Authorization": f"Bearer {token}"}
        )
        if response.status_code != 200:
            return

        field_data = response.json().get('data', {})
        meta = field_data.get('meta') or {}
        existing_special = meta.get('special') or []
        if not isinstance(existing_special, list):
            existing_special = [existing_special] if existing_special else []

        if field_data.get('type') == desired_type and existing_special == desired_special:
            return

        patch_data = {
            "type": desired_type,
            "meta": {
                **meta,
                "special": desired_special,
            }
        }
        patch_response = requests.patch(
            f"{CMS_URL}/fields/{collection_name}/{field_name}",
            json=patch_data,
            headers={"Authorization": f"Bearer {token}"}
        )
        if patch_response.status_code >= 400:
            print(f"Failed to repair primary field metadata for {collection_name}.{field_name}: {patch_response.status_code}")
            print(f"Response body: {patch_response.text}")
        else:
            print(f"Repaired primary field metadata for {collection_name}.{field_name}")
    except Exception as e:
        print(f"Exception while repairing primary field metadata for {collection_name}.{field_name}: {str(e)}")


def find_backend_permission_policy_id(token):
    """Find the Directus policy used by backend service writes."""
    try:
        me_response = requests.get(
            f"{CMS_URL}/users/me",
            headers={"Authorization": f"Bearer {token}"},
        )
        if me_response.status_code == 200:
            role = me_response.json().get('data', {}).get('role')
            role_id = role.get('id') if isinstance(role, dict) else role
            if role_id:
                access_response = requests.get(
                    f"{CMS_URL}/access",
                    headers={"Authorization": f"Bearer {token}"},
                    params={"filter[role][_eq]": role_id},
                )
                if access_response.status_code == 200:
                    access_rows = access_response.json().get('data', [])
                    for access_row in access_rows:
                        policy = access_row.get('policy')
                        policy_id = policy.get('id') if isinstance(policy, dict) else policy
                        if policy_id:
                            return policy_id

        response = requests.get(
            f"{CMS_URL}/policies",
            headers={"Authorization": f"Bearer {token}"},
        )
        if response.status_code != 200:
            print(f"Failed to fetch Directus policies: {response.status_code}")
            print(f"Response body: {response.text}")
            return None

        policies = response.json().get('data', [])
        for policy_name in BACKEND_PERMISSION_POLICY_NAMES:
            for policy in policies:
                if policy.get('name') == policy_name and policy.get('id'):
                    return policy['id']
        print("No backend Directus policy found for collection permissions")
        return None
    except Exception as e:
        print(f"Exception while fetching Directus policies: {str(e)}")
        return None


def ensure_backend_collection_permissions(token):
    """Ensure backend-owned budget collections have explicit CRUD permissions."""
    policy_id = find_backend_permission_policy_id(token)
    if not policy_id:
        return False

    try:
        response = requests.get(
            f"{CMS_URL}/permissions",
            headers={"Authorization": f"Bearer {token}"},
        )
        if response.status_code != 200:
            print(f"Failed to fetch Directus permissions: {response.status_code}")
            print(f"Response body: {response.text}")
            return False

        existing_permissions = response.json().get('data', [])
        existing = {
            (permission.get('collection'), permission.get('action'), permission.get('policy'))
            for permission in existing_permissions
        }

        success = True
        for collection_name in BACKEND_PERMISSION_COLLECTIONS:
            for action in BACKEND_PERMISSION_ACTIONS:
                permission_key = (collection_name, action, policy_id)
                if permission_key in existing:
                    continue

                payload = {
                    "collection": collection_name,
                    "action": action,
                    "policy": policy_id,
                    "permissions": {},
                    "validation": None,
                    "presets": None,
                    "fields": ["*"],
                }
                create_response = requests.post(
                    f"{CMS_URL}/permissions",
                    json=payload,
                    headers={"Authorization": f"Bearer {token}"},
                )
                if create_response.status_code >= 400:
                    print(f"Failed to create permission for {collection_name}.{action}: {create_response.status_code}")
                    print(f"Response body: {create_response.text}")
                    success = False
                else:
                    print(f"Created permission for {collection_name}.{action}")
        return success
    except Exception as e:
        print(f"Exception while ensuring backend collection permissions: {str(e)}")
        return False

def create_relation(token, collection_name, field_name, relation_config):
    """Create a relation between collections with improved error handling."""
    try:
        # Check if relation already exists
        try:
            relation_check = requests.get(
                f"{CMS_URL}/relations",
                params={
                    "filter[collection][_eq]": collection_name,
                    "filter[field][_eq]": field_name
                },
                headers={"Authorization": f"Bearer {token}"}
            )
            
            if relation_check.status_code == 200:
                relation_data = relation_check.json().get('data', [])
                if relation_data and len(relation_data) > 0:
                    print(f"Relation already exists for {collection_name}.{field_name}")
                    return True
        except Exception as e:
            print(f"Error checking if relation exists: {str(e)}")
    
        # Verify collections exist
        related_collection = relation_config.get('collection')
        related_field = relation_config.get('field', 'id')
        
        # Check if related collection exists
        if not collection_exists(token, related_collection):
            print(f"Error: Related collection '{related_collection}' does not exist.")
            
            # Special handling for 'users' - try directus_users instead
            if related_collection == 'users':
                print("Attempting to use 'directus_users' instead of 'users'...")
                relation_config['collection'] = 'directus_users'
                related_collection = 'directus_users'
                
                if not collection_exists(token, 'directus_users'):
                    print("Error: directus_users collection also not found.")
                    return False
            else:
                return False
                
        # Check field types for compatibility
        local_type, local_data_type = check_field_type(token, collection_name, field_name)
        related_type, related_data_type = check_field_type(token, related_collection, related_field)
        
        if local_type and related_type:
            print(f"Field types: {collection_name}.{field_name} ({local_type}/{local_data_type}) → " +
                  f"{related_collection}.{related_field} ({related_type}/{related_data_type})")
            
            # Ensure types are compatible (both should be uuid)
            if local_data_type != related_data_type:
                print("Warning: Field type mismatch. Relation may fail.")
                
                # Try to update field type if needed
                if (local_data_type == 'uuid' and related_data_type != 'uuid') or \
                   (local_data_type != 'uuid' and related_data_type == 'uuid'):
                    print("Attempting to fix incompatible data types...")
        
        # Prepare relation data with proper structure
        relation_data = {
            "collection": collection_name,
            "field": field_name,
            "related_collection": relation_config.get('collection')
        }
        
        # Add meta information if provided
        meta = {}
        
        # Add optional fields only if they are present in the config
        for field in ['one_field', 'junction_field', 'many_field', 'one_collection', 
                     'one_deselect_action', 'junction_collection']:
            if relation_config.get(field) is not None:
                meta[field] = relation_config.get(field)
                
        # Add one_allowed_collections as an array if provided
        if relation_config.get('one_allowed_collections'):
            meta['one_allowed_collections'] = relation_config.get('one_allowed_collections')
            
        # Only add meta if we have data
        if meta:
            relation_data['meta'] = meta

        print(f"Creating relation for {collection_name}.{field_name} -> {relation_config.get('collection')}")
        print(f"Relation data: {relation_data}")
        
        # Create the relation
        relation_response = requests.post(
            f"{CMS_URL}/relations",
            json=relation_data,
            headers={"Authorization": f"Bearer {token}"}
        )
        
        # Better error handling
        if relation_response.status_code >= 400:
            print(f"Error creating relation: Status {relation_response.status_code}")
            print(f"Response body: {relation_response.text}")
            return False
            
        print(f"Successfully created relation for {collection_name}.{field_name}")
        return True
        
    except Exception as e:
        print(f"Exception creating relation: {str(e)}")
        if hasattr(e, 'response') and e.response:
            print(f"Response status: {e.response.status_code}")
            print(f"Response text: {e.response.text}")
        return False

def field_definition(collection_name, field_name, field_config):
    """The Directus field data for one configured field, and whether it is a relation."""
    # Normalize the field type for Directus
    field_type = normalize_directus_type(field_config.get('type'))

    # For relation fields, ensure correct format
    special = field_config.get('special', [])
    if not isinstance(special, list):
        special = [special] if special else []

    is_relation = bool(field_config.get('relation'))
    if is_relation:
        field_type = "uuid"  # Relation fields should be uuid type
        if "uuid" not in special:
            special.append("uuid")

    return {
        "type": field_type,
        "schema": {
            # Schema attributes are generally not updatable via PATCH on /fields
            # We only include them for POST
            "name": field_name,
            "table": collection_name,
            "data_type": map_type(field_config.get('type'), field_config.get('length')),
            "default_value": field_config.get('default'),
            "is_nullable": field_config.get('nullable', True) is not False,
            "is_unique": bool(field_config.get('unique'))
        },
        "meta": {
            "note": field_config.get('note'),
            "interface": field_config.get('interface'),
            "options": field_config.get('options'),
            "special": special,
            "required": bool(field_config.get('required'))
        }
    }, is_relation


def create_or_update_field(token, collection_name, field_name, field_config, is_system_collection, known=None):
    """
    Creates a new field or updates an existing one (only for system collections).
    For custom collections, only creates missing fields - does not update existing ones
    to preserve user changes.
    """
    field_exists_flag = known is not None or field_exists(token, collection_name, field_name)
    
    field_data, is_relation = field_definition(collection_name, field_name, field_config)

    if field_exists_flag:
        if is_system_collection:
            print(f"Updating existing field: {collection_name}.{field_name}")
            # Prepare data for PATCH (remove schema, add field name)
            patch_data = {
                "type": field_data["type"],
                "meta": field_data["meta"]
                # We generally cannot PATCH schema details like data_type, is_nullable etc.
                # Directus manages the underlying DB schema changes based on 'type' or relations.
            }
            try:
                response = requests.patch(
                    f"{CMS_URL}/fields/{collection_name}/{field_name}",
                    json=patch_data,
                    headers={"Authorization": f"Bearer {token}"}
                )
                if response.status_code >= 400:
                    print(f"Failed to update field: {response.status_code}")
                    print(f"Response body: {response.text}")
                else:
                    print(f"Successfully updated field {collection_name}.{field_name}")
            except Exception as e:
                print(f"Exception while updating field {field_name}: {str(e)}")
        else:
            # For existing custom collections, if field exists, we skip updating it
            # to preserve any user changes. This is expected behavior.
            # Note: This else block only executes when field exists and it's NOT a system collection
            if known is None:
                _, existing_db_type = check_field_type(token, collection_name, field_name)
            else:
                existing_db_type = (known.get('schema') or {}).get('data_type')
            desired_db_type = map_type(field_config.get('type'), field_config.get('length'))
            force_migrate = field_config.get('force_migrate', False)
            if existing_db_type and existing_db_type.lower() != desired_db_type.lower():
                if force_migrate:
                    # force_migrate: true in YAML → apply type change via Directus PATCH
                    print(
                        f"Force-migrating {collection_name}.{field_name}: "
                        f"'{existing_db_type}' → '{desired_db_type}'"
                    )
                    patch_data = {
                        "type": field_data["type"],
                        "meta": field_data["meta"]
                    }
                    try:
                        response = requests.patch(
                            f"{CMS_URL}/fields/{collection_name}/{field_name}",
                            json=patch_data,
                            headers={"Authorization": f"Bearer {token}"}
                        )
                        if response.status_code >= 400:
                            print(f"Failed to force-migrate field: {response.status_code}")
                            print(f"Response body: {response.text}")
                        else:
                            print(f"Successfully force-migrated field {collection_name}.{field_name}")
                    except Exception as e:
                        print(f"Exception while force-migrating field {field_name}: {str(e)}")
                else:
                    print(
                        f"WARNING: {collection_name}.{field_name} type mismatch — "
                        f"schema wants '{desired_db_type}' but DB has '{existing_db_type}'. "
                        f"Add 'force_migrate: true' to the field in the YAML schema to auto-apply, "
                        f"or run: ALTER TABLE {collection_name} ALTER COLUMN {field_name} TYPE {desired_db_type};"
                    )
            else:
                print(f"Field {collection_name}.{field_name} already exists in custom collection. Skipping update to preserve user changes.")
        
        # Return True if it's a relation field, so it gets added to relations_to_create
        # Note: For existing fields in custom collections, we still check if relation exists
        # and add it if missing (handled in create_relation function)
        return is_relation

    else:
        print(f"Creating field: {collection_name}.{field_name}")
        # Prepare data for POST (include field name and full schema)
        post_data = {
            "field": field_name,
            "type": field_data["type"],
            "schema": field_data["schema"],
            "meta": field_data["meta"]
        }
        try:
            response = requests.post(
                f"{CMS_URL}/fields/{collection_name}",
                json=post_data,
                headers={"Authorization": f"Bearer {token}"}
            )
            if response.status_code >= 400:
                # Check if error is due to field already existing (race condition?)
                error_text = response.text
                if "already exists" in error_text:
                     print(f"Field {field_name} already exists (race condition?). This is OK, continuing...")
                else:
                    print(f"Failed to create field: {response.status_code}")
                    print(f"Response body: {response.text}")
            else:
                 print(f"Successfully created field {collection_name}.{field_name}")

        except Exception as e:
            print(f"Exception while creating field {field_name}: {str(e)}")
            
        # Return True if it's a relation field
        return is_relation


def create_collection_from_config(token, collection_name, collection):
    """
    Create one collection from parsed schema config, or update missing fields/relations.
    
    Behavior:
    - For new collections: Creates the collection and all fields/relations
    - For system collections (directus_*): Updates existing fields and adds missing ones
    - For existing custom collections: Only adds missing fields (does not update existing ones
      to preserve user changes)
    
    Returns a tuple: (success: bool, newly_created: bool)
    """
    try:
        has_accountability, desired_accountability = configured_accountability(collection_name, collection)
        is_system_collection = collection_name.startswith('directus_')
        
        # Check if collection already exists
        exists = collection_exists(token, collection_name)
        create_new = False
        created_with_fields = False
        
        # Handle collection existence
        if is_system_collection:
            if exists:
                print(f"System collection {collection_name} exists, will process fields/relations.")
            else:
                # This shouldn't happen for core system collections like directus_users
                print(f"Error: System collection {collection_name} expected but not found. Skipping.")
                return False, False 
        else:
            # For non-system collections, create if they don't exist
            if exists:
                print(f"Custom collection {collection_name} already exists. Will check for missing fields and add them.")
                # We will process fields to add missing ones, but won't update existing fields
                # to avoid overwriting user changes.
            else:
                print(f"Creating new custom collection: {collection_name}")
                create_new = True
        
        # Create the collection if needed (non-system collections only)
        if create_new:
            # --- Collection Creation Logic ---
            primary_field = None
            # Find the primary field defined in schema
            if collection.get('fields'):
                for field_name, field_config in collection.get('fields').items():
                    if field_config.get('primary'):
                        field_type = field_config.get('type', 'uuid')
                        primary_field = {
                            "field": field_name,
                            "type": normalize_directus_type(field_type),
                            "meta": {
                                "hidden": False,
                                "readonly": False,
                                "interface": "input",
                                "special": primary_field_special(field_type),
                            },
                            "schema": {
                                "is_primary_key": True,
                                "has_auto_increment": False,
                                "data_type": map_type(field_type, field_config.get('length')),
                            }
                        }
                        break
            
            # If no primary field is explicitly defined, create a default UUID one
            if not primary_field:
                primary_field = {
                    "field": "id", "type": "uuid",
                    "meta": { "hidden": False, "readonly": False, "interface": "input", "special": ["uuid"] },
                    "schema": { "is_primary_key": True, "has_auto_increment": False, "data_type": "uuid" }
                }
            
            # Create collection with explicit primary key type
            collection_data = {
                "collection": collection_name,
                "meta": {
                    "note": collection.get('note', ''),
                    "display_template": collection.get('display_template'),
                    **({"accountability": desired_accountability} if has_accountability else {}),
                },
                "schema": { "name": collection_name },
                "fields": [primary_field] # Define primary key during creation
            }
            
            # Create the table with all its columns at once. Directus reloads its
            # whole schema after every single column, which made the first start of
            # a server take more than 15 minutes for about 2,400 columns.
            all_fields = [primary_field] + [
                {"field": name, **field_definition(collection_name, name, config)[0]}
                for name, config in (collection.get('fields') or {}).items()
                if not config.get('primary') and name != primary_field["field"]
            ]
            try:
                response = requests.post(
                    f"{CMS_URL}/collections",
                    json={**collection_data, "fields": all_fields},
                    headers={"Authorization": f"Bearer {token}"}
                )
                created_with_fields = response.status_code < 400
                if not created_with_fields:
                    # One refused column refuses the whole table. Start with the
                    # primary key only; the loop below adds and reports each column.
                    print(
                        f"Could not create {collection_name} with all fields at once "
                        f"({response.status_code}: {response.text}); adding them one by one."
                    )
                    response = requests.post(
                        f"{CMS_URL}/collections",
                        json=collection_data,
                        headers={"Authorization": f"Bearer {token}"}
                    )
                response.raise_for_status()
                print(f"Successfully created collection {collection_name}")
                if not created_with_fields:
                    settle(1) # Wait briefly after collection creation
            except Exception as e:
                 print(f"Failed to create collection {collection_name}: {str(e)}")
                 if hasattr(e, 'response') and e.response is not None:
                     print(f'Response status code: {e.response.status_code}')
                     print(f'Response body: {e.response.text}')
                 return False, False # Failed to create

        # Only this reviewed collection matrix may reconcile existing metadata.
        # Other Directus collection settings and historical revisions are retained.
        if exists and has_accountability:
            response = requests.get(
                f"{CMS_URL}/collections/{collection_name}",
                headers={"Authorization": f"Bearer {token}"},
                timeout=15,
            )
            response.raise_for_status()
            existing_meta = response.json().get('data', {}).get('meta') or {}
            if existing_meta.get('accountability') != desired_accountability:
                response = requests.patch(
                    f"{CMS_URL}/collections/{collection_name}",
                    json={"meta": {"accountability": desired_accountability}},
                    headers={"Authorization": f"Bearer {token}"},
                    timeout=15,
                )
                response.raise_for_status()
                print(f"Updated accountability for {collection_name}")

        # --- Field and Relation Processing ---
        # Process fields if:
        # 1. The collection is newly created (create_new is True)
        # 2. The collection is a system collection (is_system_collection is True)
        # 3. The collection already exists (to add missing fields)
        # For existing custom collections, we only add missing fields (won't update existing ones)
        should_process_fields = create_new or is_system_collection or exists

        if should_process_fields:
            # Determine processing mode for logging
            if create_new:
                mode = "newly created"
            elif is_system_collection:
                mode = "system collection (updating existing fields)"
            else:
                mode = "existing custom collection (adding missing fields only)"
            
            print(f"Processing fields and relations for {collection_name} ({mode})")
            relations_to_create = []
            if created_with_fields:
                # Every column exists already; only the relations are left.
                relations_to_create = [
                    (name, config['relation'])
                    for name, config in (collection.get('fields') or {}).items()
                    if config.get('relation') and not config.get('primary')
                ]
            elif collection.get('fields'):
                existing_fields = read_existing_fields(token, collection_name) if exists else {}
                for field_name, field_config in collection['fields'].items():
                    # Skip primary key fields (handled during collection creation or already exists)
                    if field_config.get('primary'):
                        if exists:
                            repair_primary_field_metadata(token, collection_name, field_name, field_config)
                        continue
                    
                    # Create or update the field, and check if it's a relation
                    # For existing custom collections, create_or_update_field will only create
                    # missing fields, not update existing ones (to preserve user changes)
                    is_relation = create_or_update_field(
                        token, collection_name, field_name, field_config, is_system_collection,
                        known=existing_fields.get(field_name)
                    )
                    
                    # If it's a relation field, store it for later processing
                    if is_relation and field_config.get('relation'):
                         relations_to_create.append((field_name, field_config.get('relation')))

            # Wait before creating relations
            if relations_to_create:
                print(f"Waiting before creating {len(relations_to_create)} relations for {collection_name}...")
                settle(2) # Increased wait time before relations
                
                # Create relations
                print(f"Creating relations for {collection_name}...")
                for field_name, relation_config in relations_to_create:
                    create_relation(token, collection_name, field_name, relation_config)
                    settle(0.2) # Small delay between relation creations
        
        # If we reached here, the process for this collection was successful
        print(f"Collection {collection_name} processed successfully (Newly created: {create_new})")
        return True, create_new
        
    except Exception as e:
        print(f'Error processing collection {collection_name}: {str(e)}')
        if hasattr(e, 'response') and e.response is not None:
            print(f'Response status code: {e.response.status_code}')
            print(f'Response body: {e.response.text}')
        return False, False # Not successful, not newly created


def create_collection(token, schema_file):
    """
    Create collections from a schema file, or update fields/relations for existing collections.
    A single YAML file may define multiple top-level collections.

    Behavior:
    - For new collections: Creates the collection and all fields/relations
    - For system collections (directus_*): Updates existing fields and adds missing ones
    - For existing custom collections: Only adds missing fields (does not update existing ones
      to preserve user changes)

    Returns a tuple: (success: bool, newly_created: bool)
    """
    try:
        with open(schema_file, 'r') as f:
            schema = yaml.safe_load(f) or {}

        if not isinstance(schema, dict) or not schema:
            print(f"Schema file {schema_file} does not define any collections")
            return False, False

        overall_success = True
        any_newly_created = False
        for collection_name, collection in schema.items():
            success, newly_created = create_collection_from_config(token, collection_name, collection or {})
            overall_success = overall_success and success
            any_newly_created = any_newly_created or newly_created

        return overall_success, any_newly_created
    except Exception as e:
        print(f'Error processing schema file {schema_file}: {str(e)}')
        if hasattr(e, 'response') and e.response is not None:
            print(f'Response status code: {e.response.status_code}')
            print(f'Response body: {e.response.text}')
        return False, False


def check_if_database_initialized(token):
    """Check if database is already initialized by checking if key collections exist."""
    core_collections = ['invite_codes', 'chats', 'users']
    existing_collections = 0
    
    try:
        # Get all collections
        response = requests.get(
            f"{CMS_URL}/collections",
            headers={"Authorization": f"Bearer {token}"}
        )
        
        if response.status_code == 200:
            collections = response.json().get('data', [])
            collection_names = [c.get('collection') for c in collections]
            
            for core in core_collections:
                # Check for both 'users' and 'directus_users' etc.
                if core in collection_names or f"directus_{core}" in collection_names:
                    existing_collections += 1
            
            # If most core collections exist, database is likely initialized
            if existing_collections >= 2:
                print(f"Found {existing_collections}/{len(core_collections)} core collections - database appears initialized")
                return True
    except Exception as e:
        print(f"Error checking if database is initialized: {str(e)}")
    
    return False

def generate_invite_code():
    """Generate an invite code in the format XXXX-XXXX-XXXX using only numbers."""
    digits = "123456789"
    
    # Generate 3 groups of 4 random digits
    part1 = ''.join(secrets.choice(digits) for _ in range(4))
    part2 = ''.join(secrets.choice(digits) for _ in range(4))
    part3 = ''.join(secrets.choice(digits) for _ in range(4))
    
    # Format as XXXX-XXXX-XXXX
    invite_code = f"{part1}-{part2}-{part3}"
    print(f"Generated invite code: {invite_code}")
    
    return invite_code

def store_invite_code(token, invite_code, is_admin=False):
    """Store the generated invite code in the database."""
    try:
        # Check if invite_codes collection exists
        if not collection_exists(token, 'invite_codes'):
            print("Collection invite_codes does not exist. Please ensure it's defined in schema files.")
            return False
        
        # Insert the invite code into the database - without dates
        response = requests.post(
            f"{CMS_URL}/items/invite_codes",
            json={
                "code": invite_code,
                "remaining_uses": 1,
                "is_admin": is_admin
            },
            headers={"Authorization": f"Bearer {token}"}
        )
        response.raise_for_status()
        
        print(f"Successfully stored invite code {invite_code} (Admin: {is_admin})")
        return True
    except Exception as e:
        print(f"Error storing invite code: {str(e)}")
        return False

def _directus_has_any(token, path, params):
    """True when the Directus list endpoint returns at least one row for the filter."""
    response = requests.get(
        f"{CMS_URL}/{path}",
        params={**params, "limit": 1, "fields": "id"},
        headers={"Authorization": f"Bearer {token}"},
        timeout=30,
    )
    response.raise_for_status()
    return bool(response.json().get("data"))


def account_exists(token):
    """True once anyone has signed up (every signed-up account has a hashed email)."""
    return _directus_has_any(token, "users", {"filter[hashed_email][_nnull]": "true"})


def invite_code_exists(token, invite_code):
    return _directus_has_any(token, "items/invite_codes", {"filter[code][_eq]": invite_code})


def any_invite_code_exists(token):
    return _directus_has_any(token, "items/invite_codes", {})


def first_invite_to_seed(token, invite_codes_newly_created):
    """The first signup invite this run must store, or None.

    A first setup can stop after creating `invite_codes` but before storing the
    first invite (e.g. an expired Directus token during the schema import). A
    retry then no longer sees a newly created collection, so the invite is
    reconciled from state instead: it is seeded while nobody has signed up yet
    and the code is not stored. Once an account exists the first invite was used
    (or is no longer needed) and is never issued again; an existing invite row is
    left as it is, so a used invite never gets its uses back.
    """
    installer_code = os.getenv("SELF_HOST_FIRST_INVITE_CODE")
    if not invite_codes_newly_created and account_exists(token):
        return None
    if installer_code:
        return None if invite_code_exists(token, installer_code) else installer_code
    if invite_codes_newly_created or not any_invite_code_exists(token):
        return generate_invite_code()
    return None


def signup_mode_uses_invites():
    mode = os.getenv("SELF_HOST_SIGNUP_MODE", "invite_only").strip().lower()
    return mode in {"invite_only", "invite_and_domain"}


def connect_database():
    """Create the setup-only PostgreSQL connection used for index migrations."""
    import psycopg

    return psycopg.connect(
        host=os.getenv('DB_HOST', 'cms-database'),
        port=int(os.getenv('DB_PORT', '5432')),
        dbname=os.getenv('DB_DATABASE') or os.getenv('DATABASE_NAME'),
        user=os.getenv('DB_USER') or os.getenv('DATABASE_USERNAME'),
        password=os.getenv('DB_PASSWORD') or os.getenv('DATABASE_PASSWORD'),
        connect_timeout=10,
    )


def apply_and_verify_embed_hash_contract():
    """Backfill and index the embed hash used by shared-chat key lookups."""
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(
                "ALTER TABLE public.embeds "
                "ADD COLUMN IF NOT EXISTS hashed_embed_id varchar(255);"
            )

            backfilled = 0
            while True:
                cursor.execute(
                    """
                    SELECT id, embed_id
                    FROM public.embeds
                    WHERE embed_id IS NOT NULL
                      AND (hashed_embed_id IS NULL OR hashed_embed_id = '')
                    LIMIT %s
                    """,
                    (EMBED_HASH_BACKFILL_BATCH_SIZE,),
                )
                rows = cursor.fetchall()
                if not rows:
                    break

                updates = [
                    (hashlib.sha256(str(embed_id).encode()).hexdigest(), row_id)
                    for row_id, embed_id in rows
                ]
                cursor.executemany(
                    "UPDATE public.embeds SET hashed_embed_id = %s WHERE id = %s",
                    updates,
                )
                backfilled += len(updates)

            cursor.execute(
                "CREATE INDEX CONCURRENTLY IF NOT EXISTS embeds_hashed_embed_id_idx "
                "ON public.embeds (hashed_embed_id) WHERE hashed_embed_id IS NOT NULL;"
            )
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(EMBED_HASH_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(EMBED_HASH_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Embed hash index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified embed hashed_embed_id contract; backfilled {backfilled} row(s)")


def apply_and_verify_chat_recovery_indexes():
    """Apply the idempotent recovery migration and require every unique index."""
    if not os.path.isfile(CHAT_RECOVERY_MIGRATION_PATH):
        raise RuntimeError(
            f"Required chat recovery migration is missing: {CHAT_RECOVERY_MIGRATION_PATH}"
        )

    with open(CHAT_RECOVERY_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(CHAT_RECOVERY_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(CHAT_RECOVERY_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Chat recovery index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(CHAT_RECOVERY_INDEXES)} chat recovery indexes")


def apply_and_verify_storage_replication_indexes():
    """Apply durable regional storage identities and bounded due-work indexes."""
    if not os.path.isfile(STORAGE_REPLICATION_MIGRATION_PATH):
        raise RuntimeError(
            f"Required storage replication migration is missing: {STORAGE_REPLICATION_MIGRATION_PATH}"
        )

    with open(STORAGE_REPLICATION_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(STORAGE_REPLICATION_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(STORAGE_REPLICATION_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Storage replication index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(STORAGE_REPLICATION_INDEXES)} storage replication indexes")


def apply_and_verify_storage_query_indexes(*, bounded: bool = False):
    """Install the bounded chat/embed cursor indexes after schema creation."""
    if not os.path.isfile(STORAGE_QUERY_MIGRATION_PATH):
        raise RuntimeError(
            f"Required storage query migration is missing: {STORAGE_QUERY_MIGRATION_PATH}"
        )

    with open(STORAGE_QUERY_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            if bounded:
                cursor.execute("SET lock_timeout = '5s'")
                cursor.execute("SET statement_timeout = '5min'")
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(STORAGE_QUERY_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(STORAGE_QUERY_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Storage query index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(STORAGE_QUERY_INDEXES)} storage query indexes")


def apply_and_verify_storage_billing_indexes():
    """Install indexes for immutable invoices and owner-level debt scans."""
    if not os.path.isfile(STORAGE_BILLING_MIGRATION_PATH):
        raise RuntimeError(
            f"Required storage billing migration is missing: {STORAGE_BILLING_MIGRATION_PATH}"
        )
    with open(STORAGE_BILLING_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(STORAGE_BILLING_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}
    missing_indexes = set(STORAGE_BILLING_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Storage billing index verification failed: " + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(STORAGE_BILLING_INDEXES)} storage billing indexes")


def apply_and_verify_storage_usage_metering_indexes():
    """Install source-bound metadata and indexes for bounded logical quotes."""
    if not os.path.isfile(STORAGE_USAGE_METERING_MIGRATION_PATH):
        raise RuntimeError(
            f"Required storage metering migration is missing: {STORAGE_USAGE_METERING_MIGRATION_PATH}"
        )
    with open(STORAGE_USAGE_METERING_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(STORAGE_USAGE_METERING_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}
    missing_indexes = set(STORAGE_USAGE_METERING_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Storage metering index verification failed: " + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(STORAGE_USAGE_METERING_INDEXES)} storage metering indexes")


def apply_and_verify_chat_message_archive_indexes():
    """Install indexes required by bounded chat message archive processing."""
    if not os.path.isfile(CHAT_MESSAGE_ARCHIVE_MIGRATION_PATH):
        raise RuntimeError(
            f"Required chat message archive migration is missing: {CHAT_MESSAGE_ARCHIVE_MIGRATION_PATH}"
        )
    with open(CHAT_MESSAGE_ARCHIVE_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(CHAT_MESSAGE_ARCHIVE_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}
    missing_indexes = set(CHAT_MESSAGE_ARCHIVE_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Chat message archive index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(CHAT_MESSAGE_ARCHIVE_INDEXES)} chat message archive indexes")


def apply_and_verify_chat_recovery_outputs_indexes():
    """Install typed recovery output claim and identity indexes."""
    if not os.path.isfile(CHAT_RECOVERY_OUTPUTS_MIGRATION_PATH):
        raise RuntimeError(
            f"Required chat recovery output migration is missing: {CHAT_RECOVERY_OUTPUTS_MIGRATION_PATH}"
        )
    with open(CHAT_RECOVERY_OUTPUTS_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(CHAT_RECOVERY_OUTPUTS_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}
    missing_indexes = set(CHAT_RECOVERY_OUTPUTS_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Chat recovery output index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(CHAT_RECOVERY_OUTPUTS_INDEXES)} chat recovery output indexes")


def apply_and_verify_workflow_runtime_indexes():
    """Apply the Workflow runtime migration before its scheduler can be enabled."""
    if not os.path.isfile(WORKFLOW_RUNTIME_MIGRATION_PATH):
        raise RuntimeError(
            f"Required workflow runtime migration is missing: {WORKFLOW_RUNTIME_MIGRATION_PATH}"
        )

    with open(WORKFLOW_RUNTIME_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(WORKFLOW_RUNTIME_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(WORKFLOW_RUNTIME_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Workflow runtime index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(WORKFLOW_RUNTIME_INDEXES)} workflow runtime indexes")


def apply_and_verify_personal_privacy_generation():
    """Install the durable all-writer privacy fence before advertising v2 reuse."""
    path = os.getenv('PERSONAL_PRIVACY_GENERATION_MIGRATION_PATH',
                     '/usr/src/app/migrations/migrate_personal_privacy_generation.sql')
    with open(path, 'r', encoding='utf-8') as migration_file:
        sql = migration_file.read()
    with connect_database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(sql)
            cursor.execute("SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgenabled IN ('O','A') AND ("
                           "(tgrelid = 'public.user_app_settings_and_memories'::regclass AND tgname IN "
                           "('personal_privacy_memory_generation','personal_privacy_memory_truncate')) OR "
                           "(tgrelid = 'public.directus_users'::regclass AND tgname = 'personal_privacy_settings_generation') OR "
                           "(tgrelid = 'public.personal_privacy_generations'::regclass AND tgname = 'personal_privacy_clock_reset'))")
            if cursor.fetchone()[0] != 4:
                raise RuntimeError('Personal privacy generation trigger verification failed')
    print('Verified durable Personal privacy generation triggers')


def apply_and_verify_user_task_indexes():
    """Apply user task hot-path indexes before task boards and retention run."""
    if not os.path.isfile(USER_TASK_MIGRATION_PATH):
        raise RuntimeError(
            f"Required user task migration is missing: {USER_TASK_MIGRATION_PATH}"
        )

    with open(USER_TASK_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(USER_TASK_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(USER_TASK_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "User task index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(USER_TASK_INDEXES)} user task indexes")


def apply_and_verify_chat_sync_feed():
    """Install the durable chat sync change log before the feed is advertised."""
    if not os.path.isfile(CHAT_SYNC_FEED_MIGRATION_PATH):
        raise RuntimeError(f"Required chat sync feed migration is missing: {CHAT_SYNC_FEED_MIGRATION_PATH}")
    with open(CHAT_SYNC_FEED_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                "SELECT c.relname, t.tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid "
                "WHERE NOT t.tgisinternal AND t.tgenabled IN ('O','A') AND t.tgname LIKE 'chat_sync_%'"
            )
            installed = {(row[0], row[1]) for row in cursor.fetchall()}
    missing = set(CHAT_SYNC_FEED_TRIGGERS) - installed
    if missing:
        raise RuntimeError(
            "Chat sync feed trigger verification failed: "
            + ", ".join(sorted(f"{table}.{name}" for table, name in missing))
        )
    print(f"Verified {len(CHAT_SYNC_FEED_TRIGGERS)} chat sync feed triggers")


def apply_and_verify_user_work_control_indexes():
    """Apply the durable unique edge index before dependency routes are enabled."""
    if not os.path.isfile(USER_WORK_CONTROL_MIGRATION_PATH):
        raise RuntimeError(f"Required work-control migration is missing: {USER_WORK_CONTROL_MIGRATION_PATH}")
    with open(USER_WORK_CONTROL_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(%s)",
                (list(USER_WORK_CONTROL_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}
    missing_indexes = set(USER_WORK_CONTROL_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError("Work-control index verification failed: " + ", ".join(sorted(missing_indexes)))
    print(f"Verified {len(USER_WORK_CONTROL_INDEXES)} work-control indexes")


def apply_and_verify_user_specification_indexes():
    """Install and verify immutable revision and bounded Project-read indexes."""
    if not os.path.isfile(USER_SPECIFICATION_MIGRATION_PATH):
        raise RuntimeError("Required Specification index migration is missing")
    with open(USER_SPECIFICATION_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(%s)",
                (list(USER_SPECIFICATION_INDEXES),),
            )
            installed = {row[0] for row in cursor.fetchall()}
    if set(USER_SPECIFICATION_INDEXES) - installed:
        raise RuntimeError("Specification index verification failed")


def apply_and_verify_usage_overview_indexes():
    """Apply usage overview rollup and hot-path read indexes."""
    if not os.path.isfile(USAGE_OVERVIEW_MIGRATION_PATH):
        raise RuntimeError(
            f"Required usage overview migration is missing: {USAGE_OVERVIEW_MIGRATION_PATH}"
        )

    with open(USAGE_OVERVIEW_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(USAGE_OVERVIEW_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(USAGE_OVERVIEW_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Usage overview index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(USAGE_OVERVIEW_INDEXES)} usage overview indexes")


def apply_and_verify_project_owner_context():
    """Backfill exact Project ownership and require context-aware indexes."""
    if not os.path.isfile(PROJECT_OWNER_CONTEXT_MIGRATION_PATH):
        raise RuntimeError(
            f"Required Project owner-context migration is missing: {PROJECT_OWNER_CONTEXT_MIGRATION_PATH}"
        )
    with open(PROJECT_OWNER_CONTEXT_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(PROJECT_OWNER_CONTEXT_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(PROJECT_OWNER_CONTEXT_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Project owner-context index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(PROJECT_OWNER_CONTEXT_INDEXES)} Project owner-context indexes")


def apply_and_verify_encrypted_slug_indexes():
    """Apply and require owner/team scoped encrypted slug duplicate guards."""
    if not os.path.isfile(ENCRYPTED_SLUG_MIGRATION_PATH):
        raise RuntimeError(
            f"Required encrypted slug migration is missing: {ENCRYPTED_SLUG_MIGRATION_PATH}"
        )
    with open(ENCRYPTED_SLUG_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(ENCRYPTED_SLUG_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(ENCRYPTED_SLUG_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Encrypted slug index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(ENCRYPTED_SLUG_INDEXES)} encrypted slug indexes")


def apply_and_verify_sub_chat_orchestration_indexes():
    """Apply and require durable sub-chat orchestration identity indexes."""
    if not os.path.isfile(SUB_CHAT_ORCHESTRATION_MIGRATION_PATH):
        raise RuntimeError(
            "Required sub-chat orchestration migration is missing: "
            f"{SUB_CHAT_ORCHESTRATION_MIGRATION_PATH}"
        )
    with open(SUB_CHAT_ORCHESTRATION_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(SUB_CHAT_ORCHESTRATION_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(SUB_CHAT_ORCHESTRATION_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "Sub-chat orchestration index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(SUB_CHAT_ORCHESTRATION_INDEXES)} sub-chat orchestration indexes")


def apply_and_verify_user_chat_preference_indexes():
    """Apply unique owner/chat indexes for encrypted AI model preferences."""
    if not os.path.isfile(USER_CHAT_PREFERENCE_MIGRATION_PATH):
        raise RuntimeError(
            f"Required user chat preference migration is missing: {USER_CHAT_PREFERENCE_MIGRATION_PATH}"
        )

    with open(USER_CHAT_PREFERENCE_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public' AND indexname = ANY(%s)
                """,
                (list(USER_CHAT_PREFERENCE_INDEXES),),
            )
            installed_indexes = {row[0] for row in cursor.fetchall()}

    missing_indexes = set(USER_CHAT_PREFERENCE_INDEXES) - installed_indexes
    if missing_indexes:
        raise RuntimeError(
            "User chat preference index verification failed: "
            + ", ".join(sorted(missing_indexes))
        )
    print(f"Verified {len(USER_CHAT_PREFERENCE_INDEXES)} user chat preference indexes")


def apply_and_verify_account_chat_keys_lifecycle():
    """Install atomic account-key cleanup and verify its database trigger."""
    if not os.path.isfile(ACCOUNT_CHAT_KEYS_MIGRATION_PATH):
        raise RuntimeError(
            f"Required account chat-key migration is missing: {ACCOUNT_CHAT_KEYS_MIGRATION_PATH}"
        )
    with open(ACCOUNT_CHAT_KEYS_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """SELECT 1 FROM pg_indexes WHERE schemaname = 'public'
                   AND tablename = 'account_chat_keys' AND indexname = 'account_chat_keys_owner_uq'"""
            )
            unique_index_installed = cursor.fetchone() is not None
            cursor.execute(
                """SELECT 1 FROM pg_trigger AS t
                   JOIN pg_class AS c ON c.oid = t.tgrelid
                   WHERE c.relname = 'directus_users' AND t.tgname = 'account_chat_keys_user_delete'
                     AND t.tgenabled = 'O' AND NOT t.tgisinternal"""
            )
            trigger_installed = cursor.fetchone() is not None
    if not unique_index_installed or not trigger_installed:
        raise RuntimeError("Account chat-key uniqueness or delete trigger verification failed")
    print("Verified atomic account chat-key cleanup")


def apply_and_verify_notification_email_preferences():
    """Apply the idempotent notification default transition after schema sync."""
    if not os.path.isfile(NOTIFICATION_EMAIL_MIGRATION_PATH):
        raise RuntimeError(
            f"Required notification email migration is missing: {NOTIFICATION_EMAIL_MIGRATION_PATH}"
        )
    with open(NOTIFICATION_EMAIL_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                """SELECT 1 FROM information_schema.columns
                   WHERE table_schema = 'public' AND table_name = 'directus_users'
                     AND column_name = 'email_notification_preference_choices'"""
            )
            if cursor.fetchone() is None:
                raise RuntimeError('Notification email choice column verification failed')
    print('Verified notification email preference migration')


def apply_and_verify_apps_workspace_result_indexes():
    """Apply account/app catalog and graph lookup indexes after schema sync."""
    if not os.path.isfile(APPS_WORKSPACE_RESULT_MIGRATION_PATH):
        raise RuntimeError(f"Required Apps result migration is missing: {APPS_WORKSPACE_RESULT_MIGRATION_PATH}")
    with open(APPS_WORKSPACE_RESULT_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexname = ANY(%s)",
                (list(APPS_WORKSPACE_RESULT_INDEXES),),
            )
            installed = {row[0] for row in cursor.fetchall()}
    missing = set(APPS_WORKSPACE_RESULT_INDEXES) - installed
    if missing:
        raise RuntimeError("Apps result index verification failed: " + ", ".join(sorted(missing)))


def apply_and_verify_ai_memory_removal():
    """Delete only obsolete AI-owned memory rows and verify none remain."""
    if not os.path.isfile(AI_MEMORY_REMOVAL_MIGRATION_PATH):
        raise RuntimeError(
            "Required AI-memory removal migration is missing: "
            f"{AI_MEMORY_REMOVAL_MIGRATION_PATH}"
        )

    with open(AI_MEMORY_REMOVAL_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()

    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            deleted_count = cursor.rowcount
            cursor.execute(
                "SELECT COUNT(*) FROM public.user_app_settings_and_memories WHERE app_id = %s",
                ('ai',),
            )
            remaining_count = cursor.fetchone()[0]

    if remaining_count:
        raise RuntimeError(
            f"AI-memory removal verification failed: {remaining_count} row(s) remain"
        )
    print(f"Verified AI-memory removal; deleted {deleted_count} active row(s)")
    return deleted_count


def apply_and_verify_quick_tips_removal():
    """Drop the obsolete quick tip columns after the sync feed trigger no longer names them."""
    if not os.path.isfile(QUICK_TIPS_REMOVAL_MIGRATION_PATH):
        raise RuntimeError(
            "Required quick tip removal migration is missing: "
            f"{QUICK_TIPS_REMOVAL_MIGRATION_PATH}"
        )
    with open(QUICK_TIPS_REMOVAL_MIGRATION_PATH, 'r', encoding='utf-8') as migration_file:
        migration_sql = migration_file.read()
    with connect_database() as connection:
        connection.autocommit = True
        with connection.cursor() as cursor:
            cursor.execute(migration_sql)
            cursor.execute(
                "SELECT table_name, column_name FROM information_schema.columns "
                "WHERE table_schema = 'public' AND "
                "((table_name = 'chats' AND column_name = 'encrypted_quick_tip_slugs') OR "
                "(table_name = 'directus_users' AND column_name = 'quick_tips_enabled'))"
            )
            remaining = cursor.fetchall()
    if remaining:
        raise RuntimeError(f"Quick tip column removal verification failed: {remaining}")
    print("Verified quick tip columns are removed")


def verify_chat_recovery_endpoint():
    """Require the baked extension to answer an authenticated metadata-only read."""
    if not INTERNAL_API_SHARED_TOKEN:
        raise RuntimeError('INTERNAL_API_SHARED_TOKEN is required for Directus setup')
    response = requests.post(
        f"{CMS_URL}/chat-recovery-transaction/",
        headers={"X-Internal-Service-Token": INTERNAL_API_SHARED_TOKEN},
        json={
            "operation": "list_available_jobs",
            "data": {
                "protocol_version": 1,
                "hashed_user_id": "0" * 64,
                "device_hash": "setup-health-check",
            },
        },
        timeout=10,
    )
    if response.status_code != 200:
        raise RuntimeError(
            f"Chat recovery endpoint verification failed with HTTP {response.status_code}"
        )
    jobs = response.json().get('data', {}).get('jobs')
    if not isinstance(jobs, list):
        raise RuntimeError('Chat recovery endpoint returned an invalid health response')
    print('Verified chat recovery Directus endpoint')


def verify_sub_chat_orchestration_endpoint():
    """Require the internal orchestration endpoint to pass its metadata-only health check."""
    if not INTERNAL_API_SHARED_TOKEN:
        raise RuntimeError('INTERNAL_API_SHARED_TOKEN is required for Directus setup')
    response = requests.post(
        f"{CMS_URL}/sub-chat-orchestration-transaction/",
        headers={"X-Internal-Service-Token": INTERNAL_API_SHARED_TOKEN},
        json={"operation": "health_check", "data": {"protocol_version": 1}},
        timeout=10,
    )
    if response.status_code != 200:
        raise RuntimeError(
            "Sub-chat orchestration endpoint health check failed: "
            f"HTTP {response.status_code}"
        )
    data = response.json().get('data', {})
    if data.get('status') != 'ok' or data.get('protocol_version') != 1:
        raise RuntimeError('Sub-chat orchestration endpoint returned an invalid health response')
    print('Verified sub-chat orchestration Directus endpoint')


def verify_anonymous_usage_endpoint():
    """Require the atomic anonymous usage endpoint to pass its internal health check."""
    if os.getenv('OPENMATES_ANONYMOUS_USAGE_BACKEND') == 'rust':
        print('Skipping anonymous usage Directus endpoint probe: area anonymous-usage runs on the Rust data layer')
        return
    if not INTERNAL_API_SHARED_TOKEN:
        raise RuntimeError('INTERNAL_API_SHARED_TOKEN is required for Directus setup')
    response = requests.post(
        f"{CMS_URL}/anonymous-usage-transaction/",
        headers={"X-Internal-Service-Token": INTERNAL_API_SHARED_TOKEN},
        json={"operation": "health_check", "data": {"protocol_version": 1}},
        timeout=10,
    )
    if response.status_code != 200:
        raise RuntimeError(
            "Anonymous usage endpoint health check failed: "
            f"HTTP {response.status_code}"
        )
    data = response.json().get('data', {})
    if data.get('status') != 'ok' or data.get('protocol_version') != 1:
        raise RuntimeError('Anonymous usage endpoint returned an invalid health response')
    print('Verified anonymous usage Directus endpoint')

def setup_schemas():
    """Main function to set up schemas."""
    wait_for_directus()

    try:
        admin_token = AdminToken()
        print('Successfully logged in to Directus')
        
        invite_codes_newly_created = False # Track if invite_codes was specifically created now
        
        # Check if schema files directory exists and list content
        if not os.path.exists(SCHEMAS_DIR):
            print(f"Schemas directory not found: {SCHEMAS_DIR}")
            # Attempt to find it in parent directories for debugging/robustness
            parent_dir = os.path.dirname(SCHEMAS_DIR)
            while parent_dir != '/' and not os.path.exists(SCHEMAS_DIR):
                 print(f"Checking parent directory: {parent_dir}")
                 if os.path.exists(parent_dir):
                     print(f"Parent directory exists: {parent_dir}")
                     print(f"Parent directory contents: {os.listdir(parent_dir)}")
                     # Check if schemas subdir exists here
                     potential_schemas_dir = os.path.join(parent_dir, 'schemas')
                     if os.path.exists(potential_schemas_dir):
                          print(f"Found potential schemas dir: {potential_schemas_dir}")
                          # Optionally, you could set SCHEMAS_DIR = potential_schemas_dir here
                          break # Found it, stop searching up
                 parent_dir = os.path.dirname(parent_dir)

            print("Continuing without importing schemas if directory still not found.")
        
        if os.path.exists(SCHEMAS_DIR):
            # Find schema files
            schema_files = glob.glob(os.path.join(SCHEMAS_DIR, '*.yml')) + glob.glob(os.path.join(SCHEMAS_DIR, '*.yaml'))
            
            if not schema_files:
                print(f"No schema files (*.yml or *.yaml) found in {SCHEMAS_DIR}")
                print(f"Directory contents: {os.listdir(SCHEMAS_DIR)}")
                print("Continuing without importing schemas.")
            else:
                print(f"Found {len(schema_files)} schema file(s): {[os.path.basename(f) for f in schema_files]}")
                
                # Sort schema files to ensure dependencies are created first
                # Put users and chats first since they're referenced by other collections
                def sort_key(file_path):
                    basename = os.path.basename(file_path).lower()
                    # Prioritize directus_users specifically
                    if 'directus_users' in basename or basename.startswith('users.'):
                        return 0  # First priority
                    elif 'chats' in basename:
                        return 1  # Second priority
                    # Add other priorities if needed
                    return 2  # Default priority
                
                schema_files.sort(key=sort_key)
                print(f"Processing schema files in order: {[os.path.basename(f) for f in schema_files]}")
                
                for schema_file in schema_files:
                    print(f"\n--- Processing schema file: {os.path.basename(schema_file)} ---")
                    collection_name_from_file = os.path.basename(schema_file).split('.')[0] # e.g., 'invite_codes' from 'invite_codes.yml'
                    success, newly_created = create_collection(admin_token.current(), schema_file)
                    if success and newly_created and collection_name_from_file == 'invite_codes':
                        invite_codes_newly_created = True
                    print(f"--- Finished processing: {os.path.basename(schema_file)} (Success: {success}) ---")

                print("\n--- Ensuring backend collection permissions ---")
                ensure_backend_collection_permissions(admin_token.current())

        print("\n--- Ensuring embed hash lookup contract ---")
        apply_and_verify_embed_hash_contract()

        print("\n--- Applying chat recovery database indexes ---")
        apply_and_verify_chat_recovery_indexes()

        print("\n--- Applying storage replication database indexes ---")
        apply_and_verify_storage_replication_indexes()

        print("\n--- Applying storage query database indexes ---")
        apply_and_verify_storage_query_indexes()

        print("\n--- Applying storage billing database indexes ---")
        apply_and_verify_storage_billing_indexes()

        print("\n--- Applying storage usage metering database indexes ---")
        apply_and_verify_storage_usage_metering_indexes()

        print("\n--- Applying chat message archive database indexes ---")
        apply_and_verify_chat_message_archive_indexes()

        print("\n--- Applying chat recovery output database indexes ---")
        apply_and_verify_chat_recovery_outputs_indexes()

        print("\n--- Verifying chat recovery Directus endpoint ---")
        verify_chat_recovery_endpoint()

        print("\n--- Applying workflow runtime database indexes ---")
        apply_and_verify_workflow_runtime_indexes()

        print("\n--- Applying user task database indexes ---")
        apply_and_verify_user_task_indexes()
        apply_and_verify_personal_privacy_generation()
        apply_and_verify_chat_sync_feed()

        print("\n--- Applying user work-control database indexes ---")
        apply_and_verify_user_work_control_indexes()
        apply_and_verify_user_specification_indexes()

        print("\n--- Applying usage overview database indexes ---")
        apply_and_verify_usage_overview_indexes()

        print("\n--- Applying Project owner-context migration ---")
        apply_and_verify_project_owner_context()

        print("\n--- Applying encrypted slug duplicate indexes ---")
        apply_and_verify_encrypted_slug_indexes()

        print("\n--- Applying sub-chat orchestration database indexes ---")
        apply_and_verify_sub_chat_orchestration_indexes()

        print("\n--- Applying user chat preference database indexes ---")
        apply_and_verify_user_chat_preference_indexes()

        print("\n--- Applying account chat-key lifecycle migration ---")
        apply_and_verify_account_chat_keys_lifecycle()

        print("\n--- Applying notification email preference migration ---")
        apply_and_verify_notification_email_preferences()

        print("\n--- Applying Apps workspace result database indexes ---")
        apply_and_verify_apps_workspace_result_indexes()

        print("\n--- Removing obsolete AI-owned memories ---")
        apply_and_verify_ai_memory_removal()

        print("\n--- Removing obsolete quick tip columns ---")
        apply_and_verify_quick_tips_removal()

        print("\n--- Verifying sub-chat orchestration Directus endpoint ---")
        verify_sub_chat_orchestration_endpoint()

        print("\n--- Verifying anonymous usage Directus endpoint ---")
        verify_anonymous_usage_endpoint()

        # Create the first signup invite on a first setup, and on a retry of a
        # first setup that stopped before storing it (see first_invite_to_seed).
        invite_code = None
        if not signup_mode_uses_invites():
            if invite_codes_newly_created:
                print("\nFirst startup detected, but signup mode does not require invite codes. Skipping first invite code creation.")
        else:
            invite_code = first_invite_to_seed(admin_token.current(), invite_codes_newly_created)
        if invite_code:
            print("\nNo account yet - creating first signup invite code...")
            # Store as a normal signup invite. Admin access is granted separately
            # with `openmates server make-admin <email>` after signup.
            if store_invite_code(admin_token.current(), invite_code, is_admin=False):
                print("\n==================================")
                print("IMPORTANT: Use this invite code to create the first user:")
                print(f"First Signup Invite Code: {invite_code}")
                print("After signup, run: openmates server make-admin <email>")
                print("==================================\n")
            else:
                print("Failed to store first signup invite code")
        
        print('\nSchema setup complete')
        
    except Exception as e:
        print(f'Schema setup failed: {str(e)}')
        # Optionally re-raise or exit differently
        import traceback
        traceback.print_exc()
        exit(1)

def reconcile_accountability_only() -> None:
    """Reconcile only reviewed accountability metadata on existing collections.

    This entry point deliberately bypasses schema creation, fields, permissions,
    data migrations, and the normal setup lifecycle.
    """
    if not os.path.isdir(SCHEMAS_DIR):
        raise RuntimeError("Accountability schema directory is missing")

    # A schema file may define several collections (for example archive pages
    # and segments). Resolve by declaration rather than by filename.
    declarations = {}
    schema_files = sorted(glob.glob(os.path.join(SCHEMAS_DIR, "*.yml"))
                          + glob.glob(os.path.join(SCHEMAS_DIR, "*.yaml")))
    if not schema_files:
        raise RuntimeError("Accountability schema files are missing")
    for path in schema_files:
        with open(path, encoding="utf-8") as handle:
            source = handle.read()
        node = yaml.compose(source, Loader=yaml.SafeLoader)
        if not isinstance(node, yaml.nodes.MappingNode):
            raise RuntimeError(f"Accountability schema document invalid: {os.path.basename(path)}")
        declared_here = set()
        for key_node, _value_node in node.value:
            name = key_node.value if isinstance(key_node, yaml.nodes.ScalarNode) else None
            if name not in REDUCED_ACCOUNTABILITY:
                continue
            if name in declared_here:
                raise RuntimeError(f"Duplicate reviewed accountability collection: {name}")
            declared_here.add(name)
        document = yaml.safe_load(source)
        if not isinstance(document, dict):
            raise RuntimeError(f"Accountability schema document invalid: {os.path.basename(path)}")
        for name, collection in document.items():
            if name not in REDUCED_ACCOUNTABILITY:
                continue
            if name in declarations:
                raise RuntimeError(f"Duplicate reviewed accountability collection: {name}")
            declarations[name] = collection

    reviewed = {}
    for name in sorted(REDUCED_ACCOUNTABILITY):
        if name not in declarations:
            raise RuntimeError(f"Accountability collection schema missing: {name}")
        collection = declarations[name]
        if not isinstance(collection, dict):
            raise RuntimeError(f"Accountability collection schema invalid: {name}")
        explicit, desired = configured_accountability(name, collection)
        if not explicit or desired != REDUCED_ACCOUNTABILITY[name]:
            raise RuntimeError(f"Accountability override missing or unreviewed: {name}")
        reviewed[name] = desired

    wait_for_directus()
    token = login()
    headers = {"Authorization": f"Bearer {token}"}

    def read_metadata(name):
        response = requests.get(f"{CMS_URL}/collections/{name}", headers=headers, timeout=15)
        response.raise_for_status()
        data = response.json().get("data")
        if (not isinstance(data, dict) or data.get("collection") != name
                or not isinstance(data.get("meta"), dict)
                or "accountability" not in data["meta"]):
            raise RuntimeError(f"Existing accountability collection metadata invalid: {name}")
        return data["meta"]

    # Preflight every target before the first write, including those already set.
    current = {name: read_metadata(name) for name in reviewed}
    for name, desired in reviewed.items():
        if current[name].get("accountability") != desired:
            response = requests.patch(
                f"{CMS_URL}/collections/{name}",
                json={"meta": {"accountability": desired}},
                headers=headers,
                timeout=15,
            )
            response.raise_for_status()
        if read_metadata(name).get("accountability") != desired:
            raise RuntimeError(f"Accountability readback mismatch: {name}")
    print(f"Verified accountability metadata for {len(reviewed)} existing collections")


def run_cli(argv=None):
    parser = argparse.ArgumentParser(description="Directus schema setup")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--accountability-only", action="store_true")
    modes.add_argument("--storage-query-indexes-only", action="store_true")
    options = parser.parse_args(argv)
    if options.storage_query_indexes_only:
        apply_and_verify_storage_query_indexes(bounded=True)
    elif options.accountability_only:
        reconcile_accountability_only()
    elif CI_PREPARED_SCHEMA:
        activate_prepared_schema()
    else:
        setup_schemas()


if __name__ == "__main__":
    run_cli()
