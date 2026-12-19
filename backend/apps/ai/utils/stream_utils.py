# backend/apps/ai/utils/stream_utils.py
# Utilities for processing and handling LLM response streams.

import logging
import re
import time
from typing import AsyncIterator

from backend.apps.ai.utils.pseudo_tool_call import SuppressedToolCallMarkup
logger = logging.getLogger(__name__)
# set logger to to DEBUG level for detailed output
# logger.setLevel(logging.DEBUG)

# Fence languages whose code embed is drawn while it is still being written.
# Their blocks are released in complete lines instead of one closed block.
PROGRESSIVE_CODE_LANGUAGES = frozenset({"svg", "html"})
# Minimum seconds between two partial releases of one progressive block.
PROGRESSIVE_CODE_RELEASE_INTERVAL = 0.2


def _fence_language(fence_line: str) -> str:
    """Return the lower-case language of an opening fence line (```lang:file)."""
    return re.split(r"[:\s]", fence_line.strip()[3:].strip(), maxsplit=1)[0].lower()


def _scan_code_block_close(buffer: str, pos: int, depth: int) -> tuple[int | None, int, int]:
    """Find where an open code block ends, scanning complete lines from ``pos``.

    A model writing a Markdown file (a README) as a code block puts its own
    examples inside it: an inner ```lang line opens a nested level and a bare
    ``` line closes the innermost one. The block ends at the bare fence line
    that closes level zero. Returns (index just past that fence, or None, the
    next line start to scan, the nesting depth there).
    """
    while True:
        line_end = buffer.find("\n", pos)
        if line_end == -1:
            return None, pos, depth
        stripped = buffer[pos:line_end].strip()
        if stripped.startswith("```"):
            info = stripped.lstrip("`").strip()
            if not info:
                if depth == 0:
                    return buffer.index("```", pos) + len(stripped), pos, 0
                depth -= 1
            elif not stripped.startswith("````"):
                depth += 1
        elif depth == 0 and stripped.endswith("```"):
            # A closing fence glued to the last code line (`}```), as models sometimes write it.
            return buffer.rindex("```", pos, line_end) + 3, pos, 0
        pos = line_end + 1


async def aggregate_paragraphs(
    raw_chunk_stream: AsyncIterator,
    *,
    early_prose: bool = False,
    progressive_code_languages: frozenset[str] = frozenset(),
    progressive_code_interval: float = PROGRESSIVE_CODE_RELEASE_INTERVAL,
) -> AsyncIterator:
    """
    Asynchronously aggregates text chunks from a stream into paragraphs,
    while passing through any non-string objects (like billing/usage data).

    Paragraphs are primarily delimited by double newlines ('\n\n').
    Additionally, markdown code blocks (``` ... ```) are treated as distinct paragraphs.
    It yields each complete paragraph/code block as it's formed.
    Any remaining buffered text is yielded at the end of the stream. When
    early_prose is enabled, the first ordinary text is released as soon as its
    suffix cannot become a paragraph separator, code fence, or tool-call XML
    marker. Later text retains paragraph boundaries for downstream line parsers.
    Complete and incomplete tool-call XML is withheld in this mode; it is
    yielded as a SuppressedToolCallMarkup object, never as text, so the caller
    can recognize a turn that only wrote a pseudo tool call.
    The default retains the paragraph contract for other callers.

    A code block whose fence language is in progressive_code_languages is not
    held until its closing fence: its complete lines are released at most once
    per progressive_code_interval seconds, the opening fence line first and the
    closing fence in the last piece. A trailing partial line is always held, so
    a closing fence is never split across two pieces.

    Args:
        raw_chunk_stream: An asynchronous iterator yielding text chunks (strings)
                          or other data objects.

    Yields:
        AsyncIterator: An asynchronous iterator yielding complete paragraphs,
                       code blocks, or the original non-string objects.
    """
    buffer = ""
    in_code_block = False
    code_block_delimiter = "```"
    paragraph_separator = "\n\n"
    tool_call_open = "<tool_call>"
    tool_call_close = "</tool_call>"
    in_tool_call = False
    tool_call_text = ""
    max_tool_call_text = 4096
    early_release_done = False
    early_prose_min_chars = 8
    # None until the opening fence line of the current code block is complete.
    code_lines_progressive: bool | None = None
    # False once part of the current block was released: the buffer then no
    # longer starts with the opening fence, so a leading fence is the closing one.
    opening_fence_buffered = False
    last_code_release = 0.0
    # Line scan of the open code block: next line start and nested fence depth.
    fence_scan_pos = 0
    fence_depth = 0

    def held_marker_suffix(value: str) -> int:
        """Keep only suffixes that may complete a special opening token."""
        lowered = value.lower()
        markers = (
            paragraph_separator, code_block_delimiter, tool_call_open,
            "[error", "{thought}",
        )
        return max(
            (length for marker in markers for length in range(1, len(marker))
             if lowered.endswith(marker[:length])),
            default=0,
        )

    try:
        # Constants for buffer management
        MAX_BUFFER_SIZE = 32 * 1024  # Max buffer size before forced yield (e.g., 32KB)
        SCAN_PREFIX_LENGTH = 8 * 1024 # Scan only the beginning of the buffer (e.g., 8KB)
                                      # Must be smaller than MAX_BUFFER_SIZE

        async for chunk in raw_chunk_stream:
            # Pass non-string objects (like usage data) through immediately.
            if not isinstance(chunk, str):
                yield chunk
                continue

            logger.debug(f"Stream chunk received (length={len(chunk)})")
            buffer += chunk

            processed_in_outer_loop = True
            while processed_in_outer_loop: # Keep processing buffer as long as changes are made
                processed_in_outer_loop = False

                if in_tool_call:
                    # The consumer's per-chunk XML stripper cannot recognize a
                    # split block. Suppress it here before any text is published.
                    end_tool_call_idx = buffer.lower().find(tool_call_close)
                    if end_tool_call_idx != -1:
                        end = end_tool_call_idx + len(tool_call_close)
                        tool_call_text = (tool_call_text + buffer[:end])[:max_tool_call_text]
                        yield SuppressedToolCallMarkup(tool_call_text)
                        tool_call_text = ""
                        buffer = buffer[end:]
                        in_tool_call = False
                        processed_in_outer_loop = True
                    else:
                        if len(buffer) > MAX_BUFFER_SIZE:
                            # Keep only a possible prefix of the closing tag.
                            keep = len(tool_call_close) - 1
                            tool_call_text = (tool_call_text + buffer[:-keep])[:max_tool_call_text]
                            buffer = buffer[-keep:]
                        break
                elif in_code_block:
                    # Look for closing code block delimiter
                    # Scan the whole buffer for closing delimiter as code blocks can be long
                    # When the buffered block still starts with its opening fence, skip
                    # that delimiter so it cannot be mistaken for the closing fence.
                    if opening_fence_buffered and buffer.startswith(code_block_delimiter) and fence_scan_pos == 0:
                        opener_end = buffer.find("\n")
                        fence_scan_pos = opener_end + 1 if opener_end != -1 else 0
                    end_code_block_idx = None
                    if fence_scan_pos or not (opening_fence_buffered and buffer.startswith(code_block_delimiter)):
                        end_code_block_idx, fence_scan_pos, fence_depth = _scan_code_block_close(
                            buffer, fence_scan_pos, fence_depth,
                        )
                    if end_code_block_idx is not None:
                        # Code block ends. Yield the whole block including delimiters.
                        yield buffer[:end_code_block_idx]
                        buffer = buffer[end_code_block_idx:]
                        fence_scan_pos = 0
                        fence_depth = 0
                        in_code_block = False
                        code_lines_progressive = None
                        processed_in_outer_loop = True
                    elif progressive_code_languages and (
                        code_lines_progressive
                        or (code_lines_progressive is None and "\n" in buffer)
                    ):
                        if code_lines_progressive is None:
                            code_lines_progressive = (
                                _fence_language(buffer[:buffer.find("\n")]) in progressive_code_languages
                            )
                            if not code_lines_progressive:
                                break
                            last_code_release = 0.0
                        release_end = buffer.rfind("\n") + 1
                        now = time.monotonic()
                        if release_end and now - last_code_release >= progressive_code_interval:
                            yield buffer[:release_end]
                            buffer = buffer[release_end:]
                            fence_scan_pos = max(fence_scan_pos - release_end, 0)
                            last_code_release = now
                            opening_fence_buffered = False
                        break
                    elif len(buffer) > MAX_BUFFER_SIZE:
                        # Code block is too long without a closing delimiter, force yield part of it
                        # Try to break on a newline for cleaner output
                        forced_yield_len = MAX_BUFFER_SIZE - len(code_block_delimiter) # Leave space for potential delimiter later
                        last_newline = buffer.rfind('\n', 0, forced_yield_len)
                        released = last_newline + 1 if last_newline > 0 else forced_yield_len
                        yield buffer[:released]
                        buffer = buffer[released:]
                        fence_scan_pos = max(fence_scan_pos - released, 0)
                        opening_fence_buffered = False
                        logger.warning(f"Forced yield from within a long code block. Current buffer size: {len(buffer)}")
                        processed_in_outer_loop = True # Buffer was modified
                    else:
                        # Code block not yet closed, and buffer not too large, need more data
                        break # Break inner while, wait for next chunk
                else: # Not in a code block
                    # Scan a prefix of the buffer for separators
                    # The fast path must inspect the entire provider chunk: a
                    # fence later in a large chunk must never be released as prose.
                    scan_area = buffer if early_prose else buffer[:SCAN_PREFIX_LENGTH]
                    para_sep_idx = scan_area.find(paragraph_separator)
                    code_block_start_idx = scan_area.find(code_block_delimiter)
                    tool_call_start_idx = (
                        scan_area.lower().find(tool_call_open) if early_prose else -1
                    )

                    if tool_call_start_idx != -1 and all(
                        idx == -1 or tool_call_start_idx < idx
                        for idx in (para_sep_idx, code_block_start_idx)
                    ):
                        if tool_call_start_idx > 0:
                            yield buffer[:tool_call_start_idx]
                        buffer = buffer[tool_call_start_idx:]
                        in_tool_call = True
                        processed_in_outer_loop = True

                    # Determine which separator comes first, if any, within the scan_area
                    elif para_sep_idx != -1 and (code_block_start_idx == -1 or para_sep_idx < code_block_start_idx):
                        # Paragraph separator is next
                        paragraph = buffer[:para_sep_idx + len(paragraph_separator)]
                        yield paragraph
                        buffer = buffer[para_sep_idx + len(paragraph_separator):]
                        processed_in_outer_loop = True
                    elif code_block_start_idx != -1:
                        # Code block start is next (or only one found in scan_area)
                        if code_block_start_idx > 0:
                            # Yield text before the code block
                            yield buffer[:code_block_start_idx]
                        buffer = buffer[code_block_start_idx:] # Buffer now starts with ```
                        in_code_block = True # Enter code block state
                        opening_fence_buffered = True
                        fence_scan_pos = 0
                        fence_depth = 0
                        processed_in_outer_loop = True
                    else:
                        # No separators found in the scan_area
                        if early_prose and any(
                            buffer.lstrip().startswith(marker)
                            or marker.startswith(buffer.lstrip())
                            for marker in ("[ERROR", "{thought}")
                        ):
                            # The consumer recognizes these only at the start
                            # of a chunk; do not fragment a private error or
                            # leaked-reasoning marker before it sees it.
                            break
                        if early_prose and not early_release_done and (
                            not buffer.lstrip() or buffer.lstrip()[0] in "|-0123456789{<["
                        ):
                            # Table and numeric/garbled content needs the
                            # consumer's complete-line and chunk checks. JSON
                            # and markup openings stay whole so a pseudo tool
                            # call can be recognized before publication.
                            break
                        if early_prose and not early_release_done:
                            safe_len = len(buffer) - held_marker_suffix(buffer)
                            if safe_len >= early_prose_min_chars:
                                yield buffer[:safe_len]
                                buffer = buffer[safe_len:]
                                early_release_done = True
                        elif len(buffer) > MAX_BUFFER_SIZE:
                            # Buffer is too large without a separator, force yield part of it
                            # Try to break on a newline for cleaner output
                            forced_yield_len = SCAN_PREFIX_LENGTH # Yield up to where we scanned
                            last_newline = buffer.rfind('\n', 0, forced_yield_len)
                            if last_newline != -1 and last_newline > 0:
                                yield buffer[:last_newline + 1]
                                buffer = buffer[last_newline + 1:]
                            else: # No newline found, yield fixed size
                                yield buffer[:forced_yield_len]
                                buffer = buffer[forced_yield_len:]
                            logger.warning(f"Forced yield due to large buffer without separators. Current buffer size: {len(buffer)}")
                            processed_in_outer_loop = True # Buffer was modified
                        else:
                            # No separator in scan_area, buffer not yet too large, need more chunks
                            break # Break inner while, wait for next chunk
        
        # Yield any remaining text in the buffer after the stream ends
        if in_tool_call:
            yield SuppressedToolCallMarkup((tool_call_text + buffer)[:max_tool_call_text])
        elif buffer:
            if in_code_block and not buffer.rstrip().endswith(code_block_delimiter):
                logger.warning(f"Stream ended with an unterminated code block. Yielding remaining buffer. Size: {len(buffer)}")
            yield buffer
            
    except Exception as e:
        # Local import: main_processor imports this module.
        from backend.apps.ai.processing.main_processor import AuthenticatedReservationLimitError
        if isinstance(e, AuthenticatedReservationLimitError):
            # Expected product outcome (user out of credits); the consumer maps it.
            logger.warning("Paragraph aggregation stopped: %s", e)
            raise
        logger.error(f"Error during paragraph aggregation from stream: {e}", exc_info=True)
        # It's important to re-raise or handle appropriately so the caller knows.
        # For example, the caller might need to clean up resources or log the failure.
        raise # Re-raise the exception to be caught by the Celery task or other calling code.

if __name__ == '__main__':
    import asyncio

    async def mock_raw_stream_with_code() -> AsyncIterator[str]:
        yield "This is some introductory text.\n\n"
        yield "```python\n"
        yield "def hello():\n"
        yield "    print('Hello, world!')\n"
        yield "```\n\n"
        yield "This is some text after the code block."
        yield " It continues on the same logical paragraph."
        yield "\n\nAnother paragraph entirely.\n"
        yield "And a final fragment."
        yield "\n```javascript\nconsole.log('Streaming code');\n" # Unterminated code block
        yield "let x = 10;\n"


    async def test_aggregation():
        logger.info("Testing paragraph aggregation with code blocks:")
        paragraph_num = 1
        try:
            async for paragraph in aggregate_paragraphs(mock_raw_stream_with_code()):
                logger.info(f"--- Yielded Block {paragraph_num} ---")
                logger.info(f"{paragraph}") # No extra quotes to see exact output
                logger.info("-------------------------")
                paragraph_num += 1
        except Exception as e:
            logger.error(f"Test aggregation failed: {e}", exc_info=True)

    logging.basicConfig(level=logging.INFO)
    asyncio.run(test_aggregation())
