# Python

<picture><source media="(prefers-color-scheme: dark)" srcset="../images/pages/dev-python-dark.webp"><img width="164" alt="Python" src="../images/pages/dev-python-light.webp"></picture>

The same functions, written the Python way.

```bash
pip install openmates
```

```python
from openmates import OpenMates

om = OpenMates()
result = om.apps.web.search({
  "requests": [{"query": "solar energy"}]
})
```

## Your key <!-- secret -->

It is read from `OPENMATES_API_KEY`.

## All functions <!-- text -->

A complete list, made from the code: [SDK reference](../user-guide/developers/sdk-reference.md)

## In the code <!-- github -->

- [What must be true](../../specifications/architecture/app-skill-execution/specification.yml)
- [The Python SDK](../../packages/openmates-python)

Last checked against the code: 26 December 2026
