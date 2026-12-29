import { randomUUID } from "node:crypto";
import { normalizeText } from "../../public/assets/js/catalog.js";
import { chatInput, createOfflineAssistant } from "../ai/assistant.js";
import { formatPrice } from "../ai/catalog-tools.js";
import { filterProducts } from "../services/product.service.js";
import { ScriptedModel } from "./scripted-model.js";
import { createShoppingAgent } from "./shopping-agent.js";

const STOP_WORDS = new Set(
  "a o as os de da do das dos um uma para pra com que qual quais tem e é eu me meu minha quero queria ver algo".split(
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

function productIn(catalog, text) {
  return catalog
    .filter(({ name }) => normalizeText(text).includes(normalizeText(name)))
    .sort((a, b) => b.name.length - a.name.length)[0];
}

function lastProduct(catalog, messages) {
  for (const { content } of messages.slice(0, -1).reverse())
    for (const block of content) {
      if (block.text?.includes("Seu carrinho")) continue;
      const found = productIn(catalog, block.text ?? block.input?.nome ?? "");
      if (found) return found;
    }
}

function describeResult(data) {
  if (data?.erro) return data.erro;
  if (data?.pecas)
    return data.pecas.length
      ? `Achei ${data.quantidade} peças. Algumas: ${data.pecas
          .slice(-3)
          .map(({ nome, preco }) => `${nome} (${preco})`)
          .join(", ")}.`
      : "Não achei peça nessa faixa de preço.";
  if (data?.itens?.length)
    return `Seu carrinho: ${data.itens
      .map(({ nome, quantidade }) => `${quantidade} × ${nome}`)
      .join(", ")}. Total: ${data.total_sem_frete}.`;
  return "Seu carrinho está vazio.";
}

function demoReply(catalog, messages) {
  const [last] = messages.at(-1).content;
  const data =
    last.type === "toolResultBlock"
      ? last.content.find(({ type }) => type === "jsonBlock")?.json
      : null;
  if (last.type === "toolResultBlock" && !data?.mensagem_do_cliente)
    return { text: `[demonstração] ${describeResult(data)}` };

  const original = data?.mensagem_do_cliente ?? last.text;
  const text = normalizeText(original);
  const says = (words) => new RegExp(`\\b(${words})\\b`).test(text);
  const use = (name, input) => ({ tools: [{ id: randomUUID(), name, input }] });
  const amount = Number(text.match(/\b\d{1,2}\b/)?.[0] ?? 1);
  const named = productIn(catalog, text);
  const product = named ?? lastProduct(catalog, messages);

  if (says("fechar|fecha|finalizar|finaliza|pagar"))
    return use("fechar_pedido");
  if (product && says("tira|tirar|remove|remover"))
    return use("alterar_quantidade", { nome: product.name, quantidade: 0 });
  if (product && says("muda|mudar|altera|alterar|deixa"))
    return use("alterar_quantidade", {
      nome: product.name,
      quantidade: amount,
    });
  if (
    says("coloca|coloque|colocar|adiciona|adicione|levar|levo|quero|comprar") &&
    (named || (product && says("esse|essa|ele|ela")))
  )
    return use("adicionar_ao_carrinho", {
      nome: product.name,
      quantidade: amount,
    });
  if (says("entrega|prazo|frete|demora"))
    return {
      text: "[demonstração] A peça é impressa depois do pedido, em 5 a 7 dias úteis. Pagamento, entrega e frete são combinados com a loja depois.",
    };
  if (says("carrinho")) return use("ver_carrinho", {});
  const limit = text.match(/\bate (?:r\$ ?)?(\d+)/)?.[1];
  if (limit) return use("buscar_pecas", { preco_max: Number(limit) });
  if (/^(oi|ola|bom dia|boa tarde|boa noite)\b/.test(text))
    return {
      text: "[demonstração] Oi! Diga o nome de uma peça ou até quanto quer gastar.",
    };
  if (named)
    return {
      text: `[demonstração] ${named.name} (${formatPrice(named.price)}). ${named.description}`,
    };
  return { text: suggestion(catalog, original) };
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
