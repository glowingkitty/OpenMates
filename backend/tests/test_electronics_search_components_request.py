"""Request validation for electronics.search_components (lookup, search, power design).

Spec: specifications/features/electronics-component-search (electronics-component-search.request-modes).
"""

import pytest
from pydantic import ValidationError

from backend.apps.electronics.skills.search_components import (
    MAX_PART_NUMBERS,
    SearchComponentsRequestItem,
)


# contract-test: direct surface=rest_api assertions=electronics-component-search.request-modes
def test_part_lookup_cleans_and_dedupes_part_numbers():
    item = SearchComponentsRequestItem(part_numbers=[" RP2350B ", "C2040", "rp2350b", ""], quantity=50)
    assert item.part_numbers == ["RP2350B", "C2040"]
    assert item.quantity == 50
    dumped = item.model_dump(exclude_none=True)
    assert "input_voltage_min" not in dumped
    assert dumped["part_numbers"] == ["RP2350B", "C2040"]


# contract-test: direct surface=rest_api assertions=electronics-component-search.request-modes
def test_keyword_search_accepts_free_text_category_and_filters():
    item = SearchComponentsRequestItem(
        query="16 channel analog multiplexer", category="analog_switches",
        package="TSSOP-24", basic_only=True, in_stock_only=True, max_results=5,
    )
    assert item.category == "analog_switches"
    assert item.basic_only and item.in_stock_only


# contract-test: direct surface=rest_api assertions=electronics-component-search.request-modes
def test_power_converter_design_still_works_without_category():
    item = SearchComponentsRequestItem(
        input_voltage_min=20, input_voltage_max=28, output_voltage=5, output_current_max=2,
    )
    assert item.category == "power_converters"


# contract-test: direct surface=rest_api assertions=electronics-component-search.request-modes
@pytest.mark.parametrize("payload", [
    {},
    {"category": "power_converters", "output_voltage": 5},
    {"category": "microcontrollers"},
    {"part_numbers": ["  "]},
    {"query": "   "},
])
def test_request_without_a_mode_is_rejected(payload):
    with pytest.raises(ValidationError):
        SearchComponentsRequestItem(**payload)


# contract-test: direct surface=rest_api assertions=electronics-component-search.request-modes
def test_limits_are_enforced():
    with pytest.raises(ValidationError):
        SearchComponentsRequestItem(part_numbers=[f"C{i}" for i in range(MAX_PART_NUMBERS + 1)])
    with pytest.raises(ValidationError):
        SearchComponentsRequestItem(query="ldo", max_results=21)
    with pytest.raises(ValidationError):
        SearchComponentsRequestItem(part_numbers=["C2040"], quantity=0)
    with pytest.raises(ValidationError):
        SearchComponentsRequestItem(
            input_voltage_min=12, input_voltage_max=5, output_voltage=3.3, output_current_max=1,
        )
