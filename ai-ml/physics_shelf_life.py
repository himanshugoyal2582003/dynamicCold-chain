"""Shipment-scoped Q10 thermal-age accounting (experimental, not food-safety advice)."""

from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime, timezone
import math
import os
import sqlite3
import threading
from contextlib import contextmanager


@dataclass
class ThermalState:
    timestamp: datetime
    temperature: float
    equivalent_age_hours: float
    baseline_hours: float
    reference_temperature: float
    q10: float


class ThermalAgeTracker:
    def __init__(self, max_shipments: int = 5000, large_gap_hours: float = 6.0,
                 db_path: str | None = None):
        if max_shipments < 1 or not math.isfinite(large_gap_hours) or large_gap_hours <= 0:
            raise ValueError("max_shipments and large_gap_hours must be positive")
        self.max_shipments = max_shipments
        self.large_gap_hours = large_gap_hours
        self.db_path = db_path
        self._lock = threading.RLock()
        self._states: OrderedDict[str, ThermalState] = OrderedDict()
        if self.db_path:
            os.makedirs(os.path.dirname(os.path.abspath(self.db_path)), exist_ok=True)
            with self._connection() as db:
                db.execute("""CREATE TABLE IF NOT EXISTS shipment_thermal_age (
                    shipment_id TEXT PRIMARY KEY, timestamp TEXT NOT NULL, temperature REAL NOT NULL,
                    equivalent_age_hours REAL NOT NULL, baseline_hours REAL NOT NULL,
                    reference_temperature REAL NOT NULL, q10 REAL NOT NULL, updated_at TEXT NOT NULL
                )""")
                rows = db.execute(
                    "SELECT shipment_id,timestamp,temperature,equivalent_age_hours,baseline_hours,"
                    "reference_temperature,q10 FROM shipment_thermal_age ORDER BY updated_at DESC LIMIT ?",
                    (max_shipments,),
                ).fetchall()
                db.execute(
                    "DELETE FROM shipment_thermal_age WHERE shipment_id NOT IN "
                    "(SELECT shipment_id FROM shipment_thermal_age ORDER BY updated_at DESC LIMIT ?)",
                    (max_shipments,),
                )
            for row in reversed(rows):
                self._states[row[0]] = ThermalState(
                    self._timestamp(row[1]), *map(float, row[2:])
                )

    @staticmethod
    def _timestamp(value) -> datetime:
        if isinstance(value, datetime):
            parsed = value
        elif isinstance(value, str):
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        else:
            raise ValueError("timestamp must be an ISO-8601 datetime")
        if parsed.tzinfo is None or parsed.utcoffset() is None:
            raise ValueError("timestamp must include a timezone")
        return parsed.astimezone(timezone.utc)

    @staticmethod
    def _finite(value, name: str) -> float:
        result = float(value)
        if not math.isfinite(result):
            raise ValueError(f"{name} must be finite")
        return result

    @staticmethod
    def _rate(temp: float, reference: float, q10: float) -> float:
        try:
            rate = q10 ** ((temp - reference) / 10.0)
        except OverflowError as error:
            raise ValueError("temperature produces a non-finite deterioration rate") from error
        if not math.isfinite(rate):
            raise ValueError("temperature produces a non-finite deterioration rate")
        return rate

    def reset_shipment(self, shipment_id: str) -> None:
        with self._lock:
            self._states.pop(shipment_id, None)
            if self.db_path:
                with self._connection() as db:
                    db.execute("DELETE FROM shipment_thermal_age WHERE shipment_id=?", (shipment_id,))

    def start_shipment(self, shipment_id: str, temperature: float, reference_temperature: float,
                       q10: float, timestamp, baseline_shelf_life_hours: float) -> dict:
        with self._lock:
            self.reset_shipment(shipment_id)
            result = self.update(shipment_id, temperature, reference_temperature, q10,
                                 timestamp, baseline_shelf_life_hours)
            result["data_gap"] = False
            return result

    @contextmanager
    def _connection(self):
        connection = sqlite3.connect(self.db_path)
        try:
            yield connection
            connection.commit()
        except Exception:
            connection.rollback()
            raise
        finally:
            connection.close()

    def update(self, shipment_id: str, temperature: float, reference_temperature: float,
               q10: float, timestamp, baseline_shelf_life_hours: float) -> dict:
        with self._lock:
            return self._update(shipment_id, temperature, reference_temperature, q10,
                                timestamp, baseline_shelf_life_hours)

    def _update(self, shipment_id: str, temperature: float, reference_temperature: float,
                q10: float, timestamp, baseline_shelf_life_hours: float) -> dict:
        key = str(shipment_id or "").strip()
        if not key:
            raise ValueError("shipment_id is required")
        temp = self._finite(temperature, "temperature")
        reference = self._finite(reference_temperature, "reference_temperature")
        factor = self._finite(q10, "q10")
        baseline = self._finite(baseline_shelf_life_hours, "baseline_shelf_life_hours")
        observed_at = self._timestamp(timestamp)
        if factor <= 0 or baseline <= 0:
            raise ValueError("q10 and baseline shelf life must be positive")

        state = self._states.get(key)
        gap = state is None
        interval_seconds = None
        temperature_change_c = None
        if state is None:
            state = ThermalState(observed_at, temp, 0.0, baseline, reference, factor)
            self._states[key] = state
        elif observed_at < state.timestamp:
            gap = True
            interval_seconds = (observed_at - state.timestamp).total_seconds()
            temperature_change_c = abs(temp - state.temperature)
        elif observed_at > state.timestamp:
            elapsed = (observed_at - state.timestamp).total_seconds() / 3600.0
            interval_seconds = elapsed * 3600.0
            temperature_change_c = abs(temp - state.temperature)
            gap = elapsed > self.large_gap_hours
            # Trapezoidal integration of the rate across consecutive readings.
            state.equivalent_age_hours += elapsed * (
                self._rate(state.temperature, state.reference_temperature, state.q10)
                + self._rate(temp, reference, factor)
            ) / 2.0
            state.timestamp = observed_at
            state.temperature = temp
            state.reference_temperature = reference
            state.q10 = factor
            state.baseline_hours = baseline
        else:
            interval_seconds = 0.0
            temperature_change_c = abs(temp - state.temperature)
        self._states.move_to_end(key)
        while len(self._states) > self.max_shipments:
            evicted, _ = self._states.popitem(last=False)
            if self.db_path:
                with self._connection() as db:
                    db.execute("DELETE FROM shipment_thermal_age WHERE shipment_id=?", (evicted,))

        if self.db_path:
            with self._connection() as db:
                db.execute(
                    """INSERT INTO shipment_thermal_age VALUES(?,?,?,?,?,?,?,?)
                    ON CONFLICT(shipment_id) DO UPDATE SET timestamp=excluded.timestamp,
                    temperature=excluded.temperature,equivalent_age_hours=excluded.equivalent_age_hours,
                    baseline_hours=excluded.baseline_hours,reference_temperature=excluded.reference_temperature,
                    q10=excluded.q10,updated_at=excluded.updated_at""",
                    (key, state.timestamp.isoformat(), state.temperature, state.equivalent_age_hours,
                     state.baseline_hours, state.reference_temperature, state.q10,
                     datetime.now(timezone.utc).isoformat()),
                )

        remaining = max(0.0, state.baseline_hours - state.equivalent_age_hours)
        quality = max(0.0, min(100.0, remaining / state.baseline_hours * 100.0))
        return {
            "equivalent_age_hours": state.equivalent_age_hours,
            "physics_remaining_hours": remaining,
            "quality_retention_pct": quality,
            "data_gap": gap,
            "interval_seconds": interval_seconds,
            "temperature_change_c": temperature_change_c,
        }
