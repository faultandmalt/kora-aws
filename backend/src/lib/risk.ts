import type { CorridorMeta } from "./corridors";
import type { CorridorWeatherRecord, OrderRecord } from "./dynamo";

export interface RiskBreakdown {
  rto_risk_score: number;
  risk_tier: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  address_ambiguity_score: number;
  fog_disruption_score: number;
  risk_factors: string[];
  extracted_landmark: string | null;
  estimated_rto_cost_inr: number;
  penalties: {
    cod: number;
    fog: number;
    hillTerrain: number;
    landmark: number;
  };
}

const HINGLISH_LANDMARK_RE =
  /\b(near|ke paas|paas|opposite|saamne|piche|peeche|bagal|neeche|upar|gali|lane|mod|chowk|tapri|stall|dukaan|water tank|shutter|tin roof|kiosk|park gate)\b/i;
const DEPENDENCY_RE =
  /\b(call|phone|bhaiya|guard|bell kharab|milunga|rakhwana|pakda|de dena)\b/i;
const STRUCTURED_RE = /\b(flat|house|plot|apartment|residency|floor|block|sector)\b/i;

export function scoreOrderRisk(
  order: Pick<
    OrderRecord,
    "raw_address" | "pincode" | "payment_mode" | "payment_intent" | "order_value_inr"
  >,
  corridor: CorridorMeta,
  weather: CorridorWeatherRecord | null
): RiskBreakdown {
  const addr = order.raw_address || "";
  const factors: string[] = [];

  // 1. Ambiguous landmark penalty (0..40)
  let landmarkPenalty = 10;
  if (HINGLISH_LANDMARK_RE.test(addr)) {
    landmarkPenalty += 20;
    factors.push("VAGUE_HINGLISH_LANDMARK");
  }
  if (DEPENDENCY_RE.test(addr)) {
    landmarkPenalty += 10;
    factors.push("CALL_ON_ARRIVAL_DEPENDENCY");
  }
  if (STRUCTURED_RE.test(addr)) {
    landmarkPenalty = Math.max(4, landmarkPenalty - 16);
  } else {
    landmarkPenalty += 6;
    factors.push("NO_HOUSE_OR_FLAT_NUMBER");
  }
  landmarkPenalty = Math.min(40, Math.max(4, landmarkPenalty));

  // 2. Fog visibility / precipitation penalty (0..28)
  const visibility = weather?.visibility_meters ?? corridor.default_visibility_meters;
  const precipitation = weather?.precipitation_mm ?? corridor.default_precipitation_mm;
  const humidity = weather?.humidity_pct ?? 82;

  let fogPenalty =
    visibility <= 50
      ? 24
      : visibility <= 120
        ? 18
        : visibility <= 250
          ? 11
          : visibility <= 600
            ? 5
            : 1;
  if (precipitation > 0.1 || humidity >= 92) {
    fogPenalty = Math.min(28, fogPenalty + 4);
    factors.push("FOG_PRECIPITATION_RISK");
  }
  if (visibility <= 150) {
    factors.push("DENSE_FOG_CORRIDOR");
  }

  // 3. Hill-corridor terrain penalty (248179 Mussoorie & 249201 Rishikesh)
  let hillTerrainPenalty = 0;
  if (order.pincode === "248179") {
    hillTerrainPenalty = 14;
    factors.push("HILL_CORRIDOR_TERRAIN_248179");
  } else if (order.pincode === "249201") {
    hillTerrainPenalty = 10;
    factors.push("HILL_CORRIDOR_TERRAIN_249201");
  }

  // 4. COD penalty (0..18)
  let codPenalty = 0;
  if (order.payment_mode === "COD" && order.payment_intent !== "UPI_ON_DELIVERY") {
    codPenalty = 18;
    factors.push("UNCONFIRMED_COD");
  } else {
    factors.push("PREPAID_OR_UPI_VERIFIED");
  }

  const rtoRiskScore = Math.min(
    100,
    Math.max(0, Math.round(landmarkPenalty + fogPenalty + hillTerrainPenalty + codPenalty))
  );
  const riskTier: RiskBreakdown["risk_tier"] =
    rtoRiskScore >= 75
      ? "CRITICAL"
      : rtoRiskScore >= 65
        ? "HIGH"
        : rtoRiskScore >= 40
          ? "MEDIUM"
          : "LOW";

  const addressAmbiguityScore = Math.min(100, Math.round((landmarkPenalty / 40) * 100));
  const fogDisruptionScore = Math.min(100, Math.round(((fogPenalty + hillTerrainPenalty) / 42) * 100));
  const estimatedRtoCostInr = Math.round(150 + (order.order_value_inr || 800) * 0.055);
  const extractedLandmark = addr.split(",")[0]?.trim().slice(0, 80) || null;

  return {
    rto_risk_score: rtoRiskScore,
    risk_tier: riskTier,
    address_ambiguity_score: addressAmbiguityScore,
    fog_disruption_score: fogDisruptionScore,
    risk_factors: [...new Set(factors)],
    extracted_landmark: extractedLandmark,
    estimated_rto_cost_inr: estimatedRtoCostInr,
    penalties: {
      cod: codPenalty,
      fog: fogPenalty,
      hillTerrain: hillTerrainPenalty,
      landmark: landmarkPenalty
    }
  };
}

export function buildFallbackHinglishRescueCopy(
  order: Pick<OrderRecord, "customer" | "city" | "pincode" | "payment_mode" | "order_value_inr">,
  visibilityMeters: number,
  risk: RiskBreakdown
): { rescueCopy: string; rationale: string } {
  const firstName = (order.customer?.name || "Dost").split(" ")[0];
  const upiPitch =
    order.payment_mode === "COD"
      ? " UPI select karne par ₹30 instant discount bhi milega."
      : "";
  const rescueCopy = `Namaste ${firstName}! ${order.city} (${order.pincode}) mein ${visibilityMeters}m ghana kohra hai. Apna exact gate pin drop karein aur midday safe slot lock karein taaki parcel bina ruke deliver ho.${upiPitch}`;
  const rationale = `Risk ${risk.rto_risk_score}/100: landmark(${risk.penalties.landmark}) + fog(${risk.penalties.fog}) + terrain(${risk.penalties.hillTerrain}) + cod(${risk.penalties.cod}).`;
  return { rescueCopy, rationale };
}

export function computeSavingsSummary(orders: OrderRecord[]) {
  const totalOrders = orders.length;
  const atRiskOrders = orders.filter((o) => (o.risk_assessment?.rto_risk_score ?? 0) >= 65).length;
  const rescuePendingCount = orders.filter((o) => o.status === "RESCUE_PENDING").length;
  const rescuedList = orders.filter((o) => Boolean(o.rescue?.confirmed_at));
  const rescuedOrders = rescuedList.length;
  const codToUpiConvertedCount = orders.filter((o) => Boolean(o.rescue?.upi_converted)).length;
  const estimatedLogisticsSavedInr = orders.reduce(
    (sum, o) => sum + (o.rescue?.estimated_rto_saved_inr || 0),
    0
  );
  const protectedGmvInr = rescuedList.reduce((sum, o) => sum + (o.order_value_inr || 0), 0);
  const avgRtoRiskScore =
    totalOrders === 0
      ? 0
      : Number(
          (
            orders.reduce((sum, o) => sum + (o.risk_assessment?.rto_risk_score || 0), 0) /
            totalOrders
          ).toFixed(1)
        );

  return {
    total_orders: totalOrders,
    at_risk_orders: atRiskOrders,
    rescue_pending_count: rescuePendingCount,
    rescued_orders: rescuedOrders,
    rto_prevented_count: rescuedOrders,
    cod_to_upi_converted_count: codToUpiConvertedCount,
    estimated_logistics_saved_inr: estimatedLogisticsSavedInr,
    protected_gmv_inr: protectedGmvInr,
    avg_rto_risk_score: avgRtoRiskScore,
    currency: "INR" as const
  };
}
