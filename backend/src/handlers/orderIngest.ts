import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SQSClient } from "@aws-sdk/client-sqs";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { jsonResponse, parseJsonBody } from "../lib/http";
import { getCorridorByPincode } from "../lib/corridors";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sqs = new SQSClient({});
const eb = new EventBridgeClient({});

// Referenced for runtime wiring in subsequent backend implementation
void ddb;
void sqs;
void eb;

const SAMPLE_ORDER = {
  order_id: "ord_msr_20261217_001",
  external_order_id: "KORA-ORD-2026-0001",
  hub_id: "HUB-MSR-01",
  city: "Mussoorie",
  pincode: "248179",
  corridor_name: "Mussoorie Ghat & Library Chowk Corridor",
  customer: {
    name: "Rohan Bisht",
    phone_masked: "+91-98XXXXXX14"
  },
  raw_address: "Near Jharipani water tank, red gate, call bhaiya",
  items: [
    {
      sku: "WIN-THM-014",
      name: "Merino Blend Thermal Top & Bottom Set",
      qty: 1,
      unit_price_inr: 1199
    }
  ],
  order_value_inr: 1199,
  payment_mode: "COD",
  payment_intent: "CASH_ON_DELIVERY",
  cod_amount_due_inr: 1199,
  status: "RESCUE_PENDING",
  promised_delivery_date: "2026-12-18",
  source_channel: "SHOPIFY",
  risk_assessment: {
    rto_risk_score: 91,
    risk_tier: "CRITICAL",
    address_ambiguity_score: 88,
    fog_disruption_score: 94,
    risk_factors: [
      "VAGUE_HINGLISH_LANDMARK",
      "NO_HOUSE_OR_FLAT_NUMBER",
      "CALL_ON_ARRIVAL_DEPENDENCY",
      "DENSE_FOG_CORRIDOR",
      "UNCONFIRMED_COD"
    ],
    extracted_landmark: "Jharipani water tank (red gate)",
    estimated_rto_cost_inr: 215
  },
  geo: {
    initial_lat: 30.4368,
    initial_lng: 78.0812,
    geocode_confidence: 0.31,
    pinned_lat: null,
    pinned_lng: null,
    landmark_note: null,
    pin_source: "APPROXIMATE_CENTROID"
  },
  rescue: {
    rescue_required: true,
    rescue_token: "rsc_msr_8a91f02c",
    link_sent_at: "2026-12-17T06:15:00+05:30",
    confirmed_at: null,
    locked_slot_id: null,
    locked_slot_window_ist: null,
    upi_converted: false,
    estimated_rto_saved_inr: 0
  },
  created_at: "2026-12-17T06:10:12+05:30",
  updated_at: "2026-12-17T06:15:00+05:30"
};

export const handler = async (
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> => {
  const method = event.requestContext?.http?.method || "GET";

  if (method === "POST") {
    const body = parseJsonBody<{ orders?: Array<Record<string, unknown>>; external_order_id?: string; pincode?: string }>(event);
    const items = Array.isArray(body?.orders) ? body.orders : [body || {}];
    const corridor = getCorridorByPincode(typeof items[0]?.pincode === "string" ? items[0].pincode : "248179");
    const stateMachineArn =
      process.env.STATE_MACHINE_ARN ||
      "arn:aws:states:ap-southeast-2:123456789012:stateMachine:kora-dev-rescue-state-machine";

    return jsonResponse(200, {
      batch_id: `batch_20261217_${Date.now()}`,
      idempotent_replay: true,
      ingested_count: 0,
      deduplicated_count: items.length,
      workflow_execution_arn: stateMachineArn,
      results: items.map((item, idx) => ({
        external_order_id: String(item.external_order_id || `KORA-ORD-2026-000${idx + 1}`),
        order_id: `ord_msr_20261217_00${idx + 1}`,
        hub_id: corridor.hub_id,
        status: "RESCUE_PENDING",
        deduplicated: true,
        initial_risk_score: 91,
        risk_tier: "CRITICAL",
        rescue_triggered: true,
        rescue_token: "rsc_msr_8a91f02c"
      }))
    });
  }

  const qs = event.queryStringParameters || {};
  return jsonResponse(200, {
    filters_applied: {
      hub_id: qs.hub_id || null,
      status: qs.status || null,
      pincode: qs.pincode || null
    },
    summary: {
      total_orders: 1,
      at_risk_orders: 1,
      rescue_pending_count: 1,
      rescued_orders: 0,
      rto_prevented_count: 0,
      cod_to_upi_converted_count: 0,
      estimated_logistics_saved_inr: 0,
      protected_gmv_inr: 0,
      avg_rto_risk_score: 91,
      currency: "INR"
    },
    orders: [SAMPLE_ORDER],
    pagination: {
      count: 1,
      next_cursor: null
    }
  });
};
