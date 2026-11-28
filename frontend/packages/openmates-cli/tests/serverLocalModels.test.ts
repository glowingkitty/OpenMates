// contract-test-file: tooling
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { LOCAL_MODEL_RUNTIME_DEFAULTS, hostProbeUrl, normalizeRuntimeKey } from "../src/server.ts";

describe("local model runtime presets", () => {
  it("ships presets for every supported local runtime with their default ports", () => {
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS.ollama.baseUrl, "http://host.docker.internal:11434/v1");
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS["lm-studio"].baseUrl, "http://host.docker.internal:1234/v1");
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS["llama-cpp"].baseUrl, "http://host.docker.internal:8080/v1");
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS["llama-cpp"].serverId, "llama_cpp");
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS.vllm.baseUrl, "http://host.docker.internal:8100/v1");
    assert.equal(LOCAL_MODEL_RUNTIME_DEFAULTS.vllm.serverId, "vllm");
  });

  it("normalizes runtime aliases", () => {
    assert.equal(normalizeRuntimeKey("llama.cpp"), "llama-cpp");
    assert.equal(normalizeRuntimeKey("llama_cpp"), "llama-cpp");
    assert.equal(normalizeRuntimeKey("llama-server"), "llama-cpp");
    assert.equal(normalizeRuntimeKey("VLLM"), "vllm");
    assert.equal(normalizeRuntimeKey("lmstudio"), "lm-studio");
    assert.equal(normalizeRuntimeKey("anything-else"), "custom");
  });

  it("probes the host through loopback while keeping other hosts untouched", () => {
    assert.equal(hostProbeUrl("http://host.docker.internal:11434/v1/"), "http://127.0.0.1:11434/v1");
    assert.equal(hostProbeUrl("https://gpu-box.lan:8000/v1"), "https://gpu-box.lan:8000/v1");
  });
});
