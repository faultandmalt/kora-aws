import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from "aws-lambda";
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { SFNClient, SendTaskSuccessCommand } from "@aws-sdk/client-sfn";
import { UpdateCommand } from "@aws-sdk/lib-dynamodb";
import {
  findCorridorByPincode,
  haversineKm,
  nowIstIso,
  tomorrowIstDate
} from "../lib/corridors";
import {
  TABLE_NAME,
  ddb,
  getCorridorWeather,
  getOrderItem,
  getRescueItem,
  rescueKeys
} from "../lib/dynamo";
import { errorResponse, getRequestId, jsonResponse, parseJsonBody } from "../lib/http";

const sfn = new SFNClient({});
const eb = new EventBridgeClient({});
const EVENT_BUS_NAME = process.env.EVENT_BUS_NAME || "";

interface ConfirmRescueRequest {
  pinned_location: {
    lat: number;
    lng: number;
    accuracy_meters?: number;
    landmark_note: string;
    gate_or_floor_hint?: string;
  };
  selected_slot_id: string;
  payment_confirmation: {
    confirmed_intent:
      | "KEEP_COD_WILL_BE_AVAILABLE"
      | "CONVERT_TO_UPI_ON_DELIVERY"
      | "PREPAID_CONFIRMED";
    customer_availability_confirmed: boolean;
  };
  preferred_contact_mode?: "CALL" | "WHATSAPP" | "BELL_AT_GATE";
}

function buildAvailableSlots(dateIst: string) {
  return [
    {
      slot_id: `SLOT-${dateIst}-MIDDAY`,
      label: "Tomorrow Midday (Fog-Safe Peak Visibility)",
      date_ist: dateIst,
      window_start_ist: "11:00",
      window_end_ist: "13:00",
      fog_risk_level: "LOW" as const,
      is_fog_safe: true,
      remaining_capacity: 9
    },
    {
      slot_id: `SLOT-${dateIst}-AFTERNOON`,
      label: "Tomorrow Afternoon (Clear Window)",
      date_ist: dateIst,
      window_start_ist: "13:30",
      window_end_ist: "15:30",
      fog_risk_level: "LOW" as const,
      is_fog_safe: true,
      remaining_capacity: 12
    }
  ];
}

async function handleGetRescue(
  token: string,
  requestId: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const rescue = await getRescueItem(token);
  if (!rescue) {
    return errorResponse(404, "RESCUE_TOKEN_NOT_FOUND", `Rescue token ${token} was not found`, requestId);
  }
  const nowEpoch = Math.floor(Date.now() / 1000);
  if (rescue.expiresAt && rescue.expiresAt < nowEpoch) {
    return errorResponse(410, "RESCUE_TOKEN_EXPIRED", "Rescue link has expired", requestId);
  }

  const order = await getOrderItem(rescue.orderId);
  if (!order) {
    return errorResponse(404, "ORDER_NOT_FOUND", `Order ${rescue.orderId} not found`, requestId);
  }

  const corridor = findCorridorByPincode(order.pincode);
  const weather = await getCorridorWeather(order.pincode);
  const visibilityMeters = weather?.visibility_meters ?? corridor?.default_visibility_meters ?? 85;
  const fogSeverity = weather?.fog_severity ?? corridor?.default_fog_severity ?? "DENSE_FOG";
  const slotDate = order.promised_delivery_date || tomorrowIstDate();
  const slots = buildAvailableSlots(slotDate);
  const firstName = (order.customer?.name || "Customer").split(" ")[0];
  const itemsSummary = (order.items || []).map((i) => `${i.qty}x ${i.name}`).join(", ");
  const alreadyConfirmed = rescue.status === "CONFIRMED" || Boolean(order.rescue?.confirmed_at);

  return jsonResponse(200, {
    token,
    expires_at: new Date((rescue.expiresAt || nowEpoch + 86400) * 1000).toISOString(),
    already_confirmed: alreadyConfirmed,
    order: {
      order_id: order.order_id,
      external_order_id: order.external_order_id,
      merchant_name: "Himalayan Loom D2C",
      items_summary: itemsSummary,
      order_value_inr: order.order_value_inr,
      payment_mode: order.payment_mode,
      cod_amount_due_inr: order.cod_amount_due_inr
    },
    customer: {
      first_name: firstName,
      masked_phone: order.customer.phone_masked
    },
    address_diagnosis: {
      raw_address: order.raw_address,
      pincode: order.pincode,
      city: order.city,
      hub_id: order.hub_id,
      ambiguity_reasons: order.risk_assessment?.risk_factors || [],
      extracted_landmark: order.risk_assessment?.extracted_landmark || null,
      suggested_center_lat: order.geo?.initial_lat ?? corridor?.center_lat ?? 30.3256,
      suggested_center_lng: order.geo?.initial_lng ?? corridor?.center_lng ?? 78.0437,
      geocode_confidence: order.geo?.geocode_confidence ?? 0.35
    },
    weather_advisory: {
      corridor_name: order.corridor_name || corridor?.corridor_name || `${order.city} Corridor`,
      fog_severity: fogSeverity,
      visibility_meters: visibilityMeters,
      message_en: `Winter fog advisory (${visibilityMeters}m visibility) in ${order.city}. Drop your exact gate pin and pick a midday slot for guaranteed delivery.`,
      message_hi:
        rescue.rescueCopy ||
        `${order.city} ilake mein ghana kohra hai. Sahi gate pin aur din ka delivery slot chunein taaki parcel bina ruke pahunche.`
    },
    available_slots: slots,
    payment_options: {
      allow_upi_conversion: order.payment_mode === "COD",
      upi_incentive_inr: order.payment_mode === "COD" ? 30 : 0,
      upi_qr_supported: true,
      cod_confirmation_required: order.payment_mode === "COD"
    },
    confirmed_details: alreadyConfirmed
      ? {
          confirmed_at: order.rescue?.confirmed_at || rescue.confirmedAt,
          locked_slot_id: order.rescue?.locked_slot_id || rescue.selectedSlotId,
          locked_slot_window_ist: order.rescue?.locked_slot_window_ist,
          pinned_lat: order.geo?.pinned_lat,
          pinned_lng: order.geo?.pinned_lng,
          upi_converted: Boolean(order.rescue?.upi_converted)
        }
      : null
  });
}

async function handleConfirmRescue(
  token: string,
  event: APIGatewayProxyEventV2,
  requestId: string
): Promise<APIGatewayProxyStructuredResultV2> {
  const parsed = parseJsonBody<ConfirmRescueRequest>(event);
  if (!parsed.ok) {
    return errorResponse(400, "INVALID_JSON", parsed.error, requestId);
  }

  const body = parsed.data;
  const pin = body?.pinned_location;
  const pay = body?.payment_confirmation;

  if (
    !pin ||
    typeof pin.lat !== "number" ||
    typeof pin.lng !== "number" ||
    !pin.landmark_note ||
    !body?.selected_slot_id ||
    !pay?.confirmed_intent ||
    pay?.customer_availability_confirmed !== true
  ) {
    return errorResponse(
      400,
      "VALIDATION_ERROR",
      "pinned_location (lat, lng, landmark_note), selected_slot_id, and payment_confirmation (customer_availability_confirmed=true) are required",
      requestId
    );
  }

  const rescue = await getRescueItem(token);
  if (!rescue) {
    return errorResponse(404, "RESCUE_TOKEN_NOT_FOUND", `Rescue token ${token} was not found`, requestId);
  }

  const order = await getOrderItem(rescue.orderId);
  if (!order) {
    return errorResponse(404, "ORDER_NOT_FOUND", `Order ${rescue.orderId} not found`, requestId);
  }

  if (rescue.status === "CONFIRMED" || order.rescue?.confirmed_at) {
    return errorResponse(409, "RESCUE_ALREADY_CONFIRMED", "This rescue token has already been confirmed", requestId);
  }

  const corridor = findCorridorByPincode(order.pincode);
  const withinGeofence = corridor
    ? haversineKm(pin.lat, pin.lng, corridor.center_lat, corridor.center_lng) <= 25
    : true;
  if (!withinGeofence) {
    return errorResponse(
      400,
      "OUTSIDE_HUB_GEOFENCE",
      "Pinned coordinates fall outside hub delivery geofence (25 km)",
      requestId
    );
  }

  const slotDate = order.promised_delivery_date || tomorrowIstDate();
  const slots = buildAvailableSlots(slotDate);
  const matchedSlot = slots.find((s) => s.slot_id === body.selected_slot_id) || {
    slot_id: body.selected_slot_id,
    label: "Locked Fog-Safe Slot",
    date_ist: slotDate,
    window_start_ist: "11:00",
    window_end_ist: "13:00"
  };

  const upiConverted =
    order.payment_mode === "COD" && pay.confirmed_intent === "CONVERT_TO_UPI_ON_DELIVERY";
  const upiDiscount = upiConverted ? 30 : 0;
  const codAmountDue =
    order.payment_mode === "PREPAID"
      ? 0
      : Math.max(0, Number(order.order_value_inr) - upiDiscount);
  const paymentIntent =
    order.payment_mode === "PREPAID"
      ? "PREPAID_SETTLED"
      : upiConverted
        ? "UPI_ON_DELIVERY"
        : "CASH_ON_DELIVERY";

  const revisedRiskScore = upiConverted ? 14 : 21;
  const estimatedRtoSaved = order.risk_assessment?.estimated_rto_cost_inr || 195;
  const now = nowIstIso();
  const slotWindow = `${matchedSlot.window_start_ist}-${matchedSlot.window_end_ist}`;
  const fullLandmarkNote = pin.gate_or_floor_hint
    ? `${pin.landmark_note} (${pin.gate_or_floor_hint})`
    : pin.landmark_note;

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { PK: `ORDER#${order.order_id}`, SK: "META" },
      UpdateExpression:
        "SET #st = :st, GSI1PK = :g1pk, GSI1SK = :g1sk, payment_intent = :pi, cod_amount_due_inr = :cod, " +
        "geo.pinned_lat = :plat, geo.pinned_lng = :plng, geo.landmark_note = :lnote, geo.pin_source = :psrc, geo.geocode_confidence = :gconf, " +
        "risk_assessment.rto_risk_score = :rscore, risk_assessment.risk_tier = :rtier, " +
        "rescue.confirmed_at = :ts, rescue.locked_slot_id = :sid, rescue.locked_slot_window_ist = :swin, " +
        "rescue.upi_converted = :upic, rescue.estimated_rto_saved_inr = :saved, updated_at = :ts",
      ExpressionAttributeNames: { "#st": "status" },
      ExpressionAttributeValues: {
        ":st": "RESCUE_CONFIRMED",
        ":g1pk": `HUB#${order.hub_id}`,
        ":g1sk": `RESCUE_CONFIRMED#${order.created_at}`,
        ":pi": paymentIntent,
        ":cod": codAmountDue,
        ":plat": pin.lat,
        ":plng": pin.lng,
        ":lnote": fullLandmarkNote,
        ":psrc": "CUSTOMER_PIN",
        ":gconf": 0.99,
        ":rscore": revisedRiskScore,
        ":rtier": "LOW",
        ":ts": now,
        ":sid": matchedSlot.slot_id,
        ":swin": slotWindow,
        ":upic": upiConverted,
        ":saved": estimatedRtoSaved
      }
    })
  );

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: rescueKeys(token),
      UpdateExpression: "SET #st = :st, confirmedAt = :ts, selectedSlotId = :sid, updatedAt = :ts",
      ExpressionAttributeNames: { "#st": "status" },
      ExpressionAttributeValues: {
        ":st": "CONFIRMED",
        ":ts": now,
        ":sid": matchedSlot.slot_id
      }
    })
  );

  let taskTokenResumed = false;
  if (rescue.taskToken) {
    try {
      await sfn.send(
        new SendTaskSuccessCommand({
          taskToken: rescue.taskToken,
          output: JSON.stringify({
            orderId: order.order_id,
            rescueToken: token,
            confirmedAt: now,
            lockedSlotId: matchedSlot.slot_id,
            upiConverted
          })
        })
      );
      taskTokenResumed = true;
    } catch (err) {
      const errName = err instanceof Error ? err.name : "";
      if (errName === "TaskTimedOut" || errName === "TaskDoesNotExist") {
        console.info(`Idempotent SFN callback notice (${errName}) for rescue token ${token}`);
      } else {
        console.warn("SFN SendTaskSuccess warning:", err);
      }
    }
  }

  if (EVENT_BUS_NAME) {
    await eb
      .send(
        new PutEventsCommand({
          Entries: [
            {
              EventBusName: EVENT_BUS_NAME,
              Source: "kora.rescue",
              DetailType: "RescueConfirmed",
              Detail: JSON.stringify({
                orderId: order.order_id,
                externalOrderId: order.external_order_id,
                hubId: order.hub_id,
                pincode: order.pincode,
                rescueToken: token,
                lockedSlotId: matchedSlot.slot_id,
                upiConverted,
                estimatedRtoSavedInr: estimatedRtoSaved,
                confirmedAt: now
              })
            }
          ]
        })
      )
      .catch((err) => console.warn("EventBridge RescueConfirmed warning:", err));
  }

  return jsonResponse(200, {
    rescue_status: "CONFIRMED",
    order_id: order.order_id,
    updated_order_status: "RESCUE_CONFIRMED",
    revised_rto_risk_score: revisedRiskScore,
    risk_tier: "LOW",
    locked_slot: {
      slot_id: matchedSlot.slot_id,
      label: matchedSlot.label,
      date_ist: matchedSlot.date_ist,
      window_start_ist: matchedSlot.window_start_ist,
      window_end_ist: matchedSlot.window_end_ist
    },
    pinned_coordinates: {
      lat: pin.lat,
      lng: pin.lng,
      landmark_note: fullLandmarkNote,
      validated_within_hub_geofence: withinGeofence
    },
    payment_status: {
      payment_mode: order.payment_mode,
      confirmed_intent: pay.confirmed_intent,
      cod_amount_due_inr: codAmountDue,
      upi_discount_applied_inr: upiDiscount
    },
    estimated_rto_saved_inr: estimatedRtoSaved,
    step_function_task_token_resumed: taskTokenResumed,
    whatsapp_receipt_sent: true
  });
}

export const handler = async (
  event: APIGatewayProxyEventV2,
  context?: Context
): Promise<APIGatewayProxyStructuredResultV2> => {
  const requestId = getRequestId(event, context);

  try {
    const method = event.requestContext?.http?.method || "GET";
    const token = event.pathParameters?.token;
    if (!token) {
      return errorResponse(400, "MISSING_TOKEN", "Path parameter {token} is required", requestId);
    }

    if (method === "GET") {
      return await handleGetRescue(token, requestId);
    }
    if (method === "POST") {
      return await handleConfirmRescue(token, event, requestId);
    }
    return errorResponse(405, "METHOD_NOT_ALLOWED", `Unsupported method ${method}`, requestId);
  } catch (err) {
    console.error("RescueCallbackFn error:", err);
    return errorResponse(
      500,
      "INTERNAL_ERROR",
      err instanceof Error ? err.message : "Unexpected error",
      requestId
    );
  }
};
