"""Automated validation tests for prices/prices.yaml and policy/policy.yaml."""

from pathlib import Path
import yaml

REPO_ROOT = Path(__file__).resolve().parents[2]
PRICES_PATH = REPO_ROOT / "prices" / "prices.yaml"
POLICY_PATH = REPO_ROOT / "policy" / "policy.yaml"


def test_prices_spread_and_providers():
    prices = yaml.safe_load(PRICES_PATH.read_text(encoding="utf-8"))
    models = prices["models"]
    assert len(models) >= 2, "Must define at least 2 models"

    providers = {m["provider"] for m in models.values()}
    assert len(providers) >= 2, f"Must include >= 2 providers, got {providers}"

    inputs = [m["input"] for m in models.values()]
    spread = max(inputs) / min(inputs)
    assert spread >= 3.0, f"Price spread must be >= 3x, got {spread:.2f}x"

    for key, m in models.items():
        assert m["cache_read"] <= m["input"], f"{key}: cache_read must be <= input"
        assert m["cache_ttl_min"] > 0, f"{key}: cache_ttl_min must be > 0"
        assert m["min_cache_tokens"] > 0, f"{key}: min_cache_tokens must be > 0"


def test_policy_references_only_known_models_and_is_fail_closed():
    prices = yaml.safe_load(PRICES_PATH.read_text(encoding="utf-8"))
    policy = yaml.safe_load(POLICY_PATH.read_text(encoding="utf-8"))
    known = set(prices["models"].keys())

    assert policy["fail_closed"] is True
    for m in policy["allowed_models"]:
        assert m in known, f"Unknown allowed model {m}"

    allowed = set(policy["allowed_models"])
    for tier, m in policy["tier_defaults"].items():
        assert m in allowed, f"tier_defaults.{tier} = {m} not in allowed_models"
    for tier, fallbacks in policy["tier_fallbacks"].items():
        assert len(fallbacks) >= 1
        for m in fallbacks:
            assert m in allowed, f"tier_fallbacks.{tier} has unknown {m}"

    assert policy["pinned_a_baseline"] in allowed
    assert policy["subtask_default_model"] in allowed
    assert len(policy["protected_paths"]) >= 1


if __name__ == "__main__":
    test_prices_spread_and_providers()
    test_policy_references_only_known_models_and_is_fail_closed()
    print("OK: prices.yaml and policy.yaml passed all checks.")
