"""Cloud Project video publication retains only encrypted output and a scoped record."""

import base64
import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.services import project_media_writeback as media
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError


# contract-test: supporting surface=rest_api assertions=projects.sandbox.write-back,projects.files.no-server-decryption-authority
@pytest.mark.asyncio
@pytest.mark.parametrize("committed", [True, False])
async def test_video_loads_only_requested_sources_and_publishes_only_ciphertext(monkeypatch, committed):
    encrypted = bytes(range(58))
    output_path = "edits/combined.mp4"
    owner, chat, project = "owner", "chat", "project"
    embed_id = "5a1a3071-6a1a-5e1b-8b10-a81fe6e5124c"
    requested = []

    async def load_project_media(**arguments):
        requested.append(arguments["path"])
        return {"media": {"type": "video", "state": "loaded"}}

    async def call(endpoint, body, timeout):
        assert endpoint == "/v1/video-edit" and timeout == 255
        assert [clip["path"] for clip in body["clips"]] == ["a.mp4", "b.mp4"]
        assert body["output_path"] == output_path
        assert output_path not in body["object_key"]
        return {"size_bytes": 30, "duration_seconds": 4.2, "ciphertext": base64.b64encode(encrypted).decode(),
                "revision": {"kind": "create", "path": output_path, "transaction": {
                    "operation_id": body["operation_id"], "expected_revision": 0, "embed_id": embed_id,
                    "head": {"encrypted_content": "only-encrypted-head"}, "proposal_digest": "a" * 64,
                }}}

    async def store(bucket, key, content, mime, *, region):
        assert content == encrypted and mime == "application/octet-stream"
        assert region == "nbg1" and bucket == "chatfiles"
        assert key.startswith(f"project-outputs/{hashlib.sha256(owner.encode()).hexdigest()}/")
        return {"region": region}

    async def commit(transaction, *, user_id):
        assert user_id == owner and transaction["head"] == {"encrypted_content": "only-encrypted-head"}
        assert transaction["sandbox_media"]["ciphertext_sha256"] == hashlib.sha256(encrypted).hexdigest()
        assert "ciphertext" not in transaction and "aes_key" not in transaction["sandbox_media"]
        return {"status": "committed" if committed else "conflict", "current_revision": 1}

    auth = SimpleNamespace(_current_write_decision=AsyncMock(return_value={"write_mode": "apply_and_show"}))
    after_commit = AsyncMock()
    authorize = AsyncMock()
    storage = SimpleNamespace(
        environment="development", region_name="nbg1", upload_file=store,
        get_s3_url=lambda bucket, key, region: f"https://nbg1.your-objectstorage.com/{bucket}/{key}",
        delete_file=AsyncMock(),
    )
    monkeypatch.setattr(media, "ProjectWriteAuthorizationService", lambda *args: auth)
    monkeypatch.setattr(media, "EmbedVersionTransactionService",
                        lambda directus: SimpleNamespace(commit_sandbox_revision=commit))
    monkeypatch.setattr(media, "load_project_media", load_project_media)
    monkeypatch.setattr(media, "_authorize", authorize)
    monkeypatch.setattr(media, "_after_commit", after_commit)
    run = media.edit_project_video(
        handle=SimpleNamespace(client=SimpleNamespace(call=call)), directus=object(), cache=object(),
        arguments={"output_path": output_path, "clips": [{"path": "a.mp4"}, {"path": "b.mp4"}]},
        user_id=owner, chat_id=chat, project_id=project, team_id=None,
        secrets_manager=object(), storage=storage,
    )
    if committed:
        assert await run == {"path": output_path, "embed_id": embed_id, "size_bytes": 30, "duration_seconds": 4.2}
        after_commit.assert_awaited_once()
        storage.delete_file.assert_not_awaited()
    else:
        with pytest.raises(ProjectSandboxError, match="video_output_path_conflict"):
            await run
        after_commit.assert_not_awaited()
        storage.delete_file.assert_awaited_once()
    assert requested == ["a.mp4", "b.mp4"]
    authorize.assert_awaited_once()
