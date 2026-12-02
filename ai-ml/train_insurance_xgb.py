"""Train a claims model only from explicitly supplied real claim snapshots.

CSV requirements: quote-time feature fields in insurance_features.py,
shipment_id, customer_id (split group only), snapshot_at, claim_occurred,
claim_reported_at, label_observed_through, and baseline_lstm_risk_score.
"""

import argparse
from datetime import datetime, timezone
import json
import os

import joblib
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    average_precision_score, brier_score_loss, log_loss, precision_score,
    recall_score, roc_auc_score,
)
from sklearn.calibration import calibration_curve

from insurance_features import FEATURE_NAMES, NUMERIC_FEATURES, build_insurance_features

SEED = 42


def time_group_split(frame):
    """Chronological 60/20/20 split; shipment/customer groups never cross."""
    if frame["shipment_id"].duplicated().any():
        raise ValueError("Provide one quote-time snapshot per shipment to prevent group leakage")
    ordered = frame.sort_values("snapshot_at", kind="stable").reset_index(drop=True)
    first_time = ordered["snapshot_at"].iloc[int(len(ordered) * 0.50)]
    second_time = ordered["snapshot_at"].iloc[int(len(ordered) * 0.65)]
    third_time = ordered["snapshot_at"].iloc[int(len(ordered) * 0.80)]
    groups = ordered.groupby("customer_id")["snapshot_at"].agg(["min", "max"])
    train_customers = groups.index[groups["max"] < first_time]
    calibration_customers = groups.index[(groups["min"] >= first_time) & (groups["max"] < second_time)]
    validation_customers = groups.index[(groups["min"] >= second_time) & (groups["max"] < third_time)]
    test_customers = groups.index[groups["min"] >= third_time]
    splits = tuple(ordered[ordered["customer_id"].isin(customers)] for customers in (
        train_customers, calibration_customers, validation_customers, test_customers,
    ))
    if min(map(len, splits)) < 10:
        raise ValueError("Each chronological split requires at least ten independent customer snapshots")
    for part, split in zip(splits, ("train", "calibration", "validation", "test")):
        counts = part["claim_occurred"].value_counts()
        if min(counts.get(0, 0), counts.get(1, 0)) < 5:
            raise ValueError(f"{split} split must contain at least five samples of each claim outcome")
    return splits


def risk_metrics(y_true, probabilities, threshold=0.5):
    labels = np.asarray(y_true, dtype=int)
    scores = np.clip(np.asarray(probabilities, dtype=float), 1e-7, 1 - 1e-7)
    predicted = scores >= threshold
    return {
        "roc_auc": float(roc_auc_score(labels, scores)),
        "pr_auc": float(average_precision_score(labels, scores)),
        "brier_score": float(brier_score_loss(labels, scores)),
        "log_loss": float(log_loss(labels, scores, labels=[0, 1])),
        "precision_at_0_5": float(precision_score(labels, predicted, zero_division=0)),
        "recall_at_0_5": float(recall_score(labels, predicted, zero_division=0)),
        "calibration_curve_10_bins": [
            {"mean_predicted_probability": float(mean), "observed_frequency": float(observed)}
            for observed, mean in zip(*calibration_curve(labels, scores, n_bins=10, strategy="quantile"))
        ],
    }


def baseline_ranking_metrics(y_true, risk_scores, threshold=50.0):
    """Compare legacy scores as rankings only, never as claim probabilities."""
    labels = np.asarray(y_true, dtype=int)
    scores = np.asarray(risk_scores, dtype=float)
    predicted = scores >= threshold
    return {
        "roc_auc": float(roc_auc_score(labels, scores)),
        "pr_auc": float(average_precision_score(labels, scores)),
        "precision_at_score_50": float(precision_score(labels, predicted, zero_division=0)),
        "recall_at_score_50": float(recall_score(labels, predicted, zero_division=0)),
        "probability_metrics": "not_applicable; existing LSTM score is not a calibrated claim probability",
    }


def _matrix(frame):
    return np.stack([
        build_insurance_features(row)
        for row in frame.loc[:, NUMERIC_FEATURES].to_dict(orient="records")
    ])


def train(csv_path, output_path, target_horizon_days, asserted_real_data):
    if not asserted_real_data:
        raise ValueError("Refusing training without --assert-real-claims-data; simulator data is not a valid target")
    try:
        from xgboost import XGBClassifier
    except ImportError as exc:
        raise RuntimeError("Install the pinned project XGBoost dependency before training") from exc

    data = pd.read_csv(csv_path)
    required = {
        "shipment_id", "customer_id", "snapshot_at", "claim_occurred",
        "claim_reported_at", "label_observed_through",
        "baseline_lstm_risk_score", *NUMERIC_FEATURES,
    }
    missing = required.difference(data.columns)
    if missing:
        raise ValueError(f"Training CSV is missing required columns: {sorted(missing)}")
    if len(data) < 100:
        raise ValueError("At least 100 genuine shipment snapshots are required for a candidate model")
    if (data["shipment_id"].isna().any() or data["customer_id"].isna().any()
            or data["customer_id"].astype(str).str.strip().eq("").any()
            or data["snapshot_at"].isna().any()):
        raise ValueError("shipment_id, customer_id, and snapshot_at must be populated")
    baseline_scores = pd.to_numeric(data["baseline_lstm_risk_score"], errors="coerce")
    if baseline_scores.isna().any() or (~baseline_scores.between(0, 100)).any():
        raise ValueError("baseline_lstm_risk_score must be finite and within the legacy 0-100 score range")
    data["baseline_lstm_risk_score"] = baseline_scores
    data["snapshot_at"] = pd.to_datetime(data["snapshot_at"], utc=True, errors="raise")
    data["claim_occurred"] = pd.to_numeric(data["claim_occurred"], errors="raise").astype(int)
    if not set(data["claim_occurred"].unique()).issubset({0, 1}):
        raise ValueError("claim_occurred must contain binary 0/1 labels")
    positive = data["claim_occurred"] == 1
    report_dates = pd.to_datetime(data.loc[positive, "claim_reported_at"], utc=True, errors="coerce")
    observed_through = pd.to_datetime(data["label_observed_through"], utc=True, errors="coerce")
    if observed_through.isna().any():
        raise ValueError("Every sample requires outcome follow-up through the full target horizon")
    horizon_end = data["snapshot_at"] + pd.to_timedelta(target_horizon_days, unit="D")
    if (observed_through < horizon_end).any():
        raise ValueError("Outcome follow-up does not cover the configured prediction horizon")
    if report_dates.isna().any() or (report_dates <= data.loc[positive, "snapshot_at"]).any():
        raise ValueError("Positive claim outcomes must be recorded after the quote-time snapshot")
    if (report_dates > horizon_end.loc[positive]).any():
        raise ValueError("A positive claim occurred outside the configured prediction horizon")
    if data.loc[~positive, "claim_reported_at"].notna().any():
        raise ValueError("Non-claim samples must not contain a claim outcome timestamp")
    if data["claim_occurred"].sum() < 20:
        raise ValueError("At least 20 positive claim outcomes are required")
    if target_horizon_days <= 0:
        raise ValueError("target_horizon_days must be positive")

    train_df, calibration_df, validation_df, test_df = time_group_split(data)
    x_train, x_cal, x_val, x_test = map(_matrix, (train_df, calibration_df, validation_df, test_df))
    y_train = train_df["claim_occurred"].to_numpy()
    y_cal = calibration_df["claim_occurred"].to_numpy()
    y_val = validation_df["claim_occurred"].to_numpy()
    y_test = test_df["claim_occurred"].to_numpy()

    positives = int(y_train.sum())
    negatives = len(y_train) - positives
    model = XGBClassifier(
        objective="binary:logistic", eval_metric="logloss", n_estimators=250,
        max_depth=4, learning_rate=0.04, subsample=0.85, colsample_bytree=0.85,
        reg_lambda=1.0, scale_pos_weight=negatives / max(1, positives),
        random_state=SEED, n_jobs=1,
    )
    train_features = pd.DataFrame(x_train, columns=FEATURE_NAMES)
    calibration_features = pd.DataFrame(x_cal, columns=FEATURE_NAMES)
    validation_features = pd.DataFrame(x_val, columns=FEATURE_NAMES)
    test_features = pd.DataFrame(x_test, columns=FEATURE_NAMES)
    model.fit(train_features, y_train)

    val_scores = model.predict_proba(validation_features)[:, 1]
    val_baseline = validation_df["baseline_lstm_risk_score"].to_numpy(dtype=float)
    candidate_validation = baseline_ranking_metrics(y_val, val_scores * 100.0, threshold=50.0)
    baseline_validation = baseline_ranking_metrics(y_val, val_baseline, threshold=50.0)
    candidate_selected = (
        candidate_validation["pr_auc"] > baseline_validation["pr_auc"]
        and candidate_validation["roc_auc"] >= baseline_validation["roc_auc"]
    )

    raw_cal = np.clip(model.predict_proba(calibration_features)[:, 1], 1e-7, 1 - 1e-7)
    cal_logits = np.log(raw_cal / (1 - raw_cal)).reshape(-1, 1)
    calibrator = LogisticRegression(random_state=SEED).fit(cal_logits, y_cal)
    raw_test = model.predict_proba(test_features)[:, 1]
    test_logits = np.log(np.clip(raw_test, 1e-7, 1 - 1e-7) / np.clip(1 - raw_test, 1e-7, 1))
    calibrated_test = calibrator.predict_proba(test_logits.reshape(-1, 1))[:, 1]
    baseline = test_df["baseline_lstm_risk_score"].to_numpy(dtype=float)
    metrics = {
        "xgboost_uncalibrated": risk_metrics(y_test, raw_test),
        "xgboost_platt_calibrated": risk_metrics(y_test, calibrated_test),
        "existing_lstm_baseline": baseline_ranking_metrics(y_test, baseline),
        "validation_candidate_comparison": {
            "xgboost_ranking": candidate_validation,
            "existing_lstm_ranking": baseline_validation,
            "selected_for_further_review": candidate_selected,
            "selection_rule": "validation PR-AUC must improve and ROC-AUC must not decrease",
        },
    }
    os.makedirs(os.path.dirname(os.path.abspath(output_path)), exist_ok=True)
    background_size = min(50, len(x_train))
    background_rows = np.random.default_rng(SEED).choice(len(x_train), size=background_size, replace=False)
    joblib.dump({
        "model": model, "calibrator": calibrator, "feature_names": list(FEATURE_NAMES),
        "background": x_train[background_rows],
    }, output_path)
    metadata = {
        "model_type": "xgboost_binary_classifier",
        "model_version": "claims-xgb-v1",
        "training_timestamp": datetime.now(timezone.utc).isoformat(),
        "dataset_path": os.path.basename(csv_path),
        "dataset_type": "real_claims_asserted_by_operator",
        "target": "claim_occurred",
        "prediction_horizon_days": int(target_horizon_days),
        "split": "chronological 50/15/15/20 train/calibration/validation/test; one snapshot per shipment; crossing customer groups excluded",
        "calibration": "Platt scaling fit on calibration partition only",
        "calibration_status": "candidate; evaluated on untouched chronological test partition",
        "candidate_selected": bool(candidate_selected),
        "feature_names": list(FEATURE_NAMES),
        "feature_types": {name: "float32; nullable; NaN plus missing indicator" for name in NUMERIC_FEATURES},
        "metrics": metrics,
        "counts": {
            "source_rows": len(data),
            "train": len(train_df), "calibration": len(calibration_df),
            "validation": len(validation_df), "test": len(test_df),
            "excluded_at_customer_time_boundaries": len(data) - len(train_df) - len(calibration_df) - len(validation_df) - len(test_df),
        },
        "validated_for_prediction": False,
        "validated_for_pricing": False,
        "approval_note": "Candidate only. Independent validation and actuarial approval are required before enabling inference or pricing.",
    }
    with open(output_path + ".metadata.json", "w", encoding="utf-8") as stream:
        json.dump(metadata, stream, indent=2)
    return metadata


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("csv_path")
    parser.add_argument("--output", default=os.path.join(os.path.dirname(__file__), "artifacts", "insurance_xgb_candidate.joblib"))
    parser.add_argument("--target-horizon-days", type=int, required=True)
    parser.add_argument("--assert-real-claims-data", action="store_true")
    args = parser.parse_args()
    print(json.dumps(train(args.csv_path, args.output, args.target_horizon_days, args.assert_real_claims_data), indent=2))


if __name__ == "__main__":
    main()
