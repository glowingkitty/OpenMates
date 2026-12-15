"""Electronics component search: request schema and the paused built-in boundary.

The skill ships without a built-in provider. Operator-installed providers
(contract ``skill.requests@1``) answer it; the generic delegate validates every
request item with ``SearchComponentsRequestItem`` before any provider runs.

One request item is one of three modes:

- part lookup: ``part_numbers`` (distributor numbers such as ``C2040`` or
  manufacturer part numbers), priced at ``quantity``;
- keyword search: ``query`` with optional ``category``/``package``/
  ``basic_only``/``in_stock_only`` filters;
- power converter design: ``category="power_converters"`` with the input
  voltage range, output voltage and output current.

Spec: specifications/features/electronics-component-search/specification.yml
"""

from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator

from backend.apps.base_skill import BaseSkill

MAX_PART_NUMBERS = 60
MAX_RESULTS = 20
POWER_CONVERTERS = "power_converters"

PowerSupplyType = Literal["dc", "ac"]

OptimizationGoal = Literal["balanced", "low_cost", "high_efficiency", "small_footprint"]

_POWER_FIELDS = ("input_voltage_min", "input_voltage_max", "output_voltage", "output_current_max")


class SearchComponentsRequestItem(BaseModel):
    """A single electronics component request: part lookup, keyword search or power design."""

    id: Optional[Any] = Field(
        default=None,
        description="Optional caller-supplied ID for correlating batched responses.",
    )
    part_numbers: Optional[List[str]] = Field(
        default=None,
        description="Exact parts to look up: distributor part numbers (C2040) or manufacturer part numbers (RP2350B).",
    )
    query: Optional[str] = Field(
        default=None,
        description="Keyword search, e.g. '16 channel analog multiplexer'.",
    )
    category: Optional[str] = Field(
        default=None,
        description="Category filter for a keyword search; 'power_converters' selects power converter designs.",
    )
    package: Optional[str] = Field(default=None, description="Package filter for a keyword search, e.g. 'SOT-23'.")
    basic_only: bool = Field(default=False, description="Only parts in the assembler's basic parts library.")
    in_stock_only: bool = Field(default=False, description="Only parts that are currently in stock.")
    quantity: int = Field(default=1, ge=1, le=10_000_000, description="Quantity per part for the quoted price break.")
    input_voltage_min: Optional[float] = Field(default=None, description="Power converters: minimum input voltage (V).")
    input_voltage_max: Optional[float] = Field(default=None, description="Power converters: maximum input voltage (V).")
    output_voltage: Optional[float] = Field(default=None, description="Power converters: output voltage (V).")
    output_current_max: Optional[float] = Field(default=None, description="Power converters: output current (A).")
    supply_type: PowerSupplyType = Field(default="dc", description="Power converters: 'dc' or 'ac' input.")
    isolated: bool = Field(default=False, description="Power converters: isolated design.")
    ambient_temp_c: float = Field(default=30, description="Power converters: maximum ambient temperature (°C).")
    optimization: OptimizationGoal = Field(default="balanced", description="Power converters: ranking goal.")
    max_results: Optional[int] = Field(
        default=None,
        ge=1,
        le=MAX_RESULTS,
        description="Candidates per looked-up part (default 3) or search results (default 10).",
    )

    @field_validator("part_numbers")
    @classmethod
    def _clean_part_numbers(cls, value: Optional[List[str]]) -> Optional[List[str]]:
        if value is None:
            return None
        cleaned: List[str] = []
        for raw in value:
            part = raw.strip()
            if part and part.upper() not in {seen.upper() for seen in cleaned}:
                cleaned.append(part)
        if len(cleaned) > MAX_PART_NUMBERS:
            raise ValueError(f"at most {MAX_PART_NUMBERS} part numbers per request")
        return cleaned or None

    @field_validator("query", "category", "package")
    @classmethod
    def _blank_to_none(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        return value.strip() or None

    @model_validator(mode="after")
    def _one_mode(self) -> "SearchComponentsRequestItem":
        if self.part_numbers or self.query:
            return self
        missing = [name for name in _POWER_FIELDS if getattr(self, name) is None]
        if self.category in (None, POWER_CONVERTERS) and not missing:
            self.category = POWER_CONVERTERS
            if self.input_voltage_min > self.input_voltage_max:
                raise ValueError("input_voltage_min must be <= input_voltage_max")
            return self
        raise ValueError(
            "give part_numbers (exact parts), a query (keyword search) or, for power converter "
            "designs, input_voltage_min, input_voltage_max, output_voltage and output_current_max"
        )


class SearchComponentsResponse(BaseModel):
    """Response payload for component search."""

    results: List[Dict[str, Any]] = Field(default_factory=list)
    provider: str = Field(default="")
    suggestions_follow_up_requests: Optional[List[str]] = None
    error: Optional[str] = None
    error_code: str | None = None
    ignore_fields_for_inference: Optional[List[str]] = Field(
        default_factory=lambda: [
            "solution_id",
            "device_id",
            "raw",
        ]
    )


class SearchComponentsSkill(BaseSkill):
    """Preserve the capability path while no permitted provider is configured."""

    async def execute(self, *args: Any, **kwargs: Any):
        return SearchComponentsResponse(
            error="No permitted provider is available for this capability.",
            error_code="provider_unavailable",
        )
