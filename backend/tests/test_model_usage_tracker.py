# contract-test-file: infrastructure

from backend.apps.ai.processing.model_usage_tracker import ModelUsageTracker


def test_model_usage_tracker_preserves_cross_provider_buckets_and_success_identity() -> None:
    tracker = ModelUsageTracker()
    tracker.record_reported_usage(
        model_id="google/gemini-primary",
        input_tokens=100,
        output_tokens=10,
        user_input_tokens=30,
        system_prompt_tokens=70,
    )
    tracker.mark_successful_model("google/gemini-primary")
    tracker.record_reported_usage(
        model_id="anthropic/claude-fallback",
        input_tokens=50,
        output_tokens=5,
        user_input_tokens=15,
        system_prompt_tokens=35,
    )
    tracker.mark_successful_model("anthropic/claude-fallback")

    assert tracker.sentinel(tool_inference_iterations=1) == {
        "__cumulative_llm_usage__": True,
        "total_input_tokens": 150,
        "total_output_tokens": 15,
        "tool_inference_iterations": 1,
        "successful_model_id": "anthropic/claude-fallback",
        "usage_by_model": [
            {
                "model_id": "google/gemini-primary",
                "input_tokens": 100,
                "output_tokens": 10,
                "user_input_tokens": 30,
                "system_prompt_tokens": 70,
            },
            {
                "model_id": "anthropic/claude-fallback",
                "input_tokens": 50,
                "output_tokens": 5,
                "user_input_tokens": 15,
                "system_prompt_tokens": 35,
            },
        ],
    }


def test_model_usage_tracker_keeps_reported_failed_attempt_usage_without_marking_success() -> None:
    tracker = ModelUsageTracker()
    tracker.record_reported_usage(
        model_id="google/gemini-primary",
        input_tokens=20,
        output_tokens=0,
    )
    tracker.record_reported_usage(
        model_id="anthropic/claude-fallback",
        input_tokens=30,
        output_tokens=4,
    )
    tracker.mark_successful_model("anthropic/claude-fallback")

    sentinel = tracker.sentinel(tool_inference_iterations=0)

    assert sentinel["successful_model_id"] == "anthropic/claude-fallback"
    assert sentinel["total_input_tokens"] == 50
    assert [bucket["model_id"] for bucket in sentinel["usage_by_model"]] == [
        "google/gemini-primary",
        "anthropic/claude-fallback",
    ]


def test_credit_routed_usage_uses_normal_tariff_without_relabeling_supplier():
    from backend.apps.ai.processing.model_usage_tracker import build_model_usage_breakdown
    from backend.core.api.app.services.llm_usage_receipt import validate_public_llm_usage_receipt
    from backend.shared.python_utils.billing_utils import snapshot_model_tariff

    normal = snapshot_model_tariff({"pricing": {"tokens": {
        "input": {"per_credit_unit": 100}, "output": {"per_credit_unit": 20},
    }}})
    supplier = snapshot_model_tariff({"pricing": {"tokens": {
        "input": {"per_credit_unit": 10}, "output": {"per_credit_unit": 2},
    }}})
    def no_live_pricing_lookup(*_args):
        raise AssertionError("Expected the admitted pricing snapshot")

    bucket = {
        "model_id": "anthropic/credited", "inference_host": "anthropic",
        "input_tokens": 400, "output_tokens": 200,
        "tariff_snapshot": {
            **supplier, "credit_customer_model": "google/default",
            "credit_customer_host": "google_ai_studio", "credit_customer_tariff": normal,
        },
    }
    actual = build_model_usage_breakdown([bucket], no_live_pricing_lookup)
    baseline = build_model_usage_breakdown([{
        **bucket, "model_id": "google/default", "inference_host": "google_ai_studio", "tariff_snapshot": normal,
    }], no_live_pricing_lookup)
    assert actual["credits_charged"] == baseline["credits_charged"]
    assert actual["entries"][0]["model_id"] == "anthropic/credited"
    assert actual["entries"][0]["pricing_model_id"] == "google/default"
    assert actual["entries"][0]["rates"] == baseline["entries"][0]["rates"]
    assert validate_public_llm_usage_receipt(actual) == actual
