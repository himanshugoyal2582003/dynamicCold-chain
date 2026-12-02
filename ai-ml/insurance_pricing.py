"""Transparent, explicitly gated insurance premium calculations."""

import math
import os


def _number(name, default, *, minimum=None, maximum=None):
    try:
        value = float(os.getenv(name, str(default)))
    except (TypeError, ValueError):
        value = float(default)
    if not math.isfinite(value):
        value = float(default)
    if minimum is not None:
        value = max(minimum, value)
    if maximum is not None:
        value = min(maximum, value)
    return value


def illustrative_tier(risk_score):
    """Optional UI/demo tier only. It does not create an insurance quote."""
    score = float(risk_score)
    low_max = _number("INSURANCE_DEMO_LOW_SCORE_MAX", 25.0, minimum=0, maximum=100)
    medium_max = _number("INSURANCE_DEMO_MEDIUM_SCORE_MAX", 55.0, minimum=low_max, maximum=100)
    if score <= low_max:
        tier, env_key, fallback = "low", "INSURANCE_DEMO_LOW_MULTIPLIER", 0.90
    elif score <= medium_max:
        tier, env_key, fallback = "medium", "INSURANCE_DEMO_MEDIUM_MULTIPLIER", 1.00
    else:
        tier, env_key, fallback = "high", "INSURANCE_DEMO_HIGH_MULTIPLIER", 1.25
    minimum = _number("INSURANCE_MULTIPLIER_MIN", 0.5, minimum=0.01)
    maximum = _number("INSURANCE_MULTIPLIER_MAX", 2.0, minimum=minimum)
    multiplier = _number(env_key, fallback, minimum=minimum, maximum=maximum)
    return {"risk_level": tier, "premium_multiplier": multiplier}


def price_from_validated_expected_loss(
    *, calibrated_claim_probability, conditional_claim_severity,
    insured_value, base_premium, baseline_expected_loss_rate,
    model_validated, calibration_valid, severity_validated,
):
    """Price as expected-loss ratio only when all actuarial inputs are approved."""
    required = (
        model_validated, calibration_valid, severity_validated,
        calibrated_claim_probability is not None,
        conditional_claim_severity is not None,
        insured_value is not None,
        base_premium is not None,
        baseline_expected_loss_rate is not None,
    )
    if not all(required):
        return {"status": "disabled_unvalidated", "premium_multiplier": None, "estimated_premium": None}
    probability, severity, value, premium, baseline_rate = map(float, (
        calibrated_claim_probability, conditional_claim_severity, insured_value,
        base_premium, baseline_expected_loss_rate,
    ))
    if (not all(map(math.isfinite, (probability, severity, value, premium, baseline_rate)))
            or not 0 <= probability <= 1 or severity < 0 or value <= 0
            or premium <= 0 or baseline_rate <= 0):
        return {"status": "invalid_pricing_inputs", "premium_multiplier": None, "estimated_premium": None}
    expected_loss = probability * severity
    baseline_loss = value * baseline_rate
    if baseline_loss <= 0:
        return {"status": "invalid_pricing_inputs", "premium_multiplier": None, "estimated_premium": None}
    raw_multiplier = expected_loss / baseline_loss
    multiplier = min(
        _number("INSURANCE_MULTIPLIER_MAX", 2.0, minimum=0.01),
        max(_number("INSURANCE_MULTIPLIER_MIN", 0.5, minimum=0.01), raw_multiplier),
    )
    return {
        "status": "validated_expected_loss",
        "expected_loss": expected_loss,
        "baseline_expected_loss": baseline_loss,
        "premium_multiplier": multiplier,
        "estimated_premium": premium * multiplier,
    }
