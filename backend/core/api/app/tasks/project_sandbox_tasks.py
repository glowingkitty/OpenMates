"""Hydrate active Project sandboxes and checkpoint idle sandboxes before cleanup."""

import asyncio

from backend.core.api.app.services.project_sandbox_service import ProjectSandboxService, reap_project_sandboxes
from backend.core.api.app.tasks.base_task import BaseServiceTask
from backend.core.api.app.tasks.celery_config import app


async def run_reaper(task: BaseServiceTask) -> dict:
    try:
        await task.initialize_services()
        return await reap_project_sandboxes(task.cache_service, secrets_manager=task.secrets_manager,
                                            s3_service=task.s3_service)
    finally:
        await task.cleanup_services()


@app.task(name="project_sandbox.reap", base=BaseServiceTask, bind=True)
def reap(self: BaseServiceTask) -> dict:
    return asyncio.run(run_reaper(self))


@app.task(name="project_sandbox.hydrate_remaining", base=BaseServiceTask, bind=True,
          ignore_result=True, time_limit=110, soft_time_limit=100)
def hydrate_remaining(self: BaseServiceTask, *, user_id: str, chat_id: str, project_id: str,
                      sandbox_id: str, activation_id: str) -> None:
    """Fetch remaining bodies in the background after a scoped file operation."""
    async def hydrate():
        try:
            await self.initialize_services()
            service = ProjectSandboxService(self.cache_service, self.directus_service,
                                            secrets_manager=self.secrets_manager, s3_service=self.s3_service)
            await service.hydrate_remaining(user_id=user_id, chat_id=chat_id, project_id=project_id,
                                            sandbox_id=sandbox_id, activation_id=activation_id)
        finally:
            await self.cleanup_services()

    asyncio.run(hydrate())
