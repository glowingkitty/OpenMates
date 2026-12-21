# backend/core/api/app/services/directus/admin_methods.py
"""
Methods for managing server administrators.
"""

import logging
import hashlib
import time
from typing import Dict, Any, Optional
from datetime import datetime, timezone

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client

logger = logging.getLogger(__name__)

ADMIN_STATUS_CHECKED_AT_FIELD = "_admin_status_checked_at"
ADMIN_STATUS_RECHECK_SECONDS = 300
_ADMIN_GRANTS_PATH = "/internal/v1/server-admin-grants"


def _admin_grant_client() -> LoopBoundClient | None:
    """Return the separate grant writer when its backend is enabled."""
    return create_client("OPENMATES_SERVER_ADMIN_WRITE_BACKEND", "OPENMATES_DATA_SERVER_ADMIN_TOKEN")

class AdminMethods:
    """Methods for managing server administrators"""

    def __init__(self, directus_service):
        self.directus_service = directus_service

    async def _sync_account_admin(self, user_id: str, enabled: bool) -> bool:
        writer = create_client(
            "OPENMATES_SERVER_ADMIN_PROJECTION_BACKEND", "OPENMATES_DATA_SERVER_ADMIN_PROJECTION_TOKEN",
        )
        if writer is None:
            await self.directus_service.update_user(user_id, {"is_admin": enabled})
            return True
        async with writer as client:
            response = await client.post(
                "/internal/v1/server-admin-projection", json={"user_id": user_id, "is_admin": enabled},
            )
        if response.status_code in {404, 409}:
            return False
        response.raise_for_status()
        return response.status_code == 204

    async def make_user_admin(self, user_id: str) -> bool:
        """
        Grant admin privileges to a user.

        Args:
            user_id: The user ID to make admin

        Returns:
            True if successful
        """
        try:
            # Hash the user ID for storage
            hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()

            # Check if user is already admin
            existing_admin = await self.get_admin_by_user_id(user_id)
            if existing_admin:
                logger.info(f"User {user_id} is already an admin")
                
                # Ensure the is_admin flag is also set on the user record
                try:
                    if not await self._sync_account_admin(user_id, True):
                        return False
                    try:
                        cache_updated = await self.directus_service.cache.update_user(user_id, {"is_admin": True})
                        logger.info(f"Updated cached auth session admin flag for user {user_id}: {cache_updated}")
                    except Exception as cache_err:
                        logger.warning(f"Failed to update cached auth session admin flag: {cache_err}")
                    
                    # Send WebSocket notification to user's connected devices
                    try:
                        await self.directus_service.cache.publish_event(
                            channel=f"user_updates::{user_id}",
                            event_data={
                                "event_for_client": "user_admin_status_updated",
                                "user_id_uuid": user_id,
                                "payload": {"is_admin": True}
                            }
                        )
                        logger.info(f"Published 'user_admin_status_updated' event for user {user_id} via Redis pub/sub")
                    except Exception as pub_err:
                        logger.warning(f"Failed to publish admin status update event: {pub_err}")
                except Exception as e:
                    logger.warning(f"Failed to ensure is_admin flag on already-admin user {user_id}: {e}")
                
                return True

            # Create admin record
            admin_data = {
                "hashed_user_id": hashed_user_id,
                "granted_at": datetime.now(timezone.utc).isoformat(),
                "is_active": True
            }

            writer = _admin_grant_client()
            if writer is None:
                success, result = await self.directus_service.create_item("server_admins", admin_data)
            else:
                async with writer as client:
                    response = await client.post(f"{_ADMIN_GRANTS_PATH}/grant", json={
                        "owner_hash": hashed_user_id,
                        "granted_at": admin_data["granted_at"],
                    })
                success = response.status_code == 204
                result = {"status_code": response.status_code}
            if success:
                logger.info(f"Granted admin privileges to user {user_id}")
                
                # ALSO update the is_admin field on the user record for quick access
                # This ensures compatibility with frontend and other parts of the system
                try:
                    if not await self._sync_account_admin(user_id, True):
                        return False
                    logger.info(f"Updated user record is_admin flag for user {user_id}")
                    
                    try:
                        cache_updated = await self.directus_service.cache.update_user(user_id, {"is_admin": True})
                        logger.info(f"Updated cached auth session admin flag for user {user_id}: {cache_updated}")
                    except Exception as cache_err:
                        logger.warning(f"Failed to update cached auth session admin flag: {cache_err}")
                    
                    # Send WebSocket notification to user's connected devices for immediate update
                    try:
                        await self.directus_service.cache.publish_event(
                            channel=f"user_updates::{user_id}",
                            event_data={
                                "event_for_client": "user_admin_status_updated",
                                "user_id_uuid": user_id,
                                "payload": {"is_admin": True}
                            }
                        )
                        logger.info(f"Published 'user_admin_status_updated' event for user {user_id} via Redis pub/sub - devices will update immediately")
                    except Exception as pub_err:
                        logger.warning(f"Failed to publish admin status update event: {pub_err}")
                except Exception as user_update_err:
                    logger.error(f"Failed to update user record is_admin flag: {user_update_err}")
                    # Don't fail the whole operation if this secondary update fails
                
                return True
            else:
                logger.error(f"Failed to grant admin privileges to user {user_id}: {result}")
                return False

        except Exception as e:
            logger.error(f"Error making user admin: {e}", exc_info=True)
            return False

    async def get_admin_by_user_id(self, user_id: str) -> Optional[Dict[str, Any]]:
        """
        Get admin record for a user.

        Args:
            user_id: The user ID to check

        Returns:
            Admin record if user is admin, None otherwise
        """
        try:
            hashed_user_id = hashlib.sha256(user_id.encode()).hexdigest()

            params = {
                "filter": {
                    "hashed_user_id": {"_eq": hashed_user_id},
                    "is_active": {"_eq": True}
                },
                "limit": 1
            }

            admins = await self.directus_service.get_items("server_admins", params)
            if admins and len(admins) > 0:
                return admins[0]
            return None

        except Exception as e:
            logger.error(f"Error getting admin by user ID: {e}", exc_info=True)
            return None

    async def is_user_admin(self, user_id: str) -> bool:
        """
        Check if a user has admin privileges.

        Args:
            user_id: The user ID to check

        Returns:
            True if user is admin
        """
        admin_record = await self.get_admin_by_user_id(user_id)
        return admin_record is not None

    async def repair_cached_admin_status(
        self,
        user_id: str,
        user_data: Optional[Dict[str, Any]] = None,
    ) -> bool:
        """Repair stale cached admin flags from the canonical server_admins record."""
        if not user_id:
            return False

        if user_data is not None and user_data.get("is_admin") is True:
            return True

        now = int(time.time())
        checked_at = user_data.get(ADMIN_STATUS_CHECKED_AT_FIELD) if isinstance(user_data, dict) else None
        if isinstance(checked_at, (int, float)) and now - int(checked_at) < ADMIN_STATUS_RECHECK_SECONDS:
            return False

        admin_record = await self.get_admin_by_user_id(user_id)
        if not admin_record:
            if user_data is not None:
                user_data[ADMIN_STATUS_CHECKED_AT_FIELD] = now
            try:
                await self.directus_service.cache.update_user(user_id, {ADMIN_STATUS_CHECKED_AT_FIELD: now})
            except Exception as cache_err:
                logger.warning(f"Failed to cache admin-status check timestamp: {cache_err}")
            return False

        try:
            if not await self._sync_account_admin(user_id, True):
                return False
        except Exception as user_update_err:
            logger.warning(f"Failed to repair account admin flag for {user_id}: {user_update_err}")

        if user_data is not None:
            user_data["is_admin"] = True
            user_data.pop(ADMIN_STATUS_CHECKED_AT_FIELD, None)

        try:
            cache_updated = await self.directus_service.cache.update_user(user_id, {"is_admin": True})
            logger.info(f"Repaired cached auth session admin flag for user {user_id}: {cache_updated}")
        except Exception as cache_err:
            logger.warning(f"Failed to repair cached auth session admin flag: {cache_err}")

        return True

    async def revoke_admin_privileges(self, user_id: str) -> bool:
        """
        Revoke admin privileges from a user.

        Args:
            user_id: The user ID to revoke admin from

        Returns:
            True if successful
        """
        try:
            admin_record = await self.get_admin_by_user_id(user_id)
            if not admin_record:
                logger.info(f"User {user_id} is not an admin")
                return True

            # Mark admin record as inactive
            revoked_at = datetime.now(timezone.utc).isoformat()
            writer = _admin_grant_client()
            if writer is None:
                result = await self.directus_service.update_item("server_admins", admin_record["id"], {
                    "is_active": False,
                    "revoked_at": revoked_at,
                })
            else:
                async with writer as client:
                    response = await client.post(f"{_ADMIN_GRANTS_PATH}/revoke", json={
                        "id": admin_record["id"],
                        "owner_hash": hashlib.sha256(user_id.encode()).hexdigest(),
                        "revoked_at": revoked_at,
                    })
                result = response.status_code == 204

            if result:
                logger.info(f"Revoked admin privileges from user {user_id}")
                
                # ALSO update the is_admin field on the user record for quick access
                try:
                    if not await self._sync_account_admin(user_id, False):
                        return False
                    logger.info(f"Updated user record is_admin flag (False) for user {user_id}")
                    
                    try:
                        cache_updated = await self.directus_service.cache.update_user(user_id, {"is_admin": False})
                        logger.info(f"Updated cached auth session admin flag for user {user_id}: {cache_updated}")
                    except Exception as cache_err:
                        logger.warning(f"Failed to update cached auth session admin flag: {cache_err}")
                    
                    # Send WebSocket notification to user's connected devices for immediate update
                    try:
                        await self.directus_service.cache.publish_event(
                            channel=f"user_updates::{user_id}",
                            event_data={
                                "event_for_client": "user_admin_status_updated",
                                "user_id_uuid": user_id,
                                "payload": {"is_admin": False}
                            }
                        )
                        logger.info(f"Published 'user_admin_status_updated' event for user {user_id} via Redis pub/sub - devices will update immediately")
                    except Exception as pub_err:
                        logger.warning(f"Failed to publish admin status update event: {pub_err}")
                except Exception as user_update_err:
                    logger.error(f"Failed to update user record is_admin flag: {user_update_err}")
                
                return True
            else:
                logger.error(f"Failed to revoke admin privileges from user {user_id}")
                return False

        except Exception as e:
            logger.error(f"Error revoking admin privileges: {e}", exc_info=True)
            return False
