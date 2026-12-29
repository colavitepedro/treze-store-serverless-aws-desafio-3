import { Model } from "@strands-agents/sdk";

export class ScriptedModel extends Model {
  #next;

  constructor(next) {
    super();
    this.#next = next;
  }

  updateConfig() {}

  getConfig() {
    return { modelId: "simulado" };
  }

  async *stream(messages, options) {
    const {
      text,
      tools = [],
      stopReason,
    } = await this.#next(messages, options);
    yield { type: "modelMessageStartEvent", role: "assistant" };
    if (text) {
      yield { type: "modelContentBlockStartEvent" };
      yield {
        type: "modelContentBlockDeltaEvent",
        delta: { type: "textDelta", text },
      };
      yield { type: "modelContentBlockStopEvent" };
    }
    for (const { id, name, input = {} } of tools) {
      yield {
        type: "modelContentBlockStartEvent",
        start: { type: "toolUseStart", name, toolUseId: id },
      };
      yield {
        type: "modelContentBlockDeltaEvent",
        delta: { type: "toolUseInputDelta", input: JSON.stringify(input) },
      };
      yield { type: "modelContentBlockStopEvent" };
    }
    yield {
      type: "modelMessageStopEvent",
      stopReason: stopReason ?? (tools.length ? "toolUse" : "endTurn"),
    };
  }
}
