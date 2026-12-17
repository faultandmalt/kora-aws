import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SFNClient } from "@aws-sdk/client-sfn";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";
import { jsonResponse, parseJsonBody } from "../lib/http";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sfn = new SFNClient({});
const eb = new EventBridgeClient({});

void ddb;
void sfn;
void eb;

interface StepFunctionsRegisterEvent {
  source?: string;
  action?: string;
  rescue_token?: string;
  task_token?: string;
}

export const handler = async (
  event: APIGatewayProxyEventV2 | StepFunctionsRegisterEvent
): Promise<APIGatewayProxyStructuredResultV2 | { ok: boolean; rescue_token?: string }> => {
  if ("source" in event && event.source === "aws.states" && event.action === "REGISTER_TASK_TOKEN") {
    return { ok: true, rescue_token: event.rescue_token };
  }

  const httpEvent = event as APIGatewayProxyEventV2;
  const method = httpEvent.requestContext?.http?.method || "GET";
  const token = httpEvent.pathParameters?.token || "rsc_msr_8a91f02c";

  if (method === "POST") {
    const body = parseJsonBody<{
      pinned_location?: { lat?: number; lng?: number; landmark_note?: string };
      selected_slot_id?: string;
      payment_confirmation?: { confirmed_intent?: string };
    }>(httpEvent);

    const intent = body?.payment_confirmation?.confirmed_intent || "CONVERT_TO_UPI_ON_DELIVERY";
    const upiDiscount = intent === "CONVERT_TO_UPI_ON_DELIVERY" ? 30 : 0;

    return jsonResponse(200, {
      rescue_status: "CONFIRMED",
      order_id: "ord_msr_20261217_001",
      updated_order_status: "RESCUE_CONFIRMED",
      revised_rto_risk_score: 14,
      risk_tier: "LOW",
      locked_slot: {
        slot_id: body?.selected_slot_id || "SLOT-2026-12-18-MIDDAY",
        label: "Tomorrow Midday (Fog-Safe Peak Visibility)",
        date_ist: "2026-12-18",
        window_start_ist: "11:00",
        window_end_ist: "13:00"
      },
      pinned_coordinates: {
        lat: body?.pinned_location?.lat ?? 30.43842,
        lng: body?.pinned_location?.lng ?? 78.08295,
        landmark_note:
          body?.pinned_location?.landmark_note || "Red iron gate right opposite Jharipani MES water tank",
        validated_within_hub_geofence: true
      },
      payment_status: {
        payment_mode: "COD",
        confirmed_intent: intent,
        cod_amount_due_inr: 1199 - upiDiscount,
        upi_discount_applied_inr: upiDiscount
      },
      estimated_rto_saved_inr: 215,
      step_function_task_token_resumed: true,
      whatsapp_receipt_sent: true
    });
  }

  return jsonResponse(200, {
    token,
    expires_at: "2026-12-18T18:00:00+05:30",
    already_confirmed: false,
    order: {
      order_id: "ord_msr_20261217_001",
      external_order_id: "KORA-ORD-2026-0001",
      merchant_name: "Himalayan Loom D2C",
      items_summary: "1x Merino Blend Thermal Top & Bottom Set",
      order_value_inr: 1199,
      payment_mode: "COD",
      cod_amount_due_inr: 1199
    },
    customer: {
      first_name: "Rohan",
      masked_phone: "+91-98XXXXXX14"
    },
    address_diagnosis: {
      raw_address: "Near Jharipani water tank, red gate, call bhaiya",
      pincode: "248179",
      city: "Mussoorie",
      hub_id: "HUB-MSR-01",
      ambiguity_reasons: [
        "Missing house/building number",
        "Relative landmark requires visual search in low visibility"
      ],
      extracted_landmark: "Jharipani water tank (red gate)",
      suggested_center_lat: 30.4368,
      suggested_center_lng: 78.0812,
      geocode_confidence: 0.31
    },
    weather_advisory: {
      corridor_name: "Mussoorie Ghat & Library Chowk Corridor",
      fog_severity: "SEVERE_ZERO_VISIBILITY",
      visibility_meters: 35,
      message_en:
        "Dense winter fog reported near Jharipani. Drop your exact gate pin and pick a midday slot for guaranteed delivery.",
      message_hi:
        "Jharipani ilake mein ghana kohra hai. Sahi gate pin aur din ka delivery slot chunein taaki parcel bina ruke pahunche."
    },
    available_slots: [
      {
        slot_id: "SLOT-2026-12-18-MIDDAY",
        label: "Tomorrow Midday (Fog-Safe Peak Visibility)",
        date_ist: "2026-12-18",
        window_start_ist: "11:00",
        window_end_ist: "13:00",
        fog_risk_level: "LOW",
        is_fog_safe: true,
        remaining_capacity: 9
      },
      {
        slot_id: "SLOT-2026-12-18-AFTERNOON",
        label: "Tomorrow Afternoon (Clear Window)",
        date_ist: "2026-12-18",
        window_start_ist: "13:30",
        window_end_ist: "15:30",
        fog_risk_level: "LOW",
        is_fog_safe: true,
        remaining_capacity: 12
      }
    ],
    payment_options: {
      allow_upi_conversion: true,
      upi_incentive_inr: 30,
      upi_qr_supported: true,
      cod_confirmation_required: true
    },
    confirmed_details: null
  });
};
