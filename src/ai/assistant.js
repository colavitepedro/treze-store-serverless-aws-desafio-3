import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { filterProducts } from "../services/product.service.js";
import { normalizeCustomer } from "../models/order.model.js";
import { hash } from "../serverless/security.js";
import { formatPrice } from "./catalog-tools.js";

export const SEARCH_LIMIT = 8;
export const MESSAGE_MAX_LENGTH = 500;

export const RELEVANCE_MIN = 0.625;
export const RELEVANCE_MARGIN = 0.03;

export const AGENT_TIMEOUT_MS = 26_000;
const QUERY_MAX_LENGTH = 120;

export class AssistantError extends Error {
  constructor(message, statusCode, code) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function cleanText(value, max) {
  const text =
    typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
  if (!text)
    throw new AssistantError("Escreva alguma coisa.", 400, "EMPTY_TEXT");
  if (text.length > max)
    throw new AssistantError(
      `Use até ${max} caracteres.`,
      400,
      "TEXT_TOO_LONG",
    );
  return text;
}

export function chatSessionId(value) {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9-]{8,100}$/.test(value))
    throw new AssistantError("Conversa inválida.", 400, "INVALID_CONVERSATION");
  return value;
}

export function chatInput({
  ownerId,
  sessionId,
  cartId,
  message,
  confirm,
  contact,
}) {
  if (cartId && (typeof cartId !== "string" || cartId.length > 128))
    throw new AssistantError("Carrinho inválido.", 400, "INVALID_CART");
  const input = {
    ownerId,
    sessionId: chatSessionId(sessionId) ?? randomUUID(),
    ...(cartId ? { cartId } : {}),
  };
  if (confirm === undefined || confirm === null)
    return { ...input, message: cleanText(message, MESSAGE_MAX_LENGTH) };
  if (typeof confirm !== "string" || !/^[a-f0-9]{64}$/.test(confirm))
    throw new AssistantError("Resumo inválido.", 400, "INVALID_CHECKOUT");
  return {
    ...input,
    message: "",
    confirm,
    contact: normalizeCustomer(contact ?? {}),
  };
}

export function productIdFrom(reference) {
  const fromMetadata = reference?.metadata?.productId;
  if (typeof fromMetadata === "string") return fromMetadata;
  const uri = reference?.location?.s3Location?.uri ?? "";
  return uri.match(/\/produtos\/([a-z0-9-]+)\.md$/)?.[1];
}

export function productsFrom(references, products) {
  const byId = new Map(products.map((product) => [product.id, product]));
  const found = [];
  for (const reference of references) {
    const product = byId.get(productIdFrom(reference));
    if (product && !found.includes(product)) found.push(product);
  }
  return found;
}

export function relevantResults(results) {
  const best = Math.max(...results.map((item) => item.score));
  if (best < RELEVANCE_MIN) return [];
  return results.filter((item) => item.score >= best - RELEVANCE_MARGIN);
}

export function productsNamed(answer, products) {
  return products
    .filter((product) => answer.includes(product.name))
    .sort((a, b) => answer.indexOf(a.name) - answer.indexOf(b.name));
}

export function keywordSearch(products, query) {
  return filterProducts(products, { search: query }).slice(0, SEARCH_LIMIT);
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function fixPrices(answer, products) {
  return products.reduce((text, { name, price }) => {
    const quoted = new RegExp(
      `(?<!\\d ?x? ?)${escapeRegExp(name)} \\(R\\$ ?[\\d.]+,\\d{2}\\)`,
      "g",
    );
    return text.replace(quoted, () => `${name} (${formatPrice(price)})`);
  }, answer);
}

export function wasBlocked(assessments = []) {
  return assessments.some((assessment) =>
    [
      assessment.contentPolicy?.filters,
      assessment.topicPolicy?.topics,
      assessment.sensitiveInformationPolicy?.piiEntities,
      assessment.sensitiveInformationPolicy?.regexes,
    ].some((items) => items?.some(({ action }) => action === "BLOCKED")),
  );
}

export const plainText = (text) =>
  text
    .replace(/<thinking>[\s\S]*?<\/thinking>/g, "")
    .replaceAll("**", "")
    .trim();

export function withoutCutEnd(text) {
  const lastLine = text.lastIndexOf("\n");
  const lastSentence = text.search(/[.!?](?=\s[^.!?]*$)/);
  const end = Math.max(lastLine, lastSentence + 1);
  return end > 0 ? text.slice(0, end).trim() : text;
}

export function createBedrockAssistant({
  agentClient,
  invokeAgent,
  commands: { RetrieveCommand },
  knowledgeBaseId,
  logger = console,
}) {
  async function retrieve(text, vectorSearchConfiguration) {
    const { retrievalResults = [] } = await agentClient.send(
      new RetrieveCommand({
        knowledgeBaseId,
        retrievalQuery: { text },
        retrievalConfiguration: { vectorSearchConfiguration },
      }),
    );
    return retrievalResults;
  }

  return {
    chatEnabled: true,
    async search(products, rawQuery) {
      const query = cleanText(rawQuery, QUERY_MAX_LENGTH);
      const byKeyword = keywordSearch(products, query);
      try {
        const results = await retrieve(query, {
          numberOfResults: SEARCH_LIMIT + 4,
          filter: { equals: { key: "tipo", value: "produto" } },
        });
        const byMeaning = productsFrom(relevantResults(results), products);
        return {
          mode: "semantica",
          products: [...new Set([...byKeyword, ...byMeaning])].slice(
            0,
            SEARCH_LIMIT,
          ),
          scores: results.map((item) => ({
            id: productIdFrom(item),
            score: item.score,
          })),
        };
      } catch (error) {
        logger.error?.({ code: "SEMANTIC_SEARCH_FAILED", error: error.name });
        return { mode: "palavra-chave", products: byKeyword };
      }
    },

    async chat(_products, body) {
      const input = chatInput(body);
      try {
        return await invokeAgent(input);
      } catch (error) {
        logger.error?.({ code: "CHAT_FAILED", error: error.name });
        throw new AssistantError(
          "O assistente não respondeu agora. Tente de novo em instantes.",
          503,
          "CHAT_FAILED",
        );
      }
    },
  };
}

export function createOfflineAssistant() {
  return {
    chatEnabled: false,
    async search(products, rawQuery) {
      const query = cleanText(rawQuery, QUERY_MAX_LENGTH);
      return {
        mode: "palavra-chave",
        products: keywordSearch(products, query),
      };
    },
    async chat() {
      throw new AssistantError(
        "O chat só funciona com a loja publicada na AWS.",
        503,
        "CHAT_UNAVAILABLE",
      );
    },
  };
}

export function createAgentInvoker({
  client,
  InvokeAgentRuntimeCommand,
  agentRuntimeArn,
  timeoutMs = AGENT_TIMEOUT_MS,
  retryDelayMs = 500,
}) {
  return async function invokeAgent(input) {
    const abortSignal = AbortSignal.timeout(timeoutMs);
    const send = () =>
      client.send(
        new InvokeAgentRuntimeCommand({
          agentRuntimeArn,
          runtimeSessionId: hash(`${input.ownerId}:${input.sessionId}`),
          contentType: "application/json",
          accept: "application/json",
          payload: new TextEncoder().encode(JSON.stringify(input)),
        }),
        { abortSignal },
      );
    const { response } = await send().catch(async (error) => {
      if (error.name !== "RetryableConflictException") throw error;
      await setTimeout(retryDelayMs);
      return send();
    });
    return JSON.parse(await response.transformToString());
  };
}

export async function createAssistantFromEnv({ env = process.env } = {}) {
  const knowledgeBaseId = env.KNOWLEDGE_BASE_ID;
  const agentRuntimeArn = env.AGENT_RUNTIME_ARN;
  if (!knowledgeBaseId || !agentRuntimeArn) return createOfflineAssistant();
  const { BedrockAgentRuntimeClient, RetrieveCommand } =
    await import("@aws-sdk/client-bedrock-agent-runtime");
  const { BedrockAgentCoreClient, InvokeAgentRuntimeCommand } =
    await import("@aws-sdk/client-bedrock-agentcore");
  return createBedrockAssistant({
    knowledgeBaseId,
    agentClient: new BedrockAgentRuntimeClient({}),
    commands: { RetrieveCommand },
    invokeAgent: createAgentInvoker({
      client: new BedrockAgentCoreClient({ maxAttempts: 1 }),
      InvokeAgentRuntimeCommand,
      agentRuntimeArn,
    }),
  });
}
