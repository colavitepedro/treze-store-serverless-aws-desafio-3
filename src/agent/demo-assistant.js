import { randomUUID } from "node:crypto";
import { normalizeText } from "../../public/assets/js/catalog.js";
import { chatInput, createOfflineAssistant } from "../ai/assistant.js";
import { formatPrice } from "../ai/catalog-tools.js";
import { filterProducts } from "../services/product.service.js";
import { ScriptedModel } from "./scripted-model.js";
import { createShoppingAgent } from "./shopping-agent.js";

const STOP_WORDS = new Set(
  "a o as os de da do das dos um uma para pra com que qual quais tem e é eu me".split(
    " ",
  ),
);

function suggestion(catalog, text) {
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
  const found = new Set(
    words.flatMap((word) => filterProducts(catalog, { search: word })),
  );
  const picked = [...found].slice(0, 3);
  return picked.length
    ? `[demonstração] Achei ${picked.length === 1 ? "esta peça" : "estas peças"}: ${picked
        .map(({ name, price }) => `${name} (${formatPrice(price)})`)
        .join(", ")}.`
    : "[demonstração] Não achei nada com essas palavras. Diga para quem é a peça ou onde ela vai ficar.";
}

function demoReply(catalog, messages) {
  const [last] = messages.at(-1).content;
  if (last.type === "toolResultBlock")
    return { text: "[demonstração] Pronto." };
  const text = normalizeText(last.text);
  const use = (name, input) => ({ tools: [{ id: randomUUID(), name, input }] });
  if (/\b(fechar|finalizar)\b/.test(text)) return use("fechar_pedido");
  const product = catalog.find(({ name }) =>
    text.includes(normalizeText(name)),
  );
  if (product && /\b(coloque|coloca|adicione|levar)\b/.test(text))
    return use("adicionar_ao_carrinho", {
      nome: product.name,
      quantidade: Number(text.match(/\b\d{1,2}\b/)?.[0] ?? 1),
    });
  return { text: suggestion(catalog, last.text) };
}

export function createDemoAssistant({ store, catalog, logger }) {
  const conversations = new Map();
  const reply = createShoppingAgent({
    store,
    logger,
    model: new ScriptedModel((messages) => demoReply(catalog, messages)),
    conversations: {
      load: async (id) => conversations.get(id) ?? null,
      save: async (id, _ownerId, state) =>
        void conversations.set(id, structuredClone(state)),
    },
    applyGuardrail: async (_source, text) => ({ text, blocked: false }),
    findPassages: async () => [],
  });
  return {
    ...createOfflineAssistant(),
    chatEnabled: true,
    chat: (products, body) => reply(products, chatInput(body)),
  };
}
