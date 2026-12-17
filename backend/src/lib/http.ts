import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";

export const CORS_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
};

export function jsonResponse(
  statusCode: number,
  body: unknown
): APIGatewayProxyStructuredResultV2 {
  return {
    statusCode,
    headers: CORS_HEADERS,
    body: JSON.stringify(body)
  };
}

export function parseJsonBody<T = Record<string, unknown>>(
  event: APIGatewayProxyEventV2
): T | null {
  if (!event.body) return null;
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function getTraceId(): string {
  const raw = process.env._X_AMZN_TRACE_ID || "";
  const match = raw.match(/Root=(1-[0-9a-f]{8}-[0-9a-f]{24})/);
  return match ? match[1] : "1-6942a1b4-3c8e9102f4a7b8c9d0e1f2a3";
}
