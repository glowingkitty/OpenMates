"""A file block that contains its own code examples (a README) streams as one block."""

from __future__ import annotations

import asyncio

from backend.apps.ai.utils.stream_utils import aggregate_paragraphs

README = (
    "Intro.\n\n```markdown:web-app/README.md\n# App\n\nRun:\n\n```sh\nnode --test test/\n```\n\n"
    "The tests use node:test.\n```\n\nDone."
)


def _chunks(text: str, size: int, **kwargs) -> list[str]:
    async def raw():
        for start in range(0, len(text), size):
            yield text[start:start + size]

    async def collect():
        return [chunk async for chunk in aggregate_paragraphs(raw(), **kwargs)]

    return asyncio.run(collect())


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_inner_example_fences_stay_inside_the_file_block() -> None:
    for size in (1, 3, 7, 1000):
        chunks = _chunks(README, size)
        blocks = [chunk for chunk in chunks if chunk.startswith("```markdown")]
        assert len(blocks) == 1 and blocks[0].endswith("The tests use node:test.\n```"), size
        assert "".join(chunks) == README


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_plain_and_progressive_blocks_still_close_at_their_fence() -> None:
    assert _chunks("a\n\n```js\nx()\n```\n\nb", 1000)[1] == "```js\nx()\n```"
    svg = "Here:\n\n```svg:l.svg\n<svg>\n<rect/>\n</svg>\n```\n\nDone."
    chunks = _chunks(svg, 4, progressive_code_languages=frozenset({"svg"}), progressive_code_interval=0)
    assert "".join(chunks) == svg and "\n\nDone." in "".join(chunks[-2:])
