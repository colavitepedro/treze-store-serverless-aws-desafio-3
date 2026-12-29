import { apiRequest } from "./api.js";
import { productPath } from "./product-jsonld.js";
import { formatCurrency } from "./format.js";
import {
  adoptCart,
  getCartSummary,
  initializeCart,
  refreshCart,
} from "./cart.js";

const STORAGE_KEY = "treze:chat";
const MAX_MESSAGES = 20;
const MAX_LENGTH = 500;
const WELCOME =
  "Oi! Posso ajudar a escolher uma peça, montar o carrinho e fechar o pedido por aqui.";
const SUGGESTIONS = [
  "Presente até R$ 60",
  "Algo para mesa de escritório",
  "Quanto tempo demora a entrega?",
];
const CART_ACTIONS = ["Ver meu carrinho", "Fechar pedido"];

function readState(storage) {
  try {
    const saved = JSON.parse(storage?.getItem(STORAGE_KEY) ?? "null");
    if (saved && Array.isArray(saved.messages)) return saved;
  } catch {}
  return { sessionId: undefined, messages: [] };
}

function saveState(storage, state) {
  try {
    storage?.setItem(
      STORAGE_KEY,
      JSON.stringify({
        sessionId: state.sessionId,
        messages: state.messages.slice(-MAX_MESSAGES),
        checkout: state.checkout,
      }),
    );
  } catch {}
}

function productLinks(products, onAdd) {
  const list = document.createElement("ul");
  list.className = "chat__products";
  for (const product of products) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = productPath(product);
    const name = document.createElement("span");
    name.textContent = product.name;
    const price = document.createElement("strong");
    price.textContent = formatCurrency(product.price);
    link.append(name, price);
    item.append(link);
    if (onAdd) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Adicionar";
      button.setAttribute(
        "aria-label",
        `Adicionar ${product.name} ao carrinho`,
      );
      button.addEventListener("click", () => onAdd(product));
      item.append(button);
    }
    list.append(item);
  }
  return list;
}

function orderSummary({ items, total }) {
  const list = document.createElement("ul");
  list.className = "chat-order__items";
  const rows = [
    ...items.map(({ name, quantity, lineTotal }) => [
      `${name} × ${quantity}`,
      lineTotal,
    ]),
    ["Total sem frete", total],
  ];
  for (const [label, value] of rows) {
    const row = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = label;
    const price = document.createElement("strong");
    price.textContent = formatCurrency(value);
    row.append(text, price);
    list.append(row);
  }
  return list;
}

const contactIn = (form) => Object.fromEntries(new FormData(form));

function checkoutElement(checkout, contact, onConfirm) {
  const item = document.createElement("li");
  item.className = "chat-order";
  item.dataset.chatCheckout = "";
  item.setAttribute("aria-live", "off");
  const form = document.createElement("form");
  form.setAttribute("aria-label", "Resumo do pedido");
  form.innerHTML = `
    <h3 tabindex="-1">Resumo do pedido</h3>
    <label>Nome completo<input name="name" autocomplete="name" minlength="3" maxlength="100" required></label>
    <label>E-mail<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
    <label>Telefone<input name="phone" type="tel" autocomplete="tel" minlength="8" maxlength="20" required></label>
    <label>Observação (opcional)<input name="note" maxlength="500"></label>
    <p>Nada é cobrado agora. A loja combina pagamento, entrega e frete com você.</p>
    <button type="submit" class="button button--primary">Confirmar pedido</button>`;
  form.querySelector("h3").after(orderSummary(checkout));
  for (const [name, value] of Object.entries(contact))
    form.elements[name].value = value;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    onConfirm(checkout.id, contactIn(form));
  });
  item.append(form);
  return item;
}

function orderLink({ id }) {
  const link = document.createElement("a");
  link.className = "chat-order__link";
  link.href = `/pedido.html?id=${encodeURIComponent(id)}`;
  link.textContent = "Ver pedido";
  return link;
}

function rememberOrder(id) {
  try {
    localStorage.setItem("treze-last-order-id", id);
  } catch {}
}

function messageElement({ from, text, products = [], order, buy }, onAdd) {
  const item = document.createElement("li");
  item.className = `chat__message chat__message--${from}`;
  const bubble = document.createElement("p");
  bubble.textContent = text;
  item.append(bubble);
  if (products.length) item.append(productLinks(products, buy && onAdd));
  if (order) item.append(orderLink(order));
  return item;
}

export function openChat({ storage = globalThis.sessionStorage } = {}) {
  const existing = document.querySelector("[data-chat]");
  if (existing) {
    existing.hidden = false;
    existing.querySelector("textarea")?.focus();
    return existing;
  }

  const state = readState(storage);
  const panel = document.createElement("section");
  panel.className = "chat";
  panel.dataset.chat = "";
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-labelledby", "chat-title");
  panel.innerHTML = `
    <header class="chat__header">
      <div>
        <h2 id="chat-title">Assistente de compras</h2>
        <p>Escolha, monte o carrinho e feche o pedido aqui.</p>
      </div>
      <button type="button" class="chat__close" data-chat-close aria-label="Fechar assistente de compras">×</button>
    </header>
    <ol class="chat__log" data-chat-log aria-live="polite"></ol>
    <div class="chat__suggestions" data-chat-suggestions></div>
    <form class="chat__form" data-chat-form>
      <label class="sr-only" for="chat-message">Sua mensagem</label>
      <textarea id="chat-message" rows="2" maxlength="${MAX_LENGTH}" placeholder="Escreva sua mensagem" required></textarea>
      <button type="submit" class="button button--primary">Enviar</button>
    </form>`;

  const log = panel.querySelector("[data-chat-log]");
  const form = panel.querySelector("[data-chat-form]");
  const input = panel.querySelector("textarea");
  const send = form.querySelector("button");
  const suggestions = panel.querySelector("[data-chat-suggestions]");

  log.append(messageElement({ from: "loja", text: WELCOME }));
  for (const message of state.messages)
    log.append(messageElement(message, addProduct));

  function addProduct({ name }) {
    ask(`Coloca 1 ${name} no carrinho`);
  }

  function renderSuggestions() {
    const started = state.messages.length > 0;
    suggestions.replaceChildren();
    suggestions.hidden =
      started && (Boolean(state.checkout) || !getCartSummary().itemCount);
    for (const text of started ? CART_ACTIONS : SUGGESTIONS) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chip chip--ghost";
      button.textContent = text;
      button.addEventListener("click", () => ask(text));
      suggestions.append(button);
    }
  }

  function add(message, { keep = true } = {}) {
    const element = messageElement(message, addProduct);
    log.append(element);
    log.scrollTop = log.scrollHeight;
    if (keep) {
      state.messages.push(message);
      saveState(storage, state);
    }
    return element;
  }

  let contact = {};
  function showCheckout(checkout) {
    const previous = log.querySelector("[data-chat-checkout]");
    if (previous) contact = contactIn(previous.querySelector("form"));
    previous?.remove();
    state.checkout = checkout ?? undefined;
    saveState(storage, state);
    if (!checkout) return;
    const card = checkoutElement(checkout, contact, confirmOrder);
    log.append(card);
    const answer = card.previousElementSibling;
    log.scrollTop +=
      answer.getBoundingClientRect().top - log.getBoundingClientRect().top - 12;
    card.querySelector("h3").focus({ preventScroll: true });
  }

  async function updateCart({ cart, order }) {
    if (order) {
      rememberOrder(order.id);
      await refreshCart();
    } else if (cart) await adoptCart(cart);
  }

  function ask(text) {
    const message = text.trim();
    if (!message || busy) return;
    input.value = "";
    suggestions.hidden = true;
    add({ from: "cliente", text: message });
    return exchange({ message }, "Procurando…");
  }

  function confirmOrder(confirm, contact) {
    if (busy) return;
    return exchange({ confirm, contact }, "Registrando o pedido…");
  }

  let busy = false;
  async function exchange(body, waitingText) {
    busy = true;
    send.disabled = true;
    const confirmButton = log.querySelector("[data-chat-checkout] button");
    if (confirmButton) confirmButton.disabled = true;
    const waiting = add({ from: "loja", text: waitingText }, { keep: false });
    waiting.classList.add("is-waiting");
    try {
      await initializeCart().catch(() => {});
      const reply = await apiRequest("/api/chat", {
        method: "POST",
        timeout: 29000,
        body: JSON.stringify({
          ...body,
          sessionId: state.sessionId,
          cartId: getCartSummary().id ?? undefined,
        }),
      });
      waiting.remove();
      state.sessionId = reply.sessionId;
      add({
        from: "loja",
        text: reply.answer || "Não consegui responder agora.",
        products: (reply.products ?? []).map(({ id, name, price }) => ({
          id,
          name,
          price,
        })),
        buy: !reply.cart,
        ...(reply.order ? { order: { id: reply.order.id } } : {}),
      });
      showCheckout(reply.checkout);
      if (reply.order) contact = {};
      await updateCart(reply).catch(() => {});
    } catch (error) {
      waiting.remove();
      add(
        {
          from: "loja",
          text:
            error.status === 429
              ? "Muitas perguntas seguidas. Espere alguns segundos e tente de novo."
              : error.message,
        },
        { keep: false },
      ).classList.add("is-error");
    } finally {
      busy = false;
      send.disabled = false;
      if (confirmButton) confirmButton.disabled = false;
      renderSuggestions();
      if (!state.checkout) log.scrollTop = log.scrollHeight;
      if (!panel.contains(document.activeElement) || !state.checkout)
        input.focus();
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    ask(input.value);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      ask(input.value);
    }
  });
  function close() {
    panel.hidden = true;
    document.querySelector("[data-chat-open]")?.focus();
  }
  panel.querySelector("[data-chat-close]").addEventListener("click", close);
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Escape") close();
  });

  renderSuggestions();
  document.body.append(panel);
  if (state.checkout) showCheckout(state.checkout);
  log.scrollTop = log.scrollHeight;
  input.focus();
  return panel;
}
