import { tool } from "@strands-agents/sdk";
import { z } from "zod";
import { normalizeText } from "../../public/assets/js/catalog.js";
import { formatPrice, runCatalogTool } from "../ai/catalog-tools.js";
import { orderIdFor, serializeOrder } from "../serverless/commerce.js";
import { hash } from "../serverless/security.js";

const REVIEW_CODES = new Set([
  "CART_CHANGED",
  "PRICE_CHANGED",
  "VERSION_CONFLICT",
]);
const MAX_REVIEWS = 3;
const EMPTY_CART = { items: [], itemCount: 0, total: 0 };

const quantity = z.number().int().max(99);
const pieceName = z
  .string()
  .describe("Nome exato da peça, como está no catálogo.");

export const checkoutIdFor = (sessionId, cart) =>
  hash(`${sessionId}:${cart.id}:${cart.version}`);

function cartSummary(cart) {
  return {
    itens: cart.items.map((item) => ({
      nome: item.name,
      quantidade: item.quantity,
      preco: formatPrice(item.price),
      subtotal: formatPrice(item.lineTotal),
    })),
    quantidade: cart.itemCount,
    total_sem_frete: formatPrice(cart.total),
  };
}

function checkoutCard(id, cart) {
  return {
    id,
    items: cart.items.map(({ name, quantity, price, lineTotal }) => ({
      name,
      quantity,
      price,
      lineTotal,
    })),
    itemCount: cart.itemCount,
    total: cart.total,
  };
}

export async function readCart(commerce, { ownerId, cartId }) {
  if (cartId) {
    try {
      return await commerce.getCart(ownerId, cartId);
    } catch (error) {
      if (error.code !== "CART_NOT_FOUND") throw error;
    }
  }
  return EMPTY_CART;
}

export function createTools({ store, commerce, catalog, logger }) {
  const currentCart = (state) => readCart(commerce, state);

  const rememberFailure = async (state, action) => {
    try {
      return await action();
    } catch (error) {
      if (!error.statusCode || error.statusCode >= 500) state.failure = error;
      throw error;
    }
  };

  const findProduct = (name) =>
    catalog.find((item) => normalizeText(item.name) === normalizeText(name));

  const guarded = (action) => async (input, context) => {
    try {
      return await action(input, context);
    } catch (error) {
      if (error.statusCode && error.statusCode < 500)
        return { erro: error.message };
      logger.error?.({ code: "AGENT_TOOL_FAILED", error: error.name });
      return { erro: "Não deu certo agora. Peça para tentar de novo." };
    }
  };

  async function changeCart(state, operation, productId, amount) {
    const current = await currentCart(state);
    if (!current.id) {
      if (operation !== "add") return { erro: "O carrinho está vazio." };
      state.cartId = (await commerce.createCart(state.ownerId)).id;
    }
    const cart = await commerce.mutateCart(
      state.ownerId,
      state.cartId,
      operation,
      productId,
      amount,
    );
    state.cart = cart;
    return cartSummary(cart);
  }

  return [
    tool({
      name: "buscar_pecas",
      description:
        "Filtra o catálogo da loja e devolve a quantidade e a lista completa de peças. Sem filtro, devolve todas.",
      inputSchema: z.object({
        categoria: z
          .string()
          .optional()
          .describe("Nome da categoria, como está no catálogo."),
        preco_min: z
          .number()
          .optional()
          .describe("Menor preço aceito, em reais."),
        preco_max: z
          .number()
          .optional()
          .describe("Maior preço aceito, em reais."),
        texto: z
          .string()
          .optional()
          .describe("Palavra para procurar no nome e na descrição."),
        ordem: z
          .enum(["menor_preco", "maior_preco"])
          .optional()
          .describe("Ordem da lista. O padrão é menor_preco."),
      }),
      callback: guarded((input) =>
        runCatalogTool(catalog, "buscar_pecas", input),
      ),
    }),
    tool({
      name: "calcular_total",
      description:
        "Soma o valor das peças e quantidades pedidas, sem frete e sem mexer no carrinho. Use o nome exato do catálogo.",
      inputSchema: z.object({
        itens: z.array(z.object({ nome: pieceName, quantidade: quantity })),
      }),
      callback: guarded((input) =>
        runCatalogTool(catalog, "calcular_total", input),
      ),
    }),
    tool({
      name: "ver_carrinho",
      description: "Mostra as peças, as quantidades e o total do carrinho.",
      inputSchema: z.object({}),
      callback: guarded(async (_input, { invocationState }) =>
        cartSummary(await currentCart(invocationState)),
      ),
    }),
    tool({
      name: "adicionar_ao_carrinho",
      description:
        "Soma unidades de uma peça ao carrinho. Use só quando o cliente pedir para colocar a peça ou disser que vai levar.",
      inputSchema: z.object({ nome: pieceName, quantidade: quantity.min(1) }),
      callback: guarded(async ({ nome, quantidade }, { invocationState }) => {
        const product = findProduct(nome);
        if (!product) return { erro: `Peça não encontrada: ${nome}.` };
        return changeCart(invocationState, "add", product.id, quantidade);
      }),
    }),
    tool({
      name: "alterar_quantidade",
      description:
        "Define quantas unidades de uma peça ficam no carrinho. Use 0 para tirar a peça.",
      inputSchema: z.object({ nome: pieceName, quantidade: quantity.min(0) }),
      callback: guarded(async ({ nome, quantidade }, { invocationState }) => {
        const product = findProduct(nome);
        if (!product) return { erro: `Peça não encontrada: ${nome}.` };
        return quantidade
          ? changeCart(invocationState, "update", product.id, quantidade)
          : changeCart(invocationState, "remove", product.id);
      }),
    }),
    tool({
      name: "fechar_pedido",
      description:
        "Abre na tela o resumo do carrinho para o cliente conferir, preencher o contato e confirmar. Use quando ele quiser finalizar a compra.",
      inputSchema: z.object({}),
      callback: async (_input, context) => {
        const state = context.invocationState;
        if (state.paused?.toolUseIds.includes(context.toolUse.toolUseId))
          return {
            situacao: state.paused.registered
              ? "O pedido desse resumo já foi registrado."
              : "O cliente não confirmou e o resumo foi fechado.",
            mensagem_do_cliente: state.paused.message,
          };
        if (state.confirm) {
          const saved = await rememberFailure(state, () =>
            store.getOrder(orderIdFor(state.ownerId, state.confirm)),
          );
          if (saved) {
            state.order = serializeOrder(saved);
            return { situacao: "Pedido registrado." };
          }
        }
        for (let review = 0; review < MAX_REVIEWS; review += 1) {
          const cart = await rememberFailure(state, () => currentCart(state));
          if (!cart.items.length)
            return { erro: "O carrinho está vazio. Pergunte o que colocar." };
          const id = checkoutIdFor(state.sessionId, cart);
          if (id !== state.confirm) {
            if (state.confirm) state.cart = cart;
            context.interrupt({
              name: `resumo-${id}`,
              reason: {
                toolUseId: context.toolUse.toolUseId,
                card: checkoutCard(id, cart),
              },
            });
          }
          try {
            const { order } = await rememberFailure(state, () =>
              commerce.checkout(state.ownerId, id, {
                cartId: cart.id,
                cartVersion: cart.version,
                customer: state.contact,
              }),
            );
            state.order = order;
            return { situacao: "Pedido registrado." };
          } catch (error) {
            if (!REVIEW_CODES.has(error.code)) throw error;
          }
        }
        return { erro: "O carrinho está mudando. Peça para tentar de novo." };
      },
    }),
  ];
}
