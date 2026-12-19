# backend/core/api/app/services/directus/health_event_methods.py
# Methods for recording and querying health events for historical tracking.

import logging
import uuid
from datetime import datetime, timezone
from typing import Dict, Any, Optional, List

import httpx

from backend.core.api.app.services.data_layer_client import create_client

logger = logging.getLogger(__name__)

_RUST_HEALTH = "/internal/v1/health-events"


def create_health_event_reader() -> httpx.AsyncClient | None:
    """Provision the independently scoped internal health event read credential."""
    return create_client("OPENMATES_HEALTH_EVENTS_READ_BACKEND", "OPENMATES_DATA_HEALTH_READ_TOKEN")


def create_health_event_writer() -> httpx.AsyncClient | None:
    """Provision the independently scoped health event append and retention credential."""
    return create_client("OPENMATES_HEALTH_EVENTS_WRITE_BACKEND", "OPENMATES_DATA_HEALTH_WRITE_TOKEN")


def _created_at(event: Dict[str, Any]) -> datetime:
    """Parse an event's ISO created_at (stored by record_health_event as a string)."""
    parsed = datetime.fromisoformat(str(event["created_at"]).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _events_since(events: List[Dict[str, Any]], since_timestamp: int) -> List[Dict[str, Any]]:
    """Keep events at or after since_timestamp; Directus cannot range-filter the string field."""
    since_dt = datetime.fromtimestamp(since_timestamp, tz=timezone.utc)
    return [event for event in events if _created_at(event) >= since_dt]


class HealthStatusUnavailable(RuntimeError):
    """The prior durable status could not be read; this is not empty history."""


class HealthEventMethods:
    """
    Methods for recording and querying health status change events.
    
    Health events are recorded when a service transitions between health states
    (e.g., healthy → unhealthy). This enables historical tracking and analysis
    of service availability and incident frequency.
    """
    
    def __init__(
        self, directus_service, reader: httpx.AsyncClient | None = None, writer: httpx.AsyncClient | None = None,
    ):
        """
        Initialize HealthEventMethods.
        
        Args:
            directus_service: The parent DirectusService instance
        """
        self.ds = directus_service
        self._reader = reader
        self._writer = writer

    @staticmethod
    async def _read_rust_events(
        reader: httpx.AsyncClient, path: str, params: dict[str, Any], limit: int,
    ) -> list[dict[str, Any]]:
        """Report a transport failure distinctly from an empty durable history."""
        try:
            response = await reader.get(f"{_RUST_HEALTH}/{path}", params=params)
            response.raise_for_status()
            events = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise HealthStatusUnavailable("Health event data unavailable") from error
        if not isinstance(events, list) or len(events) > limit or any(
            not isinstance(event, dict) for event in events
        ):
            raise HealthStatusUnavailable("Health event response was invalid")
        return events
    
    @staticmethod
    async def _write_rust_events(
        writer: httpx.AsyncClient, path: str, payload: dict[str, Any], result_key: str, limit: int,
    ) -> int:
        """Return the committed count or surface a failed write to the caller."""
        try:
            response = await writer.post(f"{_RUST_HEALTH}/{path}", json=payload)
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError) as error:
            raise HealthStatusUnavailable("Health event write unavailable") from error
        count = result.get(result_key) if isinstance(result, dict) else None
        if type(count) is not int or not 0 <= count <= limit:
            raise HealthStatusUnavailable("Health event write response was invalid")
        return count

    async def get_last_status(
        self,
        service_type: str,
        service_id: str
    ) -> Optional[Dict[str, Any]]:
        """
        Get the most recent health event for a service.
        
        This is used to determine the previous status when recording new events,
        ensuring we use the database as the source of truth (not cache).
        
        Args:
            service_type: Type of service ('provider', 'app', 'external')
            service_id: Service identifier (e.g., 'openrouter', 'ai', 'stripe')
        
        Returns:
            Dict with last event data (new_status, created_at) or None if no events exist
        """
        try:
            if self._reader is not None:
                events = await self._read_rust_events(
                    self._reader, "last", {"service_type": service_type, "service_id": service_id}, 1,
                )
            else:
                query_string = (
                    f'filter[service_type][_eq]={service_type}'
                    f'&filter[service_id][_eq]={service_id}'
                    f'&limit=1'
                    f'&sort=-created_at'
                    f'&fields=new_status,created_at'
                )
                url = f"{self.ds.base_url}/items/health_events?{query_string}"
                response = await self.ds._make_api_request("GET", url)
                if response.status_code != 200:
                    raise HealthStatusUnavailable(f"Prior health status unavailable (HTTP {response.status_code})")
                data = response.json()
                events = data.get("data") if isinstance(data, dict) else None
            if not isinstance(events, list) or len(events) > 1 or any(
                not isinstance(event, dict) or not isinstance(event.get("new_status"), str)
                for event in events
            ):
                raise HealthStatusUnavailable("Prior health status response was invalid")
            return events[0] if events else None
            
        except Exception as e:
            if isinstance(e, HealthStatusUnavailable):
                raise
            raise HealthStatusUnavailable("Prior health status read failed") from e

    async def record_health_event(
        self,
        service_type: str,
        service_id: str,
        previous_status: Optional[str],
        new_status: str,
        error_message: Optional[str] = None,
        response_time_ms: Optional[float] = None,
        duration_seconds: Optional[int] = None
    ) -> bool:
        """
        Record a health status change event.
        
        This should be called when a service's health status changes (e.g., healthy → unhealthy).
        Only status changes are recorded, not every health check - this keeps the event log efficient.
        
        Args:
            service_type: Type of service ('provider', 'app', 'external')
            service_id: Service identifier (e.g., 'openrouter', 'ai', 'stripe')
            previous_status: Previous status ('healthy', 'unhealthy', 'degraded') or None for first check
            new_status: New status ('healthy', 'unhealthy', 'degraded')
            error_message: Sanitized error message if new_status is unhealthy
            response_time_ms: Response time in milliseconds at time of status change
            duration_seconds: Duration of previous status in seconds (if known)
        
        Returns:
            True if event was recorded successfully, False otherwise
        """
        try:
            event_id = str(uuid.uuid4())
            created_at = datetime.now(timezone.utc).isoformat()
            
            payload = {
                "id": event_id,
                "service_type": service_type,
                "service_id": service_id,
                "previous_status": previous_status,
                "new_status": new_status,
                "error_message": error_message[:255] if error_message else None,  # Truncate to field length
                "response_time_ms": round(response_time_ms, 2) if response_time_ms else None,
                "duration_seconds": duration_seconds,
                "created_at": created_at
            }
            
            if self._writer is not None:
                result = await self._write_rust_events(self._writer, "append", payload, "inserted", 1)
                success = result == 1
            else:
                success, result = await self.ds.create_item("health_events", payload)
            
            if success:
                logger.info(
                    f"[HEALTH_EVENT] Recorded status change for {service_type}/{service_id}: "
                    f"{previous_status or 'initial'} → {new_status}"
                )
            else:
                logger.error(
                    f"[HEALTH_EVENT] Failed to record status change for {service_type}/{service_id}: {result}"
                )
            
            return success
            
        except Exception as e:
            logger.error(
                f"[HEALTH_EVENT] Error recording status change for {service_type}/{service_id}: {e}",
                exc_info=True
            )
            return False
    
    async def get_health_history(
        self,
        service_type: Optional[str] = None,
        service_id: Optional[str] = None,
        since_timestamp: Optional[int] = None,
        limit: int = 100
    ) -> List[Dict[str, Any]]:
        """
        Get health event history, optionally filtered by service type/id and time range.
        
        Args:
            service_type: Filter by service type ('provider', 'app', 'external')
            service_id: Filter by service identifier
            since_timestamp: Only include events after this Unix timestamp
            limit: Maximum number of events to return (default 100, max 1000)
        
        Returns:
            List of health events, sorted by created_at descending (newest first)
        """
        try:
            if self._reader is not None:
                limit = min(max(1, limit), 1000)
                params: dict[str, Any] = {"limit": limit}
                if service_type:
                    params["service_type"] = service_type
                if service_id:
                    params["service_id"] = service_id
                events = await self._read_rust_events(self._reader, "history", params, limit)
                return _events_since(events, since_timestamp) if since_timestamp else events

            # Build filter
            filters = []
            if service_type:
                filters.append(f'filter[service_type][_eq]={service_type}')
            if service_id:
                filters.append(f'filter[service_id][_eq]={service_id}')
            # created_at is a string field in Directus, which rejects _gte/_lt
            # (HTTP 400); the time bound is applied after the newest-first read.
            
            # Clamp limit
            limit = min(max(1, limit), 1000)
            
            # Build query string
            query_parts = [
                f'limit={limit}',
                'sort=-created_at',  # Newest first
                'fields=id,service_type,service_id,previous_status,new_status,error_message,response_time_ms,duration_seconds,created_at'
            ]
            query_parts.extend(filters)
            query_string = '&'.join(query_parts)
            
            url = f"{self.ds.base_url}/items/health_events?{query_string}"
            
            response = await self.ds._make_api_request("GET", url)
            
            if response.status_code == 200:
                data = response.json()
                events = data.get("data", [])
                if since_timestamp:
                    events = _events_since(events, since_timestamp)
                logger.debug(f"[HEALTH_EVENT] Retrieved {len(events)} health events")
                return events
            else:
                logger.error(f"[HEALTH_EVENT] Failed to get health history: {response.status_code}")
                return []
                
        except Exception as e:
            logger.error(f"[HEALTH_EVENT] Error getting health history: {e}", exc_info=True)
            return []
    
    async def get_incident_summary(
        self,
        since_timestamp: Optional[int] = None,
        service_type: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Get a summary of incidents (unhealthy events) for all services.
        
        Args:
            since_timestamp: Only include events after this Unix timestamp
            service_type: Filter by service type ('provider', 'app', 'external')
        
        Returns:
            Dict with incident counts per service and overall statistics
        """
        try:
            if self._reader is not None:
                params: dict[str, Any] = {"limit": 1000, "unhealthy_only": True}
                if service_type:
                    params["service_type"] = service_type
                try:
                    events = await self._read_rust_events(self._reader, "history", params, 1000)
                except HealthStatusUnavailable:
                    logger.warning("[HEALTH_EVENT] Rust incident summary read unavailable")
                    return {"error": "Failed to retrieve data"}
            else:
                query_parts = [
                    'limit=1000',
                    'sort=-created_at',
                    'fields=service_type,service_id,created_at,duration_seconds',
                    'filter[new_status][_eq]=unhealthy',
                ]
                if service_type:
                    query_parts.append(f'filter[service_type][_eq]={service_type}')
                query_string = '&'.join(query_parts)
                url = f"{self.ds.base_url}/items/health_events?{query_string}"
                response = await self.ds._make_api_request("GET", url)
                if response.status_code != 200:
                    logger.error(f"[HEALTH_EVENT] Failed to get incident summary: {response.status_code}")  # sensitive-logging: allow - constant text and status only
                    return {"error": "Failed to retrieve data"}
                data = response.json()
                events = data.get("data", [])
            if since_timestamp:
                events = _events_since(events, since_timestamp)
            
            # Aggregate by service
            services: Dict[str, Dict[str, Any]] = {}
            total_incidents = 0
            total_downtime_seconds = 0
            
            for event in events:
                service_key = f"{event['service_type']}/{event['service_id']}"
                
                if service_key not in services:
                    services[service_key] = {
                        "service_type": event['service_type'],
                        "service_id": event['service_id'],
                        "incident_count": 0,
                        "total_downtime_seconds": 0,
                        "last_incident": None
                    }
                
                services[service_key]["incident_count"] += 1
                total_incidents += 1
                
                if event.get("duration_seconds"):
                    services[service_key]["total_downtime_seconds"] += event["duration_seconds"]
                    total_downtime_seconds += event["duration_seconds"]
                
                # Track last incident (events are sorted newest first)
                if services[service_key]["last_incident"] is None:
                    services[service_key]["last_incident"] = event["created_at"]
            
            return {
                "total_incidents": total_incidents,
                "total_downtime_seconds": total_downtime_seconds,
                "services": list(services.values()),
                "since_timestamp": since_timestamp
            }
            
        except Exception as e:
            logger.error(f"[HEALTH_EVENT] Error getting incident summary: {e}", exc_info=True)
            return {"error": str(e)}
    
    async def cleanup_old_events(self, retention_days: int = 90) -> int:
        """
        Delete health events older than the retention period.
        
        Args:
            retention_days: Number of days to retain events (default 90)
        
        Returns:
            Number of events deleted, or -1 on error
        """
        try:
            from datetime import timedelta
            
            cutoff_dt = datetime.now(timezone.utc) - timedelta(days=retention_days)
            if self._writer is not None:
                candidates = await self._read_rust_events(self._writer, "oldest", {}, 1000)
                expired = [event for event in candidates if _created_at(event) < cutoff_dt]
                if not expired:
                    return 0
                return await self._write_rust_events(self._writer, "prune", {"rows": expired}, "deleted", len(expired))
            
            # First, get the IDs of events to delete: oldest first, bounded
            # here because Directus rejects _lt on the string created_at field.
            url = f"{self.ds.base_url}/items/health_events?sort=created_at&limit=1000&fields=id,created_at"
            
            response = await self.ds._make_api_request("GET", url)
            
            if response.status_code != 200:
                logger.error(f"[HEALTH_EVENT] Failed to query old events for cleanup: {response.status_code}")
                return -1
            
            data = response.json()
            events = [
                event for event in data.get("data", [])
                if _created_at(event) < cutoff_dt
            ]
            
            if not events:
                logger.info(f"[HEALTH_EVENT] No events older than {retention_days} days to clean up")
                return 0
            
            # Delete in batch
            event_ids = [event["id"] for event in events]
            success = await self.ds.bulk_delete_items("health_events", event_ids)
            
            if success:
                logger.info(f"[HEALTH_EVENT] Cleaned up {len(event_ids)} events older than {retention_days} days")
                return len(event_ids)
            else:
                logger.error("[HEALTH_EVENT] Failed to delete old events")
                return -1
                
        except Exception as e:
            logger.error(f"[HEALTH_EVENT] Error cleaning up old events: {e}", exc_info=True)
            return -1
