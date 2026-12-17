# Backend (`backend/`)

Placeholder directory for the **Kora (`kora-aws`)** serverless backend on AWS (`ap-south-1`).

## Planned Scope

- **AWS SAM (`template.yaml`)**: API Gateway HTTP/REST API, DynamoDB single-table / order & corridor stores, SQS ingestion/rescue queues + DLQs, EventBridge fog-corridor rule bus, and Step Functions NDR rescue workflow (`WaitForTaskToken`).
- **Node.js 20 & Python Lambda Functions**: Implement the 7 locked endpoints defined in [`../shared/api-contract.json`](../shared/api-contract.json):
  - `POST /v1/orders`
  - `GET /v1/orders`
  - `POST /v1/corridors/{pincode}/weather-event`
  - `GET /v1/rescue/{token}`
  - `POST /v1/rescue/{token}/confirm`
  - `GET /v1/routes/{hub_id}/manifest`
  - `GET /v1/telemetry/aws`

> **Status**: Scaffolded placeholder only. Do not store AWS credentials or `.env` files in this folder.
