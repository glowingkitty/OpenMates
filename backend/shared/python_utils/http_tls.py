"""One default TLS context per process for short-lived httpx clients.

`httpx.AsyncClient()` builds a new TLS context and loads the CA bundle each time
it is created: about 100 ms of CPU on the event loop (seen by the loop stall
watch on every Jev check of a Project edit). This builds that same context once,
with httpx's own defaults (certificate verification on, `SSL_CERT_FILE` and
`SSL_CERT_DIR` honored as with `trust_env=True`), and hands it to each client.
"""

from functools import lru_cache
import ssl

import httpx


@lru_cache(maxsize=1)
def default_tls_context() -> ssl.SSLContext:
    """The context a default `httpx.AsyncClient()` would build, built once."""
    return httpx.create_ssl_context(verify=True, trust_env=True)
