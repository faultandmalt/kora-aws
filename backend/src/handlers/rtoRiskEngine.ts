import type {
  EventBridgeEvent,
  SQSBatchResponse,
  SQSEvent
} from "aws-lambda";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { SFNClient } from "@aws-sdk/client-sfn";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { EventBridgeClient } from "@aws-sdk/client-eventbridge";

const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const sfn = new SFNClient({});
const bedrock = new BedrockRuntimeClient({});
const eb = new EventBridgeClient({});

void ddb;
void sfn;
void bedrock;
void eb;

export const handler = async (
  event: SQSEvent | EventBridgeEvent<string, Record<string, unknown>> | Record<string, unknown>
): Promise<SQSBatchResponse | { statusCode: number; headers: Record<string, string>; body: string }> => {
  if ("Records" in event && Array.isArray(event.Records)) {
    return { batchItemFailures: [] };
  }

  return {
    statusCode: 200,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ok: true,
      bedrock_model_id: process.env.BEDROCK_MODEL_ID || "apac.amazon.nova-lite-v1:0",
      state_machine_arn: process.env.STATE_MACHINE_ARN || ""
    })
  };
};
