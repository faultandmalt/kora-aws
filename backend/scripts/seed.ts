import fs from "node:fs";
import path from "node:path";

interface SeedOrderRecord {
  external_order_id: string;
  hub_id: string;
  customer: {
    name: string;
    phone_masked: string;
  };
  raw_address: string;
  pincode: string;
  city: string;
  payment_mode: "COD" | "PREPAID";
  order_value_inr: number;
  items: Array<{
    sku: string;
    name: string;
    qty: number;
    unit_price_inr: number;
  }>;
  promised_delivery_date: string;
  source_channel: "SHOPIFY" | "WOOCOMMERCE" | "CUSTOM_D2C" | "MANUAL_CSV";
}

interface SeedDataset {
  orders: SeedOrderRecord[];
}

function buildSyntheticPhone(phoneMasked: string, index: number): string {
  const digits = phoneMasked.replace(/\D/g, "");
  const tail2 = digits.slice(-2).padStart(2, "0");
  const mid = String(100000 + index).slice(-6);
  return `+9198${mid}${tail2}`;
}

async function main(): Promise<void> {
  const rawBaseUrl = process.env.API_BASE_URL || process.argv[2];
  if (!rawBaseUrl) {
    console.error("Usage: API_BASE_URL=https://<api-id>.execute-api.ap-southeast-2.amazonaws.com npm run seed");
    process.exit(1);
  }

  const baseUrl = rawBaseUrl.replace(/\/+$/, "");
  const seedPath = path.resolve(__dirname, "../../shared/seed-orders.json");
  const dataset = JSON.parse(fs.readFileSync(seedPath, "utf8")) as SeedDataset;

  const ingestOrders = dataset.orders.map((ord, idx) => ({
    external_order_id: ord.external_order_id,
    hub_id: ord.hub_id,
    customer_name: ord.customer.name,
    customer_phone: buildSyntheticPhone(ord.customer.phone_masked, idx + 1),
    raw_address: ord.raw_address,
    pincode: ord.pincode,
    city: ord.city,
    payment_mode: ord.payment_mode,
    order_value_inr: ord.order_value_inr,
    items: ord.items,
    promised_delivery_date: ord.promised_delivery_date,
    source_channel: ord.source_channel
  }));

  console.log(`Posting ${ingestOrders.length} seed orders to ${baseUrl}/v1/orders ...`);

  const resp = await fetch(`${baseUrl}/v1/orders`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Idempotency-Key": "kora-seed-orders-25-v1"
    },
    body: JSON.stringify({ orders: ingestOrders })
  });

  const text = await resp.text();
  if (!resp.ok) {
    console.error(`Seed request failed (${resp.status}): ${text}`);
    process.exit(1);
  }

  const payload = JSON.parse(text) as {
    batch_id: string;
    idempotent_replay: boolean;
    ingested_count: number;
    deduplicated_count: number;
    results?: Array<Record<string, unknown>>;
  };

  console.log(
    JSON.stringify(
      {
        status: resp.status,
        batch_id: payload.batch_id,
        idempotent_replay: payload.idempotent_replay,
        ingested_count: payload.ingested_count,
        deduplicated_count: payload.deduplicated_count,
        total_results: payload.results?.length ?? 0
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error("Seed script fatal error:", err);
  process.exit(1);
});
