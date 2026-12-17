import type {
  APIGatewayProxyEventV2,
  APIGatewayProxyStructuredResultV2,
  Context
} from "aws-lambda";

export const CORS_HEADERS: Record<string, string> = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
};

export interface ErrorDetail {
  field: string;
  issue: string;
}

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

export function errorResponse(
  statusCode: number,
  errorCode: string,
  message: string,
  requestId = "req_unknown",
  details?: ErrorDetail[]
): APIGatewayProxyStructuredResultV2 {
  const payload: Record<string, unknown> = {
    error_code: errorCode,
    message,
    request_id: requestId
  };
  if (details && details.length > 0) {
    payload.details = details;
  }
  return jsonResponse(statusCode, payload);
}

export function parseJsonBody<T = Record<string, unknown>>(
  event: APIGatewayProxyEventV2
): { ok: true; data: T } | { ok: false; error: string } {
  if (!event.body) return { ok: false, error: "Request body is required" };
  try {
    const raw = event.isBase64Encoded
      ? Buffer.from(event.body, "base64").toString("utf8")
      : event.body;
    return { ok: true, data: JSON.parse(raw) as T };
  } catch {
    return { ok: false, error: "Malformed JSON body" };
  }
}

export function getRequestId(event: APIGatewayProxyEventV2, context?: Context): string {
  return event.requestContext?.requestId || context?.awsRequestId || `req_${Date.now()}`;
}

export function getHeader(event: APIGatewayProxyEventV2, name: string): string | undefined {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(event.headers || {})) {
    if (k.toLowerCase() === target) return v;
  }
  return undefined;
}

export function maskPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "");
  const tail = digits.slice(-2) || "00";
  const prefix = digits.length >= 10 ? digits.slice(-10, -8) : "98";
  return `+91-${prefix}XXXXXX${tail}`;
}

export function getTraceId(): string {
  const raw = process.env._X_AMZN_TRACE_ID || "";
  const match = raw.match(/Root=(1-[0-9a-f]{8}-[0-9a-f]{24})/);
  return match ? match[1] : "1-6942a1b4-3c8e9102f4a7b8c9d0e1f2a3";
}
