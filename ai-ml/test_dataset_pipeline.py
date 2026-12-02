import unittest

import numpy as np
import pandas as pd

from dataset_pipeline import build_sequences, prepare_frame, split_by_group_time
from simulator import PRODUCT_PROFILES


def make_frame(shipments=6, rows_per=4, labels=True):
    product = next(iter(PRODUCT_PROFILES))
    rows = []
    for shipment in range(shipments):
        for step in range(rows_per):
            row = {
                "timestamp": f"2025-01-{shipment + 1:02d}T{step:02d}:00:00+00:00",
                "shipment_id": f"ship-{shipment}", "product_type": product,
                "temperature_c": 4 + step * .1, "humidity_pct": 70,
                "door_open": step == 1, "speed_kmh": 25,
                "data_source": "real_telemetry", "data_quality_status": "valid",
                "target_temperature_c": 4,
            }
            if labels:
                row.update({"remaining_shelf_life_hours": 24, "spoilage_confirmed": 0,
                    "label_source": "inspection-record", "label_timestamp": f"2025-01-{shipment + 2:02d}T00:00:00Z",
                    "label_quality_status": "validated"})
            rows.append(row)
    return pd.DataFrame(rows)


class DatasetPipelineTests(unittest.TestCase):
    def test_valid_rows_normalize_timezone_and_provenance(self):
        prepared = prepare_frame(make_frame())
        self.assertEqual(len(prepared.records), 24)
        self.assertEqual(str(prepared.records.timestamp.dt.tz), "UTC")
        self.assertEqual(prepared.quality_report["by_source"]["real_telemetry"], 24)

    def test_invalid_sensor_and_unprovenanced_label_quarantined_with_reasons(self):
        frame = make_frame()
        frame.loc[0, "temperature_c"] = 150
        frame.loc[1, "label_source"] = None
        prepared = prepare_frame(frame)
        self.assertEqual(prepared.quality_report["rejected_records"], 2)
        reasons = sum(prepared.quarantined._reject_reasons.tolist(), [])
        self.assertIn("invalid_temperature_c", reasons)
        self.assertIn("label_missing_provenance", reasons)

    def test_duplicate_sensor_timestamp_is_quarantined(self):
        frame = make_frame()
        frame["sensor_id"] = "sensor-a"
        frame = pd.concat([frame, frame.iloc[[0]]], ignore_index=True)
        prepared = prepare_frame(frame)
        self.assertEqual(prepared.quality_report["duplicate_records"], 1)

    def test_sequences_are_chronological_shipment_scoped_and_labelled(self):
        prepared = prepare_frame(make_frame())
        x, y, metadata = build_sequences(prepared.records, window=3)
        self.assertEqual(x.shape, (12, 3, 8))
        self.assertEqual(y.shape, (12, 2))
        self.assertEqual(metadata.shipment_id.nunique(), 6)
        self.assertTrue(np.all(np.diff(prepared.records[prepared.records.shipment_id == metadata.iloc[0].shipment_id].timestamp.astype("int64")) > 0))

    def test_simulated_labels_are_not_eligible_for_validated_training(self):
        frame = make_frame()
        frame["data_source"] = "simulated"
        frame["label_quality_status"] = "simulated"
        prepared = prepare_frame(frame)
        x, y, _ = build_sequences(prepared.records, window=3)
        self.assertEqual(len(x), 0)
        self.assertEqual(len(y), 0)

    def test_split_separates_shipments_and_preserves_time_order(self):
        prepared = prepare_frame(make_frame())
        split = split_by_group_time(prepared.records)
        groups = [set(part.shipment_id) for part in split.values()]
        self.assertFalse(groups[0] & groups[1] or groups[1] & groups[2] or groups[0] & groups[2])
        self.assertLessEqual(split["train"].timestamp.max(), split["validation"].timestamp.min())
        self.assertLessEqual(split["validation"].timestamp.min(), split["test"].timestamp.min())


if __name__ == "__main__":
    unittest.main()
