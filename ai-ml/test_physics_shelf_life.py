from datetime import datetime, timedelta, timezone
from tempfile import TemporaryDirectory
from pathlib import Path
import unittest

from physics_shelf_life import ThermalAgeTracker


class TestThermalAgeTracker(unittest.TestCase):
    def setUp(self):
        self.tracker = ThermalAgeTracker(large_gap_hours=3)
        self.start = datetime(2025, 1, 1, tzinfo=timezone.utc)

    def update(self, shipment="s1", hours=0, temp=4.0, baseline=100.0):
        return self.tracker.update(shipment, temp, 4.0, 2.0,
                                   self.start + timedelta(hours=hours), baseline)

    def test_reference_temperature_accumulates_elapsed_age(self):
        self.update()
        result = self.update(hours=2)
        self.assertAlmostEqual(result["equivalent_age_hours"], 2)
        self.assertAlmostEqual(result["physics_remaining_hours"], 98)

    def test_warm_temperature_deteriorates_faster_than_reference(self):
        self.update(temp=4)
        warm = self.update(hours=1, temp=14)
        self.assertGreater(warm["equivalent_age_hours"], 1)

    def test_cold_temperature_deteriorates_slower_than_reference(self):
        self.update(temp=4)
        cold = self.update(hours=1, temp=-6)
        self.assertLess(cold["equivalent_age_hours"], 1)

    def test_multiple_intervals_integrate_trapezoidal_rate(self):
        self.update(temp=4)
        self.update(hours=1, temp=14)
        result = self.update(hours=2, temp=14)
        self.assertAlmostEqual(result["equivalent_age_hours"], 3.5)

    def test_duplicate_and_out_of_order_do_not_double_count_or_rewind(self):
        self.update()
        first = self.update(hours=2)
        duplicate = self.update(hours=2, temp=20)
        older = self.update(hours=1, temp=30)
        self.assertEqual(duplicate["equivalent_age_hours"], first["equivalent_age_hours"])
        self.assertEqual(older["equivalent_age_hours"], first["equivalent_age_hours"])
        self.assertTrue(older["data_gap"])

    def test_large_gap_is_integrated_and_flagged(self):
        self.update()
        result = self.update(hours=5)
        self.assertTrue(result["data_gap"])
        self.assertEqual(result["equivalent_age_hours"], 5)

    def test_shipments_are_independent_and_resettable(self):
        self.update("a")
        a = self.update("a", hours=2)
        b = self.update("b", hours=2)
        self.assertEqual(a["equivalent_age_hours"], 2)
        self.assertEqual(b["equivalent_age_hours"], 0)
        self.tracker.reset_shipment("a")
        self.assertEqual(self.update("a", hours=3)["equivalent_age_hours"], 0)

    def test_explicit_shipment_start_has_no_initial_data_gap(self):
        result = self.tracker.start_shipment("new", 4, 4, 2, self.start, 100)
        self.assertFalse(result["data_gap"])
        self.assertEqual(result["equivalent_age_hours"], 0)

    def test_invalid_values_and_timezone_are_rejected(self):
        for value in (float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                self.update(temp=value)
        with self.assertRaises(ValueError):
            self.tracker.update("x", 4, 4, 2, "2025-01-01T00:00:00", 100)
        with self.assertRaises(ValueError):
            self.tracker.update("x", 4, 4, 2, self.start, 0)
        with self.assertRaises(ValueError):
            self.tracker.update("", 4, 4, 2, self.start, 100)

    def test_remaining_and_quality_are_bounded_and_state_is_bounded(self):
        self.tracker = ThermalAgeTracker(max_shipments=1)
        self.update("a", baseline=1)
        result = self.update("a", hours=10, baseline=1)
        self.assertGreaterEqual(result["physics_remaining_hours"], 0)
        self.assertGreaterEqual(result["quality_retention_pct"], 0)
        self.assertLessEqual(result["quality_retention_pct"], 100)
        self.update("b")
        self.assertEqual(len(self.tracker._states), 1)

    def test_thermal_state_recovers_after_tracker_restart(self):
        with TemporaryDirectory() as folder:
            path = str(Path(folder) / "thermal.sqlite")
            before_restart = ThermalAgeTracker(db_path=path)
            before_restart.update("persisted", 4, 4, 2, self.start, 100)
            before_restart.update("persisted", 14, 4, 2, self.start + timedelta(hours=2), 100)
            after_restart = ThermalAgeTracker(db_path=path)
            recovered = after_restart.update(
                "persisted", 14, 4, 2, self.start + timedelta(hours=3), 100
            )
            self.assertAlmostEqual(recovered["equivalent_age_hours"], 5)
            self.assertAlmostEqual(recovered["physics_remaining_hours"], 95)


if __name__ == "__main__":
    unittest.main()
