import crypto from "node:crypto";
import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from "aws-lambda";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SQSClient, SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { nowIstIso, resolveCorridor } from "../lib/corridors";
import {
  TABLE_NAME,
  ddb,
  getCorridorWeather,
  putOrderItem,
  queryOrdersByHub,
  queryOrdersByPincode,
  scanOrders,
  ttlPlus24h,
  type OrderItemLine,
  type OrderRecord
} from "../lib/dynamo";
import {
  errorResponse,
  getHeader,
  getRequestId,
  jsonResponse,
  maskPhone,
  parseJsonBody,
  type ErrorDetail
} from "../lib/http";
import { computeSavingsSummary, scoreOrderRisk } from "../lib/risk";

const sqs = new SQSClient({});
const eb = new EventBridgeClient({});
const QUEUE_URL = process.env.QUEUE_URL || "";
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME || "";

interface OrderIngestInput {
  external_order_id: string;
  hub_id?: string;
  customer_name: string;
  customer_phone: string;
  raw_address: string;
  pincode: string;
  city: string;
  payment_mode: "COD" | "PREPAID";
  order_value_inr: number;
  items: OrderItemLine[];
  promised_delivery_date: string;
  source_channel?: "SHOPIFY" | "WOOCOMMERCE" | "CUSTOM_D2C" | "MANUAL_CSV";
}

function validateIngestItem(item: Partial<OrderIngestInput>, index: number | null): ErrorDetail[] {
  const errors: ErrorDetail[] = [];
  const prefix = index === null ? "" : `orders[${index}].`;
  const required: Array<keyof OrderIngestInput> = [
    "external_order_id",
    "customer_name",
    "customer_phone",
    "raw_address",
    "pincode",
    "city",
    "payment_mode",
    "order_value_inr",
    "items",
    "promised_delivery_date"
  ];

  for (const field of required) {
    const val = item?.[field];
    if (val === undefined || val === null || val === "") {
      errors.push({ field: `${prefix}${field}`, issue: "Required field missing" });
    }
  }
  if (item?.pincode && !/^[0-9]{6}$/.test(String(item.pincode))) {
    errors.push({ field: `${prefix}pincode`, issue: "Must be a 6-digit Indian pincode" });
  }
  if (item?.payment_mode && !["COD", "PREPAID"].includes(item.payment_mode)) {
    errors.push({ field: `${prefix}payment_mode`, issue: "Must be COD or PREPAID" });
  }
  if (item?.order_value_inr !== undefined && Number(item.order_value_inr) <= 0) {
    errors.push({ field: `${prefix}order_value_inr`, issue: "Must be greater than 0" });
  }
  if (!Array.isArray(item?.items) || item.items.length === 0) {
    errors.push({ field: `${prefix}items`, issue: "Must contain at least 1 item" });
  }
  return errors;
}

async function handlePostOrders(
  event: APIGatewayProxyEventV2,
  requestId: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsed = parseJsonBody<OrderIngestInput | { orders: OrderIngestInput[] }>(event);
  if (!parsed.ok) {
    return errorResponse(400, "INVALID_JSON", parsed.error, requestId);
  }

  const body = parsed.data;
  const isBatch = "orders" in body && Array.isArray(body.orders);
  const rawItems = isBatch ? body.orders : [body as OrderIngestInput];

  if (rawItems.length === 0 || rawItems.length > 100) {
    return errorResponse(400, "VALIDATION_ERROR", "orders batch must contain 1 to 100 items", requestId);
  }

  const validationErrors = rawItems.flatMap((item, idx) =>
    validateIngestItem(item, isBatch ? idx : null)
  );
  if (validationErrors.length > 0) {
    return errorResponse(400, "VALIDATION_ERROR", "Order payload validation failed", requestId, validationErrors);
  }

  const idempotencyKey = getHeader(event, "Idempotency-Key");
  if (idempotencyKey) {
    const existingBatch = await ddb.send(
      new GetCommand({
        TableName: TABLE_NAME,
        Key: { PK: `IDEMPOTENCY#BATCH#${idempotencyKey}`, SK: "LOCK" }
      })
    );
    if (existingBatch.Item?.response_payload) {
      const prev = existingBatch.Item.response_payload as Record<string, unknown>;
      const prevResults = (prev.results as Array<Record<string, unknown>>) || [];
      return jsonResponse(200, {
        ...prev,
        idempotent_replay: true,
        ingested_count: 0,
        deduplicated_count: prevResults.length,
        results: prevResults.map((r) => ({ ...r, deduplicated: true }))
      });
    }
  }

  const batchId = `batch_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
  const now = nowIstIso();
  const expiresAt = ttlPlus24h();
  const results: Array<Record<string, unknown>> = [];
  const sqsEntries: Array<{ Id: string; MessageBody: string }> = [];
  let ingestedCount = 0;
  let deduplicatedCount = 0;

  for (const item of rawItems) {
    const extLockKey = { PK: `IDEMPOTENCY#EXT#${item.external_order_id}`, SK: "LOCK" };
    const existingExt = await ddb.send(new GetCommand({ TableName: TABLE_NAME, Key: extLockKey }));

    if (existingExt.Item?.order_result) {
      deduplicatedCount += 1;
      results.push({
        ...(existingExt.Item.order_result as Record<string, unknown>),
        deduplicated: true
      });
      continue;
    }

    const corridor = resolveCorridor(item.pincode, item.hub_id);
    const hubId = item.hub_id || corridor?.hub_id || "HUB-DDN-01";
    const corridorMeta = corridor || {
      pincode: item.pincode,
      hub_id: hubId,
      hub_name: `${item.city} Hub`,
      city: item.city,
      corridor_name: `${item.city} Corridor`,
      center_lat: 30.3256,
      center_lng: 78.0437,
      elevation_m: 500,
      default_visibility_meters: 200,
      default_fog_severity: "MODERATE_FOG" as const,
      default_precipitation_mm: 0
    };

    const shortHub = hubId.split("-")[1]?.toLowerCase() || "gen";
    const orderId = `ord_${shortHub}_${Date.now()}_${crypto.randomBytes(2).toString("hex")}`;
    const weather = await getCorridorWeather(item.pincode).catch(() => null);
    const previewRisk = scoreOrderRisk(
      {
        raw_address: item.raw_address,
        pincode: item.pincode,
        payment_mode: item.payment_mode,
        payment_intent: item.payment_mode === "PREPAID" ? "PREPAID_SETTLED" : "CASH_ON_DELIVERY",
        order_value_inr: Number(item.order_value_inr)
      },
      corridorMeta,
      weather
    );

    const orderRecord: OrderRecord = {
      order_id: orderId,
      external_order_id: item.external_order_id,
      hub_id: hubId,
      city: item.city,
      pincode: item.pincode,
      corridor_name: corridorMeta.corridor_name,
      customer: {
        name: item.customer_name,
        phone_masked: maskPhone(item.customer_phone)
      },
      raw_address: item.raw_address,
      items: item.items,
      order_value_inr: Number(item.order_value_inr),
      payment_mode: item.payment_mode,
      payment_intent: item.payment_mode === "PREPAID" ? "PREPAID_SETTLED" : "CASH_ON_DELIVERY",
      cod_amount_due_inr: item.payment_mode === "COD" ? Number(item.order_value_inr) : 0,
      status: "INGESTED",
      promised_delivery_date: item.promised_delivery_date,
      source_channel: item.source_channel || "CUSTOM_D2C",
      risk_assessment: {
        rto_risk_score: previewRisk.rto_risk_score,
        risk_tier: previewRisk.risk_tier,
        address_ambiguity_score: previewRisk.address_ambiguity_score,
        fog_disruption_score: previewRisk.fog_disruption_score,
        risk_factors: previewRisk.risk_factors,
        extracted_landmark: previewRisk.extracted_landmark,
        estimated_rto_cost_inr: previewRisk.estimated_rto_cost_inr
      },
      geo: {
        initial_lat: corridorMeta.center_lat,
        initial_lng: corridorMeta.center_lng,
        geocode_confidence: previewRisk.rto_risk_score >= 65 ? 0.35 : 0.9,
        pinned_lat: null,
        pinned_lng: null,
        landmark_note: null,
        pin_source: previewRisk.rto_risk_score >= 65 ? "APPROXIMATE_CENTROID" : "GEOCODED_LANDMARK"
      },
      rescue: {
        rescue_required: previewRisk.rto_risk_score >= 65,
        rescue_token: null,
        link_sent_at: null,
        confirmed_at: null,
        locked_slot_id: null,
        locked_slot_window_ist: null,
        upi_converted: false,
        estimated_rto_saved_inr: 0
      },
      created_at: now,
      updated_at: now
    };

    await putOrderItem(orderRecord);

    const resultEntry = {
      external_order_id: orderRecord.external_order_id,
      order_id: orderRecord.order_id,
      hub_id: orderRecord.hub_id,
      status: "INGESTED",
      deduplicated: false,
      initial_risk_score: previewRisk.rto_risk_score,
      risk_tier: previewRisk.risk_tier,
      rescue_triggered: false,
      rescue_token: null
    };

    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          ...extLockKey,
          order_result: resultEntry,
          expiresAt
        }
      })
    );

    sqsEntries.push({
      Id: String(sqsEntries.length),
      MessageBody: JSON.stringify({
        orderId,
        externalOrderId: orderRecord.external_order_id,
        hubId,
        pincode: orderRecord.pincode,
        trigger: "ORDER_INGEST"
      })
    });

    ingestedCount += 1;
    results.push(resultEntry);
  }

  if (QUEUE_URL && sqsEntries.length > 0) {
    for (let i = 0; i < sqsEntries.length; i += 10) {
      const chunk = sqsEntries.slice(i, i + 10);
      await sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: QUEUE_URL,
          Entries: chunk.map((entry, idx) => ({ ...entry, Id: String(idx) }))
        })
      );
    }
  }

  if (EVENT_BUS_NAME && ingestedCount > 0) {
    await eb
      .send(
        new PutEventsCommand({
          Entries: [
            {
              EventBusName: EVENT_BUS_NAME,
              Source: "kora.orders",
              DetailType: "OrdersIngested",
              Detail: JSON.stringify({ batchId, ingestedCount, timestamp: now })
            }
          ]
        })
      )
      .catch((err) => console.warn("EventBridge PutEvents warning:", err));
  }

  const isReplay = ingestedCount === 0 && deduplicatedCount > 0;
  const responsePayload = {
    batch_id: batchId,
    idempotent_replay: isReplay,
    ingested_count: ingestedCount,
    deduplicated_count: deduplicatedCount,
    workflow_execution_arn: "",
    results
  };

  if (idempotencyKey && !isReplay) {
    await ddb.send(
      new PutCommand({
        TableName: TABLE_NAME,
        Item: {
          PK: `IDEMPOTENCY#BATCH#${idempotencyKey}`,
          SK: "LOCK",
          response_payload: responsePayload,
          expiresAt
        }
      })
    );
  }

  return jsonResponse(isReplay ? 200 : 202, responsePayload);
}

async function handleGetOrders(
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> {
  const qs = event.queryStringParameters || {};
  const hubId = qs.hub_id || null;
  const status = qs.status || null;
  const pincode = qs.pincode || null;
  const riskTier = qs.risk_tier || null;
  const limit = Math.min(100, Math.max(1, Number(qs.limit) || 50));

  let orders: OrderRecord[];
  if (hubId) {
    orders = await queryOrdersByHub(hubId, status || undefined);
    if (pincode) {
      orders = orders.filter((o) => o.pincode === pincode);
    }
  } else if (pincode) {
    orders = await queryOrdersByPincode(pincode, status || undefined);
  } else {
    orders = await scanOrders(status || undefined);
  }

  if (riskTier) {
    orders = orders.filter((o) => o.risk_assessment?.risk_tier === riskTier);
  }

  orders.sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));

  const summary = computeSavingsSummary(orders);
  const offset = qs.cursor ? Number(Buffer.from(qs.cursor, "base64").toString("utf8")) || 0 : 0;
  const paged = orders.slice(offset, offset + limit);
  const nextOffset = offset + paged.length;
  const nextCursor =
    nextOffset < orders.length ? Buffer.from(String(nextOffset)).toString("base64") : null;

  return jsonResponse(200, {
    filters_applied: {
      hub_id: hubId,
      status,
      pincode
    },
    summary,
    orders: paged,
    pagination: {
      count: paged.length,
      next_cursor: nextCursor
    }
  });
}

export const handler = async (
  event: APIGatewayProxyEventV2,
  context?: Context
): Promise<APIGatewayProxyStructuredResultV2> => {
  const requestId = getRequestId(event, context);
  const method = event.requestContext?.http?.method || "GET";

  try {
    if (method === "POST") {
      return await handlePostOrders(event, requestId);
    }
    if (method === "GET") {
      return await handleGetOrders(event);
    }
    return errorResponse(405, "METHOD_NOT_ALLOWED", `Unsupported method ${method}`, requestId);
  } catch (err) {
    console.error("OrderIngestFn error:", err);
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      err instanceof Error ? err.message : "Unexpected error",
      requestId
    );
  }
};
