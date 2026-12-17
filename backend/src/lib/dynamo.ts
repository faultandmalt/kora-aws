import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand
} from "@aws-sdk/lib-dynamodb";

const rawClient = new DynamoDBClient({});

export const ddb = DynamoDBDocumentClient.from(rawClient, {
  marshallOptions: {
    removeUndefinedValues: true,
    convertEmptyValues: false
  }
});

export const TABLE_NAME = process.env.TABLE_NAME || "";

export interface OrderItemLine {
  sku: string;
  name: string;
  qty: number;
  unit_price_inr: number;
}

export interface OrderRecord {
  order_id: string;
  external_order_id: string;
  hub_id: string;
  city: string;
  pincode: string;
  corridor_name: string;
  customer: {
    name: string;
    phone_masked: string;
  };
  raw_address: string;
  items: OrderItemLine[];
  order_value_inr: number;
  payment_mode: "COD" | "PREPAID";
  payment_intent: "CASH_ON_DELIVERY" | "UPI_ON_DELIVERY" | "PREPAID_SETTLED";
  cod_amount_due_inr: number;
  status:
    | "INGESTED"
    | "RISK_FLAGGED"
    | "RESCUE_PENDING"
    | "RESCUE_CONFIRMED"
    | "DISPATCH_READY"
    | "OUT_FOR_DELIVERY"
    | "NDR_HELD"
    | "DELIVERED"
    | "RTO_INITIATED";
  promised_delivery_date: string;
  source_channel: "SHOPIFY" | "WOOCOMMERCE" | "CUSTOM_D2C" | "MANUAL_CSV";
  risk_assessment: {
    rto_risk_score: number;
    risk_tier: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
    address_ambiguity_score: number;
    fog_disruption_score: number;
    risk_factors: string[];
    extracted_landmark: string | null;
    estimated_rto_cost_inr: number;
  };
  geo: {
    initial_lat: number;
    initial_lng: number;
    geocode_confidence: number;
    pinned_lat: number | null;
    pinned_lng: number | null;
    landmark_note: string | null;
    pin_source: "APPROXIMATE_CENTROID" | "GEOCODED_LANDMARK" | "CUSTOMER_PIN";
  };
  rescue: {
    rescue_required: boolean;
    rescue_token: string | null;
    link_sent_at: string | null;
    confirmed_at: string | null;
    locked_slot_id: string | null;
    locked_slot_window_ist: string | null;
    upi_converted: boolean;
    estimated_rto_saved_inr: number;
  };
  created_at: string;
  updated_at: string;
}

export interface CorridorWeatherRecord {
  PK: string;
  SK: string;
  pincode: string;
  hub_id: string;
  corridor_name: string;
  mode: "LIVE_SYNC" | "SIMULATE_DENSE_FOG" | "CLEAR_OVERRIDE";
  visibility_meters: number;
  fog_severity: "CLEAR" | "MIST" | "MODERATE_FOG" | "DENSE_FOG" | "SEVERE_ZERO_VISIBILITY";
  precipitation_mm: number;
  temperature_c: number;
  dew_point_c: number;
  humidity_pct: number;
  wind_kph: number;
  source: string;
  observed_at: string;
  corridor_note?: string;
  expiresAt: number;
}

export interface RescueTokenRecord {
  PK: string;
  SK: string;
  token: string;
  orderId: string;
  externalOrderId: string;
  hubId: string;
  pincode: string;
  taskToken: string | null;
  rescueCopy: string;
  rationale: string;
  status: "PENDING" | "CONFIRMED" | "TIMED_OUT";
  createdAt: string;
  updatedAt: string;
  confirmedAt?: string;
  selectedSlotId?: string;
  expiresAt: number;
}

export function ttlPlus24h(): number {
  return Math.floor(Date.now() / 1000) + 86400;
}

export function orderKeys(order: Pick<OrderRecord, "order_id" | "hub_id" | "status" | "created_at" | "pincode">) {
  return {
    PK: `ORDER#${order.order_id}`,
    SK: "META",
    GSI1PK: `HUB#${order.hub_id}`,
    GSI1SK: `${order.status}#${order.created_at}`,
    GSI2PK: `PIN#${order.pincode}`,
    GSI2SK: `ORDER#${order.order_id}`
  };
}

export function corridorWeatherKeys(pincode: string) {
  return {
    PK: `CORRIDOR#${pincode}`,
    SK: "WEATHER#LATEST"
  };
}

export function rescueKeys(token: string) {
  return {
    PK: `RESCUE#${token}`,
    SK: "META"
  };
}

export function stripDynamoKeys(item?: Record<string, unknown> | null): OrderRecord | null {
  if (!item) return null;
  const {
    PK: _pk,
    SK: _sk,
    GSI1PK: _g1pk,
    GSI1SK: _g1sk,
    GSI2PK: _g2pk,
    GSI2SK: _g2sk,
    expiresAt: _exp,
    workflow_status: _wfs,
    workflow_execution_arn: _wfa,
    ...rest
  } = item;
  return rest as unknown as OrderRecord;
}

export async function getOrderItem(orderId: string): Promise<OrderRecord | null> {
  const res = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: { PK: `ORDER#${orderId}`, SK: "META" }
    })
  );
  return stripDynamoKeys(res.Item);
}

export async function putOrderItem(order: OrderRecord): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: TABLE_NAME,
      Item: {
        ...orderKeys(order),
        ...order
      }
    })
  );
}

export async function getCorridorWeather(pincode: string): Promise<CorridorWeatherRecord | null> {
  const res = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: corridorWeatherKeys(pincode)
    })
  );
  return (res.Item as CorridorWeatherRecord | undefined) || null;
}

export async function getRescueItem(token: string): Promise<RescueTokenRecord | null> {
  const res = await ddb.send(
    new GetCommand({
      TableName: TABLE_NAME,
      Key: rescueKeys(token)
    })
  );
  return (res.Item as RescueTokenRecord | undefined) || null;
}

export async function queryOrdersByHub(hubId: string, status?: string): Promise<OrderRecord[]> {
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: "GSI1",
        KeyConditionExpression: status
          ? "GSI1PK = :pk AND begins_with(GSI1SK, :st)"
          : "GSI1PK = :pk",
        ExpressionAttributeValues: status
          ? { ":pk": `HUB#${hubId}`, ":st": `${status}#` }
          : { ":pk": `HUB#${hubId}` },
        ExclusiveStartKey: exclusiveStartKey
      })
    );
    if (res.Items) items.push(...res.Items);
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items.map(stripDynamoKeys).filter((o): o is OrderRecord => o !== null);
}

export async function queryOrdersByPincode(pincode: string, status?: string): Promise<OrderRecord[]> {
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: TABLE_NAME,
        IndexName: "GSI2",
        KeyConditionExpression: "GSI2PK = :pk",
        ...(status
          ? {
              FilterExpression: "#st = :st",
              ExpressionAttributeNames: { "#st": "status" },
              ExpressionAttributeValues: { ":pk": `PIN#${pincode}`, ":st": status }
            }
          : {
              ExpressionAttributeValues: { ":pk": `PIN#${pincode}` }
            }),
        ExclusiveStartKey: exclusiveStartKey
      })
    );
    if (res.Items) items.push(...res.Items);
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items.map(stripDynamoKeys).filter((o): o is OrderRecord => o !== null);
}

export async function scanOrders(status?: string): Promise<OrderRecord[]> {
  const items: Record<string, unknown>[] = [];
  let exclusiveStartKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new ScanCommand({
        TableName: TABLE_NAME,
        FilterExpression: status
          ? "begins_with(PK, :prefix) AND SK = :meta AND #st = :st"
          : "begins_with(PK, :prefix) AND SK = :meta",
        ...(status ? { ExpressionAttributeNames: { "#st": "status" } } : {}),
        ExpressionAttributeValues: status
          ? { ":prefix": "ORDER#", ":meta": "META", ":st": status }
          : { ":prefix": "ORDER#", ":meta": "META" },
        ExclusiveStartKey: exclusiveStartKey
      })
    );
    if (res.Items) items.push(...res.Items);
    exclusiveStartKey = res.LastEvaluatedKey;
  } while (exclusiveStartKey);

  return items.map(stripDynamoKeys).filter((o): o is OrderRecord => o !== null);
}
