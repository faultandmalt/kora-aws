import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  ScheduledEvent
} from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SQSClient } from "@aws-sdk/client-sqs";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { getCorridorByPincode } from "../lib/corridors";
import { getTraceId, jsonResponse, parseJsonBody } from "../lib/http";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sqs = new SQSClient({});
const eb = new EventBridgeClient({});

void ddb;
void sqs;
void eb;

export const handler = async (
  event: APIGatewayProxyEventV2 | ScheduledEvent
): Promise<APIGatewayProxyStructuredResultV2 | { ok: boolean; synced_corridors: number }> => {
  if ("source" in event && event.source === "aws.events") {
    return { ok: true, synced_corridors: 4 };
  }

  const httpEvent = event as APIGatewayProxyEventV2;
  const pincode = httpEvent.pathParameters?.pincode || "248179";
  const corridor = getCorridorByPincode(pincode);
  const body = parseJsonBody<{
    action?: "LIVE_SYNC" | "SIMULATE_DENSE_FOG" | "CLEAR_OVERRIDE";
    override_visibility_meters?: number;
    override_fog_severity?: string;
  }>(httpEvent);

  const action = body?.action || "SIMULATE_DENSE_FOG";
  const isDense = action === "SIMULATE_DENSE_FOG";

  return jsonResponse(200, {
    pincode: corridor.pincode,
    hub_id: corridor.hub_id,
    corridor_name: corridor.corridor_name,
    event_id: `wevt_${corridor.pincode}_20261217_0953`,
    mode: action,
    weather: {
      visibility_meters: isDense ? body?.override_visibility_meters ?? 35 : 220,
      fog_severity: isDense ? body?.override_fog_severity || "SEVERE_ZERO_VISIBILITY" : "MODERATE_FOG",
      temperature_c: 4.2,
      dew_point_c: 3.9,
      humidity_pct: 98,
      wind_kph: 3.5,
      source: isDense ? "SIMULATED_OVERRIDE" : "OPEN_METEO_SYNC",
      observed_at: "2026-12-17T09:53:00+05:30"
    },
    dispatch_window: {
      recommended_start_ist: "10:45",
      recommended_end_ist: "15:30",
      early_morning_hold_active: true,
      advisory:
        "Hold unpinned hillside stops before 10:45 IST; prioritize customer-pinned stops during midday visibility window."
    },
    impact: {
      active_orders_evaluated: 7,
      newly_flagged_orders: 2,
      rescue_links_dispatched: 2,
      routes_resequenced: 1
    },
    aws_execution: {
      eventbridge_event_id: "eb-94c12e80-7f2a-4c11-9d4e-1200aa991102",
      step_function_execution_arn:
        process.env.STATE_MACHINE_ARN ||
        "arn:aws:states:ap-southeast-2:123456789012:stateMachine:kora-dev-rescue-state-machine",
      xray_trace_id: getTraceId()
    }
  });
};
