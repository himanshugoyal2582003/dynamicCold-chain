"""Canonical, provenance-preserving cold-chain dataset preparation.

The input CSV is treated as immutable. Invalid rows are returned as quarantine
records with reasons; labels are never inferred from sensor excursions.
"""

from __future__ import annotations

from dataclasses import dataclass
import hashlib
from typing import Iterable

import numpy as np
import pandas as pd

from simulator import resolve_product_profile

FEATURE_SCHEMA_VERSION = "coldchain-sequence-v1"
FEATURE_COLUMNS = ("temperature_c", "humidity_pct", "door_open", "speed_kmh")
IDENTITY_COLUMNS = ("timestamp", "shipment_id", "batch_id", "product_type", "route_id", "truck_id", "sensor_id")
PROVENANCE_COLUMNS = ("data_source", "data_quality_status")
TARGET_COLUMNS = ("remaining_shelf_life_hours", "spoilage_confirmed", "quality_measurement")
LABEL_COLUMNS = ("label_source", "label_timestamp", "label_quality_status")
REQUIRED_COLUMNS = ("timestamp", "shipment_id", "product_type", "temperature_c", "humidity_pct", "door_open", "data_source", "data_quality_status")
ALLOWED_SOURCES = {"real_telemetry", "validated_experimental", "simulated"}
ALLOWED_LABEL_QUALITY = {"validated", "simulated"}


@dataclass
class PreparedDataset:
    records: pd.DataFrame
    quarantined: pd.DataFrame
    quality_report: dict
    fingerprint: str


def _boolean(value):
    if isinstance(value, (bool, np.bool_)):
        return bool(value)
    if isinstance(value, (int, np.integer)) and value in (0, 1):
        return bool(value)
    if isinstance(value, str) and value.strip().lower() in {"true", "false", "1", "0", "yes", "no"}:
        return value.strip().lower() in {"true", "1", "yes"}
    return None


def prepare_frame(frame: pd.DataFrame) -> PreparedDataset:
    missing_columns = sorted(set(REQUIRED_COLUMNS) - set(frame.columns))
    if missing_columns:
        raise ValueError(f"Canonical dataset missing required columns: {missing_columns}")
    data = frame.copy(deep=True)
    data["timestamp"] = pd.to_datetime(data["timestamp"], utc=True, errors="coerce")
    for column in ("temperature_c", "humidity_pct", "speed_kmh", *TARGET_COLUMNS):
        if column in data:
            data[column] = pd.to_numeric(data[column], errors="coerce")
    data["door_open"] = data["door_open"].map(_boolean)
    if "label_timestamp" in data:
        data["label_timestamp"] = pd.to_datetime(data["label_timestamp"], utc=True, errors="coerce")
    for optional in IDENTITY_COLUMNS + PROVENANCE_COLUMNS + LABEL_COLUMNS + TARGET_COLUMNS + ("speed_kmh", "target_temperature_c"):
        if optional not in data:
            data[optional] = np.nan

    reasons = [[] for _ in range(len(data))]
    def reject(mask, reason):
        for pos in np.flatnonzero(np.asarray(mask)):
            reasons[pos].append(reason)

    reject(data.timestamp.isna(), "invalid_timestamp")
    for col in ("shipment_id", "product_type", "data_source", "data_quality_status"):
        reject(data[col].isna() | data[col].astype(str).str.strip().eq(""), f"missing_{col}")
    reject(~data.data_source.isin(ALLOWED_SOURCES), "unsupported_data_source")
    reject(data.temperature_c.isna() | ~data.temperature_c.between(-80, 100), "invalid_temperature_c")
    reject(data.humidity_pct.isna() | ~data.humidity_pct.between(0, 100), "invalid_humidity_pct")
    reject(data.door_open.isna(), "invalid_door_open")
    reject(data.speed_kmh.notna() & ((data.speed_kmh < 0) | (data.speed_kmh > 250)), "invalid_speed_kmh")
    reject(data.target_temperature_c.notna() & ~data.target_temperature_c.between(-80, 100), "invalid_target_temperature_c")

    # A target label is valid only when a source, quality designation, and timestamp exist.
    has_target = data.remaining_shelf_life_hours.notna() | data.spoilage_confirmed.notna() | data.quality_measurement.notna()
    has_label_meta = data.label_source.notna() & data.label_timestamp.notna() & data.label_quality_status.notna()
    reject(has_target & ~has_label_meta, "label_missing_provenance")
    reject(has_target & ~data.label_quality_status.isin(ALLOWED_LABEL_QUALITY), "invalid_label_quality_status")
    reject(data.remaining_shelf_life_hours.notna() & (data.remaining_shelf_life_hours < 0), "negative_remaining_shelf_life")
    reject(data.spoilage_confirmed.notna() & ~data.spoilage_confirmed.isin([0, 1, False, True]), "invalid_spoilage_label")
    reject(has_target & data.label_timestamp.notna() & data.timestamp.notna() & (data.label_timestamp < data.timestamp), "label_precedes_observation")
    reject(has_target & data.label_source.astype(str).str.strip().eq(""), "label_source_missing")
    # The product catalog is authoritative; unknown products cannot inherit a fabricated profile.
    supported_products = {str(key).casefold() for key in __import__("simulator").PRODUCT_PROFILES}
    supported_products |= {str(profile.get("name", "")).casefold() for profile in __import__("simulator").PRODUCT_PROFILES.values()}
    product_present = data.product_type.astype(str).str.casefold().isin(supported_products)
    reject(~product_present, "unsupported_product_type")
    data["_reject_reasons"] = reasons

    keys = [c for c in ("shipment_id", "sensor_id", "timestamp") if c in data]
    duplicate_mask = data.duplicated(keys, keep="first") if len(keys) == 3 else pd.Series(False, index=data.index)
    for pos in np.flatnonzero(duplicate_mask.to_numpy()):
        reasons[pos].append("duplicate_reading")
    data["_reject_reasons"] = reasons
    invalid = data._reject_reasons.map(bool)
    valid = data.loc[~invalid].drop(columns="_reject_reasons").sort_values(["shipment_id", "timestamp"], kind="stable").reset_index(drop=True)
    quarantined = data.loc[invalid].copy()
    quality_report = {
        "total_records": int(len(data)), "valid_records": int(len(valid)),
        "rejected_records": int(invalid.sum()), "duplicate_records": int(duplicate_mask.sum()),
        "missing_values_by_feature": {col: int(valid[col].isna().sum()) for col in FEATURE_COLUMNS if col in valid},
        "invalid_sensor_values": int(sum(any(reason.startswith("invalid_") for reason in rs) for rs in reasons)),
        "missing_identifiers": int(sum(any(reason.startswith("missing_") for reason in rs) for rs in reasons)),
        "missing_or_invalid_labels": int(sum(any("label" in reason or "shelf_life" in reason or "spoilage" in reason for reason in rs) for rs in reasons)),
        "by_source": {str(k): int(v) for k, v in valid.data_source.value_counts(dropna=False).items()},
        "by_product": {str(k): int(v) for k, v in valid.product_type.value_counts(dropna=False).items()},
    }
    digest = hashlib.sha256(pd.util.hash_pandas_object(valid, index=True).values.tobytes()).hexdigest()
    return PreparedDataset(valid, quarantined, quality_report, digest)


def load_csv(path: str) -> PreparedDataset:
    return prepare_frame(pd.read_csv(path))


def split_by_group_time(frame: pd.DataFrame, *, group_column="shipment_id", fractions=(0.70, 0.15, 0.15), require_batch_group=False):
    if group_column not in frame or frame[group_column].isna().any():
        raise ValueError(f"A complete {group_column} is required for leakage-safe splitting")
    if require_batch_group and ("batch_id" not in frame or frame.batch_id.isna().any()):
        raise ValueError("batch_id is required when batch-level leakage prevention is enabled")
    if len(fractions) != 3 or not np.isclose(sum(fractions), 1.0) or min(fractions) <= 0:
        raise ValueError("fractions must be three positive values summing to one")
    groups = frame.groupby(group_column, sort=False).timestamp.min().sort_values(kind="stable")
    if len(groups) < 3:
        raise ValueError("At least three independent shipments are required for train/validation/test")
    names = ["train", "validation", "test"]
    cumulative = np.cumsum(fractions)
    n = len(groups)
    boundaries = [max(1, int(np.floor(n * cumulative[0]))), max(2, int(np.floor(n * cumulative[1])))]
    if boundaries[1] >= n:
        raise ValueError("Insufficient shipment groups for all temporal splits")
    group_lists = [groups.index[:boundaries[0]], groups.index[boundaries[0]:boundaries[1]], groups.index[boundaries[1]:]]
    result = {name: frame[frame[group_column].isin(ids)].copy().sort_values([group_column, "timestamp"], kind="stable") for name, ids in zip(names, group_lists)}
    sets = [set(part[group_column]) for part in result.values()]
    if any(sets[i] & sets[j] for i in range(3) for j in range(i + 1, 3)):
        raise AssertionError("Shipment leakage between splits")
    if require_batch_group:
        batches = [set(part.batch_id) for part in result.values()]
        if any(batches[i] & batches[j] for i in range(3) for j in range(i + 1, 3)):
            raise ValueError("A batch spans time splits; use batch_id as the split group")
    if not (result["train"].timestamp.max() <= result["validation"].timestamp.min() <= result["test"].timestamp.min()):
        raise AssertionError("Temporal order is not preserved")
    return result


def build_sequences(frame: pd.DataFrame, *, window=12, require_labels=True, max_gap_seconds=None):
    if window < 1:
        raise ValueError("window must be positive")
    feature_rows, targets, metadata = [], [], []
    for shipment, group in frame.groupby("shipment_id", sort=False):
        group = group.sort_values("timestamp", kind="stable").reset_index(drop=True)
        for end in range(window - 1, len(group)):
            seq = group.iloc[end - window + 1:end + 1]
            if seq.shipment_id.nunique() != 1:
                raise AssertionError("Sequence crosses a shipment boundary")
            times = seq.timestamp.astype("int64").to_numpy() / 1e9
            if max_gap_seconds is not None and np.diff(times).max(initial=0) > max_gap_seconds:
                continue
            last = seq.iloc[-1]
            profile = resolve_product_profile(last.product_type)
            target_temp = last.target_temperature_c
            if pd.isna(target_temp):
                target_temp = profile["target_temp"]
            tolerance = float(profile["tolerance"])
            base_hours = float(profile["baseline_shelf_life_hours"])
            multiplier = float(profile["spoilage_rate_multiplier"])
            temps = seq.temperature_c.to_numpy(dtype=np.float32)
            deviations = temps - float(target_temp)
            x = np.column_stack((np.clip(deviations / 25, -1, 2), np.clip(abs(deviations) / 25, 0, 2),
                seq.humidity_pct.to_numpy(dtype=np.float32) / 100,
                seq.door_open.astype(float).to_numpy(dtype=np.float32),
                np.clip(seq.speed_kmh.fillna(0).to_numpy(dtype=np.float32) / 100, 0, 1.5),
                np.full(window, tolerance / 5), np.full(window, base_hours / 2160), np.full(window, multiplier / 2)))
            if require_labels:
                if pd.isna(last.label_quality_status) or last.label_quality_status != "validated":
                    continue
                if pd.isna(last.spoilage_confirmed) or pd.isna(last.remaining_shelf_life_hours):
                    continue
                if last.data_source == "simulated" or last.label_quality_status == "simulated":
                    continue
                y = [float(last.spoilage_confirmed), float(np.clip(last.remaining_shelf_life_hours / base_hours, 0, 1))]
            else:
                y = None
            feature_rows.append(x)
            targets.append(y)
            metadata.append({"shipment_id": shipment, "target_timestamp": last.timestamp,
                "product_type": last.product_type, "data_source": last.data_source})
    return np.asarray(feature_rows, dtype=np.float32), (np.asarray(targets, dtype=np.float32) if require_labels else None), pd.DataFrame(metadata)


def fit_feature_stats(train_sequences: np.ndarray):
    if train_sequences.size == 0:
        raise ValueError("Cannot fit preprocessing without training sequences")
    return {"mean": train_sequences.mean(axis=(0, 1)).tolist(),
            "std": np.maximum(train_sequences.std(axis=(0, 1)), 1e-6).tolist(),
            "schema_version": FEATURE_SCHEMA_VERSION}


def apply_feature_stats(sequences: np.ndarray, stats: dict):
    if stats.get("schema_version") != FEATURE_SCHEMA_VERSION:
        raise ValueError("Preprocessing feature schema mismatch")
    return ((sequences - np.asarray(stats["mean"], dtype=np.float32)) /
            np.asarray(stats["std"], dtype=np.float32)).astype(np.float32)
