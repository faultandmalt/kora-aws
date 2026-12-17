import crypto from "node:crypto";
import type { EventBridgeEvent, SQSBatchResponse, SQSEvent } from "aws-lambda";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { PutCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";
import { findCorridorByPincode, nowIstIso, resolveCorridor } from "../lib/corridors";
import {
  TABLE_NAME,
  ddb,
  getCorridorWeather,
  getOrderItem,
  getRescueItem,
  rescueKeys,
  ttlPlus24h,
  type CorridorWeatherRecord,
  type OrderRecord
} from "../lib/dynamo";
import { buildFallbackHinglishRescueCopy, scoreOrderRisk, type RiskBreakdown } from "../lib/risk";

const bedrock = new BedrockRuntimeClient({});
const sfn = new SFNClient({});

const STATE_MACHINE_ARN = process.env.STATE_MACHINE_ARN || "";
const BEDROCK_MODEL_ID = process.env.BEDROCK_MODEL_ID || "apac.amazon.nova-lite-v1:0";

interface ScoringMessage {
  orderId?: string;
  order_id?: string;
  pincode?: string;
  hubId?: string;
  trigger?: string;
}

async function generateBedrockRescueCopy(
  order: OrderRecord,
  weather: CorridorWeatherRecord | null,
  visibilityMeters: number,
  risk: RiskBreakdown
): Promise<{ rescueCopy: string; rationale: string }> {
  const fallback = buildFallbackHinglishRescueCopy(order, visibilityMeters, risk);

  try {
    const prompt = [
      "Generate a concise Hinglish WhatsApp/SMS delivery rescue message (max 220 chars) and a 1-line rationale.",
      `Customer first name: ${order.customer.name.split(" ")[0]}`,
      `City/Pincode: ${order.city} (${order.pincode})`,
      `Visibility: ${visibilityMeters}m, Fog: ${weather?.fog_severity || "MODERATE_FOG"}`,
      `Payment mode: ${order.payment_mode} (offer INR 30 UPI discount only if COD)`,
      `Address: ${order.raw_address}`,
      `Risk score: ${risk.rto_risk_score}/100`,
      'Return strict JSON only: {"rescueCopy":"...","rationale":"..."}'
    ].join("\n");

    const resp = await bedrock.send(
      new ConverseCommand({
        modelId: BEDROCK_MODEL_ID,
        messages: [
          {
            role: "user",
            content: [{ text: prompt }]
          }
        ],
        inferenceConfig: {
          maxTokens: 180,
          temperature: 0.2
        }
      })
    );

    const text = resp.output?.message?.content?.[0]?.text?.trim() || "";
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return fallback;

    const parsed = JSON.parse(jsonMatch[0]) as { rescueCopy?: string; rationale?: string };
    if (!parsed.rescueCopy || !parsed.rationale) return fallback;

    return {
      rescueCopy: parsed.rescueCopy.slice(0, 280),
      rationale: parsed.rationale.slice(0, 200)
    };
  } catch (err) {
    console.warn("Bedrock Converse fallback activated:", err instanceof Error ? err.message : err);
    return fallback;
  }
}

async function evaluateAndPersistOrder(orderId: string): Promise<void> {
  const order = await getOrderItem(orderId);
  if (!order) {
    console.warn(`Order ${orderId} not found in DynamoDB; skipping`);
    return;
  }

  if (
    order.status === "RESCUE_CONFIRMED" ||
    order.status === "DELIVERED" ||
    order.status === "RTO_INITIATED"
  ) {
    return;
  }

  const corridor =
    resolveCorridor(order.pincode, order.hub_id) ||
    findCorridorByPincode("248179")!;
  const weather = await getCorridorWeather(order.pincode);
  const visibilityMeters = weather?.visibility_meters ?? corridor.default_visibility_meters;
  const risk = scoreOrderRisk(order, corridor, weather);
  const now = nowIstIso();

  let rescueToken = order.rescue?.rescue_token || null;
  let linkSentAt = order.rescue?.link_sent_at || null;
  let rescueRequired = risk.rto_risk_score >= 65;
  let nextStatus: OrderRecord["status"] = rescueRequired ? "RESCUE_PENDING" : "DISPATCH_READY";

  if (order.status === "NDR_HELD") {
    nextStatus = "NDR_HELD";
  }

  if (rescueRequired) {
    const existingRescue = rescueToken ? await getRescueItem(rescueToken) : null;
    const hasActiveRescue =
      existingRescue && existingRescue.status === "PENDING" && existingRescue.expiresAt > Math.floor(Date.now() / 1000);

    if (!hasActiveRescue) {
      const shortHub = order.hub_id.split("-")[1]?.toLowerCase() || "gen";
      rescueToken = `rsc_${shortHub}_${crypto.randomBytes(4).toString("hex")}`;
      linkSentAt = now;

      const { rescueCopy, rationale } = await generateBedrockRescueCopy(
        order,
        weather,
        visibilityMeters,
        risk
      );

      await ddb.send(
        new PutCommand({
          TableName: TABLE_NAME,
          Item: {
            ...rescueKeys(rescueToken),
            token: rescueToken,
            orderId: order.order_id,
            externalOrderId: order.external_order_id,
            hubId: order.hub_id,
            pincode: order.pincode,
            taskToken: null,
            rescueCopy,
            rationale,
            status: "PENDING",
            createdAt: now,
            updatedAt: now,
            expiresAt: ttlPlus24h()
          }
        })
      );

      if (STATE_MACHINE_ARN) {
        const execName = `${order.order_id}-${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 80);
        await sfn.send(
          new StartExecutionCommand({
            stateMachineArn: STATE_MACHINE_ARN,
            name: execName,
            input: JSON.stringify({
              orderId: order.order_id,
              rescueToken,
              hubId: order.hub_id,
              pincode: order.pincode
            })
          })
        );
      }
    }
  } else if (order.rescue?.rescue_required) {
    rescueRequired = true;
  }

  await ddb.send(
    new UpdateCommand({
      TableName: TABLE_NAME,
      Key: { PK: `ORDER#${order.order_id}`, SK: "META" },
      UpdateExpression:
        "SET #st = :st, GSI1PK = :g1pk, GSI1SK = :g1sk, risk_assessment = :ra, " +
        "rescue.rescue_required = :req, rescue.rescue_token = :tok, rescue.link_sent_at = :ls, updated_at = :ts",
      ExpressionAttributeNames: { "#st": "status" },
      ExpressionAttributeValues: {
        ":st": nextStatus,
        ":g1pk": `HUB#${order.hub_id}`,
        ":g1sk": `${nextStatus}#${order.created_at}`,
        ":ra": {
          rto_risk_score: risk.rto_risk_score,
          risk_tier: risk.risk_tier,
          address_ambiguity_score: risk.address_ambiguity_score,
          fog_disruption_score: risk.fog_disruption_score,
          risk_factors: risk.risk_factors,
          extracted_landmark: risk.extracted_landmark,
          estimated_rto_cost_inr: risk.estimated_rto_cost_inr
        },
        ":req": rescueRequired,
        ":tok": rescueToken,
        ":ls": linkSentAt,
        ":ts": now
      }
    })
  );
}

export const handler = async (
  event: SQSEvent | EventBridgeEvent<string, { orderId?: string }> | Record<string, unknown>
): Promise<SQSBatchResponse | { ok: boolean; evaluated: number }> => {
  if ("Records" in event && Array.isArray(event.Records)) {
    const batchItemFailures: SQSBatchResponse["batchItemFailures"] = [];

    for (const record of event.Records) {
      try {
        const msg = JSON.parse(record.body) as ScoringMessage;
        const orderId = msg.orderId || msg.order_id;
        if (!orderId) {
          throw new Error("SQS message missing orderId");
        }
        await evaluateAndPersistOrder(orderId);
      } catch (err) {
        console.error("RtoRiskEngineFn record failure:", record.messageId, err);
        batchItemFailures.push({ itemIdentifier: record.messageId });
      }
    }

    return { batchItemFailures };
  }

  const detail = (event as EventBridgeEvent<string, { orderId?: string }>)?.detail;
  if (detail?.orderId) {
    await evaluateAndPersistOrder(detail.orderId);
    return { ok: true, evaluated: 1 };
  }

  return { ok: true, evaluated: 0 };
};
