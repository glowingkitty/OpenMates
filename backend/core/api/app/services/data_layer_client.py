"""Connections for independently scoped private Rust data workloads."""

import os
import re

import httpx


def create_client(switch: str, credential: str) -> httpx.AsyncClient | None:
    """Keep the legacy data path when this workload's Rust switch is disabled."""
    backend = os.getenv(switch, "directus")
    if backend == "directus":
        return None
    if backend != "rust":
        raise ValueError(f"Invalid value for {switch}")

    url = os.getenv("OPENMATES_DATA_URL")
    token = os.getenv(credential, "")
    if not url or not re.fullmatch(r"[a-fA-F0-9]{64}", token):
        raise ValueError(f"Rust data access requires a service URL and {credential}")
    service_url = httpx.URL(url)
    if (
        service_url.scheme not in {"http", "https"} or not service_url.host
        or service_url.userinfo or service_url.query or service_url.fragment
        or service_url.path != "/"
    ):
        raise ValueError("Rust data access requires a bare internal service origin")
    return httpx.AsyncClient(
        base_url=service_url,
        headers={"Authorization": f"Bearer {token}"},
        timeout=6.0,
        trust_env=False,
    )
