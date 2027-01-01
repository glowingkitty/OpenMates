#!/usr/bin/env python3
"""Provision the private Rust data service on the dev host and switch areas to it.

``provision --area chat`` runs ``openmates-schema migrate`` from the data-layer
image against the dev database as its owner: it adopts a database that predates
the tool and applies ``backend/core/data_layer/migrations/*.sql`` not yet recorded
in ``openmates_schema.migrations`` (one transaction, SHA-256 receipts; a changed
applied file is refused). It then creates one login per workload of the area, grants
the login its access group and writes the host-only credentials: database URLs
to the data-layer env file (mode 600, read only by the ``data-layer`` container)
and service tokens plus ``OPENMATES_DATA_URL`` to the root ``.env``, which the
API and Celery workers read. Existing credentials are kept unless ``--rotate``.

``switch --area chat --to rust|directus`` sets the area's routing switches in
the root ``.env`` and recreates the API and Celery services. ``--to directus``
is the one-command rollback; it keeps the credentials. ``status`` prints the
switches and which workloads are configured, never a secret.

``catalog --write`` regenerates ``config/data-layer-areas.json`` from ``AREAS`` and
the migration directory; ``catalog --check`` fails when the file is stale. The
Rust CLI reads that file, so its shape is stable (``schema_version`` 1)::

    {
      "schema_version": 1,
      "migrations": ["0001_workload_roles.sql", ...],          # apply in this order
      "migrations_dir_in_image": "/migrations",                # inside openmates-data-layer
      "recreate_services": {                                   # same for every area
        "image_names": ["openmates-api", "openmates-docs-worker"],
        "required_services": ["api"],
        "also_restart": ["data-layer"]
      },
      "areas": {
        "<area>": {
          "migration_through": "<file name>" | null,          # last migration the area needs
          "requires": {"area": "chat", "target": "rust"} | null,
          "workloads": [{"login": ..., "access_group": ...,
                         "token_env": ... | null, "database_url_env": ...}],
          "routing": {
            "rust":     {"KEY": "value", ...},                # root .env settings for rust
            "directus": {"KEY": "value", ...}                 # rollback settings
          },
          "list_settings": {"KEY": ["collection", ...]}       # routing keys whose value is a comma list
        }
      }
    }

Dev host only: production and self-host keep their own deployment paths.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

# Runs as `python3 scripts/data_layer_dev.py` and is imported as `scripts.data_layer_dev` by tests.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import data_layer_trigger_grants  # noqa: E402 -- needs the script directory on sys.path first

REPO = Path(__file__).resolve().parents[1]
MIGRATIONS = REPO / "backend" / "core" / "data_layer" / "migrations"
ROOT_ENV = Path(os.environ.get("OPENMATES_ROOT_ENV", "/home/superdev/projects/OpenMates/.env"))
DATA_ENV = Path(os.environ.get("OPENMATES_DATA_ENV_FILE", "/home/superdev/.config/openmates/data-layer.env"))
DB_CONTAINER = "cms-database"
DB_HOST = "cms-database:5432"
SERVICE_URL = "http://data-layer:8073/"
CORE_PROJECT = "openmates-core"
_KEY = re.compile(r"^[A-Z][A-Z0-9_]*$")
_LOGIN = re.compile(r"^openmates_[a-z_]+$")


@dataclass(frozen=True)
class Workload:
    """One Rust workload: its database login, access group and settings names."""

    login: str
    group: str
    url_env: str
    token_env: str | None


# Chat: messages, chat list, chat open/history, sync and usage (TASK-5733).
CHAT_COLLECTIONS = (
    "chats,messages,drafts,embeds,embed_keys,chat_key_wrappers,new_chat_suggestions,usage,"
    "usage_monthly_api_key_summaries,usage_monthly_app_summaries,usage_monthly_chat_summaries,"
    "usage_daily_api_key_summaries,usage_daily_app_summaries,usage_daily_chat_summaries"
)
# Lists are cumulative: rolling an area back (or switching chat to rust again)
# also returns the areas stacked on it to Directus.
# Voice: assistant speech metadata used by voice calls and read-aloud. The items
# gateway serves both areas, so the voice switch extends the chat list.
VOICE_COLLECTIONS = CHAT_COLLECTIONS + ",assistant_speech_manifests,assistant_speech_segments"
# File processing: upload records and image enhancement jobs, on top of voice.
FILES_COLLECTIONS = VOICE_COLLECTIONS + ",upload_files,image_enhance_jobs"
# Everyday write tables (migration 0016); same order as the write parity case list.
EVERYDAY_WRITE_COLLECTIONS = FILES_COLLECTIONS + "," + ",".join("""
    projects project_commits project_folders project_items project_settings
    project_sources chat_message_archive_rollout
    storage_region_health browser_sessions storage_deletion_tombstones
    daily_inspiration_pool user_chat_preferences user_tasks web_analytics_daily
    session_security_states connected_accounts workspace_change_sets
    workspace_change_entries user_task_activity server_stats_global_monthly
    server_stats_global_daily account_contact_emails storage_replication_jobs
    email_deliveries browser_pool browser_pool_claims account_chat_keys api_key_devices
    api_keys connected_account_operation_journal encryption_keys health_events
    ignored_emails issues live_item_updates onboarding_usecases pair_session_deadlines
    project_key_wrappers reminders team_access_requests team_invites team_key_wrappers
    team_memberships teams team_usage_events usage_period_rollups
    user_app_settings_and_memories user_passkeys user_plan_acceptance_criteria
    user_plan_assumptions user_plan_check_links user_plan_execution_contexts
    user_plan_key_wrappers user_plan_learnings user_plan_reference_patterns
    user_plan_revisions user_plans user_plan_verification_runs user_plan_verifications
    user_task_execution_contexts user_task_key_wrappers user_work_dependencies webhooks
    workspace_change_archives signup_funnel_daily workflow_chat_deliveries daily_inspiration_defaults
    account_imports browser_runs cold_archive_manifests cold_archive_parts embed_diffs
    live_item_snapshots team_data_exports user_task_archives
    invite_codes newsletter_subscribers newsletter_deliveries safety_audit_log
""".split())
WORKFLOW_WRITE_COLLECTIONS = (
    "workflow_assistant_proposals,workflow_chat_notifications,workflow_encrypted_blobs,workflow_input_events,"
    "workflow_input_mutations,workflow_input_sessions,workflow_runs,"
    "workflow_template_projections,workflow_triggers"
)
AUDITED_WRITE_AREAS = frozenset({
    "writes", "workflow-writes", "server-admins", "email-feedback", "account-profile", "billing-items",
    "server-admin-projection", "account-security-metadata", "account-settings", "account-billing",
    "account-safety", "account-credentials", "account-deletion",
})
AUDIT_SETTING = "OPENMATES_DATA_WRITE_ACCOUNTABILITY"
AREAS = {
    "chat": {
        "workloads": (
            Workload("openmates_items_reader", "om_data_items_read",
                     "OPENMATES_DATA_ITEMS_DATABASE_URL", "OPENMATES_DATA_ITEMS_TOKEN"),
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
            Workload("openmates_chat_window_reader", "om_data_chat_message_window_read",
                     "OPENMATES_DATA_CHAT_MESSAGE_WINDOW_DATABASE_URL", "OPENMATES_DATA_CHAT_MESSAGE_WINDOW_TOKEN"),
            Workload("openmates_chat_sync_reader", "om_data_chat_sync_read",
                     "OPENMATES_DATA_CHAT_SYNC_FEED_DATABASE_URL", "OPENMATES_DATA_CHAT_SYNC_FEED_TOKEN"),
        ),
        "rust": {
            "OPENMATES_DATA_ITEMS_BACKEND": "rust",
            "OPENMATES_DATA_ITEMS_COLLECTIONS": CHAT_COLLECTIONS,
            "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": CHAT_COLLECTIONS,
            "OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND": "rust",
            "OPENMATES_CHAT_SYNC_FEED_BACKEND": "rust",
        },
        "directus": {
            "OPENMATES_DATA_ITEMS_BACKEND": "directus",
            "OPENMATES_CHAT_MESSAGE_WINDOW_BACKEND": "directus",
            "OPENMATES_CHAT_SYNC_FEED_BACKEND": "directus",
        },
    },    "voice": {
        # Needs chat on Rust (same gateway logins); rolling voice back keeps chat on Rust.
        "requires": ("chat", "rust"),
        "workloads": (
            Workload("openmates_items_reader", "om_data_items_read",
                     "OPENMATES_DATA_ITEMS_DATABASE_URL", "OPENMATES_DATA_ITEMS_TOKEN"),
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
        ),
        "rust": {
            "OPENMATES_DATA_ITEMS_COLLECTIONS": VOICE_COLLECTIONS,
            "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": VOICE_COLLECTIONS,
        },
        "directus": {
            "OPENMATES_DATA_ITEMS_COLLECTIONS": CHAT_COLLECTIONS,
            "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": CHAT_COLLECTIONS,
        },
    },    "files": {
        # Stacked on voice; rolling files back keeps chat and voice on Rust.
        "requires": ("voice", "rust"),
        "workloads": (
            Workload("openmates_items_reader", "om_data_items_read",
                     "OPENMATES_DATA_ITEMS_DATABASE_URL", "OPENMATES_DATA_ITEMS_TOKEN"),
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
        ),
        "rust": {
            "OPENMATES_DATA_ITEMS_COLLECTIONS": FILES_COLLECTIONS,
            "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": FILES_COLLECTIONS,
        },
        "directus": {
            "OPENMATES_DATA_ITEMS_COLLECTIONS": VOICE_COLLECTIONS,
            "OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": VOICE_COLLECTIONS,
        },
    },    "reads": {
        # Every remaining collection and /users read through Rust; writes keep the
        # parity-tested lists. Proven by the schema sweep of every collection plus a
        # replay of real dev queries against Directus and Rust.
        "requires": ("files", "rust"),
        "workloads": (
            Workload("openmates_items_reader", "om_data_items_read",
                     "OPENMATES_DATA_ITEMS_DATABASE_URL", "OPENMATES_DATA_ITEMS_TOKEN"),
        ),
        "rust": {"OPENMATES_DATA_ITEMS_COLLECTIONS": "*"},
        "directus": {"OPENMATES_DATA_ITEMS_COLLECTIONS": FILES_COLLECTIONS},
    },
    "writes": {
        # Writes of the remaining everyday tables (migrations 0016-0018 and 0097,
        # Projects and archive rollout markers included); billing records, server
        # admins and /users stay with their own workloads. 0116: the timeline consent,
        # reached only through its own route, never through the item collections.
        "requires": ("reads", "rust"),
        "migration_through": "0117_message_deletions_reader.sql",
        "workloads": (
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": EVERYDAY_WRITE_COLLECTIONS},
        "directus": {"OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": FILES_COLLECTIONS},
    },
    "workflow-writes": {
        "requires": ("writes", "rust"),
        "migration_through": "0024_items_write_accountability.sql",
        "workloads": (
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS": WORKFLOW_WRITE_COLLECTIONS},
        "directus": {"OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS": ""},
    },
    "server-admins": {
        "requires": ("reads", "rust"),
        "migration_through": "0024_items_write_accountability.sql",
        "workloads": (
            Workload("openmates_server_admin_writer", "om_data_server_admin_write",
                     "OPENMATES_DATA_SERVER_ADMIN_DATABASE_URL", "OPENMATES_DATA_SERVER_ADMIN_TOKEN"),
        ),
        "rust": {"OPENMATES_SERVER_ADMIN_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_SERVER_ADMIN_WRITE_BACKEND": "directus"},
    },
    "privacy-snapshot": {
        "requires": ("reads", "rust"),
        "migration_through": "0023_personal_privacy_snapshot.sql",
        "workloads": (
            Workload("openmates_privacy_snapshot_reader", "om_data_privacy_snapshot",
                     "OPENMATES_DATA_PRIVACY_SNAPSHOT_DATABASE_URL", "OPENMATES_DATA_PRIVACY_SNAPSHOT_TOKEN"),
        ),
        "rust": {"OPENMATES_PRIVACY_SNAPSHOT_BACKEND": "rust"},
        "directus": {"OPENMATES_PRIVACY_SNAPSHOT_BACKEND": "directus"},
    },
    "email-feedback": {
        "requires": ("reads", "rust"),
        "migration_through": "0025_email_feedback_writer.sql",
        "workloads": (
            Workload("openmates_items_writer", "om_data_items_write",
                     "OPENMATES_DATA_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_ITEMS_WRITE_TOKEN"),
            Workload("openmates_email_feedback_writer", "om_data_email_feedback_write",
                     "OPENMATES_DATA_EMAIL_FEEDBACK_DATABASE_URL", "OPENMATES_DATA_EMAIL_FEEDBACK_TOKEN"),
        ),
        "rust": {"OPENMATES_EMAIL_FEEDBACK_BACKEND": "rust"},
        "directus": {"OPENMATES_EMAIL_FEEDBACK_BACKEND": "directus"},
    },
    "account-profile": {
        "requires": ("reads", "rust"),
        # 0118: the saved call model joins the account settings.
        "migration_through": "0118_account_voice_call_model.sql",
        "workloads": (
            Workload("openmates_account_profile_writer", "om_data_account_profile_write",
                     "OPENMATES_DATA_ACCOUNT_PROFILE_DATABASE_URL", "OPENMATES_DATA_ACCOUNT_PROFILE_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_PROFILE_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_PROFILE_WRITE_BACKEND": "directus"},
    },
    "workflow-authoring-reads": {
        "requires": ("reads", "rust"),
        "migration_through": "0027_workflow_authoring_reads.sql",
        "workloads": (
            Workload("openmates_workflow_authoring_reader", "om_data_workflow_authoring_read",
                     "OPENMATES_DATA_WORKFLOW_AUTHORING_READ_DATABASE_URL", "OPENMATES_DATA_WORKFLOW_AUTHORING_READ_TOKEN"),
        ),
        "rust": {"OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND": "rust"},
        "directus": {"OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND": "directus"},
    },
    "session-revocation": {
        "requires": ("reads", "rust"),
        "migration_through": "0028_session_revocation.sql",
        "workloads": (
            Workload("openmates_session_revoker", "om_data_session_revoke",
                     "OPENMATES_DATA_SESSION_REVOCATION_DATABASE_URL", "OPENMATES_DATA_SESSION_REVOCATION_TOKEN"),
        ),
        "rust": {"OPENMATES_SESSION_REVOCATION_BACKEND": "rust"},
        "directus": {"OPENMATES_SESSION_REVOCATION_BACKEND": "directus"},
    },
    "billing-items": {
        "requires": ("reads", "rust"),
        "migration_through": "0108_billing_purchase_settlement_writer.sql",
        "workloads": (
            Workload("openmates_billing_item_writer", "om_data_billing_items_write",
                     "OPENMATES_DATA_BILLING_ITEMS_WRITE_DATABASE_URL", "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_BILLING_ITEMS_BACKEND": "rust"},
        "directus": {"OPENMATES_BILLING_ITEMS_BACKEND": "directus"},
    },
    "sync-hints": {
        "migration_through": "0030_sync_commit_listener.sql",
        "workloads": (
            Workload("openmates_sync_commit_listener", "om_data_sync_commit_listener",
                     "OPENMATES_DATA_SYNC_HINTS_DATABASE_URL", "OPENMATES_DATA_SYNC_HINTS_TOKEN"),
        ),
        "rust": {"OPENMATES_SYNC_HINTS_BACKEND": "rust"},
        "directus": {"OPENMATES_SYNC_HINTS_BACKEND": "directus"},
    },
    "workflow-run-status": {
        "requires": ("reads", "rust"),
        "migration_through": "0031_workflow_run_status.sql",
        "workloads": (
            Workload("openmates_workflow_run_status_writer", "om_data_workflow_run_status",
                     "OPENMATES_DATA_WORKFLOW_RUN_STATUS_DATABASE_URL", "OPENMATES_DATA_WORKFLOW_RUN_STATUS_TOKEN"),
        ),
        "rust": {"OPENMATES_WORKFLOW_RUN_STATUS_BACKEND": "rust"},
        "directus": {"OPENMATES_WORKFLOW_RUN_STATUS_BACKEND": "directus"},
    },
    "embed-scoped-reads": {
        "requires": ("reads", "rust"),
        "migration_through": "0032_embed_scoped_reader.sql",
        "workloads": (
            Workload("openmates_embed_scoped_reader", "om_data_embed_scoped_read",
                     "OPENMATES_DATA_EMBED_SCOPED_READ_DATABASE_URL", "OPENMATES_DATA_EMBED_SCOPED_READ_TOKEN"),
        ),
        "rust": {"OPENMATES_EMBED_SCOPED_READ_BACKEND": "rust"},
        "directus": {"OPENMATES_EMBED_SCOPED_READ_BACKEND": "directus"},
    },
    "chat-recovery-status": {
        "requires": ("chat", "rust"),
        "migration_through": "0033_chat_recovery_status_reader.sql",
        "workloads": (
            Workload("openmates_chat_recovery_status_reader", "om_data_chat_recovery_status",
                     "OPENMATES_DATA_CHAT_RECOVERY_STATUS_DATABASE_URL", "OPENMATES_DATA_CHAT_RECOVERY_STATUS_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_STATUS_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_STATUS_BACKEND": "directus"},
    },
    "personal-charge-read": {
        "requires": ("reads", "rust"),
        "migration_through": "0034_personal_charge_receipt.sql",
        "workloads": (
            Workload("openmates_personal_charge_reader", "om_data_personal_charge_read",
                     "OPENMATES_DATA_PERSONAL_CHARGE_READ_DATABASE_URL", "OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN"),
        ),
        "rust": {"OPENMATES_PERSONAL_CHARGE_READ_BACKEND": "rust"},
        "directus": {"OPENMATES_PERSONAL_CHARGE_READ_BACKEND": "directus"},
    },
    "chat-queue-reads": {
        "requires": ("chat", "rust"),
        "migration_through": "0035_chat_queue_reader.sql",
        "workloads": (
            Workload("openmates_chat_queue_reader", "om_data_chat_queue_read",
                     "OPENMATES_DATA_CHAT_QUEUE_READ_DATABASE_URL", "OPENMATES_DATA_CHAT_QUEUE_READ_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_QUEUE_READ_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_QUEUE_READ_BACKEND": "directus"},
    },
    "chat-message-version": {
        "requires": ("chat", "rust"),
        "migration_through": "0036_chat_message_version_writer.sql",
        "workloads": (
            Workload("openmates_chat_message_version_writer", "om_data_chat_message_version",
                     "OPENMATES_DATA_CHAT_MESSAGE_VERSION_DATABASE_URL", "OPENMATES_DATA_CHAT_MESSAGE_VERSION_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_MESSAGE_VERSION_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_MESSAGE_VERSION_BACKEND": "directus"},
    },
    "server-admin-projection": {
        "requires": ("server-admins", "rust"),
        "migration_through": "0037_server_admin_account_projection.sql",
        "workloads": (
            Workload("openmates_server_admin_projection", "om_data_server_admin_projection",
                     "OPENMATES_DATA_SERVER_ADMIN_PROJECTION_DATABASE_URL",
                     "OPENMATES_DATA_SERVER_ADMIN_PROJECTION_TOKEN"),
        ),
        "rust": {"OPENMATES_SERVER_ADMIN_PROJECTION_BACKEND": "rust"},
        "directus": {"OPENMATES_SERVER_ADMIN_PROJECTION_BACKEND": "directus"},
    },
    "chat-sync-retention": {
        "migration_through": "0038_chat_sync_retention.sql",
        "workloads": (
            Workload("openmates_chat_sync_retention", "om_data_chat_sync_retention",
                     "OPENMATES_DATA_CHAT_SYNC_RETENTION_DATABASE_URL", None),
        ),
        "rust": {},
        "directus": {},
    },
    "project-task-chat-deletion": {
        "migration_through": "0039_project_task_chat_deletion.sql",
        "workloads": (
            Workload("openmates_project_task_chat_deletion", "om_data_project_task_chat_deletion",
                     "OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_DATABASE_URL",
                     "OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_TOKEN"),
        ),
        "rust": {"OPENMATES_PROJECT_TASK_CHAT_DELETION_BACKEND": "rust"},
        "directus": {"OPENMATES_PROJECT_TASK_CHAT_DELETION_BACKEND": "directus"},
    },
    "personal-refund": {
        "migration_through": "0040_personal_refund_writer.sql",
        "workloads": (
            Workload("openmates_personal_refund_writer", "om_data_personal_refund",
                     "OPENMATES_DATA_PERSONAL_REFUND_DATABASE_URL", "OPENMATES_DATA_PERSONAL_REFUND_TOKEN"),
        ),
        "rust": {"OPENMATES_PERSONAL_REFUND_BACKEND": "rust"},
        "directus": {"OPENMATES_PERSONAL_REFUND_BACKEND": "directus"},
    },
    "sub-chat-orchestration": {
        "migration_through": "0087_reconcile_per_reservation.sql",
        "workloads": (
            Workload("openmates_sub_chat_orchestration", "om_data_sub_chat_orchestration",
                     "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_DATABASE_URL",
                     "OPENMATES_DATA_SUB_CHAT_ORCHESTRATION_TOKEN"),
        ),
        "rust": {"OPENMATES_SUB_CHAT_ORCHESTRATION_BACKEND": "rust"},
        "directus": {"OPENMATES_SUB_CHAT_ORCHESTRATION_BACKEND": "directus"},
    },
    "account-session-refresh": {
        "migration_through": "0057_account_session_account_key.sql",
        "workloads": (
            Workload("openmates_account_session_refresh", "om_data_account_session_refresh",
                     "OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SESSION_REFRESH_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SESSION_REFRESH_BACKEND": "directus"},
    },
    "account-security-metadata": {
        "migration_through": "0099_account_settings_fields_in_security.sql",
        "workloads": (
            Workload("openmates_account_security_metadata", "om_data_account_security_metadata",
                     "OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SECURITY_METADATA_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SECURITY_METADATA_BACKEND": "directus"},
    },
    "account-settings": {
        "migration_through": "0099_account_settings_fields_in_security.sql",
        "workloads": (
            Workload("openmates_account_settings", "om_data_account_settings",
                     "OPENMATES_DATA_ACCOUNT_SETTINGS_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_SETTINGS_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SETTINGS_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SETTINGS_BACKEND": "directus"},
    },
    "account-billing": {
        "migration_through": "0099_account_settings_fields_in_security.sql",
        "workloads": (
            Workload("openmates_account_billing", "om_data_account_billing",
                     "OPENMATES_DATA_ACCOUNT_BILLING_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_BILLING_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_BILLING_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_BILLING_BACKEND": "directus"},
    },
    "account-safety": {
        "migration_through": "0100_account_safety.sql",
        "workloads": (
            Workload("openmates_account_safety", "om_data_account_safety",
                     "OPENMATES_DATA_ACCOUNT_SAFETY_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_SAFETY_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SAFETY_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SAFETY_BACKEND": "directus"},
    },
    "account-credentials": {
        "migration_through": "0101_account_credentials.sql",
        "workloads": (
            Workload("openmates_account_credentials", "om_data_account_credentials",
                     "OPENMATES_DATA_ACCOUNT_CREDENTIALS_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_CREDENTIALS_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_CREDENTIALS_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_CREDENTIALS_BACKEND": "directus"},
    },
    "account-deletion": {
        "migration_through": "0103_account_deletion.sql",
        "workloads": (
            Workload("openmates_account_deletion", "om_data_account_deletion",
                     "OPENMATES_DATA_ACCOUNT_DELETION_DATABASE_URL",
                     "OPENMATES_DATA_ACCOUNT_DELETION_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_DELETION_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_DELETION_BACKEND": "directus"},
    },
    "inference-dispatch-receipt": {
        "migration_through": "0043_inference_dispatch_receipt.sql",
        "workloads": (
            Workload("openmates_inference_dispatch_receipt", "om_data_inference_dispatch_receipt",
                     "OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_DATABASE_URL",
                     "OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_TOKEN"),
        ),
        "rust": {"OPENMATES_INFERENCE_DISPATCH_RECEIPT_BACKEND": "rust"},
        "directus": {"OPENMATES_INFERENCE_DISPATCH_RECEIPT_BACKEND": "directus"},
    },
    "provider-spend": {
        "migration_through": "0045_provider_spend_writer.sql",
        "workloads": (
            Workload("openmates_provider_spend_reader", "om_data_provider_spend_read",
                     "OPENMATES_DATA_PROVIDER_SPEND_READ_DATABASE_URL", "OPENMATES_DATA_PROVIDER_SPEND_READ_TOKEN"),
            Workload("openmates_provider_spend_writer", "om_data_provider_spend_write",
                     "OPENMATES_DATA_PROVIDER_SPEND_WRITE_DATABASE_URL", "OPENMATES_DATA_PROVIDER_SPEND_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_PROVIDER_SPEND_BACKEND": "rust"},
        "directus": {"OPENMATES_PROVIDER_SPEND_BACKEND": "directus"},
    },
    "timeline-cards": {
        # New operation without a Directus twin: "directus" means no picture or title is prepared.
        "migration_through": "0115_timeline_card_budget.sql",
        "workloads": (
            Workload("openmates_timeline_cards", "om_data_timeline_cards",
                     "OPENMATES_DATA_TIMELINE_CARDS_DATABASE_URL", "OPENMATES_DATA_TIMELINE_CARDS_TOKEN"),
        ),
        "rust": {"OPENMATES_TIMELINE_CARDS_BACKEND": "rust"},
        "directus": {"OPENMATES_TIMELINE_CARDS_BACKEND": "directus"},
    },
    "local-agent-messages": {
        # New operation without a Directus twin: "directus" means the message is refused.
        "migration_through": "0119_local_agent_messages.sql",
        "workloads": (
            Workload("openmates_local_agent_messages", "om_data_local_agent_messages",
                     "OPENMATES_DATA_LOCAL_AGENT_MESSAGES_DATABASE_URL",
                     "OPENMATES_DATA_LOCAL_AGENT_MESSAGES_TOKEN"),
        ),
        "rust": {"OPENMATES_LOCAL_AGENT_MESSAGES_BACKEND": "rust"},
        "directus": {"OPENMATES_LOCAL_AGENT_MESSAGES_BACKEND": "directus"},
    },
    "project-chat-links": {
        # New operation without a Directus twin: "directus" means the API route answers 503.
        "migration_through": "0110_project_chat_links_reader.sql",
        "workloads": (
            Workload("openmates_project_chat_links", "om_data_project_chat_links_read",
                     "OPENMATES_DATA_PROJECT_CHAT_LINKS_DATABASE_URL", "OPENMATES_DATA_PROJECT_CHAT_LINKS_TOKEN"),
        ),
        "rust": {"OPENMATES_PROJECT_CHAT_LINKS_BACKEND": "rust"},
        "directus": {"OPENMATES_PROJECT_CHAT_LINKS_BACKEND": "directus"},
    },
    "project-task-sync-snapshot": {
        "migration_through": "0046_project_task_sync_snapshot.sql",
        "workloads": (
            Workload("openmates_project_task_sync_snapshot", "om_data_project_task_sync_snapshot",
                     "OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_DATABASE_URL",
                     "OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_TOKEN"),
        ),
        "rust": {"OPENMATES_PROJECT_TASK_SYNC_SNAPSHOT_BACKEND": "rust"},
        "directus": {"OPENMATES_PROJECT_TASK_SYNC_SNAPSHOT_BACKEND": "directus"},
    },
    "specification-write": {
        "migration_through": "0047_specification_writer.sql",
        "workloads": (
            Workload("openmates_specification_writer", "om_data_specification_write",
                     "OPENMATES_DATA_SPECIFICATION_WRITE_DATABASE_URL", "OPENMATES_DATA_SPECIFICATION_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_SPECIFICATION_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_SPECIFICATION_WRITE_BACKEND": "directus"},
    },
    "account-session-login": {
        "migration_through": "0057_account_session_account_key.sql",
        "workloads": (
            Workload("openmates_account_session_login", "om_data_account_session_login",
                     "OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_DATABASE_URL", "OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SESSION_LOGIN_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SESSION_LOGIN_BACKEND": "directus"},
    },
    "storage-metering": {
        "migration_through": "0049_storage_usage_metering.sql",
        "workloads": (
            Workload("openmates_storage_metering", "om_data_storage_metering",
                     "OPENMATES_DATA_STORAGE_METERING_DATABASE_URL", "OPENMATES_DATA_STORAGE_METERING_TOKEN"),
        ),
        "rust": {"OPENMATES_STORAGE_METERING_BACKEND": "rust"},
        "directus": {"OPENMATES_STORAGE_METERING_BACKEND": "directus"},
    },
    "storage-billing": {
        "migration_through": "0088_storage_warning_units_expiry.sql",
        "workloads": (
            Workload("openmates_storage_billing", "om_data_storage_billing",
                     "OPENMATES_DATA_STORAGE_BILLING_DATABASE_URL", "OPENMATES_DATA_STORAGE_BILLING_TOKEN"),
        ),
        "rust": {"OPENMATES_STORAGE_BILLING_BACKEND": "rust"},
        "directus": {"OPENMATES_STORAGE_BILLING_BACKEND": "directus"},
    },
    "personal-charge-write": {
        "migration_through": "0050_personal_charge_writer.sql",
        "workloads": (
            Workload("openmates_personal_charge_writer", "om_data_personal_charge_write",
                     "OPENMATES_DATA_PERSONAL_CHARGE_WRITE_DATABASE_URL", "OPENMATES_DATA_PERSONAL_CHARGE_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_PERSONAL_CHARGE_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_PERSONAL_CHARGE_WRITE_BACKEND": "directus"},
    },
    "inference-outbox-release": {
        "migration_through": "0052_inference_outbox_release.sql",
        "workloads": (
            Workload("openmates_inference_outbox_release", "om_data_inference_outbox_release",
                     "OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_DATABASE_URL", "OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_TOKEN"),
        ),
        "rust": {"OPENMATES_INFERENCE_OUTBOX_RELEASE_BACKEND": "rust"},
        "directus": {"OPENMATES_INFERENCE_OUTBOX_RELEASE_BACKEND": "directus"},
    },
    "account-access-identity": {
        "migration_through": "0053_account_access_identity.sql",
        "workloads": (
            Workload("openmates_account_access_identity", "om_data_account_access_identity",
                     "OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_DATABASE_URL", "OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_ACCESS_IDENTITY_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_ACCESS_IDENTITY_BACKEND": "directus"},
    },
    "workflow-run-admission": {
        "migration_through": "0054_workflow_run_admission.sql",
        "workloads": (
            Workload("openmates_workflow_run_admission", "om_data_workflow_run_admission",
                     "OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_DATABASE_URL", "OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_TOKEN"),
        ),
        "rust": {"OPENMATES_WORKFLOW_RUN_ADMISSION_BACKEND": "rust"},
        "directus": {"OPENMATES_WORKFLOW_RUN_ADMISSION_BACKEND": "directus"},
    },
    "workflow-runtime": {
        "migration_through": "0104_workflow_variable_shadowing.sql",
        "workloads": (
            Workload("openmates_workflow_runtime", "om_data_workflow_runtime",
                     "OPENMATES_DATA_WORKFLOW_RUNTIME_DATABASE_URL", "OPENMATES_DATA_WORKFLOW_RUNTIME_TOKEN"),
        ),
        "rust": {"OPENMATES_WORKFLOW_RUNTIME_BACKEND": "rust"},
        "directus": {"OPENMATES_WORKFLOW_RUNTIME_BACKEND": "directus"},
    },
    "workflow-authoring-write": {
        "migration_through": "0064_workflow_authoring_commit.sql",
        "workloads": (
            Workload("openmates_workflow_authoring_write", "om_data_workflow_authoring_write",
                     "OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_DATABASE_URL", "OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_WORKFLOW_AUTHORING_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_WORKFLOW_AUTHORING_WRITE_BACKEND": "directus"},
    },
    "chat-queue-dispatch": {
        "migration_through": "0058_chat_queue_follower_proof_names.sql",
        "workloads": (
            Workload("openmates_chat_queue_dispatch", "om_data_chat_queue_dispatch",
                     "OPENMATES_DATA_CHAT_QUEUE_DISPATCH_DATABASE_URL", "OPENMATES_DATA_CHAT_QUEUE_DISPATCH_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_QUEUE_DISPATCH_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_QUEUE_DISPATCH_BACKEND": "directus"},
    },
    "chat-queue-revision": {
        "migration_through": "0072_chat_queue_revision.sql",
        "workloads": (
            Workload("openmates_chat_queue_revision", "om_data_chat_queue_revision",
                     "OPENMATES_DATA_CHAT_QUEUE_REVISION_DATABASE_URL", "OPENMATES_DATA_CHAT_QUEUE_REVISION_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_QUEUE_REVISION_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_QUEUE_REVISION_BACKEND": "directus"},
    },
    "chat-inference-lifecycle": {
        "migration_through": "0077_verify_committed_team_message.sql",
        "workloads": (
            Workload("openmates_chat_inference_lifecycle", "om_data_chat_inference_lifecycle",
                     "OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_INFERENCE_LIFECYCLE_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_INFERENCE_LIFECYCLE_BACKEND": "directus"},
    },
    "chat-recovery-jobs": {
        "migration_through": "0079_chat_recovery_control.sql",
        "workloads": (
            Workload("openmates_chat_recovery_jobs", "om_data_chat_recovery_jobs",
                     "OPENMATES_DATA_CHAT_RECOVERY_JOBS_DATABASE_URL", "OPENMATES_DATA_CHAT_RECOVERY_JOBS_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_JOBS_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_JOBS_BACKEND": "directus"},
    },
    "chat-metadata-recovery": {
        "migration_through": "0073_chat_metadata_recovery.sql",
        "workloads": (
            Workload("openmates_chat_metadata_recovery", "om_data_chat_metadata_recovery",
                     "OPENMATES_DATA_CHAT_METADATA_RECOVERY_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_METADATA_RECOVERY_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_METADATA_RECOVERY_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_METADATA_RECOVERY_BACKEND": "directus"},
    },
    "chat-recovery-producers": {
        "migration_through": "0085_legacy_protocol_state_check.sql",
        "workloads": (
            Workload("openmates_chat_recovery_producers", "om_data_chat_recovery_producers",
                     "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_PRODUCERS_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_PRODUCERS_BACKEND": "directus"},
    },
    "chat-recovery-legacy": {
        "migration_through": "0093_chat_recovery_legacy.sql",
        "workloads": (
            Workload("openmates_chat_recovery_legacy", "om_data_chat_recovery_legacy",
                     "OPENMATES_DATA_CHAT_RECOVERY_LEGACY_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_RECOVERY_LEGACY_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_LEGACY_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_LEGACY_BACKEND": "directus"},
    },
    "chat-recovery-output-reads": {
        "migration_through": "0092_chat_recovery_output_reads.sql",
        "workloads": (
            Workload("openmates_chat_recovery_output_reads", "om_data_chat_recovery_output_reads",
                     "OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_OUTPUT_READS_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_OUTPUT_READS_BACKEND": "directus"},
    },
    "chat-recovery-outputs": {
        "migration_through": "0096_chat_recovery_output_embed_ack.sql",
        "workloads": (
            Workload("openmates_chat_recovery_outputs", "om_data_chat_recovery_outputs",
                     "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_RECOVERY_OUTPUTS_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_RECOVERY_OUTPUTS_BACKEND": "directus"},
    },
    "chat-turn-admission": {
        "migration_through": "0114_message_deletion_entries.sql",
        "workloads": (
            Workload("openmates_chat_turn_admission", "om_data_chat_turn_admission",
                     "OPENMATES_DATA_CHAT_TURN_ADMISSION_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_TURN_ADMISSION_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_TURN_ADMISSION_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_TURN_ADMISSION_BACKEND": "directus"},
    },
    "embed-version": {
        "migration_through": "0109_legacy_embed_write.sql",
        "workloads": (
            Workload("openmates_embed_version", "om_data_embed_version",
                     "OPENMATES_DATA_EMBED_VERSION_DATABASE_URL", "OPENMATES_DATA_EMBED_VERSION_TOKEN"),
        ),
        "rust": {"OPENMATES_EMBED_VERSION_BACKEND": "rust"},
        "directus": {"OPENMATES_EMBED_VERSION_BACKEND": "directus"},
    },
    "anonymous-usage": {
        "migration_through": "0059_anonymous_usage.sql",
        "workloads": (
            Workload("openmates_anonymous_usage", "om_data_anonymous_usage",
                     "OPENMATES_DATA_ANONYMOUS_USAGE_DATABASE_URL", "OPENMATES_DATA_ANONYMOUS_USAGE_TOKEN"),
        ),
        "rust": {"OPENMATES_ANONYMOUS_USAGE_BACKEND": "rust"},
        "directus": {"OPENMATES_ANONYMOUS_USAGE_BACKEND": "directus"},
    },
    "chat-archive": {
        "migration_through": "0089_archive_insert_column_defaults.sql",
        "workloads": (
            Workload("openmates_chat_archive", "om_data_chat_archive",
                     "OPENMATES_DATA_CHAT_ARCHIVE_DATABASE_URL", "OPENMATES_DATA_CHAT_ARCHIVE_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_ARCHIVE_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_ARCHIVE_BACKEND": "directus"},
    },
    "account-signup": {
        "migration_through": "0056_account_signup.sql",
        "workloads": (
            Workload("openmates_account_signup", "om_data_account_signup",
                     "OPENMATES_DATA_ACCOUNT_SIGNUP_DATABASE_URL", "OPENMATES_DATA_ACCOUNT_SIGNUP_TOKEN"),
        ),
        "rust": {"OPENMATES_ACCOUNT_SIGNUP_BACKEND": "rust"},
        "directus": {"OPENMATES_ACCOUNT_SIGNUP_BACKEND": "directus"},
    },
    "inspirations": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_inspirations_read", "om_data_inspirations_read",
                     "OPENMATES_DATA_DATABASE_URL",
                     "OPENMATES_DATA_INSPIRATIONS_TOKEN"),
            Workload("openmates_inspirations_write", "om_data_inspirations_write",
                     "OPENMATES_DATA_WRITER_DATABASE_URL",
                     "OPENMATES_DATA_INSPIRATIONS_WRITE_TOKEN"),
            Workload("openmates_inspirations_audit", "om_data_inspirations_audit",
                     "OPENMATES_DATA_AUDIT_DATABASE_URL",
                     "OPENMATES_DATA_INSPIRATIONS_AUDIT_TOKEN"),
            Workload("openmates_inspirations_counter", "om_data_inspirations_counter",
                     "OPENMATES_DATA_COUNTER_DATABASE_URL",
                     "OPENMATES_DATA_INSPIRATIONS_COUNTER_TOKEN"),
            Workload("openmates_inspirations_pool_write", "om_data_inspirations_pool_write",
                     "OPENMATES_DATA_POOL_WRITER_DATABASE_URL",
                     "OPENMATES_DATA_INSPIRATIONS_POOL_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_INSPIRATION_DEFAULTS_BACKEND": "rust", "OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND": "rust", "OPENMATES_INSPIRATION_AUDIT_DELETE_BACKEND": "rust", "OPENMATES_INSPIRATION_COUNTER_BACKEND": "rust", "OPENMATES_INSPIRATION_POOL_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_INSPIRATION_DEFAULTS_BACKEND": "directus", "OPENMATES_INSPIRATION_DEFAULTS_WRITE_BACKEND": "directus", "OPENMATES_INSPIRATION_AUDIT_DELETE_BACKEND": "directus", "OPENMATES_INSPIRATION_COUNTER_BACKEND": "directus", "OPENMATES_INSPIRATION_POOL_WRITE_BACKEND": "directus"},
    },
    "user-inspirations": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_user_inspirations_read", "om_data_user_inspirations_read",
                     "OPENMATES_DATA_USER_INSPIRATIONS_DATABASE_URL",
                     "OPENMATES_DATA_USER_INSPIRATIONS_TOKEN"),
            Workload("openmates_user_inspirations_open", "om_data_user_inspirations_open",
                     "OPENMATES_DATA_USER_INSPIRATIONS_OPEN_DATABASE_URL",
                     "OPENMATES_DATA_USER_INSPIRATIONS_OPEN_TOKEN"),
            Workload("openmates_user_inspirations_write", "om_data_user_inspirations_write",
                     "OPENMATES_DATA_USER_INSPIRATIONS_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_USER_INSPIRATIONS_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_USER_INSPIRATIONS_READ_BACKEND": "rust", "OPENMATES_USER_INSPIRATIONS_OPEN_BACKEND": "rust", "OPENMATES_USER_INSPIRATIONS_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_USER_INSPIRATIONS_READ_BACKEND": "directus", "OPENMATES_USER_INSPIRATIONS_OPEN_BACKEND": "directus", "OPENMATES_USER_INSPIRATIONS_WRITE_BACKEND": "directus"},
    },
    "health-events": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_health_read", "om_data_health_read",
                     "OPENMATES_DATA_HEALTH_DATABASE_URL",
                     "OPENMATES_DATA_HEALTH_READ_TOKEN"),
            Workload("openmates_health_write", "om_data_health_write",
                     "OPENMATES_DATA_HEALTH_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_HEALTH_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_HEALTH_EVENTS_READ_BACKEND": "rust", "OPENMATES_HEALTH_EVENTS_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_HEALTH_EVENTS_READ_BACKEND": "directus", "OPENMATES_HEALTH_EVENTS_WRITE_BACKEND": "directus"},
    },
    "onboarding-write": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_onboarding_write", "om_data_onboarding_write",
                     "OPENMATES_DATA_ONBOARDING_DATABASE_URL",
                     "OPENMATES_DATA_ONBOARDING_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_ONBOARDING_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_ONBOARDING_WRITE_BACKEND": "directus"},
    },
    "analytics": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_analytics_read", "om_data_analytics_read",
                     "OPENMATES_DATA_ANALYTICS_READ_DATABASE_URL",
                     "OPENMATES_DATA_ANALYTICS_READ_TOKEN"),
            Workload("openmates_analytics_write", "om_data_analytics_write",
                     "OPENMATES_DATA_ANALYTICS_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_ANALYTICS_WRITE_TOKEN"),
            Workload("openmates_analytics_rollup", "om_data_analytics_rollup",
                     "OPENMATES_DATA_ANALYTICS_ROLLUP_DATABASE_URL",
                     "OPENMATES_DATA_ANALYTICS_ROLLUP_TOKEN"),
        ),
        "rust": {"OPENMATES_ANALYTICS_READ_BACKEND": "rust", "OPENMATES_ANALYTICS_WRITE_BACKEND": "rust", "OPENMATES_ANALYTICS_ROLLUP_BACKEND": "rust"},
        "directus": {"OPENMATES_ANALYTICS_READ_BACKEND": "directus", "OPENMATES_ANALYTICS_WRITE_BACKEND": "directus", "OPENMATES_ANALYTICS_ROLLUP_BACKEND": "directus"},
    },
    "reminders": {
        "migration_through": "0113_sync_guard_checks_login.sql",
        "workloads": (
            Workload("openmates_reminders_read", "om_data_reminders_read",
                     "OPENMATES_DATA_REMINDERS_READ_DATABASE_URL",
                     "OPENMATES_DATA_REMINDERS_READ_TOKEN"),
            Workload("openmates_reminders_system", "om_data_reminders_system",
                     "OPENMATES_DATA_REMINDERS_SYSTEM_DATABASE_URL",
                     "OPENMATES_DATA_REMINDERS_SYSTEM_TOKEN"),
            Workload("openmates_reminders_create", "om_data_reminders_create",
                     "OPENMATES_DATA_REMINDERS_CREATE_DATABASE_URL",
                     "OPENMATES_DATA_REMINDERS_CREATE_TOKEN"),
            Workload("openmates_reminders_owner_write", "om_data_reminders_owner_write",
                     "OPENMATES_DATA_REMINDERS_OWNER_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_REMINDERS_OWNER_WRITE_TOKEN"),
            Workload("openmates_reminders_system_write", "om_data_reminders_system_write",
                     "OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_REMINDERS_SYSTEM_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_REMINDERS_OWNER_READ_BACKEND": "rust", "OPENMATES_REMINDERS_SYSTEM_READ_BACKEND": "rust", "OPENMATES_REMINDERS_CREATE_BACKEND": "rust", "OPENMATES_REMINDERS_OWNER_WRITE_BACKEND": "rust", "OPENMATES_REMINDERS_SYSTEM_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_REMINDERS_OWNER_READ_BACKEND": "directus", "OPENMATES_REMINDERS_SYSTEM_READ_BACKEND": "directus", "OPENMATES_REMINDERS_CREATE_BACKEND": "directus", "OPENMATES_REMINDERS_OWNER_WRITE_BACKEND": "directus", "OPENMATES_REMINDERS_SYSTEM_WRITE_BACKEND": "directus"},
    },
    "user-existence": {
        "migration_through": "0001_workload_roles.sql",
        "workloads": (
            Workload("openmates_user_existence", "om_data_user_existence",
                     "OPENMATES_DATA_USER_EXISTENCE_DATABASE_URL",
                     "OPENMATES_DATA_USER_EXISTENCE_TOKEN"),
        ),
        "rust": {"OPENMATES_USER_EXISTENCE_BACKEND": "rust"},
        "directus": {"OPENMATES_USER_EXISTENCE_BACKEND": "directus"},
    },
    "chat-preferences": {
        "migration_through": "0004_chat_preference_writer.sql",
        "workloads": (
            Workload("openmates_chat_preferences_read", "om_data_chat_preferences_read",
                     "OPENMATES_DATA_CHAT_PREFERENCES_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_PREFERENCES_TOKEN"),
            Workload("openmates_chat_preferences_write", "om_data_chat_preferences_write",
                     "OPENMATES_DATA_CHAT_PREFERENCES_WRITE_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_PREFERENCES_WRITE_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_PREFERENCES_READ_BACKEND": "rust", "OPENMATES_CHAT_PREFERENCES_WRITE_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_PREFERENCES_READ_BACKEND": "directus", "OPENMATES_CHAT_PREFERENCES_WRITE_BACKEND": "directus"},
    },
    "upload-image-index": {
        "migration_through": "0003_upload_image_index.sql",
        "workloads": (
            Workload("openmates_upload_image_index", "om_data_upload_image_index",
                     "OPENMATES_DATA_UPLOAD_IMAGE_INDEX_DATABASE_URL",
                     "OPENMATES_DATA_UPLOAD_IMAGE_INDEX_TOKEN"),
        ),
        "rust": {"OPENMATES_UPLOAD_IMAGE_INDEX_BACKEND": "rust"},
        "directus": {"OPENMATES_UPLOAD_IMAGE_INDEX_BACKEND": "directus"},
    },
    "chat-cleanup": {
        "migration_through": "0006_chat_cleanup_voice_state.sql",
        "workloads": (
            Workload("openmates_chat_cleanup_disqualify", "om_data_chat_cleanup_disqualify",
                     "OPENMATES_DATA_CHAT_CLEANUP_DATABASE_URL",
                     "OPENMATES_DATA_CHAT_CLEANUP_TOKEN"),
        ),
        "rust": {"OPENMATES_CHAT_CLEANUP_BACKEND": "rust"},
        "directus": {"OPENMATES_CHAT_CLEANUP_BACKEND": "directus"},
    },
    "personal-chat-draft": {
        "migration_through": "0113_sync_guard_checks_login.sql",
        "workloads": (
            Workload("openmates_personal_chat_draft", "om_data_personal_chat_draft",
                     "OPENMATES_DATA_PERSONAL_CHAT_DRAFT_DATABASE_URL",
                     "OPENMATES_DATA_PERSONAL_CHAT_DRAFT_TOKEN"),
        ),
        "rust": {"OPENMATES_PERSONAL_CHAT_DRAFT_BACKEND": "rust"},
        "directus": {"OPENMATES_PERSONAL_CHAT_DRAFT_BACKEND": "directus"},
    },
}


def read_env(path: Path) -> dict[str, str]:
    """Parse simple KEY=VALUE lines; later lines win, as in Compose."""
    values: dict[str, str] = {}
    if path.is_file():
        for line in path.read_text().splitlines():
            key, sep, value = line.partition("=")
            if sep and _KEY.match(key.strip()):
                values[key.strip()] = value.strip()
    return values


def update_env(path: Path, changes: dict[str, str]) -> None:
    """Replace or append keys in place, keeping every other line and the file mode."""
    for key, value in changes.items():
        if not _KEY.match(key) or "\n" in value:
            raise ValueError(f"Refusing an invalid setting for {key}")
    lines = path.read_text().splitlines() if path.is_file() else []
    seen = set()
    out = []
    for line in lines:
        key = line.partition("=")[0].strip()
        if key in changes:
            if key in seen:
                continue
            out.append(f"{key}={changes[key]}")
            seen.add(key)
        else:
            out.append(line)
    out.extend(f"{key}={value}" for key, value in changes.items() if key not in seen)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = path.with_name(path.name + ".tmp")
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o600
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
    with os.fdopen(fd, "w") as handle:
        handle.write("\n".join(out) + "\n")
    os.chmod(temporary, mode)
    os.replace(temporary, path)


def psql(sql: str, *, single_transaction: bool = False) -> str:
    """Run SQL from stdin as the database owner inside the dev database container."""
    flags = "--single-transaction " if single_transaction else ""
    result = subprocess.run(
        ["docker", "exec", "-i", DB_CONTAINER, "sh", "-c",
         f'exec psql -X -At -v ON_ERROR_STOP=1 {flags}-U "$POSTGRES_USER" -d "$POSTGRES_DB" -f -'],
        input=sql, text=True, capture_output=True, timeout=120, check=False,
    )
    if result.returncode:
        # psql may quote the failing statement; hide any generated password in it.
        stderr = re.sub(r"[0-9a-f]{64}", "<redacted>", result.stderr.strip())
        raise RuntimeError(f"psql failed: {stderr[-600:]}")
    return result.stdout


def _docker_output(args: list[str], **kwargs) -> str:
    result = subprocess.run(args, text=True, capture_output=True, timeout=kwargs.pop("timeout", 60), check=False, **kwargs)
    if result.returncode:
        stderr = re.sub(r"postgres://[^\s@]*@", "postgres://<redacted>@", result.stderr.strip())
        raise RuntimeError(f"{args[1]} failed: {stderr[-600:]}")
    return result.stdout


def schema_image() -> str:
    """Image that ships `openmates-schema`, its baseline and migrations (the data-layer image)."""
    if configured := os.environ.get("OPENMATES_DATA_LAYER_IMAGE"):
        return configured
    names = _docker_output(["docker", "ps", "--filter", f"label=com.docker.compose.project={CORE_PROJECT}",
                            "--filter", "label=com.docker.compose.service=data-layer", "--format", "{{.Image}}"])
    image = names.split()[0] if names.split() else ""
    if not image:
        raise RuntimeError("The data-layer image is unknown; set OPENMATES_DATA_LAYER_IMAGE")
    return image


def apply_migrations() -> list[str]:
    """Run `openmates-schema migrate` from the data-layer image; returns the files it applied."""
    credentials = _docker_output(
        ["docker", "exec", DB_CONTAINER, "sh", "-c",
         'printf "%s\\n%s\\n%s" "$POSTGRES_USER" "$POSTGRES_PASSWORD" "$POSTGRES_DB"'],
    ).split("\n")
    if len(credentials) != 3 or not all(credentials):
        raise RuntimeError("The database owner settings are missing")
    user, password, name = credentials
    # The URL travels in the environment only; the container shares the database network namespace.
    env = {**os.environ, "OPENMATES_SCHEMA_DATABASE_URL": f"postgres://{user}:{password}@127.0.0.1:5432/{name}"}
    output = _docker_output(
        ["docker", "run", "--rm", "--network", f"container:{DB_CONTAINER}", "-e", "OPENMATES_SCHEMA_DATABASE_URL",
         "-e", "SELF_HOST_SIGNUP_MODE", "--entrypoint", "/usr/local/bin/openmates-schema", schema_image(), "migrate"],
        env=env, timeout=900,
    )
    print(output.strip())
    return [line.split(" ", 1)[1] for line in output.splitlines() if line.startswith("applied ")]


def recorded_versions() -> set[int]:
    """Migration numbers the database ledger (`openmates_schema.migrations`) holds."""
    # Two queries: Postgres resolves table names when it parses a statement, so a
    # guarded subquery still fails on a database without the ledger.
    if not psql("SELECT to_regclass('openmates_schema.migrations');").strip():
        return set()
    rows = psql("SELECT coalesce(string_agg(version::text, ','), '') FROM openmates_schema.migrations;").strip()
    return {int(item) for item in rows.split(",") if item}


def pending_migrations() -> list[str]:
    """Migration files the database ledger has not recorded as applied yet."""
    known = recorded_versions()
    return [m.name for m in sorted(MIGRATIONS.glob("*.sql")) if int(m.name.split("_", 1)[0]) not in known]


def provision_audit_identity(root_env: dict[str, str]) -> None:
    """Use the same service actor as existing authenticated Directus writes."""
    email = root_env.get("DATABASE_ADMIN_EMAIL", "").strip()
    if not email:
        raise RuntimeError("The audit identity requires the configured CMS service actor")
    email_hex = email.encode("utf-8").hex()
    result = psql(
        "WITH candidates AS ("
        " SELECT id FROM public.directus_users WHERE status = 'active'"
        f" AND lower(email) = lower(convert_from(decode('{email_hex}', 'hex'), 'UTF8'))"
        "), updated AS ("
        " INSERT INTO public.openmates_data_audit_identity (singleton, actor)"
        " SELECT true, id FROM candidates WHERE (SELECT count(*) FROM candidates) = 1"
        " ON CONFLICT (singleton) DO UPDATE SET actor = excluded.actor RETURNING 1"
        ") SELECT count(*) FROM updated;"
    )
    if result.strip() != "1":
        raise RuntimeError("The configured CMS service actor did not resolve to one active account")


def provision(area: str, rotate: bool) -> None:
    """Create or reuse the area's logins and write their credentials."""
    applied = apply_migrations()
    print(f"migrations applied now: {', '.join(applied) or 'none (all recorded)'}")
    database = read_env(ROOT_ENV).get("DATABASE_NAME")
    if not database or not re.fullmatch(r"[A-Za-z0-9_]+", database):
        raise RuntimeError("DATABASE_NAME is missing or invalid in the root .env")
    data_env = read_env(DATA_ENV)
    root_env = read_env(ROOT_ENV)
    data_changes: dict[str, str] = {}
    root_changes: dict[str, str] = {"OPENMATES_DATA_URL": SERVICE_URL}
    if area in AUDITED_WRITE_AREAS:
        provision_audit_identity(root_env)
        data_changes[AUDIT_SETTING] = "required"
    for workload in AREAS[area]["workloads"]:
        if not _LOGIN.match(workload.login):
            raise RuntimeError(f"Invalid login name {workload.login}")
        existing = data_env.get(workload.url_env, "")
        match = re.fullmatch(rf"postgres://{workload.login}:([0-9a-f]{{64}})@{DB_HOST}/{database}", existing)
        password = match.group(1) if match and not rotate else secrets.token_hex(32)
        psql(
            "DO $do$ BEGIN\n"
            f"  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{workload.login}') THEN\n"
            f"    CREATE ROLE {workload.login} LOGIN INHERIT;\n"
            "  END IF;\n"
            "END $do$;\n"
            f"ALTER ROLE {workload.login} WITH LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE "
            f"NOREPLICATION NOBYPASSRLS PASSWORD '{password}';\n"
            f"GRANT {workload.group} TO {workload.login};\n"
        )
        data_changes[workload.url_env] = f"postgres://{workload.login}:{password}@{DB_HOST}/{database}"
        if workload.token_env:
            token = root_env.get(workload.token_env, "")
            if rotate or not re.fullmatch(r"[0-9a-f]{64}", token):
                token = secrets.token_hex(32)
            data_changes[workload.token_env] = token
            root_changes[workload.token_env] = token
        print(f"workload {workload.login}: login ready, member of {workload.group}")
    update_env(DATA_ENV, data_changes)
    os.chmod(DATA_ENV, 0o600)
    update_env(ROOT_ENV, root_changes)
    print(f"credentials written to {DATA_ENV} (600) and the root .env; values not shown")


def python_services() -> list[str]:
    """Running Compose services that run the API image (API, workers, scheduler)."""
    output = subprocess.run(
        ["docker", "ps", "--filter", f"label=com.docker.compose.project={CORE_PROJECT}",
         "--format", '{{.Label "com.docker.compose.service"}} {{.Image}}'],
        text=True, capture_output=True, check=True, timeout=30,
    ).stdout
    services = sorted({line.split()[0] for line in output.splitlines()
                       if re.search(r"openmates-(api|docs-worker):|dev-celery", line)})
    if "api" not in services:
        raise RuntimeError("The API service is not running; refusing a partial switch")
    return services


def _is_active(root_env: dict[str, str], switches: dict[str, str]) -> bool:
    """True when the root env already applies these switches.

    Collection lists are cumulative (chat, then voice, then files), so a list
    counts as applied when all its tables are routed; other switches must match.
    """
    for key, value in switches.items():
        if "COLLECTIONS" in key:
            routed = set(root_env.get(key, "").split(","))
            if "*" not in routed and not set(value.split(",")) <= routed:
                return False
        elif root_env.get(key) != value:
            return False
    return True


# Directus caches GET responses (CACHE_ENABLED). Writes through Rust do not purge
# that cache, so reads returning to Directus must start from an empty cache.
CLEAR_DIRECTUS_CACHE = """
import asyncio, httpx
from backend.core.api.app.services.directus.directus import DirectusService
async def main():
    service = DirectusService()
    token = await service.ensure_auth_token(admin_required=True)
    async with httpx.AsyncClient(trust_env=False) as client:
        response = await client.post(f"{service.base_url}/utils/cache/clear",
                                     headers={"Authorization": f"Bearer {token}"})
    response.raise_for_status()
asyncio.run(main())
"""


def clear_directus_cache() -> None:
    """Empty the Directus response cache through its admin endpoint, via the api container."""
    subprocess.run(["docker", "exec", "-w", "/app", "api", "python3", "-c", CLEAR_DIRECTUS_CACHE],
                   check=True, capture_output=True, text=True)
    print("cleared the Directus item cache")


def switch(areas: str | list[str], target: str, session: str, dry_run: bool) -> None:
    """Set the areas' switches and recreate every Python service once, so all read the same values.

    Several areas share one restart (each restart rebuilds every Python service), and
    every area is checked before any setting changes, so a refused area changes nothing.
    """
    areas = [areas] if isinstance(areas, str) else list(dict.fromkeys(areas))
    if "chat-sync-retention" in areas:
        if len(areas) > 1:
            raise RuntimeError("Switch chat-sync-retention on its own: it is a database setting, not a restart")
        switch_chat_sync_retention(target, dry_run)
        return
    changes: dict[str, str] = {}
    for area in areas:
        _check_switch(area, target, batch=areas)
        for key, value in AREAS[area][target].items():
            if key in changes and changes[key] != value:
                raise RuntimeError(f"{area} sets {key} differently from an earlier area in this switch")
            changes[key] = value
    services = python_services()
    for area in areas:
        print(f"{area} -> {target}: " + ", ".join(f"{k}={v if 'COLLECTIONS' not in k else '<list>'}"
                                                  for k, v in AREAS[area][target].items()))
    print(f"recreating: {', '.join(services)}")
    if dry_run:
        return
    update_env(ROOT_ENV, changes)
    command = [sys.executable, str(REPO / "scripts" / "sessions.py"), "docker", "restart",
               "--session", session, "--build"]
    for service in services:
        command += ["--service", service]
    subprocess.run(command, check=True, cwd=REPO)
    if target == "directus":
        clear_directus_cache()


def _check_switch(area: str, target: str, batch: list[str]) -> None:
    """Refuse an area whose logins, migrations, prerequisites or grants are not ready."""
    if target == "rust":
        root_env = read_env(ROOT_ENV)
        missing = [w.token_env for w in AREAS[area]["workloads"] if w.token_env and not root_env.get(w.token_env)]
        if missing or not root_env.get("OPENMATES_DATA_URL"):
            raise RuntimeError(f"Run provision --area {area} first (missing: {', '.join(missing) or 'URL'})")
        # A switch only rebuilds the Python services; grants for newly routed tables
        # come from migrations, which provision applies.
        pending = pending_migrations()
        if through := AREAS[area].get("migration_through"):
            pending = [name for name in pending if name <= through]
        if pending:
            raise RuntimeError(f"Run provision --area {area} first (pending migrations: {', '.join(pending)})")
        if required := AREAS[area].get("requires"):
            base, base_target = required
            if not (_is_active(root_env, AREAS[base][base_target])
                    or (base in batch and base_target == target and batch.index(base) < batch.index(area))):
                raise RuntimeError(f"Switch {base} to {base_target} before {area}")
        for key, writes in AREAS[area]["rust"].items():
            if key.endswith("_WRITE_COLLECTIONS") and writes:
                if gaps := data_layer_trigger_grants.missing_grants(psql, writes.split(",")):
                    raise RuntimeError("Items writer lacks grants that triggers need: " + "; ".join(gaps))
        if area in AUDITED_WRITE_AREAS:
            audit_env = f"{AUDIT_SETTING}=required"
            active = subprocess.run(
                ["docker", "inspect", "--format",
                 '{{range .Config.Env}}{{if eq . "' + audit_env + '"}}enabled{{end}}{{end}}', "data-layer"],
                check=True, capture_output=True, text=True, timeout=30,
            ).stdout.strip()
            if active != "enabled":
                raise RuntimeError("Provision and restart the data layer with write accountability before switching")


def switch_chat_sync_retention(target: str, dry_run: bool) -> None:
    """Select the hourly retention process through the shared durable switch."""
    if target == "rust":
        setting = "OPENMATES_DATA_CHAT_SYNC_RETENTION_DATABASE_URL"
        process_env = subprocess.run(
            ["docker", "inspect", "--format",
             '{{range .Config.Env}}{{if eq (index (split . "=") 0) "' + setting + '"}}configured{{end}}{{end}}',
             "data-layer"],
            check=True, capture_output=True, text=True, timeout=30,
        )
        if process_env.stdout.strip() != "configured" or not read_env(DATA_ENV).get(setting):
            raise RuntimeError("Provision and restart the data layer with its retention login before switching")
        legacy = subprocess.run(
            ["docker", "exec", "cms", "grep", "-qF", "public.openmates_prune_chat_sync_changes(false)",
             "/directus/extensions/chat-sync/dist/index.js"],
            check=False, capture_output=True, timeout=30,
        )
        if legacy.returncode:
            raise RuntimeError("Deploy the Directus retention switch support before selecting Rust")
    print(f"chat-sync-retention -> {target} (database setting)")
    if dry_run:
        return
    use_rust = "true" if target == "rust" else "false"
    result = psql(
        "WITH switched AS (UPDATE public.openmates_chat_sync_retention "
        f"SET use_rust = {use_rust} WHERE singleton RETURNING 1) SELECT count(*) FROM switched;"
    )
    if result.strip() != "1":
        raise RuntimeError("The chat sync retention setting is unavailable")


def status() -> None:
    """Show switches and configured workloads without any secret value."""
    root_env = read_env(ROOT_ENV)
    data_env = read_env(DATA_ENV)
    known = recorded_versions()
    for area, config in AREAS.items():
        switches = {k: root_env.get(k, "(unset: directus)") for k in config["directus"]}
        if area == "chat-sync-retention" and int(config["migration_through"].split("_", 1)[0]) in known:
            switches["backend"] = psql(
                "SELECT CASE WHEN use_rust THEN 'rust' ELSE 'directus' END "
                "FROM public.openmates_chat_sync_retention WHERE singleton;"
            ).strip()
        print(f"{area}: {json.dumps(switches)}")
        for workload in config["workloads"]:
            configured = bool(data_env.get(workload.url_env)) and (
                not workload.token_env or bool(root_env.get(workload.token_env))
            )
            print(f"  {workload.login}: {'configured' if configured else 'not configured'}")
    print(f"migrations recorded: {len(known)} of {len(list(MIGRATIONS.glob('*.sql')))}")


CATALOG = REPO / "config" / "data-layer-areas.json"


def build_catalog() -> dict:
    """Machine-readable view of AREAS plus the migration order (see module docstring)."""
    areas = {}
    for name, config in sorted(AREAS.items()):
        requires = config.get("requires")
        areas[name] = {
            "migration_through": config.get("migration_through"),
            "requires": {"area": requires[0], "target": requires[1]} if requires else None,
            "workloads": [
                {"login": w.login, "access_group": w.group, "token_env": w.token_env,
                 "database_url_env": w.url_env}
                for w in config["workloads"]
            ],
            "routing": {"rust": dict(config["rust"]), "directus": dict(config["directus"])},
            "list_settings": {
                key: value.split(",")
                for key, value in config["rust"].items()
                if key.endswith("_COLLECTIONS") and value
            },
        }
    return {
        "schema_version": 1,
        "migrations": sorted(m.name for m in MIGRATIONS.glob("*.sql")),
        "migrations_dir_in_image": "/migrations",
        "recreate_services": {
            "image_names": ["openmates-api", "openmates-docs-worker"],
            "required_services": ["api"],
            "also_restart": ["data-layer"],
        },
        "areas": areas,
    }


def catalog(write: bool) -> bool:
    """Write the catalog, or return whether the committed file is current."""
    text = json.dumps(build_catalog(), indent=2, sort_keys=True) + "\n"
    if write:
        CATALOG.parent.mkdir(parents=True, exist_ok=True)
        CATALOG.write_text(text)
        return True
    return CATALOG.is_file() and CATALOG.read_text() == text


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p_provision = sub.add_parser("provision", help="Apply migrations and create the area's logins")
    p_provision.add_argument("--area", choices=sorted(AREAS), required=True)
    p_provision.add_argument("--rotate", action="store_true", help="Replace existing passwords and tokens")
    p_switch = sub.add_parser("switch", help="Route an area to rust or back to directus")
    p_switch.add_argument("--area", choices=sorted(AREAS), required=True, action="append",
                          help="Repeat to switch several areas with one restart")
    p_switch.add_argument("--to", choices=("rust", "directus"), required=True)
    p_switch.add_argument("--session", required=True, help="sessions.py ID used for the coordinated restart")
    p_switch.add_argument("--dry-run", action="store_true")
    sub.add_parser("status", help="Show switches and configured workloads")
    p_catalog = sub.add_parser("catalog", help="Write or check config/data-layer-areas.json")
    mode = p_catalog.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", action="store_true")
    mode.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.command == "catalog":
        if not catalog(args.write):
            sys.exit("config/data-layer-areas.json is stale; run data_layer_dev.py catalog --write")
    elif args.command == "provision":
        provision(args.area, args.rotate)
    elif args.command == "switch":
        switch(args.area, args.to, args.session, args.dry_run)
    else:
        status()


if __name__ == "__main__":
    main()
