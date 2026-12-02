# ColdChain AI/ML Engine (FastAPI + PyTorch Dual-LSTM)

FastAPI inference service running **SpoilageLSTM** (`artifacts/spoilage_lstm.pt`) and **InsuranceLSTM** (`artifacts/insurance_lstm.pt`), plus live telemetry enrichment and route simulation.

Insurance claims modeling, calibration, pricing gates, and required real-data schema are documented in [INSURANCE_RISK_MODEL.md](INSURANCE_RISK_MODEL.md). This repository has no genuine claims labels, so structured claim inference and production pricing are disabled.

---

## Local Setup

```powershell
cd ai-ml
pip install -r requirements.txt
python train_lstm.py      # Optional: regenerate synthetic data & retrain models
python evaluate_lstm.py   # Train on 70% split & evaluate on 15% held-out test split
python -m unittest -v test_aiml.py
python -m uvicorn main:app --host 0.0.0.0 --port 8000 --reload
```

### Synthetic Benchmark Evaluation (`artifacts/eval_report.json`)
- **SpoilageLSTM** (held-out 15% test split): Risk MAE `0.0347`, RMSE `0.0639` (mean baseline MAE `0.4326`), High-Risk ROC-AUC `1.0`, RSL Ratio MAE `0.0103`.
- **InsuranceLSTM** (held-out 15% test split): Risk Score MAE `0.82`, RMSE `1.54` (mean baseline MAE `31.87`), Multiplier MAE `0.0119`.
- *Disclaimer*: Evaluated on synthetic ColdChain sequences; empirical refrigerated cargo logs are required for real-world accuracy claims.

### Key Endpoints
- `GET /health` — Service & LSTM model status
- `POST /api/iot/process` — Evaluates `SpoilageLSTM` and forwards to backend `/api/iot/ingest`
- `POST /api/predict/insurance` — Returns baseline risk, optional validated claim probability, and pricing status; production pricing is disabled without genuine claims and validated severity assumptions
- `GET /api/trucks/{plate}/telemetry` — Simulated truck telemetry enriched with `SpoilageLSTM`

---

## Complete AWS CLI Deployment (ECR + AWS App Runner)

> **Prerequisites**: Install AWS CLI v2, Docker, and run `aws configure`.

### 1. Set Variables
```powershell
$AWS_REGION = "us-east-2"
$AWS_ACCOUNT_ID = (aws sts get-caller-identity --query Account --output text)
$REPO_NAME = "coldchain-aiml"
$ECR_URI = "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com/$REPO_NAME"
```

### 2. Create ECR Repository & Push Container Image
```powershell
aws ecr create-repository --repository-name $REPO_NAME --region $AWS_REGION

aws ecr get-login-password --region $AWS_REGION | docker login --username AWS --password-stdin "$AWS_ACCOUNT_ID.dkr.ecr.$AWS_REGION.amazonaws.com"

# Build & push from ai-ml/
docker build -t $REPO_NAME .
docker tag "${REPO_NAME}:latest" "${ECR_URI}:latest"
docker push "${ECR_URI}:latest"
```

*(Container image should use `python:3.10-slim`, `pip install -r requirements.txt`, and `CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]`.)*

### 3. Deploy Service with `aws apprunner create-service`
```powershell
$ACCESS_ROLE_ARN = "arn:aws:iam::${AWS_ACCOUNT_ID}:role/AppRunnerECRAccessRole"

aws apprunner create-service `
  --region $AWS_REGION `
  --service-name coldchain-aiml `
  --instance-configuration "Cpu=1024,Memory=2048" `
  --source-configuration "{
    \"AuthenticationConfiguration\": { \"AccessRoleArn\": \"$ACCESS_ROLE_ARN\" },
    \"AutoDeploymentsEnabled\": true,
    \"ImageRepository\": {
      \"ImageIdentifier\": \"${ECR_URI}:latest\",
      \"ImageRepositoryType\": \"ECR\",
      \"ImageConfiguration\": {
        \"Port\": \"8000\",
        \"RuntimeEnvironmentVariables\": {
          \"BACKEND_API_URL\": \"https://YOUR_BACKEND_SERVICE_URL\",
          \"AIML_SERVICE_TOKEN\": \"YOUR_AIML_SERVICE_TOKEN\",
          \"IOT_INGEST_SECRET\": \"YOUR_IOT_INGEST_SECRET\"
        }
      }
    }
  }" `
  --health-check-configuration "Protocol=HTTP,Path=/health,Interval=10,Timeout=5,HealthyThreshold=1,UnhealthyThreshold=5"
```

### 4. Verify Deployment
```powershell
aws apprunner list-services --region $AWS_REGION
# curl https://<service-url>/health
```

---

## Render Deployment
Configured in [`../render.yaml`](../render.yaml) (`rootDir: ai-ml`, health check `/health`). See [`../DEPLOYMENT.md`](../DEPLOYMENT.md).
