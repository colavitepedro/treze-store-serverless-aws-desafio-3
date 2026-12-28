import { wasBlocked } from "../ai/assistant.js";

export const CHAT_RESULTS = 5;

export function createGuardrail({
  client,
  ApplyGuardrailCommand,
  guardrailId,
  guardrailVersion,
}) {
  return async function applyGuardrail(source, text) {
    const result = await client.send(
      new ApplyGuardrailCommand({
        guardrailIdentifier: guardrailId,
        guardrailVersion,
        source,
        content: [{ text: { text } }],
      }),
    );
    if (result.action !== "GUARDRAIL_INTERVENED")
      return { text, blocked: false };
    return {
      text: result.outputs[0].text,
      blocked: wasBlocked(result.assessments),
    };
  };
}

export function createPassageFinder({
  client,
  RetrieveCommand,
  knowledgeBaseId,
  logger = console,
}) {
  return async function findPassages(texts) {
    try {
      const { retrievalResults = [] } = await client.send(
        new RetrieveCommand({
          knowledgeBaseId,
          retrievalQuery: { text: texts.filter(Boolean).join("\n") },
          retrievalConfiguration: {
            vectorSearchConfiguration: { numberOfResults: CHAT_RESULTS },
          },
        }),
      );
      return retrievalResults.map((item) => item.content?.text).filter(Boolean);
    } catch (error) {
      logger.error?.({ code: "CHAT_RETRIEVE_FAILED", error: error.name });
      return [];
    }
  };
}
