# Shared Contracts & Seed Data (`shared/`)

Single source of truth shared between `backend/` and `frontend/`.

## Contents

- [`api-contract.json`](./api-contract.json) — Locked JSON Schema definitions and realistic request/response examples for all 7 `/v1` REST endpoints:
  1. `POST /v1/orders`
  2. `GET /v1/orders?hub_id=&status=&pincode=`
  3. `POST /v1/corridors/{pincode}/weather-event`
  4. `GET /v1/rescue/{token}`
  5. `POST /v1/rescue/{token}/confirm`
  6. `GET /v1/routes/{hub_id}/manifest`
  7. `GET /v1/telemetry/aws`
- [`seed-orders.json`](./seed-orders.json) — 25 realistic winter e-commerce orders across Dehradun (`248001`), Mussoorie (`248179`), Rishikesh (`249201`), and Delhi-NCR (`110001`), with Hinglish landmark addresses, COD/Prepaid mix, and order values between ₹450 and ₹1,499.
