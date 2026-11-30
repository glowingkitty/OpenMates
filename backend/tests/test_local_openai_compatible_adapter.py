"""Exercise the local OpenAI-compatible adapter against a real fake HTTP server."""

# contract-test-file: infrastructure
import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

pytest.importorskip("openai")

from backend.apps.ai.llm_providers import local_openai_compatible as local

TOOL = {"type": "function", "function": {"name": "lookup", "description": "d", "parameters": {"type": "object", "properties": {}}}}
requests: list = []


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests.append({"auth": self.headers.get("Authorization"), "body": body})
        if not body.get("stream"):
            payload = {"id": "r1", "object": "chat.completion", "created": 1, "model": "m",
                       "choices": [{"index": 0, "message": {"role": "assistant", "content": "3"}, "finish_reason": "stop"}],
                       "usage": {"prompt_tokens": 5, "completion_tokens": 1, "total_tokens": 6}}
            data = json.dumps(payload).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        # vLLM / llama.cpp style: id and name only in the first delta, then index-only argument fragments.
        deltas = [
            {"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "lookup", "arguments": ""}}]},
            {"tool_calls": [{"index": 0, "function": {"arguments": "{\"q\":"}}]},
            {"tool_calls": [{"index": 0, "function": {"arguments": "\"x\"}"}}]},
        ]
        chunks = [{"id": "r2", "choices": [{"index": 0, "delta": d, "finish_reason": None}]} for d in deltas]
        chunks.append({"choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]})
        chunks.append({"choices": [], "usage": {"prompt_tokens": 7, "completion_tokens": 3, "total_tokens": 10}})
        out = "".join("data: " + json.dumps(c) + "\n\n" for c in chunks) + "data: [DONE]\n\n"
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        self.wfile.write(out.encode())


@pytest.fixture
def server():
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    requests.clear()
    yield f"http://127.0.0.1:{httpd.server_port}/v1"
    httpd.shutdown()


def _configure(monkeypatch, base_url, supports_tools=True, **extra):
    monkeypatch.setattr(
        local, "_find_server_config",
        lambda server_id, model_id: {"base_url": base_url, "api_key": "secret", "supports_tools": supports_tools, **extra},
    )


@pytest.mark.parametrize("server_id,fn,port", [
    ("llama_cpp", local.invoke_llama_cpp_chat_completions, 8080),
    ("vllm", local.invoke_vllm_chat_completions, 8100),
])
def test_new_presets_default_to_host_docker_internal(monkeypatch, server_id, fn, port):
    monkeypatch.setattr(local, "_find_server_config", lambda *a: {})
    settings = local._resolve_server_settings(server_id, "m")
    assert settings["base_url"] == f"http://host.docker.internal:{port}/v1"
    assert callable(fn)


def test_timeout_is_configurable_with_slow_cpu_default(monkeypatch):
    monkeypatch.setattr(local, "_find_server_config", lambda *a: {"base_url": "http://x/v1"})
    assert local._resolve_server_settings("ollama", "m")["timeout_seconds"] == 600.0
    monkeypatch.setattr(local, "_find_server_config", lambda *a: {"base_url": "http://x/v1", "timeout_seconds": 1800})
    assert local._resolve_server_settings("ollama", "m")["timeout_seconds"] == 1800.0


def test_non_streaming_sends_api_key_and_drops_tools_when_unsupported(monkeypatch, server):
    _configure(monkeypatch, server, supports_tools=False)
    result = asyncio.run(local.invoke_vllm_chat_completions(
        task_id="t", model_id="m", messages=[{"role": "user", "content": "1+2?"}], tools=[TOOL]))
    assert result.success and result.direct_message_content == "3"
    assert requests[0]["auth"] == "Bearer secret"
    assert "tools" not in requests[0]["body"]


def test_streaming_assembles_fragmented_tool_call(monkeypatch, server):
    _configure(monkeypatch, server, supports_tools=True)

    async def run():
        stream = await local.invoke_llama_cpp_chat_completions(
            task_id="t", model_id="m", messages=[{"role": "user", "content": "hi"}], tools=[TOOL], stream=True)
        return [item async for item in stream]

    items = asyncio.run(run())
    calls = [i for i in items if isinstance(i, local.ParsedOpenAIToolCall)]
    assert len(calls) == 1
    assert calls[0].tool_call_id == "call_1"
    assert calls[0].function_arguments_parsed == {"q": "x"}
    assert requests[0]["body"]["tools"]


def test_unreachable_endpoint_gives_actionable_error(monkeypatch):
    _configure(monkeypatch, "http://127.0.0.1:9/v1")
    result = asyncio.run(local.invoke_ollama_chat_completions(
        task_id="t", model_id="m", messages=[{"role": "user", "content": "hi"}]))
    assert not result.success
    assert "Cannot reach" in result.error_message and "host.docker.internal" in result.error_message
