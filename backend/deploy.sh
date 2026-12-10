#!/usr/bin/env bash
# Deploy the AdVault API to Cloud Run. Builds with Cloud Build. Settings come from the organization
# configuration (scripts/organization.py).
set -euo pipefail
cd "$(dirname "$0")"
ORG="python3 ../scripts/organization.py"
$ORG check >/dev/null
PROJECT=$($ORG get gcp.project)
gcloud run deploy "$($ORG get gcp.service advault-backend)" \
  --project "$PROJECT" --region "$($ORG get gcp.region us-central1)" --source . \
  --service-account "$($ORG get gcp.serviceAccount)" \
  --allow-unauthenticated \
  --cpu 2 --memory 4Gi --no-cpu-throttling --concurrency 16 --timeout 300 \
  --min-instances 0 --max-instances 4 \
  --update-env-vars "$($ORG env)"
