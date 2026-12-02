"""Point-in-time insurance feature schema shared by training and inference."""

from typing import Mapping, Optional

import numpy as np


# Every input is measured as of the quote snapshot. Missing values stay NaN and
# get a parallel indicator; they are never interpreted as an observed zero.
NUMERIC_FEATURES = (
    "temperature_excursion_count",
    "average_temperature_deviation_c",
    "maximum_temperature_deviation_c",
    "door_open_event_count",
    "prior_operational_incident_count",
    "prior_completed_trip_count",
    "vehicle_age_months",
    "sensor_observation_count",
    "sensor_missing_rate",
    "sensor_stale_rate",
    "route_risk_score",
    "shipment_value",
    "estimated_transit_hours",
    "maintenance_score",
)
FEATURE_NAMES = NUMERIC_FEATURES + tuple(f"{name}__missing" for name in NUMERIC_FEATURES)
FEATURE_BOUNDS = {
    "temperature_excursion_count": (0, None),
    "average_temperature_deviation_c": (0, None),
    "maximum_temperature_deviation_c": (0, None),
    "door_open_event_count": (0, None),
    "prior_operational_incident_count": (0, None),
    "prior_completed_trip_count": (0, None),
    "vehicle_age_months": (0, None),
    "sensor_observation_count": (0, None),
    "sensor_missing_rate": (0, 1),
    "sensor_stale_rate": (0, 1),
    "route_risk_score": (0, 100),
    "shipment_value": (0, None),
    "estimated_transit_hours": (0, None),
    "maintenance_score": (0, 100),
}


def build_insurance_features(snapshot: Mapping[str, Optional[float]]) -> np.ndarray:
    """Return a stable 1D float32 vector; no values are inferred from outcomes."""
    values = []
    missing = []
    for name in NUMERIC_FEATURES:
        raw = snapshot.get(name)
        try:
            value = float(raw) if raw is not None else float("nan")
        except (TypeError, ValueError):
            value = float("nan")
        low, high = FEATURE_BOUNDS[name]
        if np.isfinite(value) and (value < low or (high is not None and value > high)):
            value = float("nan")
        if not np.isfinite(value):
            value = float("nan")
            missing.append(1.0)
        else:
            missing.append(0.0)
        values.append(value)
    return np.asarray(values + missing, dtype=np.float32)


def snapshot_from_legacy_inputs(
    *, temperature_excursion_count, average_temperature_deviation_c,
    door_open_event_count, prior_operational_incident_count,
    prior_completed_trip_count, vehicle_age_months=None,
    sensor_observation_count=None, maximum_temperature_deviation_c=None,
    sensor_missing_rate=None, sensor_stale_rate=None, route_risk_score=None,
    shipment_value=None, estimated_transit_hours=None, maintenance_score=None,
):
    """Build only from quote-time facts currently accepted by the API."""
    return {
        "temperature_excursion_count": temperature_excursion_count,
        "average_temperature_deviation_c": average_temperature_deviation_c,
        "maximum_temperature_deviation_c": maximum_temperature_deviation_c,
        "door_open_event_count": door_open_event_count,
        "prior_operational_incident_count": prior_operational_incident_count,
        "prior_completed_trip_count": prior_completed_trip_count,
        "vehicle_age_months": vehicle_age_months,
        "sensor_observation_count": sensor_observation_count,
        "sensor_missing_rate": sensor_missing_rate,
        "sensor_stale_rate": sensor_stale_rate,
        "route_risk_score": route_risk_score,
        "shipment_value": shipment_value,
        "estimated_transit_hours": estimated_transit_hours,
        "maintenance_score": maintenance_score,
    }
