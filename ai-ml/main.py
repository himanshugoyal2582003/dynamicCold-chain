import asyncio
import logging
import math
import os
import secrets
import re
from pathlib import Path
from dotenv import load_dotenv
from threading import Lock

load_dotenv(Path(__file__).resolve().with_name(".env"))
import requests
from datetime import datetime, timezone
from typing import Dict, List, Set, Optional
from fastapi import FastAPI, WebSocket, WebSocketDisconnect, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware
from models import (
    ShipmentTelemetry,
    AnomalyInjectionRequest,
    ShelfLifePredictionRequest,
    ShelfLifePredictionResponse,
    RawIoTTelemetry,
    ProcessedIoTTelemetry,
    InsurancePricingRequest,
    InsurancePricingResponse,
)
from simulator import fleet_manager, resolve_product_profile
from lstm_engine import lstm_engine
from telemetry_outbox import TelemetryOutbox, QueueFull
from prediction_uncertainty import assess_sensor_data_quality, estimate_prediction_uncertainty
from insurance_features import snapshot_from_legacy_inputs
from insurance_model import StructuredInsuranceRiskModel
from insurance_pricing import illustrative_tier, price_from_validated_expected_loss


def attach_shelf_life_uncertainty(
    prediction: Dict, *, temperature, humidity, target_temperature, door_open,
    product_type, timestamp, timestamp_provided: bool,
) -> Dict:
    quality = assess_sensor_data_quality(
        temperature=temperature,
        humidity=humidity,
        target_temperature=target_temperature,
        door_open=door_open,
        product_type=product_type,
        timestamp=timestamp,
        timestamp_provided=timestamp_provided,
        thermal_data_gap=bool(prediction.get("data_gap")),
        interval_seconds=prediction.pop("_sensor_interval_seconds", None),
        temperature_change_c=prediction.pop("_temperature_change_c", None),
    )
    prediction_method = prediction.get("shelf_life_model_type") or "unknown"
    point = float(prediction["shelf_life_remaining_hours"])
    uncertainty = estimate_prediction_uncertainty(
        point, prediction_method, quality, calibrated=False, model_validated=False,
    )
    prediction.update({
        "estimated_remaining_shelf_life_hours": point,
        "prediction_interval": {
            "lower_hours": None,
            "upper_hours": None,
            "coverage": None,
            "calibrated": False,
            "method": None,
            "unit": "hours",
        },
        "uncertainty": uncertainty,
        "data_quality": quality,
        "prediction_method": prediction_method,
        "prediction_timestamp": timestamp,
    })
    return prediction

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("coldchain-aiml")
insurance_risk_model = StructuredInsuranceRiskModel()

app = FastAPI(
    title="Cold-Chain AI/ML & Telemetry Service",
    description="Real-time simulated telemetry generator and predictive shelf-life service per truck",
    version="1.0.0",
)

SERVICE_TOKEN = os.getenv("AIML_SERVICE_TOKEN", "").strip()
BACKEND_INGEST_SECRET = os.getenv("IOT_INGEST_SECRET", "").strip()
TELEMETRY_MONITOR_TOKEN = os.getenv("TELEMETRY_MONITOR_TOKEN", "").strip()
OUTBOX_PATH = os.getenv("TELEMETRY_OUTBOX_PATH", "").strip()
outbox = None
outbox_lock = Lock()
outbox_task = None
outbox_stop = None
IS_PRODUCTION = os.getenv("NODE_ENV", "").lower() == "production" or os.getenv("ENV", "").lower() == "production"

if IS_PRODUCTION and not SERVICE_TOKEN:
    raise RuntimeError("AIML_SERVICE_TOKEN must be configured in production.")
if OUTBOX_PATH:
    if not SERVICE_TOKEN or not BACKEND_INGEST_SECRET or not TELEMETRY_MONITOR_TOKEN or TELEMETRY_MONITOR_TOKEN == SERVICE_TOKEN:
        raise RuntimeError("Durable telemetry requires ingest and separate producer and monitor tokens.")
    outbox = TelemetryOutbox(OUTBOX_PATH)

def has_valid_service_token(token: str | None) -> bool:
    if not SERVICE_TOKEN:
        return not IS_PRODUCTION
    return bool(token) and secrets.compare_digest(token, SERVICE_TOKEN)

@app.middleware("http")
async def require_service_auth(request, call_next):
    # Health checks disclose no fleet data and must remain probeable.
    if request.url.path == "/health":
        return await call_next(request)
    if request.url.path.startswith("/internal/telemetry-outbox"):
        if TELEMETRY_MONITOR_TOKEN and secrets.compare_digest(
            request.headers.get("x-service-token", "").encode(), TELEMETRY_MONITOR_TOKEN.encode()
        ):
            return await call_next(request)
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=401, content={"detail": "Monitor authentication required"})
    if not has_valid_service_token(request.headers.get("x-service-token")):
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=401, content={"detail": "Service authentication required"})
    return await call_next(request)

# Enable CORS for frontend and Streamlit
app.add_middleware(
    CORSMiddleware,
    allow_origins=[origin.strip() for origin in os.getenv("AIML_CORS_ORIGINS", "http://localhost:3001").split(",")],
    allow_credentials=False,
    allow_methods=["POST", "GET"],
    allow_headers=["Content-Type", "x-service-token"],
)

# In-memory connection manager for WebSockets
class ConnectionManager:
    def __init__(self):
        # Maps truck_id -> set of active WebSockets
        self.active_connections: Dict[str, Set[WebSocket]] = {}

    async def connect(self, truck_id: str, websocket: WebSocket):
        await websocket.accept()
        if truck_id not in self.active_connections:
            self.active_connections[truck_id] = set()
        self.active_connections[truck_id].add(websocket)
        logger.info(f"WebSocket client connected for truck {truck_id}. Active: {len(self.active_connections[truck_id])}")

    def disconnect(self, truck_id: str, websocket: WebSocket):
        if truck_id in self.active_connections:
            self.active_connections[truck_id].discard(websocket)
            if not self.active_connections[truck_id]:
                del self.active_connections[truck_id]
        logger.info(f"WebSocket client disconnected for truck {truck_id}")

    async def broadcast_to_truck(self, truck_id: str, data: dict):
        if truck_id in self.active_connections:
            dead_sockets = set()
            for connection in self.active_connections[truck_id]:
                try:
                    await connection.send_json(data)
                except Exception:
                    dead_sockets.add(connection)
            for dead in dead_sockets:
                self.active_connections[truck_id].discard(dead)

manager = ConnectionManager()

# Background task: updates fleet telemetry and broadcasts every 10 seconds
async def background_telemetry_loop():
    logger.info("Background telemetry loop started (10-second interval per truck)")
    while True:
        try:
            for truck_id in fleet_manager.get_all_truck_ids():
                sim = fleet_manager.get_simulator(truck_id)
                telemetry = sim.update_step()
                await manager.broadcast_to_truck(truck_id, telemetry.model_dump())
        except Exception as e:
            logger.error(f"Error in background telemetry loop: {e}")
        await asyncio.sleep(10.0)

@app.on_event("startup")
async def startup_event():
    global outbox_task, outbox_stop
    asyncio.create_task(background_telemetry_loop())
    if outbox is not None:
        outbox_stop = asyncio.Event()
        outbox_task = asyncio.create_task(deliver_telemetry())


async def deliver_telemetry():
    backend = os.getenv("BACKEND_API_URL", "http://localhost:4000").rstrip("/")
    while not outbox_stop.is_set():
        try:
            dispatched = await asyncio.to_thread(
                outbox.dispatch_one, backend + "/api/iot/delivery/accept", BACKEND_INGEST_SECRET
            )
        except Exception:
            logger.warning("Telemetry delivery worker could not process the queue")
            dispatched = False
        try:
            await asyncio.wait_for(outbox_stop.wait(), 0.05 if dispatched else 1)
        except asyncio.TimeoutError:
            pass


@app.on_event("shutdown")
async def stop_delivery():
    if outbox_task is not None:
        outbox_stop.set()
        await outbox_task
        outbox.close()


@app.get("/internal/telemetry-outbox")
def outbox_status():
    return outbox.metrics() if outbox is not None else {"enabled": False}


@app.post("/internal/telemetry-outbox/{identifier}/replay")
def outbox_replay(identifier: str, body: dict):
    actor = body.get("actor")
    if not re.fullmatch(r"[0-9a-f]{64}", identifier) or not isinstance(actor, str) or not re.fullmatch(r"[a-f0-9-]{36}", actor):
        raise HTTPException(400, "Invalid replay inputs")
    if outbox is None:
        raise HTTPException(503, "Durable telemetry is disabled")
    if not outbox.replay(identifier, actor):
        raise HTTPException(409, "Event is not a dead letter")
    return {"queued": True}

@app.get("/health")
def health_check():
    return {
        "status": "healthy",
        "service": "coldchain-aiml",
        "spoilage_lstm_loaded": lstm_engine.spoilage_loaded,
        "insurance_lstm_loaded": lstm_engine.insurance_loaded,
        "active_trucks": fleet_manager.get_all_truck_ids(),
    }

@app.get("/api/trucks")
def list_trucks():
    trucks = []
    for tid in fleet_manager.get_all_truck_ids():
        sim = fleet_manager.get_simulator(tid)
        trucks.append({
            "truck_id": tid,
            "plate_number": sim.plate_number,
            "shipment_id": sim.shipment_id,
            "product_type": sim.product_type,
            "target_temp": sim.target_temp,
            "current_temp": round(sim.current_temp, 2),
            "refrigeration_status": sim.refrigeration_status,
            "destination": sim.corridor["destination"],
        })
    return {"trucks": trucks}

@app.get("/api/trucks/{truck_id}/telemetry")
def get_truck_telemetry(
    truck_id: str,
    target_temp: Optional[float] = None,
    product_type: Optional[str] = None,
):
    sim = fleet_manager.get_simulator(truck_id)
    sim.configure(target_temp=target_temp, product_type=product_type)
    latest = sim.update_step()
    latest_dict = latest.model_dump()
    lstm_out = lstm_engine.predict_spoilage(
        truck_key=truck_id,
        product_type=latest.product_type,
        temperature=latest.temperature,
        target_temp=latest.target_temp,
        humidity=latest.humidity,
        door_open=latest.door_open,
        speed_kmh=latest.gps_coordinates.speed_kmh,
        shipment_id=latest.shipment_id,
        timestamp=latest.timestamp,
    )
    attach_shelf_life_uncertainty(
        lstm_out, temperature=latest.temperature, humidity=latest.humidity,
        target_temperature=latest.target_temp, door_open=latest.door_open,
        product_type=latest.product_type, timestamp=latest.timestamp, timestamp_provided=True,
    )
    latest_dict.update({
        "anomaly_score": lstm_out["spoilage_risk"],
        "spoilage_risk_level": lstm_out["spoilage_risk_level"],
        "shelf_life_remaining_hours": lstm_out["shelf_life_remaining_hours"],
        "quality_retention_pct": lstm_out["quality_retention_pct"],
        "good_env_rsl_hours": lstm_out["good_env_rsl_hours"],
        "bad_env_rsl_hours": lstm_out["bad_env_rsl_hours"],
        "environment_condition": lstm_out["environment_condition"],
        "alert_message": lstm_out["alert_message"] or latest_dict.get("alert_message"),
        "model_type": lstm_out["model_type"],
        "physics_remaining_hours": lstm_out["physics_remaining_hours"],
        "equivalent_age_hours": lstm_out["equivalent_age_hours"],
        "ml_residual_hours": lstm_out["ml_residual_hours"],
        "shelf_life_model_type": lstm_out["shelf_life_model_type"],
        "data_gap": lstm_out["data_gap"],
        "explanation": lstm_out["explanation"],
        "estimated_remaining_shelf_life_hours": lstm_out["estimated_remaining_shelf_life_hours"],
        "prediction_interval": lstm_out["prediction_interval"],
        "uncertainty": lstm_out["uncertainty"],
        "data_quality": lstm_out["data_quality"],
        "prediction_method": lstm_out["prediction_method"],
        "prediction_timestamp": lstm_out["prediction_timestamp"],
    })
    return {
        "latest": latest_dict,
        "history": sim.history[-60:],  # Last 60 readings
    }

@app.post("/api/trucks/{truck_id}/inject-anomaly")
def inject_anomaly(truck_id: str, req: AnomalyInjectionRequest):
    sim = fleet_manager.get_simulator(truck_id)
    sim.inject_anomaly(req.anomaly_type, req.duration_seconds or 60, req.custom_temp)
    latest = sim.update_step()
    return {
        "success": True,
        "message": f"Anomaly '{req.anomaly_type}' applied to truck {truck_id}",
        "current_state": latest.model_dump(),
    }

@app.post("/api/predict/shelf-life", response_model=ShelfLifePredictionResponse)
def predict_shelf_life(req: ShelfLifePredictionRequest):
    if not all(math.isfinite(float(value)) for value in (
        req.average_temp, req.max_temp, req.humidity, req.transit_duration_hours
    )) or req.transit_duration_hours < 0:
        raise HTTPException(422, "Invalid shelf-life prediction inputs")
    profile = resolve_product_profile(req.product_type)
    base_hours = profile["baseline_shelf_life_hours"]

    # Stateless planning estimate: integrate the Q10 rate at the reported mean.
    try:
        rate = profile["q10"] ** ((req.average_temp - profile["target_temp"]) / 10.0)
    except OverflowError:
        raise HTTPException(422, "Temperature is outside the supported model range")
    equivalent_age = max(0.0, req.transit_duration_hours) * rate
    if not math.isfinite(equivalent_age):
        raise HTTPException(422, "Transit inputs exceed the supported model range")
    remaining = max(0.0, base_hours - equivalent_age)

    quality_pct = round(max(0.0, min(100.0, (remaining / base_hours) * 100.0)), 1)

    risk = "UNASSESSED"
    rec = "This experimental point estimate is not a safety assessment. Review sensor history and follow cold-chain operating procedures."
    data_quality = {
        "status": "degraded",
        "missing_features": ["timestamped_temperature_history", "door_open_history"],
        "stale_sensors": [],
        "invalid_sensors": [],
        "inconsistent_sensors": [],
        "out_of_distribution_inputs": [],
        "last_valid_reading_age_seconds": None,
        "reasons": ["Planning request does not contain timestamped shipment sensor history"],
    }
    for feature, value, low, high in (
        ("average_temperature", req.average_temp, -80.0, 60.0),
        ("maximum_temperature", req.max_temp, -80.0, 60.0),
        ("humidity", req.humidity, 0.0, 100.0),
    ):
        if not low <= value <= high:
            data_quality["invalid_sensors"].append(feature)
            data_quality["reasons"].append(f"{feature.replace('_', ' ').title()} is outside the supported sensor range")
    if req.max_temp < req.average_temp:
        data_quality["inconsistent_sensors"].append("temperature_summary")
        data_quality["reasons"].append("Maximum temperature is below average temperature")
    if data_quality["invalid_sensors"]:
        data_quality["status"] = "invalid"
    interval = {
        "lower_hours": None, "upper_hours": None, "coverage": None,
        "calibrated": False, "method": None, "unit": "hours",
    }
    uncertainty = estimate_prediction_uncertainty(
        remaining, "Physics-Q10-Experimental", data_quality,
        calibrated=False, model_validated=False,
    )

    return ShelfLifePredictionResponse(
        product_type=req.product_type,
        baseline_shelf_life_hours=base_hours,
        predicted_remaining_hours=round(remaining, 1),
        spoilage_risk_level=risk,
        quality_retention_pct=quality_pct,
        recommendation=rec,
        physics_remaining_hours=round(remaining, 1),
        equivalent_age_hours=round(equivalent_age, 2),
        model_type="Physics-Q10-Experimental",
        ml_residual_hours=None,
        data_gap=True,
        estimated_remaining_shelf_life_hours=round(remaining, 1),
        prediction_interval=interval,
        uncertainty=uncertainty,
        data_quality=data_quality,
        prediction_method="Physics-Q10-Experimental",
        prediction_timestamp=datetime.now(timezone.utc).isoformat(),
    )

# --- IoT Telemetry Processing Pipeline ---
# 1. Receives raw IoT telemetry from simulator / ESP32
# 2. Applies AI/ML predictive shelf-life & spoilage risk models
# 3. Forwards enriched telemetry to Main Backend (NestJS)
# 4. Returns processed payload with route recommendations
@app.post("/api/iot/process", response_model=ProcessedIoTTelemetry)
def process_iot_telemetry(req: RawIoTTelemetry, response: Response = None):
    if outbox is None:
        try:
            return process_telemetry(req)
        except (ValueError, OverflowError):
            raise HTTPException(422, "Invalid telemetry observation")
    try:
        if (not req.timestamp or not re.search(r"(?:Z|[+-]\d{2}:\d{2})$", req.timestamp)
                or not 0 < len(req.device_id.strip()) <= 100 or not 0 < len(req.connection_number.strip()) <= 50):
            raise ValueError("Missing observation time or identity")
        identifier = outbox.event_id(req.device_id, req.connection_number, req.timestamp)
        observed = datetime.fromisoformat(req.timestamp.replace("Z", "+00:00"))
        if (observed - datetime.now(timezone.utc)).total_seconds() > 5:
            raise ValueError("Observation time is ahead of the server clock")
        with outbox_lock:
            previous = outbox.existing(identifier)
            if response is not None:
                response.headers["X-Telemetry-Delivery"] = "queued"
            if previous is not None:
                return ProcessedIoTTelemetry.model_validate(previous)
            outbox.require_capacity()
            return process_telemetry(
                req, identifier, outbox.is_latest(req.connection_number, observed.timestamp())
            )
    except QueueFull:
        raise HTTPException(503, "Telemetry outbox is full", headers={"Retry-After": "5"})
    except (ValueError, OverflowError):
        raise HTTPException(422, "Invalid durable telemetry observation")


def process_telemetry(req: RawIoTTelemetry, identifier: str | None = None, record_history: bool = True):
    profile = resolve_product_profile(req.product_type)
    target_temp = req.target_temp if req.target_temp is not None else profile["target_temp"]
    truck_key = req.truck_id or req.connection_number or req.device_id
    speed = req.speed_kmh if req.speed_kmh is not None else 45.0
    ts = req.timestamp or datetime.now(timezone.utc).isoformat()
    observed_at = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    if observed_at.tzinfo is None or observed_at.utcoffset() is None:
        raise ValueError("timestamp must include a timezone")
    ts = observed_at.astimezone(timezone.utc).isoformat()
    if not all(math.isfinite(float(value)) for value in (req.temperature, target_temp, req.humidity, speed)):
        raise ValueError("sensor readings must be finite")

    lstm_out = lstm_engine.predict_spoilage(
        truck_key=truck_key,
        product_type=req.product_type,
        temperature=req.temperature,
        target_temp=target_temp,
        humidity=req.humidity,
        door_open=bool(req.door_open),
        speed_kmh=speed,
        shipment_id=req.shipment_id,
        timestamp=ts if req.timestamp is not None else None,
        record_history=record_history,
    )
    attach_shelf_life_uncertainty(
        lstm_out, temperature=req.temperature, humidity=req.humidity,
        target_temperature=target_temp,
        door_open=req.door_open if "door_open" in req.model_fields_set else None,
        product_type=req.product_type, timestamp=ts,
        timestamp_provided=req.timestamp is not None,
    )

    processed = ProcessedIoTTelemetry(
        device_id=req.device_id,
        connection_number=req.connection_number,
        truck_id=req.truck_id,
        shipment_id=req.shipment_id,
        eta_hours=req.eta_hours,
        transit_duration_hours=req.transit_duration_hours,
        route_origin=req.route_origin,
        route_destination=req.route_destination,
        plate_number=req.plate_number,
        device_name=req.device_name or f"Sensor {req.device_id}",
        product_type=req.product_type or profile.get("name", "Cold Cargo"),
        temperature=round(req.temperature, 2),
        target_temp=round(target_temp, 2),
        humidity=round(req.humidity, 1),
        battery=round(req.battery if req.battery is not None else 92.0, 1),
        door_open=bool(req.door_open),
        gps={
            "lat": req.gps_lat,
            "lng": req.gps_lng,
            "speed_kmh": speed,
        },
        status=req.status or "online",
        spoilage_risk=lstm_out["spoilage_risk"],
        spoilage_risk_level=lstm_out["spoilage_risk_level"],
        shelf_life_remaining_hours=lstm_out["shelf_life_remaining_hours"],
        quality_retention_pct=lstm_out["quality_retention_pct"],
        route_recommendation=lstm_out["route_recommendation"],
        reroute_suggested=lstm_out["reroute_suggested"],
        nearest_safe_market=lstm_out["nearest_safe_market"],
        alert_message=lstm_out["alert_message"],
        good_env_rsl_hours=lstm_out["good_env_rsl_hours"],
        bad_env_rsl_hours=lstm_out["bad_env_rsl_hours"],
        environment_condition=lstm_out["environment_condition"],
        model_type=lstm_out["model_type"],
        model_version=lstm_out.get("model_version"),
        physics_remaining_hours=lstm_out["physics_remaining_hours"],
        equivalent_age_hours=lstm_out["equivalent_age_hours"],
        ml_residual_hours=lstm_out["ml_residual_hours"],
        shelf_life_model_type=lstm_out["shelf_life_model_type"],
        data_gap=lstm_out["data_gap"],
        explanation=lstm_out["explanation"],
        estimated_remaining_shelf_life_hours=lstm_out["estimated_remaining_shelf_life_hours"],
        prediction_interval=lstm_out["prediction_interval"],
        uncertainty=lstm_out["uncertainty"],
        data_quality=lstm_out["data_quality"],
        prediction_method=lstm_out["prediction_method"],
        prediction_timestamp=lstm_out["prediction_timestamp"],
        timestamp=ts,
    )

    # Forward to Main Backend (NestJS)
    backend_url = os.getenv("BACKEND_API_URL", "http://localhost:4000").rstrip("/")
    forwarded = processed.model_dump()
    # Unauthenticated development calls may still use the legacy LSTM pipeline.
    # Only an authenticated producer can add observations to maintenance history.
    if SERVICE_TOKEN and BACKEND_INGEST_SECRET and req.timestamp:
        forwarded["maintenance_sensor"] = {
            "observed_at": req.timestamp,
            "temperature_c": req.temperature,
            "humidity_pct": req.humidity,
            "door_open": req.door_open if "door_open" in req.model_fields_set else None,
        }
    if identifier is not None:
        # Keep fallback coordinates and speed out of durable operational telemetry.
        forwarded["gps"] = {
            "lat": req.gps_lat if "gps_lat" in req.model_fields_set else None,
            "lng": req.gps_lng if "gps_lng" in req.model_fields_set else None,
            "speed_kmh": req.speed_kmh if "speed_kmh" in req.model_fields_set else None,
        }
        outbox.enqueue(identifier, forwarded, processed.model_dump())
        return processed
    try:
        requests.post(
            f"{backend_url}/api/iot/ingest",
            json=forwarded,
            headers={"x-iot-ingest-secret": BACKEND_INGEST_SECRET},
            timeout=5.0,
        )
    except Exception as e:
        logger.debug(f"Could not forward to backend at {backend_url}/api/iot/ingest: {e}")

    return processed


# --- Dynamic Cold-Chain Insurance Pricing ML Model ---
# Predicts monthly insurance premium adjustments based on real-time cold-chain compliance,
# thermal excursions, door sensor anomalies, and incident records.
@app.post("/api/predict/insurance", response_model=InsurancePricingResponse)
def predict_insurance_pricing(req: InsurancePricingRequest):
    prediction_time = datetime.now(timezone.utc)
    prediction_timestamp = prediction_time.isoformat()
    try:
        snapshot_time = datetime.fromisoformat((req.snapshot_at or prediction_timestamp).replace("Z", "+00:00"))
        if snapshot_time.tzinfo is None or snapshot_time.utcoffset() is None:
            raise ValueError("snapshot_at must include timezone")
        snapshot_time = snapshot_time.astimezone(timezone.utc)
        if (snapshot_time - prediction_time).total_seconds() > 5:
            raise ValueError("snapshot_at cannot be in the future")
    except (TypeError, ValueError):
        raise HTTPException(422, "Invalid point-in-time insurance snapshot timestamp")
    result = lstm_engine.predict_insurance(
        truck_id=req.truck_id,
        base_price=req.base_price if req.base_price is not None else 450.0,
        trip_count=req.trip_count if req.trip_count is not None else 12,
        incident_count=req.incident_count if req.incident_count is not None else 0,
        temp_excursion_count=req.temp_excursion_count if req.temp_excursion_count is not None else 0,
        avg_temp_deviation=req.avg_temp_deviation if req.avg_temp_deviation is not None else 0.2,
        door_open_incidents=req.door_open_incidents if req.door_open_incidents is not None else 0,
        months_in_service=req.months_in_service if req.months_in_service is not None else 6,
    )
    supplied = req.model_fields_set
    snapshot = snapshot_from_legacy_inputs(
        temperature_excursion_count=req.temp_excursion_count if "temp_excursion_count" in supplied else None,
        average_temperature_deviation_c=req.avg_temp_deviation if "avg_temp_deviation" in supplied else None,
        maximum_temperature_deviation_c=req.maximum_temperature_deviation_c,
        door_open_event_count=req.door_open_incidents if "door_open_incidents" in supplied else None,
        prior_operational_incident_count=req.incident_count if "incident_count" in supplied else None,
        prior_completed_trip_count=req.trip_count if "trip_count" in supplied else None,
        vehicle_age_months=req.months_in_service if "months_in_service" in supplied else None,
        sensor_observation_count=req.sensor_observation_count,
        sensor_missing_rate=req.sensor_missing_rate,
        sensor_stale_rate=req.sensor_stale_rate,
        route_risk_score=req.route_risk_score,
        shipment_value=req.shipment_value,
        estimated_transit_hours=req.estimated_transit_hours,
        maintenance_score=req.maintenance_score,
    )
    structured = insurance_risk_model.predict(snapshot)
    baseline_explanation = result.get("explanation") or {}
    explanation = baseline_explanation
    if structured["status"] == "available":
        structured_explanation = insurance_risk_model.explain(
            snapshot, lstm_engine.explainability, structured["calibrated_claim_probability"]
        )
        if structured_explanation is not None:
            explanation = structured_explanation
    pricing_status = "disabled_unvalidated"
    premium_multiplier = None
    estimated_premium = None
    warnings = ["No validated real-claims model and actuarial pricing basis is installed; this is not an insurance quote."]

    if structured["status"] == "available":
        metadata = insurance_risk_model.metadata or {}
        loss_pricing = price_from_validated_expected_loss(
            calibrated_claim_probability=structured["calibrated_claim_probability"],
            conditional_claim_severity=metadata.get("validated_conditional_claim_severity"),
            insured_value=snapshot.get("shipment_value"),
            base_premium=req.base_price,
            baseline_expected_loss_rate=metadata.get("validated_baseline_expected_loss_rate"),
            model_validated=(metadata.get("validated_for_pricing") is True
                             and os.getenv("INSURANCE_ENABLE_VALIDATED_PRICING", "false").strip().lower() == "true"),
            calibration_valid=metadata.get("calibration_status") == "approved",
            severity_validated=metadata.get("severity_validated") is True,
        )
        if loss_pricing["status"] == "validated_expected_loss":
            pricing_status = loss_pricing["status"]
            premium_multiplier = loss_pricing["premium_multiplier"]
            estimated_premium = loss_pricing["estimated_premium"]
            result["current_price"] = estimated_premium
            result["price_change_pct"] = round((premium_multiplier - 1) * 100, 2)
            result["adjustment_amount"] = round(estimated_premium - result["base_price"], 2)
            warnings = []
        else:
            warnings.append("Claim probability is available, but validated severity and baseline loss assumptions are required for pricing.")

    if os.getenv("INSURANCE_PRICING_MODE", "disabled").strip().lower() == "demo":
        demo = illustrative_tier(result["risk_score"])
        result["current_price"] = result["base_price"]
        result["price_change_pct"] = 0.0
        result["adjustment_amount"] = 0.0
        estimated_premium = None
        premium_multiplier = demo["premium_multiplier"]
        result["risk_tier"] = f"{demo['risk_level'].upper()} (illustrative demo)"
        pricing_status = "illustrative_demo"
        warnings = ["Demo pricing: illustrative multiplier only, not an insurance quote. No premium amount is calculated or persisted."]

    explanation = result.get("explanation") or {}
    result.update({
        "calibrated_claim_probability": structured["calibrated_claim_probability"],
        "uncalibrated_claim_score": structured["uncalibrated_claim_score"],
        "risk_level": result["risk_tier"],
        "premium_multiplier": premium_multiplier,
        "estimated_premium": estimated_premium,
        "currency": req.currency or "INR",
        "pricing_status": pricing_status,
        "model_info": {
            "risk_score_model": result["model_type"],
            "structured_model": structured["model_type"],
            "structured_model_status": structured["status"],
            "model_version": structured["model_version"],
            "training_timestamp": (insurance_risk_model.metadata or {}).get("training_timestamp"),
            "calibration_status": "approved" if structured["status"] == "available" else "unavailable",
            "factors_explained_output": "calibrated_claim_probability" if structured["status"] == "available" else "insurance_risk_score",
            "feature_missing_rate": structured["missing_feature_rate"],
            "feature_missing_rates": structured["missing_feature_rates"],
            "pricing_status": pricing_status,
            "monitoring": insurance_risk_model.monitoring(),
            "snapshot_at": snapshot_time.isoformat(),
            "model_load_error": structured["error"],
        },
        "explanation": explanation,
        "top_risk_factors": (explanation.get("top_factors") or [])[:5],
        "warnings": warnings,
        "prediction_timestamp": prediction_timestamp,
    })
    return InsurancePricingResponse(**result)



# WebSocket connection per truck: sends live telemetry every 10 seconds
@app.websocket("/ws/telemetry/{truck_id}")
async def websocket_telemetry_endpoint(websocket: WebSocket, truck_id: str):
    if not has_valid_service_token(websocket.headers.get("x-service-token")):
        await websocket.close(code=1008)
        return
    await manager.connect(truck_id, websocket)
    sim = fleet_manager.get_simulator(truck_id)
    try:
        # Send initial snapshot immediately upon connection
        first_payload = sim.update_step()
        await websocket.send_json(first_payload.model_dump())

        # Stream every 10 seconds per truck
        while True:
            await asyncio.sleep(10.0)
            payload = sim.update_step()
            await websocket.send_json(payload.model_dump())
    except WebSocketDisconnect:
        manager.disconnect(truck_id, websocket)
    except Exception as e:
        logger.warning(f"WebSocket connection error for {truck_id}: {e}")
        manager.disconnect(truck_id, websocket)

if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
