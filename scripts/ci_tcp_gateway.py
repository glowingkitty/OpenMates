"""Expose isolated container endpoints to the GitHub runner without app egress.

The gateway has no credentials or application behavior. It forwards raw TCP
between loopback-published ports and fixed API/CMS services on the internal
Docker network, retaining HTTP, streaming and WebSocket semantics unchanged.
Only the gateway joins the ingress bridge; application services remain internal.
See docs/architecture/isolated-github-tests.md.
"""

import os
import ipaddress
import re
import select
import socket
import sys
import socketserver
import threading

TARGETS = {8000: ("api", 8000), 8055: ("cms", 8055)}


# No external provider authority is currently permitted by CI.
PUBLIC_PROVIDER_HOSTS: frozenset[str] = frozenset()
# Real-inference runs (protected `real-inference` environment, TASK-5616): the
# only hosts the stack may reach, matching the dev-only keys seeded into its Vault.
REAL_INFERENCE_HOSTS: frozenset[str] = frozenset({
    "generativelanguage.googleapis.com",
    "api.mistral.ai",
    "api.search.brave.com",
    "api.typesafe.ai",
    "api.anthropic.com",
    # E2B control plane; each Project sandbox is reached at <port>-<id>.e2b.app.
    "api.e2b.app",
})
# A lane that may reach the E2B control plane may also reach the per-sandbox
# hosts of the Project sandboxes it creates with its own key: exactly
# "<port>-<sandbox id>.e2b.app", never another e2b.app name.
E2B_SANDBOX_HOST = re.compile(r"[0-9]{2,5}-[a-z0-9]{8,40}\.e2b\.app")
# The SDK reaches each sandbox's envd (commands, files) through this one shared
# host, which routes by a sandbox-id header; only the per-sandbox daemon port
# uses the name above.
E2B_ENVD_HOST = "sandbox.e2b.app"
CODEX_REAL_INFERENCE_HOSTS: frozenset[str] = frozenset({
    "api.inceptionlabs.ai",
    "api.typesafe.ai",
})
# Official-cloud billing journeys: test-mode (sandbox) provider APIs only. The
# card provider serves test and live mode from one host; only test-mode keys are
# ever seeded (see ci_environment.private_cloud_seed_values).
PRIVATE_CLOUD_HOSTS: frozenset[str] = frozenset({
    "api.stripe.com",
    "sandbox-b2b.revolut.com",
    "invoicing.co",
    "finance.business.openmates.org",
})
PROVIDER_PROXY_PORT = 3128
MAX_PROXY_HEADER = 16384


def relay(client, upstream):
    client.settimeout(60)
    upstream.settimeout(60)
    sockets = [client, upstream]
    while True:
        ready, _, _ = select.select(sockets, [], [], 60)
        if not ready:
            return
        for stream in ready:
            data = stream.recv(65536)
            if not data:
                return
            (upstream if stream is client else client).sendall(data)


def public_provider_target(line: bytes, allowed: frozenset[str] | None = None) -> str:
    """Only fixed HTTPS authorities; no general forward proxy."""
    allowed = PUBLIC_PROVIDER_HOSTS if allowed is None else allowed
    parts = line.decode("ascii").strip().split(" ")
    if len(parts) != 3 or parts[0] != "CONNECT" or parts[2] != "HTTP/1.1":
        raise ValueError("Only HTTPS CONNECT is supported")
    host, separator, port = parts[1].rpartition(":")
    sandbox_host = "api.e2b.app" in allowed and (
        host == E2B_ENVD_HOST or E2B_SANDBOX_HOST.fullmatch(host) is not None)
    if separator != ":" or port != "443" or (host not in allowed and not sandbox_host):
        raise ValueError("Provider destination is not approved")
    return host


def destination_class(line: bytes) -> str:
    """A loggable name for a CONNECT target: sandbox ids are reduced to their shape."""
    try:
        host = line.decode("ascii").strip().split(" ")[1].rpartition(":")[0]
    except (UnicodeError, IndexError):
        return "malformed"
    if E2B_SANDBOX_HOST.fullmatch(host):
        return "e2b-sandbox:" + host.split("-", 1)[0]
    if host.endswith(".e2b.app"):
        return "e2b-other:" + host.split(".", 1)[0].split("-", 1)[0] + "-*"
    return host if re.fullmatch(r"[a-z0-9.-]{1,253}", host) else "invalid"


def log_decision(line: bytes, result: str) -> None:
    print(f"provider-proxy destination={destination_class(line)} result={result}", file=sys.stderr, flush=True)


class ProviderProxy(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(10)
        line = b""
        try:
            line = self.rfile.readline(MAX_PROXY_HEADER + 1)
            host = public_provider_target(line, self.server.allowed_hosts)
            size = len(line)
            while True:
                header = self.rfile.readline(MAX_PROXY_HEADER + 1)
                size += len(header)
                if size > MAX_PROXY_HEADER or not header:
                    raise ValueError("Invalid CONNECT headers")
                if header == b"\r\n":
                    break
            # Resolve once, reject private/rebound answers, and connect to that
            # exact IP. End-to-end TLS/certificate validation stays with httpx.
            addresses = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
            if not addresses or any(not ipaddress.ip_address(a[4][0]).is_global for a in addresses):
                raise ValueError("Provider did not resolve to public addresses")
            address = (addresses[0][4][0], 443)
        except (ValueError, UnicodeError, OSError) as exc:
            log_decision(line, f"refused:{type(exc).__name__}:{str(exc)[:60]}")
            self.wfile.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            return
        try:
            upstream = socket.create_connection(address, timeout=10)
        except OSError as exc:
            log_decision(line, f"upstream_failed:{type(exc).__name__}")
            self.wfile.write(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n")
            return
        log_decision(line, "allowed")
        with upstream:
            self.wfile.write(b"HTTP/1.1 200 Connection Established\r\n\r\n")
            self.wfile.flush()
            relay(self.request, upstream)


class Forwarder(socketserver.BaseRequestHandler):
    def handle(self):
        with socket.create_connection(TARGETS[self.server.server_address[1]], timeout=10) as upstream:
            relay(self.request, upstream)



# The voice lane answers with the `simple` test-model tier on the Anthropic API;
# the voice engine cases also ask the default call model at OpenAI.
CODEX_WEB_VOICE_HOSTS = frozenset({"api.typesafe.ai", "api.anthropic.com", "api.mistral.ai",
                                   "api.elevenlabs.io", "tts.eu.assemblyai.com", "api.openai.com"})


class Gateway(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    allowed_hosts: frozenset[str] | None = None  # None: the replay list


def provider_proxy_hosts(environ) -> frozenset[str] | None:
    """Select one built-in egress policy. None disables the proxy."""
    real_inference = environ.get("OPENMATES_CI_REAL_INFERENCE_PROXY", "")
    public_provider = environ.get("OPENMATES_CI_PUBLIC_PROVIDER_PROXY") == "1"
    private_cloud = environ.get("OPENMATES_CI_PRIVATE_CLOUD_PROXY") == "1"
    if private_cloud:
        if real_inference == "1" and not public_provider:
            # The one release journey that is both billing and live inference
            # (usage breakdown): sandbox payment hosts plus the keyed providers.
            return PRIVATE_CLOUD_HOSTS | REAL_INFERENCE_HOSTS
        if real_inference or public_provider:
            raise RuntimeError("Private-cloud provider proxy never shares a run")
        return PRIVATE_CLOUD_HOSTS
    if real_inference and public_provider:
        raise RuntimeError("Real-inference and replay provider proxies never share a run")
    if real_inference == "codex":
        return CODEX_REAL_INFERENCE_HOSTS
    if real_inference == "codex-web-voice":
        return CODEX_WEB_VOICE_HOSTS
    if real_inference == "1":
        return REAL_INFERENCE_HOSTS
    if real_inference:
        raise RuntimeError("Unknown real-inference provider proxy policy")
    return PUBLIC_PROVIDER_HOSTS if public_provider else None


if __name__ == "__main__":
    if os.environ.get("OPENMATES_CI_GATEWAY") != "github-isolated":
        raise RuntimeError("Gateway is only supported inside the isolated CI profile")
    if os.environ.get("OPENMATES_CI_MAIL_CAPTURE") == "1":
        TARGETS[8025] = ("mailpit", 8025)
    if os.environ.get("OPENMATES_CI_DATA_LAYER_GATEWAY") == "1":
        # Rust data layer runs stop Directus; harness fixtures use the data layer.
        TARGETS[8073] = ("data-layer", 8073)
    servers = [Gateway(("0.0.0.0", port), Forwarder) for port in TARGETS]
    allowed_hosts = provider_proxy_hosts(os.environ)
    if allowed_hosts is not None:
        proxy = Gateway(("0.0.0.0", PROVIDER_PROXY_PORT), ProviderProxy)
        proxy.allowed_hosts = allowed_hosts
        servers.append(proxy)
    for server in servers:
        threading.Thread(target=server.serve_forever, daemon=True).start()
    threading.Event().wait()
