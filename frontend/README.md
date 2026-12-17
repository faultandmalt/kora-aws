# Frontend (`frontend/`)

Placeholder directory for the **Kora (`kora-aws`)** web interface (React + TypeScript + Vite + Tailwind CSS) maintained by Teammate 2.

## Planned Scope

- **Operations Control Tower**: Live order risk board (`GET /v1/orders`), ₹ RTO savings ticker, corridor dense-fog simulator (`POST /v1/corridors/{pincode}/weather-event`), fog-safe driver manifest (`GET /v1/routes/{hub_id}/manifest`), and AWS Step Functions / SQS / X-Ray telemetry panel (`GET /v1/telemetry/aws`).
- **Customer 1-Tap Rescue Page**: Mobile-first pin-drop map, fog-safe slot picker, and COD-to-UPI / availability confirmation backed by `GET /v1/rescue/{token}` and `POST /v1/rescue/{token}/confirm`.
- **Shared Contract & Seeds**: Use [`../shared/api-contract.json`](../shared/api-contract.json) as the source of truth for API types and [`../shared/seed-orders.json`](../shared/seed-orders.json) for local mock development.

> **Status**: Scaffolded placeholder only. Full UI implementation pending.
