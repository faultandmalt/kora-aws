# Backend (`backend/`)

AWS SAM serverless infrastructure and TypeScript (`esbuild`) Lambda stubs for **Kora (`kora-aws`)** targeting **`ap-southeast-2`** (Sydney).

## Files

- [`template.yaml`](./template.yaml) — AWS SAM template defining:
  - **Globals**: `nodejs22.x`, `arm64`, `Timeout: 29`, `MemorySize: 512`, `Tracing: Active` (X-Ray), plus `TABLE_NAME`, `QUEUE_URL`, `EVENT_BUS_NAME`, `STATE_MACHINE_ARN`, `BEDROCK_MODEL_ID=apac.amazon.nova-lite-v1:0`, and `AWS_NODEJS_CONNECTION_REUSE_ENABLED=1`.
  - **`KoraTable`** (DynamoDB `PAY_PER_REQUEST`, `PK`/`SK`, `GSI1` `GSI1PK`/`GSI1SK`, `GSI2` `GSI2PK`/`GSI2SK`, TTL on `expiresAt`).
  - **`OrderIngestQueue` & `OrderIngestDLQ`** (SQS with `RedrivePolicy` `maxReceiveCount: 3`).
  - **`KoraEventBus`** (EventBridge Custom Event Bus).
  - **`RescueStateMachine`** (Step Functions Standard Workflow using [`statemachines/ndr_rescue.asl.json`](./statemachines/ndr_rescue.asl.json) with `.waitForTaskToken`, 15-min `TimeoutSeconds: 900` fallback to `AutoHold`, and active X-Ray tracing).
  - **`KoraApi`** (`AWS::Serverless::HttpApi` with permissive CORS matching every endpoint in [`../shared/api-contract.json`](../shared/api-contract.json)).
  - **6 TypeScript Lambdas** (`Metadata: BuildMethod: esbuild`): `OrderIngestFn`, `WeatherIngestFn`, `RtoRiskEngineFn`, `RouteOptimizerFn`, `RescueCallbackFn`, `TelemetryFn` with scoped least-privilege IAM policies (DynamoDB CRUD, SQS Send/Consume, EventBridge `PutEvents`, SFN `StartExecution`/`SendTaskSuccess`/`SendTaskFailure`, Bedrock `InvokeModel` for `apac.amazon.nova-lite-v1:0`, and Amazon Location `geo:CalculateRoute`).
- [`package.json`](./package.json) & [`tsconfig.json`](./tsconfig.json) — TypeScript 5, AWS SDK v3 modular clients, `@types/aws-lambda`, and `esbuild`.
- [`samconfig.toml`](./samconfig.toml) — SAM deployment configuration targeting `ap-southeast-2`.
- [`src/handlers/`](./src/handlers) — TypeScript stub handlers returning `200` JSON matching [`../shared/api-contract.json`](../shared/api-contract.json).

## Validation & Deployment

```powershell
cd backend
npm install
npm run typecheck
npm run build
sam validate --lint
sam build
sam deploy --region ap-southeast-2
```

> Never modify `shared/` from backend setup or commit `.env`, `node_modules/`, `.aws-sam/`, or AWS credentials.
