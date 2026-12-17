import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { LocationClient } from "@aws-sdk/client-location";
import { getCorridorByHubId } from "../lib/corridors";
import { jsonResponse } from "../lib/http";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const locationClient = new LocationClient({});

void ddb;
void locationClient;

export const handler = async (
  event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> => {
  const hubId = event.pathParameters?.hub_id || "HUB-MSR-01";
  const corridor = getCorridorByHubId(hubId);
  const dispatchDate = event.queryStringParameters?.date || "2026-12-18";

  return jsonResponse(200, {
    hub_id: corridor.hub_id,
    hub_name: corridor.hub_name,
    pincode: corridor.pincode,
    manifest_id: `mnf_${corridor.hub_id.toLowerCase()}_${dispatchDate.replace(/-/g, "")}_01`,
    dispatch_date_ist: dispatchDate,
    corridor_weather: {
      fog_severity: "DENSE_FOG",
      visibility_meters: 85,
      safe_window_start_ist: "10:45",
      safe_window_end_ist: "15:30"
    },
    fleet_summary: {
      total_stops: 1,
      rescued_pin_stops: 1,
      held_in_fog_count: 1,
      total_cod_collectible_inr: 1169,
      estimated_route_km: 5.2,
      estimated_duration_mins: 28
    },
    routes: [
      {
        rider_id: "RDR-MSR-04",
        rider_name: "Vikram Rawat",
        vehicle_type: "EV_2W",
        departure_ist: "10:45",
        fog_safety_score: 92,
        stops: [
          {
            sequence_no: 1,
            order_id: "ord_msr_20261217_001",
            external_order_id: "KORA-ORD-2026-0001",
            customer_name: "Rohan Bisht",
            phone_masked: "+91-98XXXXXX14",
            landmark_summary: "Red iron gate right opposite Jharipani MES water tank",
            pin_source: "CUSTOMER_PIN",
            lat: 30.43842,
            lng: 78.08295,
            eta_ist: "11:10",
            fog_clearance_score: 89,
            payment_mode: "COD",
            collect_inr: 1169,
            rescue_verified: true,
            driver_hint: "Customer switched to UPI QR on delivery (₹1,169). Call once at red gate."
          }
        ]
      }
    ],
    held_orders: [
      {
        order_id: "ord_msr_20261217_006",
        external_order_id: "KORA-ORD-2026-0006",
        hold_reason: "Visibility 85m on Camels Back Road without customer GPS pin",
        visibility_meters: 85,
        rescue_status: "RESCUE_PENDING"
      }
    ]
  });
};
