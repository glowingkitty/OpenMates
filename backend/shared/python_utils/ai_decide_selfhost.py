"""Larger decide requests for approved self-hosted servers using an OpenMates API key.

A self-hosted instance routes its Jev preprocessing decisions through the cloud's
decide endpoint. Those batches use the internal decision format (structured
instructions, long choice lists) and are larger than the public developer limits.
This variant accepts them only for API-key callers whose device was approved as a
self-hosted server (access type ``selfhost``); anonymous and ordinary developer
calls keep ``DecideRequest``. The cap is still hard, billing stays per token
against the key, and Jev remains the only decision model.
"""
from __future__ import annotations

import json
from typing import Annotated, Any, Literal, Mapping

from pydantic import BaseModel, ConfigDict, Field, JsonValue, model_validator

from backend.shared.providers.typesafe.assets import (
    AssetReference, DecisionImageAsset, MAX_ASSETS, validate_asset_references,
)
from backend.shared.python_utils.ai_decide import DecideRequest, Label, Text

SELF_HOST_ACCESS_TYPE = "selfhost"
SELF_HOST_MAX_REQUEST_BYTES = 131_072
SELF_HOST_MAX_QUESTIONS = 100
SELF_HOST_MAX_OPTIONS = 40
SELF_HOST_MAX_INSTRUCTION_CHARS = 8_000

# The internal pipeline sends either plain text or a small object such as
# {"question", "candidate_id", "candidate_description"}; both are bounded below.
Instructions = Annotated[str, Field(min_length=1, max_length=2000)] | dict[str, JsonValue]


def _bounded_instructions(value: Any) -> None:
    if isinstance(value, dict):
        if not value:
            raise ValueError("instructions must not be empty")
        if len(json.dumps(value, ensure_ascii=False, separators=(",", ":"))) > SELF_HOST_MAX_INSTRUCTION_CHARS:
            raise ValueError("instructions exceed the self-host bound")


class SelfHostNoulQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["noul"]
    instructions: Instructions
    criteria: dict[Literal["true", "false"], Text] | None = None

    @model_validator(mode="after")
    def complete(self) -> SelfHostNoulQuestion:
        _bounded_instructions(self.instructions)
        if self.criteria is not None and set(self.criteria) != {"true", "false"}:
            raise ValueError("noul criteria must define true and false")
        return self


class SelfHostChoiceQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["choice"]
    instructions: Instructions
    criteria: dict[Label, Text] = Field(min_length=2, max_length=SELF_HOST_MAX_OPTIONS)

    @model_validator(mode="after")
    def complete(self) -> SelfHostChoiceQuestion:
        _bounded_instructions(self.instructions)
        return self


class SelfHostScoreQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    type: Literal["score"]
    instructions: Instructions
    criteria: list[Text] = Field(min_length=2, max_length=10)

    @model_validator(mode="after")
    def complete(self) -> SelfHostScoreQuestion:
        _bounded_instructions(self.instructions)
        return self


SelfHostQuestion = Annotated[
    SelfHostNoulQuestion | SelfHostChoiceQuestion | SelfHostScoreQuestion, Field(discriminator="type"),
]


class SelfHostDecideRequest(BaseModel):
    """The self-host decide body: the public shape with higher, still hard, caps."""
    model_config = ConfigDict(extra="forbid", strict=True, hide_input_in_errors=True)
    state: JsonValue
    questions: dict[Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")], SelfHostQuestion] = Field(
        min_length=1, max_length=SELF_HOST_MAX_QUESTIONS)
    assets: dict[AssetReference, DecisionImageAsset] = Field(default_factory=dict, max_length=MAX_ASSETS, repr=False)

    @model_validator(mode="after")
    def bounded_json(self) -> SelfHostDecideRequest:
        public_text = self.model_dump(exclude_none=True, exclude={"assets"})
        serialized = json.dumps(public_text, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        if len(serialized.encode("utf-8")) > SELF_HOST_MAX_REQUEST_BYTES:
            raise ValueError(f"decision request exceeds {SELF_HOST_MAX_REQUEST_BYTES} UTF-8 bytes")
        validate_asset_references(self.assets, self.state, public_text["questions"])
        return self


def is_self_host_caller(user_info: Mapping[str, Any] | None) -> bool:
    """True only for an API-key call from a device approved as a self-hosted server."""
    return bool(user_info and user_info.get("api_key_id")
                and user_info.get("access_type") == SELF_HOST_ACCESS_TYPE)


def decide_request_model(user_info: Mapping[str, Any] | None) -> type[DecideRequest] | type[SelfHostDecideRequest]:
    """The request model whose limits apply to this caller."""
    return SelfHostDecideRequest if is_self_host_caller(user_info) else DecideRequest


def invalid_request_fields(errors: list[dict[str, Any]], limit: int = 5) -> list[str]:
    """Content-free error locations (field paths only, never values) for a 422 detail."""
    return [".".join(str(part) for part in error.get("loc", ())) for error in errors[:limit]]
