# Kora (`kora-aws`)

Event-driven winter-fog and vague-address last-mile RTO (Return to Origin) prevention and NDR (Non-Delivery Report) rescue engine on AWS, built for **AWS Winter Hacks 2026**.

## Monorepo Structure

- [`backend/`](./backend/README.md) — AWS SAM infrastructure template and Node.js 20 / Python Lambda functions
- [`frontend/`](./frontend/README.md) — React + TypeScript + Vite + Tailwind web application (Teammate 2)
- [`shared/`](./shared/README.md) — Locked REST API contract (`api-contract.json`) and 25-order seed dataset (`seed-orders.json`)

## Target Corridors

| Hub ID | City | Pincode | Primary Challenge |
| :--- | :--- | :--- | :--- |
| `HUB-DDN-01` | Dehradun | `248001` | Morning valley fog & lane-level Hinglish landmarks |
| `HUB-MSR-01` | Mussoorie | `248179` | Dense ridge/ghat fog & hillside landmark addresses |
| `HUB-RKS-01` | Rishikesh | `249201` | River-corridor mist & ashram/tapovan narrow lanes |
| `HUB-DEL-01` | Delhi-NCR | `110001` | Severe winter smog/fog & dense service-lane addresses |

## Security Note

Never commit `.env`, `.env.local`, AWS credentials, or secret keys. Configure runtime secrets through AWS Systems Manager Parameter Store, Secrets Manager, or untracked local environment files ignored by `.gitignore`.
