"""Data-quality assessment and conservative shelf-life uncertainty reporting."""

from datetime import datetime, timezone
import math
import os
from typing import Optional

from simulator import PRODUCT_PROFILES


def _positive_env(name: str, default: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
        return value if math.isfinite(value) and value > 0 else default
    except (TypeError, ValueError):
        return default


def _parse_timestamp(value) -> datetime:
    if isinstance(value, datetime):
        parsed = value
    elif isinstance(value, str):
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    else:
        raise ValueError("missing timestamp")
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("timestamp must include timezone")
    return parsed.astimezone(timezone.utc)


def _known_product(product_type: Optional[str]) -> bool:
    name = (product_type or "").strip().lower()
    if product_type in PRODUCT_PROFILES:
        return True
    return any(token in name for token in (
        "vaccine", "pharma", "dairy", "milk", "ice cream", "frozen dessert",
        "frozen meat", "poultry", "berry", "produce", "seafood", "fish",
    ))


def assess_sensor_data_quality(
    *,
    temperature: Optional[float],
    humidity: Optional[float],
    target_temperature: Optional[float],
    door_open: Optional[bool],
    product_type: Optional[str],
    timestamp,
    timestamp_provided: bool = True,
    thermal_data_gap: bool = False,
    interval_seconds: Optional[float] = None,
    temperature_change_c: Optional[float] = None,
    now: Optional[datetime] = None,
) -> dict:
    """Assess only this observation and prior state; never inspect future samples."""
    current_time = now or datetime.now(timezone.utc)
    if current_time.tzinfo is None or current_time.utcoffset() is None:
        raise ValueError("now must be timezone-aware")
    current_time = current_time.astimezone(timezone.utc)
    stale_after = _positive_env("SHELF_LIFE_TELEMETRY_STALE_SECONDS", 300.0)
    max_jump = _positive_env("SHELF_LIFE_MAX_TEMP_JUMP_C", 8.0)
    jump_window = _positive_env("SHELF_LIFE_TEMP_JUMP_WINDOW_SECONDS", 300.0)
    future_tolerance = _positive_env("SHELF_LIFE_FUTURE_TIMESTAMP_TOLERANCE_SECONDS", 5.0)
    missing, stale, invalid, inconsistent, out_of_range, reasons = [], [], [], [], [], []
    age_seconds = None

    for name, value in (
        ("temperature", temperature), ("humidity", humidity),
        ("target_temperature", target_temperature), ("door_open", door_open),
    ):
        if value is None:
            missing.append(name)

    numeric_ranges = {
        "temperature": (temperature, -80.0, 60.0),
        "target_temperature": (target_temperature, -80.0, 60.0),
        "humidity": (humidity, 0.0, 100.0),
    }
    for name, (value, low, high) in numeric_ranges.items():
        if value is None:
            continue
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            invalid.append(name)
            continue
        if not math.isfinite(numeric) or not low <= numeric <= high:
            invalid.append(name)

    if timestamp is None and not timestamp_provided:
        missing.append("observation_timestamp")
        reasons.append("Observation timestamp was not supplied by the telemetry source")
    else:
        try:
            observed = _parse_timestamp(timestamp)
            age_seconds = (current_time - observed).total_seconds()
            if age_seconds < -future_tolerance:
                invalid.append("timestamp")
                reasons.append("Telemetry timestamp is ahead of the server clock")
                age_seconds = None
            elif age_seconds < 0:
                age_seconds = 0.0
            elif age_seconds > stale_after:
                stale.extend(name for name in ("temperature", "humidity", "door_open") if name not in missing)
                reasons.append(f"Telemetry is stale (older than {stale_after:g} seconds)")
        except (TypeError, ValueError):
            invalid.append("timestamp")
            reasons.append("Observation timestamp is invalid or not timezone-aware")

    if timestamp is not None and not timestamp_provided:
        missing.append("observation_timestamp")
        reasons.append("Observation timestamp was not supplied by the telemetry source")
    if not _known_product(product_type):
        out_of_range.append("product_type")
        reasons.append("Product type is not represented by a configured product profile")
    if temperature is not None and target_temperature is not None:
        try:
            deviation = abs(float(temperature) - float(target_temperature))
            if math.isfinite(deviation) and deviation > _positive_env("SHELF_LIFE_MAX_TRAINING_DEVIATION_C", 50.0):
                out_of_range.append("temperature_deviation")
                reasons.append("Temperature deviation is outside the configured model-input range")
        except (TypeError, ValueError):
            pass

    if thermal_data_gap:
        reasons.append("Thermal history has a gap or starts without a shipment-start observation")
    if (
        interval_seconds is not None and temperature_change_c is not None
        and 0 <= interval_seconds <= jump_window and temperature_change_c > max_jump
    ):
        inconsistent.append("temperature")
        reasons.append(
            f"Temperature changed by more than {max_jump:g} °C within {jump_window:g} seconds"
        )
    if interval_seconds == 0 and temperature_change_c is not None and temperature_change_c > 0.5:
        inconsistent.append("temperature")
        reasons.append("Conflicting temperature values share the same observation timestamp")

    for feature in missing:
        if feature not in ("observation_timestamp",):
            reasons.append(f"{feature.replace('_', ' ').title()} reading is missing")
    for sensor in invalid:
        if sensor != "timestamp":
            reasons.append(f"{sensor.replace('_', ' ').title()} reading is invalid or out of range")
    for feature in out_of_range:
        if feature != "product_type":
            reasons.append(f"{feature.replace('_', ' ').title()} is outside the training range")

    if invalid:
        status = "invalid"
    elif stale:
        status = "stale"
    elif missing or inconsistent or out_of_range or thermal_data_gap:
        status = "degraded"
    else:
        status = "good"
    if (
        "temperature" in invalid or "humidity" in invalid
        or "temperature" in missing or "humidity" in missing
        or "timestamp" in invalid or not timestamp_provided
    ):
        age_seconds = None
    return {
        "status": status,
        "missing_features": sorted(set(missing)),
        "stale_sensors": sorted(set(stale)),
        "invalid_sensors": sorted(set(invalid)),
        "inconsistent_sensors": sorted(set(inconsistent)),
        "out_of_distribution_inputs": sorted(set(out_of_range)),
        "last_valid_reading_age_seconds": age_seconds,
        "reasons": list(dict.fromkeys(reasons)),
    }


def estimate_prediction_uncertainty(
    point_estimate_hours: float,
    prediction_method: str,
    data_quality: dict,
    *,
    lower_hours: Optional[float] = None,
    upper_hours: Optional[float] = None,
    coverage: Optional[float] = None,
    calibrated: bool = False,
    model_validated: bool = False,
    interval_method: Optional[str] = None,
) -> dict:
    """Only expose numeric bounds when a validated calibration supports them."""
    reasons = list(data_quality.get("reasons", []))
    valid_interval = (
        calibrated and model_validated and coverage is not None
        and bool(interval_method)
        and 0 < coverage < 1 and lower_hours is not None and upper_hours is not None
        and math.isfinite(float(lower_hours)) and math.isfinite(float(upper_hours))
        and float(lower_hours) <= point_estimate_hours <= float(upper_hours)
    )
    if valid_interval:
        width = float(upper_hours) - float(lower_hours)
        status = "available"
        if data_quality.get("status") != "good":
            confidence = "low" if data_quality.get("status") in ("invalid", "stale") else "moderate"
            reasons.append("Sensor data quality limits interval reliability")
        elif width >= max(1.0, point_estimate_hours * 0.5):
            confidence = "low"
            reasons.append("Prediction range is wide relative to the point estimate")
        elif width <= max(1.0, point_estimate_hours * 0.25):
            confidence = "high"
        else:
            confidence = "moderate"
        low, high, reported_coverage, method = float(lower_hours), float(upper_hours), coverage, interval_method
    else:
        status = "unavailable"
        confidence = "low"
        low = high = reported_coverage = width = None
        method = None
        reasons.append("No calibrated prediction interval is available for this experimental shelf-life model")
    return {
        "status": status,
        "confidence": confidence,
        "lower_hours": low,
        "upper_hours": high,
        "coverage": reported_coverage,
        "calibrated": bool(valid_interval),
        "width_hours": width,
        "method": method,
        "prediction_method": prediction_method,
        "reasons": list(dict.fromkeys(reasons)),
    }
