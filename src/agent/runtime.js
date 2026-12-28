import {
  ApplyGuardrailCommand,
  BedrockRuntimeClient,
} from "@aws-sdk/client-bedrock-runtime";
import {
  BedrockAgentRuntimeClient,
  RetrieveCommand,
} from "@aws-sdk/client-bedrock-agent-runtime";
import { GetCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { BedrockModel } from "@strands-agents/sdk/models/bedrock";
import { BedrockAgentCoreApp } from "bedrock-agentcore/runtime";
import { z } from "zod";
import { createConversationStore } from "../ai/conversations.js";
import { createDynamoCatalogLoader } from "../serverless/catalog-store.js";
import {
  createDocumentClient,
  createDynamoStore,
} from "../serverless/dynamodb-store.js";
import { createCatalogRuntime } from "../serverless/http.js";
import { createGuardrail, createPassageFinder } from "./bedrock.js";
import { createShoppingAgent } from "./shopping-agent.js";

const CHAT_MAX_TOKENS = 1200;

const requestSchema = z.object({
  ownerId: z.string().min(1),
  sessionId: z.string().min(8),
  cartId: z.string().optional(),
  message: z.string(),
  confirm: z.string().optional(),
  contact: z
    .object({
      name: z.string(),
      email: z.string(),
      phone: z.string(),
      note: z.string(),
    })
    .optional(),
});

const { env } = process;
env.AWS_REGION ??= env.STORE_REGION;
const client = createDocumentClient();
const reply = createShoppingAgent({
  store: createDynamoStore({ client }),
  model: new BedrockModel({
    region: env.AWS_REGION,
    modelId: env.CHAT_MODEL_ID,
    maxTokens: CHAT_MAX_TOKENS,
    temperature: 0,
    stream: false,
  }),
  conversations: createConversationStore({
    client,
    commands: { GetCommand, PutCommand },
    tableName: env.CONVERSATIONS_TABLE,
  }),
  applyGuardrail: createGuardrail({
    client: new BedrockRuntimeClient({}),
    ApplyGuardrailCommand,
    guardrailId: env.GUARDRAIL_ID,
    guardrailVersion: env.GUARDRAIL_VERSION,
  }),
  findPassages: createPassageFinder({
    client: new BedrockAgentRuntimeClient({}),
    RetrieveCommand,
    knowledgeBaseId: env.KNOWLEDGE_BASE_ID,
  }),
});
const currentAgent = createCatalogRuntime({
  loadCatalog: await createDynamoCatalogLoader({ client }),
  createHandler: (catalog) => (request) => reply(catalog, request),
});

new BedrockAgentCoreApp({
  invocationHandler: {
    requestSchema,
    process: async (request) => (await currentAgent())(request),
  },
}).run();
