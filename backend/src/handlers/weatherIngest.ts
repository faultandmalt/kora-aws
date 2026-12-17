import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context,
  ScheduledEvent
} from "aws-lambda";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SQSClient, SendMessageBatchCommand } from "@aws-sdk/client-sqs";
import { PutCommand } from "@aws-sdk/lib-dynamodb";
import { CORRIDORS, findCorridorByPincode, nowIstIso, type CorridorMeta } from "../lib/corridors";
import {
  TABLE_NAME,
  corridorWeatherKeys,
  ddb,
  queryOrdersByPincode,
  ttlPlus24h,
  type CorridorWeatherRecord
} from "../lib/dynamo";
import { errorResponse, getRequestId, getTraceId, jsonResponse, parseJsonBody } from "../lib/http";

const sqs = new SQSClient({});
const eb = new EventBridgeClient({});
const QUEUE_URL = process.env.QUEUE_URL || "";
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME || "";

type WeatherAction = "LIVE_SYNC" | "SIMULATE_DENSE_FOG" | "CLEAR_OVERRIDE";

interface WeatherEventRequest {
  action: WeatherAction;
  override_visibility_meters?: number;
  override_fog_severity?: CorridorWeatherRecord["fog_severity"];
  corridor_note?: string;
  trigger_rescue_sweep?: boolean;
}

async function fetchLiveOpenMeteo(corridor: CorridorMeta): Promise<{
  visibility_meters: number;
  fog_severity: CorridorWeatherRecord["fog_severity"];
  precipitation_mm: number;
  temperature_c: number;
  dew_point_c: number;
  humidity_pct: number;
  wind_kph: number;
  source: string;
}> {
  try {
    const url =
      `https://api.open-meteo.com/v1/forecast?latitude=${corridor.center_lat}&longitude=${corridor.center_lng}` +
      `&current=temperature_2m,relative_humidity_2m,dew_point_2m,precipitation,visibility,wind_speed_10m`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(2500) });
    if (!resp.ok) throw new Error(`Open-Meteo HTTP ${resp.status}`);
    const data = (await resp.json()) as {
      current?: {
        temperature_2m?: number;
        relative_humidity_2m?: number;
        dew_point_2m?: number;
        precipitation?: number;
        visibility?: number;
        wind_speed_10m?: number;
      };
    };
    const cur = data.current || {};
    const vis = Math.round(cur.visibility ?? corridor.default_visibility_meters);
    const fogSeverity: CorridorWeatherRecord["fog_severity"] =
      vis <= 50
        ? "SEVERE_ZERO_VISIBILITY"
        : vis <= 150
          ? "DENSE_FOG"
          : vis <= 400
            ? "MODERATE_FOG"
            : vis <= 1000
              ? "MIST"
              : "CLEAR";

    return {
      visibility_meters: vis,
      fog_severity: fogSeverity,
      precipitation_mm: Number(cur.precipitation ?? corridor.default_precipitation_mm),
      temperature_c: Number(cur.temperature_2m ?? 9.5),
      dew_point_c: Number(cur.dew_point_2m ?? 8.2),
      humidity_pct: Math.round(cur.relative_humidity_2m ?? 86),
      wind_kph: Number(cur.wind_speed_10m ?? 4.2),
      source: "OPEN_METEO_LIVE"
    };
  } catch {
    return {
      visibility_meters: corridor.default_visibility_meters,
      fog_severity: corridor.default_fog_severity,
      precipitation_mm: corridor.default_precipitation_mm,
      temperature_c: 8.6,
      dew_point_c: 7.4,
      humidity_pct: 88,
      wind_kph: 4.0,
      source: "WINTER_CORRIDOR_FALLBACK"
    };
  }
}

async function processCorridorWeather(
  corridor: CorridorMeta,
  req: WeatherEventRequest
) {
  const now = nowIstIso();
  const expiresAt = ttlPlus24h();

  let metrics: {
    visibility_meters: number;
    fog_severity: CorridorWeatherRecord["fog_severity"];
    precipitation_mm: number;
    temperature_c: number;
    dew_point_c: number;
    humidity_pct: number;
    wind_kph: number;
    source: string;
  };

  if (req.action === "SIMULATE_DENSE_FOG") {
    const vis = req.override_visibility_meters ?? 35;
    metrics = {
      visibility_meters: vis,
      fog_severity: req.override_fog_severity || "SEVERE_ZERO_VISIBILITY",
      precipitation_mm: 0.4,
      temperature_c: 4.2,
      dew_point_c: 3.9,
      humidity_pct: 98,
      wind_kph: 3.5,
      source: "SIMULATED_OVERRIDE"
    };
  } else if (req.action === "CLEAR_OVERRIDE") {
    metrics = {
      visibility_meters: req.override_visibility_meters ?? 2400,
      fog_severity: req.override_fog_severity || "CLEAR",
      precipitation_mm: 0,
      temperature_c: 15.4,
      dew_point_c: 6.2,
      humidity_pct: 52,
      wind_kph: 9.2,
      source: "MANUAL_CLEAR_OVERRIDE"
    };
  } else {
    metrics = await fetchLiveOpenMeteo(corridor);
  }

  const weatherItem: CorridorWeatherRecord = {
    ...corridorWeatherKeys(corridor.pincode),
    pincode: corridor.pincode,
    hub_id: corridor.hub_id,
    corridor_name: corridor.corridor_name,
    mode: req.action,
    ...metrics,
    observed_at: now,
    ...(req.corridor_note ? { corridor_note: req.corridor_note } : {}),
    expiresAt
  };

  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: weatherItem
    })
  );

  let eventBridgeEventId = `eb-${Date.now()}`;
  if (EVENT_BUS_NAME) {
    const ebRes = await eb.send(
      new PutEventsCommand({
        Entries: [
          {
            EventBusName: EVENT_BUS_NAME,
            Source: "kora.weather",
            DetailType: "CorridorWeatherUpdated",
            Detail: JSON.stringify({
              pincode: corridor.pincode,
              hub_id: corridor.hub_id,
              mode: req.action,
              visibility_meters: metrics.visibility_meters,
              fog_severity: metrics.fog_severity,
              observed_at: now
            })
          }
        ]
      })
    );
    eventBridgeEventId = ebRes.Entries?.[0]?.EventId || eventBridgeEventId;
  }

  // Query GSI2 (`PIN#<pincode>`) for all orders in this pincode and enqueue active orders to SQS
  const pincodeOrders = await queryOrdersByPincode(corridor.pincode);
  const activeOrders = pincodeOrders.filter(
    (o) => o.status !== "DELIVERED" && o.status !== "RTO_INITIATED"
  );

  let enqueuedCount = 0;
  if (req.trigger_rescue_sweep !== false && QUEUE_URL && activeOrders.length > 0) {
    for (let i = 0; i < activeOrders.length; i += 10) {
      const chunk = activeOrders.slice(i, i + 10);
      await sqs.send(
        new SendMessageBatchCommand({
          QueueUrl: QUEUE_URL,
          Entries: chunk.map((ord, idx) => ({
            Id: String(idx),
            MessageBody: JSON.stringify({
              orderId: ord.order_id,
              externalOrderId: ord.external_order_id,
              hubId: ord.hub_id,
              pincode: ord.pincode,
              trigger: "CORRIDOR_WEATHER_UPDATED",
              weatherMode: req.action
            })
          }))
        })
      );
      enqueuedCount += chunk.length;
    }
  }

  const isLowVis = metrics.visibility_meters <= 150;
  const newlyFlaggedCount = activeOrders.filter(
    (o) => o.status === "INGESTED" || o.status === "RISK_FLAGGED"
  ).length;

  return {
    pincode: corridor.pincode,
    hub_id: corridor.hub_id,
    corridor_name: corridor.corridor_name,
    event_id: `wevt_${corridor.pincode}_${Date.now()}`,
    mode: req.action,
    weather: {
      visibility_meters: metrics.visibility_meters,
      fog_severity: metrics.fog_severity,
      temperature_c: metrics.temperature_c,
      dew_point_c: metrics.dew_point_c,
      humidity_pct: metrics.humidity_pct,
      wind_kph: metrics.wind_kph,
      source: metrics.source,
      observed_at: now
    },
    dispatch_window: {
      recommended_start_ist: isLowVis ? "10:45" : "09:30",
      recommended_end_ist: "15:30",
      early_morning_hold_active: isLowVis,
      advisory: isLowVis
        ? "Hold unpinned stops before 10:45 IST; prioritize customer-pinned stops during midday visibility window."
        : "Standard corridor visibility window open for normal dispatch."
    },
    impact: {
      active_orders_evaluated: enqueuedCount,
      newly_flagged_orders: newlyFlaggedCount,
      rescue_links_dispatched: newlyFlaggedCount,
      routes_resequenced: activeOrders.length > 0 ? 1 : 0
    },
    aws_execution: {
      eventbridge_event_id: eventBridgeEventId,
      step_function_execution_arn: process.env.STATE_MACHINE_ARN || "",
      xray_trace_id: getTraceId()
    }
  };
}

export const handler = async (
  event: APIGatewayProxyEventV2 | ScheduledEvent,
  context?: Context
): Promise<APIGatewayProxyStructuredResultV2 | { ok: boolean; synced_corridors: number }> => {
  if ("source" in event && event.source === "aws.events") {
    const corridors = Object.values(CORRIDORS);
    await Promise.all(
      corridors.map((c) => processCorridorWeather(c, { action: "LIVE_SYNC", trigger_rescue_sweep: true }))
    );
    return { ok: true, synced_corridors: corridors.length };
  }

  const httpEvent = event as APIGatewayProxyEventV2;
  const requestId = getRequestId(httpEvent, context);

  try {
    const pincode = httpEvent.pathParameters?.pincode;
    const corridor = findCorridorByPincode(pincode);
    if (!corridor) {
      return errorResponse(404, "CORRIDOR_NOT_FOUND", `Unsupported pincode ${pincode}`, requestId);
    }

    const parsed = parseJsonBody<WeatherEventRequest>(httpEvent);
    if (!parsed.ok) {
      return errorResponse(400, "INVALID_JSON", parsed.error, requestId);
    }

    const body = parsed.data;
    if (!body?.action || !["LIVE_SYNC", "SIMULATE_DENSE_FOG", "CLEAR_OVERRIDE"].includes(body.action)) {
      return errorResponse(
        400,
        "VALIDATION_ERROR",
        "action must be LIVE_SYNC, SIMULATE_DENSE_FOG, or CLEAR_OVERRIDE",
        requestId
      );
    }

    const response = await processCorridorWeather(corridor, body);
    return jsonResponse(200, response);
  } catch (err) {
    console.error("WeatherIngestFn error:", err);
    return errorResponse(
      500,
      "WEATHER_EVENT_ERROR",
      err instanceof Error ? err.message : "Failed to process weather event",
      requestId
    );
  }
};
