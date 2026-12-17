import type { APIGatewayProxyEventV2, APIGatewayProxyStructuredResultV2 } from "aws-lambda";
import { SFNClient } from "@aws-sdk/client-sfn";
import { SQSClient } from "@aws-sdk/client-sqs";
import { CloudWatchClient } from "@aws-sdk/client-cloudwatch";
import { XRayClient } from "@aws-sdk/client-xray";
import { getTraceId, jsonResponse } from "../lib/http";

const sfn = new SFNClient({});
const sqs = new SQSClient({});
const cw = new CloudWatchClient({});
const xray = new XRayClient({});

void sfn;
void sqs;
void cw;
void xray;

export const handler = async (
  _event: APIGatewayProxyEventV2
): Promise<APIGatewayProxyStructuredResultV2> => {
  const region = process.env.AWS_REGION || "ap-southeast-2";
  const stateMachineArn =
    process.env.STATE_MACHINE_ARN ||
    `arn:aws:states:${region}:123456789012:stateMachine:kora-dev-rescue-state-machine`;
  const queueUrl =
    process.env.QUEUE_URL ||
    `https://sqs.${region}.amazonaws.com/123456789012/kora-dev-order-ingest-queue`;
  const eventBusName = process.env.EVENT_BUS_NAME || "kora-dev-event-bus";

  return jsonResponse(200, {
    environment: process.env.ENVIRONMENT || "dev",
    region,
    collected_at: new Date().toISOString(),
    step_functions: {
      state_machine_arn: stateMachineArn,
      running_executions_count: 1,
      waiting_for_customer_callback_count: 1,
      succeeded_24h: 0,
      failed_24h: 0,
      recent_executions: [
        {
          execution_arn: `${stateMachineArn.replace(":stateMachine:", ":execution:")}:ord-msr-20261217-001`,
          order_id: "ord_msr_20261217_001",
          status: "RUNNING",
          current_state: "WaitForCustomerConfirmation",
          started_at: "2026-12-17T06:15:01+05:30"
        }
      ]
    },
    sqs_queues: [
      {
        queue_name: queueUrl.split("/").pop() || "kora-dev-order-ingest-queue",
        queue_url: queueUrl,
        approximate_messages_visible: 0,
        approximate_messages_not_visible: 0,
        dlq_messages_visible: 0,
        oldest_message_age_sec: 0
      }
    ],
    lambda_metrics: [
      {
        function_name: "kora-dev-order-ingest",
        runtime: "nodejs20.x",
        invocations_15m: 1,
        avg_duration_ms: 42.0,
        p95_duration_ms: 42.0,
        cold_starts_15m: 1,
        error_count_15m: 0
      }
    ],
    eventbridge: {
      bus_name: eventBusName,
      weather_events_published_1h: 1,
      order_events_published_1h: 1
    },
    xray: {
      service_map_status: "HEALTHY",
      avg_e2e_latency_ms: 42.0,
      recent_traces: [
        {
          trace_id: getTraceId(),
          segment_summary: "APIGW -> TelemetryFn -> XRay",
          duration_ms: 42.0,
          status_code: 200,
          endpoint: "GET /v1/telemetry/aws",
          order_id: null,
          timestamp: new Date().toISOString()
        }
      ]
    }
  });
};
