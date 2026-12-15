"""Compiled, cached patterns for explicit skill mentions in user text.

The preprocessor checks the latest user text against one pattern per visible
skill alias on every turn. There are more aliases than the `re` module's own
cache holds (512 entries), so without this cache every turn recompiled all of
them on the worker's event loop (~200 ms per turn, seen by the loop stall
watch). The patterns depend only on the alias text, so caching them changes
no match.
"""

from functools import lru_cache
import re

# Above the number of aliases all visible skills produce together, so a turn
# never evicts patterns the next turn needs.
_PATTERN_CACHE_SIZE = 8192


@lru_cache(maxsize=_PATTERN_CACHE_SIZE)
def skill_alias_pattern(alias: str) -> re.Pattern[str]:
    """Pattern for a skill identifier alias ("events.search") as a whole token."""
    return re.compile(rf"(?<![\w-]){re.escape(alias)}(?![\w-])", re.IGNORECASE)


@lru_cache(maxsize=_PATTERN_CACHE_SIZE)
def named_skill_pattern(alias_fragment: str) -> re.Pattern[str]:
    """Pattern for a spoken skill name followed by "skill"; the fragment is a regex."""
    return re.compile(rf"(?<![\w-]){alias_fragment}\s+skill(?![\w-])", re.IGNORECASE)
