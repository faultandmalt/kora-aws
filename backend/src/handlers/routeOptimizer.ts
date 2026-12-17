import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2, Context } from "aws-lambda";
import { CalculateRoutesCommand, GeoRoutesClient } from "@aws-sdk/client-geo-routes";
import {
  findCorridorByHubId,
  haversineKm,
  tomorrowIstDate,
  type CorridorMeta
} from "../lib/corridors";
import {
  getCorridorWeather,
  queryOrdersByHub,
  type OrderRecord
} from "../lib/dynamo";
import { errorResponse, getRequestId, jsonResponse } from "../lib/http";

const geoRoutes = new GeoRoutesClient({});

function formatMinutesAfterBase(baseMinutes: number, addMinutes: number): string {
  const total = baseMinutes + Math.round(addMinutes);
  const hh = Math.floor(total / 60) % 24;
  const mm = total % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

function sequenceGreedyNearestNeighbor(
  originLat: number,
  originLng: number,
  orders: OrderRecord[]
): OrderRecord[] {
  const remaining = [...orders];
  const ordered: OrderRecord[] = [];
  let curLat = originLat;
  let curLng = originLng;

  while (remaining.length > 0) {
    let bestIdx = 0;
    let bestDist = Infinity;

    for (let i = 0; i < remaining.length; i++) {
      const o = remaining[i];
      const lat = o.geo?.pinned_lat ?? o.geo?.initial_lat ?? originLat;
      const lng = o.geo?.pinned_lng ?? o.geo?.initial_lng ?? originLng;
      const dist = haversineKm(curLat, curLng, lat, lng);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }

    const [chosen] = remaining.splice(bestIdx, 1);
    ordered.push(chosen);
    curLat = chosen.geo?.pinned_lat ?? chosen.geo?.initial_lat ?? curLat;
    curLng = chosen.geo?.pinned_lng ?? chosen.geo?.initial_lng ?? curLng;
  }

  return ordered;
}

async function computeRouteMetrics(
  corridor: CorridorMeta,
  orderedStops: OrderRecord[],
  visibilityMeters: number
): Promise<{ totalKm: number; totalMins: number; legMinutes: number[] }> {
  if (orderedStops.length === 0) {
    return { totalKm: 0, totalMins: 0, legMinutes: [] };
  }

  const lastStop = orderedStops[orderedStops.length - 1];
  const destLat = lastStop.geo?.pinned_lat ?? lastStop.geo?.initial_lat ?? corridor.center_lat;
  const destLng = lastStop.geo?.pinned_lng ?? lastStop.geo?.initial_lng ?? corridor.center_lng;
  const waypoints = orderedStops.slice(0, -1).map((o) => ({
    Position: [
      o.geo?.pinned_lng ?? o.geo?.initial_lng ?? corridor.center_lng,
      o.geo?.pinned_lat ?? o.geo?.initial_lat ?? corridor.center_lat
    ]
  }));

  try {
    const resp = await geoRoutes.send(
      new CalculateRoutesCommand({
        Origin: [corridor.center_lng, corridor.center_lat],
        Destination: [destLng, destLat],
        ...(waypoints.length > 0 ? { Waypoints: waypoints } : {}),
        TravelMode: "Car"
      })
    );
    const route = resp.Routes?.[0];
    const summary = route?.Summary;
    if (summary && typeof summary.Distance === "number" && typeof summary.Duration === "number") {
      const totalKm = Number((summary.Distance / 1000).toFixed(1));
      const totalMins = Math.max(orderedStops.length * 8, Math.round(summary.Duration / 60));
      const legs = (route?.Legs || []).map((leg) =>
        Math.max(
          8,
          Math.round(
            (leg.VehicleLegDetails?.Summary?.Overview?.Duration ??
              leg.VehicleLegDetails?.Summary?.TravelOnly?.Duration ??
              480) / 60
          )
        )
      );
      return {
        totalKm,
        totalMins,
        legMinutes: legs.length === orderedStops.length ? legs : orderedStops.map(() => Math.round(totalMins / orderedStops.length))
      };
    }
  } catch (err) {
    console.warn("GeoRoutes CalculateRoutes fallback activated:", err instanceof Error ? err.message : err);
  }

  // Deterministic Haversine + fog visibility + hill-elevation speed penalty fallback
  const fogFactor = visibilityMeters <= 60 ? 1.55 : visibilityMeters <= 150 ? 1.3 : 1.05;
  const elevationFactor = corridor.elevation_m >= 1500 ? 1.4 : corridor.elevation_m >= 350 ? 1.15 : 1.0;
  const baseSpeedKph = 24 / (fogFactor * elevationFactor);

  let curLat = corridor.center_lat;
  let curLng = corridor.center_lng;
  let totalKm = 0;
  let totalMins = 0;
  const legMinutes: number[] = [];

  for (const stop of orderedStops) {
    const sLat = stop.geo?.pinned_lat ?? stop.geo?.initial_lat ?? corridor.center_lat;
    const sLng = stop.geo?.pinned_lng ?? stop.geo?.initial_lng ?? corridor.center_lng;
    const roadKm = Math.max(0.6, haversineKm(curLat, curLng, sLat, sLng) * 1.32);
    const mins = Math.max(10, Math.round((roadKm / baseSpeedKph) * 60) + 6);
    totalKm += roadKm;
    totalMins += mins;
    legMinutes.push(mins);
    curLat = sLat;
    curLng = sLng;
  }

  return {
    totalKm: Number(totalKm.toFixed(1)),
    totalMins,
    legMinutes
  };
}

export const handler = async (
  event: APIGatewayProxyEventV2,
  context?: Context
): Promise<APIGatewayProxyStructuredResultV2> => {
  const requestId = getRequestId(event, context);

  try {
    const hubId = event.pathParameters?.hub_id;
    const corridor = findCorridorByHubId(hubId);
    if (!corridor) {
      return errorResponse(404, "HUB_NOT_FOUND", `Unsupported hub_id ${hubId}`, requestId);
    }

    const qs = event.queryStringParameters || {};
    const dispatchDate = qs.date || tomorrowIstDate();
    const includeHeld = qs.include_held !== "false";

    const [allHubOrders, weather] = await Promise.all([
      queryOrdersByHub(hubId!),
      getCorridorWeather(corridor.pincode)
    ]);

    const dateFiltered = qs.date
      ? allHubOrders.filter((o) => o.promised_delivery_date === qs.date)
      : allHubOrders;
    const candidateOrders = dateFiltered.length > 0 ? dateFiltered : allHubOrders;

    const visibilityMeters = weather?.visibility_meters ?? corridor.default_visibility_meters;
    const fogSeverity = weather?.fog_severity ?? corridor.default_fog_severity;
    const safeStartIst = visibilityMeters <= 120 ? "10:45" : "09:30";
    const safeEndIst = "15:30";

    const dispatchable: OrderRecord[] = [];
    const heldOrders: Array<{
      order_id: string;
      external_order_id: string;
      hold_reason: string;
      visibility_meters: number;
      rescue_status: string;
    }> = [];

    for (const order of candidateOrders) {
      if (order.status === "DELIVERED" || order.status === "RTO_INITIATED") {
        continue;
      }

      const hasCustomerPin = order.geo?.pin_source === "CUSTOMER_PIN";
      const isLowRisk = (order.risk_assessment?.rto_risk_score ?? 0) < 65;
      const isReadyStatus =
        order.status === "RESCUE_CONFIRMED" ||
        order.status === "DISPATCH_READY" ||
        order.status === "OUT_FOR_DELIVERY";

      if (order.status !== "NDR_HELD" && (hasCustomerPin || (isReadyStatus && isLowRisk))) {
        dispatchable.push(order);
      } else if (includeHeld) {
        heldOrders.push({
          order_id: order.order_id,
          external_order_id: order.external_order_id,
          hold_reason: `Visibility ${visibilityMeters}m in ${corridor.city} without verified customer GPS pin`,
          visibility_meters: visibilityMeters,
          rescue_status: order.status
        });
      }
    }

    // Group into fog-safe dispatch waves
    const wave1Orders = dispatchable.filter(
      (o) => !o.rescue?.locked_slot_id?.includes("AFTERNOON")
    );
    const wave2Orders = dispatchable.filter(
      (o) => o.rescue?.locked_slot_id?.includes("AFTERNOON")
    );

    const waves = [
      {
        waveNum: 1,
        riderId: qs.rider_id || `RDR-${corridor.hub_id.split("-")[1]}-01`,
        riderName: "Vikram Rawat",
        vehicleType: "EV_2W" as const,
        departureIst: safeStartIst,
        departureMins: visibilityMeters <= 120 ? 10 * 60 + 45 : 9 * 60 + 30,
        orders: sequenceGreedyNearestNeighbor(corridor.center_lat, corridor.center_lng, wave1Orders)
      },
      {
        waveNum: 2,
        riderId: `RDR-${corridor.hub_id.split("-")[1]}-02`,
        riderName: "Deepak Negi",
        vehicleType: "TEMPO_4W" as const,
        departureIst: "13:30",
        departureMins: 13 * 60 + 30,
        orders: sequenceGreedyNearestNeighbor(corridor.center_lat, corridor.center_lng, wave2Orders)
      }
    ].filter((w) => w.orders.length > 0);

    let totalRouteKm = 0;
    let totalDurationMins = 0;
    const routes = [];

    for (const wave of waves) {
      const metrics = await computeRouteMetrics(corridor, wave.orders, visibilityMeters);
      totalRouteKm += metrics.totalKm;
      totalDurationMins += metrics.totalMins;

      let cumulativeMins = 0;
      const stops = wave.orders.map((o, idx) => {
        cumulativeMins += metrics.legMinutes[idx] || 15;
        const rescueVerified = Boolean(o.rescue?.confirmed_at);
        const pinSource =
          o.geo?.pin_source === "CUSTOMER_PIN" ? ("CUSTOMER_PIN" as const) : ("GEOCODED_LANDMARK" as const);
        return {
          sequence_no: idx + 1,
          order_id: o.order_id,
          external_order_id: o.external_order_id,
          customer_name: o.customer?.name || "Customer",
          phone_masked: o.customer?.phone_masked || "+91-9XXXXXXXXX",
          landmark_summary:
            o.geo?.landmark_note || o.risk_assessment?.extracted_landmark || o.raw_address,
          pin_source: pinSource,
          lat: o.geo?.pinned_lat ?? o.geo?.initial_lat ?? corridor.center_lat,
          lng: o.geo?.pinned_lng ?? o.geo?.initial_lng ?? corridor.center_lng,
          eta_ist: formatMinutesAfterBase(wave.departureMins, cumulativeMins),
          fog_clearance_score: pinSource === "CUSTOMER_PIN" ? 92 : 76,
          payment_mode: o.payment_mode,
          collect_inr: o.cod_amount_due_inr || 0,
          rescue_verified: rescueVerified,
          driver_hint: o.geo?.landmark_note
            ? `Wave ${wave.waveNum}: ${o.geo.landmark_note}`
            : `Wave ${wave.waveNum}: ${o.raw_address}`
        };
      });

      routes.push({
        rider_id: wave.riderId,
        rider_name: wave.riderName,
        vehicle_type: wave.vehicleType,
        departure_ist: wave.departureIst,
        fog_safety_score: visibilityMeters <= 120 ? 88 : 95,
        stops
      });
    }

    const allStops = routes.flatMap((r) => r.stops);

    return jsonResponse(200, {
      hub_id: corridor.hub_id,
      hub_name: corridor.hub_name,
      pincode: corridor.pincode,
      manifest_id: `mnf_${corridor.hub_id.toLowerCase()}_${dispatchDate.replace(/-/g, "")}_01`,
      dispatch_date_ist: dispatchDate,
      corridor_weather: {
        fog_severity: fogSeverity,
        visibility_meters: visibilityMeters,
        safe_window_start_ist: safeStartIst,
        safe_window_end_ist: safeEndIst
      },
      fleet_summary: {
        total_stops: allStops.length,
        rescued_pin_stops: allStops.filter((s) => s.rescue_verified).length,
        held_in_fog_count: heldOrders.length,
        total_cod_collectible_inr: allStops.reduce((sum, s) => sum + s.collect_inr, 0),
        estimated_route_km: Number(totalRouteKm.toFixed(1)),
        estimated_duration_mins: totalDurationMins
      },
      routes,
      held_orders: heldOrders
    });
  } catch (err) {
    console.error("RouteOptimizerFn error:", err);
    return errorResponse(
      500,
      "MANIFEST_ERROR",
      err instanceof Error ? err.message : "Failed to build route manifest",
      requestId
    );
  }
};
