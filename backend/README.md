# Backend (`backend/`)

Production TypeScript + `esbuild` AWS SAM backend for **Kora (`kora-aws`)** targeting **`ap-southeast-2`** (Sydney).

## Files

- [`template.yaml`](./template.yaml) — AWS SAM template defining:
  - **Globals**: `nodejs22.x`, `arm64`, `Timeout: 29`, `MemorySize: 512`, `Tracing: Active` (X-Ray), plus `TABLE_NAME`, `QUEUE_URL`, `EVENT_BUS_NAME`, `STATE_MACHINE_ARN`, `BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0`, and `AWS_NODEJS_CONNECTION_REUSE_ENABLED=1`.
  - **`KoraTable`** (DynamoDB `PAY_PER_REQUEST`, `PK`/`SK`, `GSI1` `HUB#<hub_id>` / `<status>#<createdAt>`, `GSI2` `PIN#<pincode>` / `ORDER#<orderId>`, TTL on `expiresAt`).
  - **`OrderIngestQueue` & `OrderIngestDLQ`** (SQS with `RedrivePolicy` `maxReceiveCount: 3`).
  - **`KoraEventBus`** (EventBridge Custom Event Bus).
  - **`RescueStateMachine`** (Step Functions Standard Workflow using [`statemachines/ndr_rescue.asl.json`](./statemachines/ndr_rescue.asl.json) with `aws-sdk:dynamodb:updateItem.waitForTaskToken` saving `$$.Task.Token` onto `PK=RESCUE#<token>, SK=META`, 15-min `TimeoutSeconds: 900` fallback to `AutoHold`, and active X-Ray tracing).
  - **`KoraApi`** (`AWS::Serverless::HttpApi` with permissive CORS matching [`../shared/api-contract.json`](../shared/api-contract.json)).
  - **6 Lambdas** (`Metadata: BuildMethod: esbuild`): `OrderIngestFn`, `WeatherIngestFn`, `RtoRiskEngineFn`, `RouteOptimizerFn`, `RescueCallbackFn`, `TelemetryFn` with scoped least-privilege IAM (DynamoDB CRUD, SQS Send/Consume, EventBridge `PutEvents`, SFN `StartExecution`/`SendTaskSuccess`/`SendTaskFailure`, Bedrock `InvokeModel` for `apac.amazon.nova-lite-v1:0`, Amazon Location `geo-routes:CalculateRoutes`).
- [`src/lib/`](./src/lib) — Single-table DynamoDB helpers (`dynamo.ts`), corridor metadata (`corridors.ts`), HTTP helpers (`http.ts`), and deterministic explainable RTO risk/savings engine (`risk.ts`).
- [`src/handlers/`](./src/handlers) — Production TypeScript handlers (`orderIngest.ts`, `weatherIngest.ts`, `rtoRiskEngine.ts`, `rescueCallback.ts`, `routeOptimizer.ts`, `telemetry.ts`).
- [`scripts/seed.ts`](./scripts/seed.ts) — Posts all 25 orders from [`../shared/seed-orders.json`](../shared/seed-orders.json) to a target `API_BASE_URL`.

## Validation, Build & Seeding

```powershell
cd backend
npm install
npm run typecheck
npm run build
sam validate --lint
sam build
sam deploy --region ap-southeast-2
$env:API_BASE_URL="https://<api-id>.execute-api.ap-southeast-2.amazonaws.com"
npm run seed
```

> Never modify `shared/` from backend setup or commit `.env`, `node_modules/`, `.aws-sam/`, or AWS credentials.
