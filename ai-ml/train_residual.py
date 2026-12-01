"""Train a residual regressor only from externally observed shelf-life labels."""

import argparse
from pathlib import Path

import joblib
import pandas as pd
from sklearn.compose import ColumnTransformer
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error
from sklearn.model_selection import GroupShuffleSplit
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import OneHotEncoder


NUMERIC_FEATURES = [
    "mean_temperature_c", "max_temperature_c", "humidity_mean_pct",
    "door_open_duration_hours", "equivalent_age_hours", "physics_remaining_hours",
    "transit_duration_hours", "eta_hours", "excursion_duration_hours",
    "excursion_severity_c_hours",
]
LABEL = "observed_remaining_shelf_life_hours"


def train(input_csv: str, output_model: str) -> float:
    frame = pd.read_csv(input_csv)
    required = set(NUMERIC_FEATURES + [
        "shipment_id", "product_type", LABEL, "physics_remaining_hours",
        "baseline_shelf_life_hours",
    ])
    missing = required - set(frame.columns)
    if missing:
        raise ValueError(f"Training data missing required columns: {', '.join(sorted(missing))}")
    frame = frame.dropna(subset=list(required))
    if frame["shipment_id"].nunique() < 20:
        raise ValueError("At least 20 distinct labeled shipments are required for a group holdout")
    if (frame[LABEL] < 0).any() or (frame["physics_remaining_hours"] < 0).any():
        raise ValueError("Remaining shelf-life values must be non-negative")

    groups = frame["shipment_id"].astype(str)
    splitter = GroupShuffleSplit(n_splits=1, test_size=0.2, random_state=42)
    train_idx, test_idx = next(splitter.split(frame, groups=groups))
    features = NUMERIC_FEATURES + ["product_type"]
    transformer = ColumnTransformer([
        ("numeric", "passthrough", NUMERIC_FEATURES),
        ("product", OneHotEncoder(handle_unknown="ignore", sparse_output=False), ["product_type"]),
    ])
    pipeline = Pipeline([
        ("features", transformer),
        ("residual", HistGradientBoostingRegressor(random_state=42)),
    ])
    residual = frame[LABEL] - frame["physics_remaining_hours"]
    pipeline.fit(frame.iloc[train_idx][features], residual.iloc[train_idx])
    predictions = frame.iloc[test_idx]["physics_remaining_hours"] + pipeline.predict(frame.iloc[test_idx][features])
    predictions = pd.Series(predictions).clip(
        lower=0, upper=frame.iloc[test_idx]["baseline_shelf_life_hours"].to_numpy()
    )
    score = mean_absolute_error(frame.iloc[test_idx][LABEL], predictions)
    Path(output_model).parent.mkdir(parents=True, exist_ok=True)
    joblib.dump({"pipeline": pipeline, "features": features}, output_model)
    return float(score)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("labels_csv", help="CSV with real, quality-controlled shipment labels")
    parser.add_argument("--output", default="artifacts/shelf_life_residual.joblib")
    args = parser.parse_args()
    error = train(args.labels_csv, args.output)
    print(f"Shipment-held-out MAE: {error:.3f} hours; review validation before deployment")
