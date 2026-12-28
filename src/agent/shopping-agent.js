import {
  AfterToolsEvent,
  Agent,
  InterruptResponseContent,
  MaxTokensError,
  Message,
  TextBlock,
} from "@strands-agents/sdk";
import { checkAnswer } from "../ai/answer-check.js";
import {
  fixPrices,
  plainText,
  productsNamed,
  withoutCutEnd,
} from "../ai/assistant.js";
import { buildChatPrompt } from "../ai/chat-prompt.js";
import { cheaperText, needsCheaperText } from "../ai/cheaper.js";
import {
  CommerceService,
  orderIdFor,
  serializeOrder,
} from "../serverless/commerce.js";
import { hash } from "../serverless/security.js";
import { cartNote, correction, falseClaim } from "./claim-check.js";
import { createTools, readCart } from "./tools.js";

export const HISTORY_TURNS = 8;
export const MAX_TURNS = 6;
export const TURN_TIMEOUT_MS = 20_000;

const SAYS_YES =
  /^(sim|ok|isso|confirm[oa]|confirmar|pode (confirmar|fechar)|fechado)[\s.!]*$/i;

export const ANSWERS = {
  review:
    "Confira o resumo do pedido. Se estiver certo, preencha seus dados e toque em Confirmar pedido.",
  changed:
    "O carrinho ou o preço mudou, então nada foi registrado. Confira o resumo novo antes de confirmar.",
  expired: "Esse resumo não vale mais. Peça para fechar o pedido de novo.",
  useButton:
    "Para registrar o pedido, preencha seus dados no resumo e toque em Confirmar pedido.",
  unfinished: "Não consegui terminar a resposta. Pode perguntar de novo?",
};

const receipt = ({ number }) =>
  `Pedido #${number} registrado. A loja vai entrar em contato para combinar o pagamento, a entrega e o frete.`;

export const conversationKey = (ownerId, sessionId) =>
  hash(`${ownerId}:${sessionId}`);

const messageText = (message) =>
  plainText(message.content.map((block) => block.text ?? "").join(""));

const startsTurn = (message) =>
  message.role === "user" &&
  message.content.some((block) => block.type === "textBlock");

export function trimHistory(messages, turns = HISTORY_TURNS) {
  const starts = messages.flatMap((message, index) =>
    startsTurn(message) ? [index] : [],
  );
  return messages.slice(starts.at(-turns) ?? 0);
}

export function createShoppingAgent({
  store,
  model,
  conversations,
  applyGuardrail,
  findPassages,
  logger = console,
  now = () => new Date(),
  timeoutMs = TURN_TIMEOUT_MS,
}) {
  return async function reply(
    catalog,
    { ownerId, sessionId, cartId, message, confirm, contact },
  ) {
    const key = conversationKey(ownerId, sessionId);
    const saved = await conversations.load(key, ownerId);
    const open = saved?.appData.open ?? null;
    const result = (answer, extra = {}) => ({
      sessionId,
      answer,
      blocked: false,
      products: [],
      cart: null,
      checkout: null,
      order: null,
      ...extra,
    });

    if (confirm && open?.card.id !== confirm) {
      const order = await store.getOrder(orderIdFor(ownerId, confirm));
      if (!order)
        return result(ANSWERS.expired, { checkout: open?.card ?? null });
      const summary = serializeOrder(order);
      return result(receipt(summary), { order: summary });
    }
    if (!confirm && open && SAYS_YES.test(message))
      return result(ANSWERS.useButton, { checkout: open.card });

    const question = confirm
      ? { text: "", blocked: false }
      : await applyGuardrail("INPUT", message);
    if (question.blocked)
      return result(question.text, {
        blocked: true,
        checkout: open?.card ?? null,
      });

    const commerce = new CommerceService({ store, catalog, now });
    const agent = new Agent({
      model,
      printer: false,
      toolExecutor: "sequential",
      tools: createTools({ store, commerce, catalog, logger }),
    });
    if (saved) agent.loadSnapshot(saved);

    const spoken = agent.messages.filter(startsTurn).map(messageText);
    const mentioned =
      agent.messages
        .filter(({ role }) => role === "assistant")
        .map((item) => productsNamed(messageText(item), catalog))
        .findLast((named) => named.length) ?? [];
    const passages = confirm
      ? []
      : await findPassages([spoken.at(-1), question.text]);
    agent.systemPrompt = buildChatPrompt(catalog, passages, mentioned);

    const registered =
      open && !confirm
        ? await store.getOrder(orderIdFor(ownerId, open.card.id))
        : null;
    const lastOrder = registered
      ? serializeOrder(registered).number
      : (saved?.appData.lastOrder ?? null);
    const state = {
      ownerId,
      sessionId,
      cartId,
      confirm,
      contact,
      paused:
        open && !confirm
          ? {
              toolUseIds: open.toolUseIds,
              message: question.text,
              registered: Boolean(registered),
            }
          : null,
    };
    agent.addHook(AfterToolsEvent, (event) => {
      const { order, failure } = event.invocationState;
      if (order) event.endTurn = receipt(order);
      else if (confirm && failure) event.endTurn = ANSWERS.unfinished;
    });

    const input = open
      ? open.interruptIds.map(
          (interruptId) =>
            new InterruptResponseContent({ interruptId, response: true }),
        )
      : question.text;
    let run;
    let draft;
    try {
      run = await agent.invoke(input, {
        invocationState: state,
        limits: { turns: MAX_TURNS },
        cancelSignal: AbortSignal.timeout(timeoutMs),
      });
      draft = run.stopReason === "endTurn" ? messageText(run.lastMessage) : "";
    } catch (error) {
      if (!state.cart && !state.order && !(error instanceof MaxTokensError))
        throw error;
      logger.error?.({ code: "AGENT_TURN_FAILED", error: error.name });
      draft =
        error instanceof MaxTokensError
          ? withoutCutEnd(messageText(error.partialMessage))
          : "";
    }

    if (confirm && state.failure && !state.order) throw state.failure;

    const cart = state.cart ?? null;
    const stillOpen = cart || registered ? null : (open?.card ?? null);
    const save = (pending) => {
      agent.messages = trimHistory(agent.messages);
      return conversations.save(
        key,
        ownerId,
        agent.takeSnapshot({
          preset: "session",
          exclude: ["systemPrompt"],
          appData: {
            open: pending,
            lastOrder: state.order?.number ?? lastOrder,
          },
        }),
      );
    };

    if (state.order) {
      if (run) await save(null);
      return result(receipt(state.order), { order: state.order });
    }
    if (run?.stopReason === "interrupt") {
      const pending = {
        card: run.interrupts.at(-1).reason.card,
        interruptIds: run.interrupts.map(({ id }) => id),
        toolUseIds: run.interrupts.map(({ reason }) => reason.toolUseId),
      };
      await save(pending);
      return result(confirm ? ANSWERS.changed : ANSWERS.review, {
        cart,
        checkout: pending.card,
      });
    }

    let text = draft;
    if (!draft) {
      logger.warn?.({ code: "AGENT_UNFINISHED", stop: run?.stopReason });
      text = ANSWERS.unfinished;
    } else {
      const checked = checkAnswer(question.text, draft);
      if (checked.claim)
        logger.warn?.({ code: "CHAT_ANSWER_FIXED", claim: checked.claim });
      text = checked.text;
      if (
        !cart &&
        needsCheaperText(
          question.text,
          text,
          productsNamed(text, catalog),
          mentioned,
        )
      )
        text = cheaperText(catalog, mentioned);
      const current = cart ?? (await readCart(commerce, state));
      const claim = falseClaim(text, {
        cartChanged: Boolean(cart),
        cartEmpty: !current.itemCount,
        lastOrder,
      });
      if (claim) {
        logger.warn?.({ code: "AGENT_CLAIM_FIXED", claim });
        text = correction(claim, { cart: current, lastOrder });
      }
    }
    if (cart && text !== draft) text = `${text} ${cartNote(cart)}`;

    const answer = await applyGuardrail("OUTPUT", fixPrices(text, catalog));
    if (answer.blocked)
      return result(answer.text, { blocked: true, cart, checkout: stillOpen });
    const finished = run?.stopReason === "endTurn";
    if (finished) {
      agent.messages[agent.messages.length - 1] = new Message({
        role: "assistant",
        content: [new TextBlock(answer.text)],
      });
      await save(null);
    }
    return result(answer.text, {
      products: productsNamed(answer.text, catalog),
      cart,
      checkout: finished ? null : stillOpen,
    });
  };
}
