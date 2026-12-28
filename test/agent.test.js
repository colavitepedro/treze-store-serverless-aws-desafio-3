import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createGuardrail, createPassageFinder } from "../src/agent/bedrock.js";
import { ScriptedModel } from "../src/agent/scripted-model.js";
import {
  ANSWERS,
  MAX_TURNS,
  createShoppingAgent,
  trimHistory,
} from "../src/agent/shopping-agent.js";
import {
  chatInput,
  createAgentInvoker,
  createBedrockAssistant,
  withoutCutEnd,
} from "../src/ai/assistant.js";
import { CommerceService } from "../src/serverless/commerce.js";
import { createMemoryStore } from "../src/serverless/memory-store.js";

const catalog = JSON.parse(
  await readFile(new URL("../public/products.json", import.meta.url), "utf8"),
);
const SESSION = "conversa-de-teste";
const CONTACT = {
  name: "Maria Teste",
  email: "maria.teste@example.com",
  phone: "17999998888",
  note: "",
};

class Command {
  constructor(input) {
    this.input = input;
  }
}

let serial = 0;
const says = (text) => ({ text });
const uses = (name, input) => ({
  tools: [{ id: `uso-${(serial += 1)}`, name, input }],
});
const adds = (nome, quantidade = 1) =>
  uses("adicionar_ao_carrinho", { nome, quantidade });
const closes = () => uses("fechar_pedido");

function chatbot(
  replies,
  {
    guardrail = async (_source, text) => ({ text, blocked: false }),
    findPassages = async () => ["Trecho do vaso."],
    store = createMemoryStore(),
    products = structuredClone(catalog),
    timeoutMs,
  } = {},
) {
  const saved = new Map();
  const seen = [];
  const sources = [];
  const queries = [];
  const reply = createShoppingAgent({
    store,
    timeoutMs,
    logger: { error() {}, warn() {} },
    model: new ScriptedModel(async (messages, options) => {
      seen.push({
        messages: JSON.stringify(messages),
        prompt: String(options.systemPrompt),
        tools: options.toolSpecs.map(({ name }) => name),
      });
      const next = replies.shift();
      if (next instanceof Error) throw next;
      return typeof next === "function" ? next() : next;
    }),
    conversations: {
      async load(id, ownerId) {
        const item = saved.get(id);
        return item?.ownerId === ownerId ? JSON.parse(item.state) : null;
      },
      async save(id, ownerId, state) {
        saved.set(id, { ownerId, state: JSON.stringify(state) });
      },
    },
    applyGuardrail: (source, text) => {
      sources.push(source);
      return guardrail(source, text);
    },
    findPassages: (texts) => {
      queries.push(texts);
      return findPassages(texts);
    },
  });
  let cartId;
  const ask = async (message, extra = {}) => {
    const result = await reply(products, {
      ownerId: "dono-1",
      sessionId: SESSION,
      cartId,
      message,
      ...extra,
    });
    if (!extra.ownerId) cartId = result.cart?.id ?? cartId;
    return result;
  };
  return {
    ask,
    confirm: (confirm, extra) =>
      ask("", { confirm, contact: CONTACT, ...extra }),
    commerce: new CommerceService({ store, catalog: products }),
    cartId: () => cartId,
    orders: async () => (await store.queryOrders("dono-1")).items,
    products,
    queries,
    saved,
    seen,
    sources,
    store,
    stored: () => JSON.stringify([...saved.values()]),
  };
}

async function withCheckout(replies = [], options) {
  const bot = chatbot(
    [adds("Vaso Gota", 2), says("Coloquei."), closes(), ...replies],
    options,
  );
  await bot.ask("coloca 2 Vaso Gota");
  const { checkout } = await bot.ask("pode fechar o pedido");
  return { bot, checkout };
}

test("agente manda catálogo, trechos e ferramentas ao modelo e devolve a peça citada", async () => {
  const bot = chatbot([says(" O **Vaso Gota** (R$ 49,90) serve. ")]);
  const result = await bot.ask("Quanto custa o vaso gota?");
  assert.equal(result.answer, "O Vaso Gota (R$ 49,90) serve.");
  assert.equal(result.blocked, false);
  assert.deepEqual(
    result.products.map((p) => p.id),
    ["vaso-gota"],
  );
  const [{ prompt, tools }] = bot.seen;
  for (const { name } of catalog) assert.ok(prompt.includes(`- ${name} |`));
  assert.match(prompt, /Trecho do vaso\./);
  assert.deepEqual(tools, [
    "buscar_pecas",
    "calcular_total",
    "ver_carrinho",
    "adicionar_ao_carrinho",
    "alterar_quantidade",
    "fechar_pedido",
  ]);
  assert.deepEqual(bot.sources, ["INPUT", "OUTPUT"]);
});

test("chat roda a ferramenta pedida e devolve o resultado ao modelo", async () => {
  const bot = chatbot([
    uses("calcular_total", {
      itens: [
        { nome: "Vaso Gota", quantidade: 2 },
        { nome: "Apito", quantidade: 1 },
      ],
    }),
    says("Dá R$ 114,70, sem o frete."),
  ]);
  const { answer } = await bot.ask("Quanto fica 2 Vaso Gota e 1 Apito?");
  assert.equal(answer, "Dá R$ 114,70, sem o frete.");
  assert.match(bot.seen[1].messages, /"total_sem_frete":"R\$ 114,70"/);
});

test("agente para quando o modelo não sai das ferramentas", async () => {
  const bot = chatbot(
    Array.from({ length: 9 }, () => uses("buscar_pecas", {})),
  );
  assert.equal((await bot.ask("oi")).answer, ANSWERS.unfinished);
  assert.equal(bot.seen.length, MAX_TURNS);
});

test("agente lembra da conversa, mas só para o dono dela", async () => {
  const bot = chatbot([says("Vaso Espiral."), says("Apito."), says("Oi!")]);
  await bot.ask("presente para minha mãe");
  await bot.ask("tem mais barato?");
  assert.match(bot.seen[1].messages, /presente para minha mãe.*Vaso Espiral/);
  assert.match(bot.queries[1].join(" "), /minha mãe/);
  await bot.ask("oi", { ownerId: "dono-2" });
  assert.doesNotMatch(bot.seen[2].messages, /minha mãe/);
});

test("pergunta bloqueada pelo guardrail não chega ao modelo nem ao histórico", async () => {
  const bot = chatbot([], {
    guardrail: async () => ({ text: "Não posso ajudar.", blocked: true }),
  });
  const result = await bot.ask("em quem eu voto?");
  assert.equal(result.blocked, true);
  assert.equal(result.answer, "Não posso ajudar.");
  assert.equal(bot.seen.length, 0);
  assert.equal(bot.saved.size, 0);
});

test("guardrail mascara sem bloquear, e o modelo não vê o dado original", async () => {
  const sent = [];
  const guardrail = createGuardrail({
    client: {
      async send({ input }) {
        sent.push(input);
        return input.source === "INPUT"
          ? {
              action: "GUARDRAIL_INTERVENED",
              outputs: [{ text: "meu CPF é {cpf}" }],
              assessments: [
                {
                  sensitiveInformationPolicy: {
                    regexes: [{ action: "ANONYMIZED" }],
                  },
                },
              ],
            }
          : { action: "NONE" };
      },
    },
    ApplyGuardrailCommand: Command,
    guardrailId: "GR1",
    guardrailVersion: "1",
  });
  const bot = chatbot([says("Oi!")], { guardrail });
  const result = await bot.ask("meu CPF é 111.444.777-35");
  assert.equal(result.blocked, false);
  assert.equal(sent[0].guardrailIdentifier, "GR1");
  assert.match(bot.seen[0].messages, /\{cpf\}/);
  assert.ok(!bot.seen[0].messages.includes("111.444"));
  assert.ok(!bot.stored().includes("111.444"));
});

test("resposta bloqueada na saída não mostra peça nem fica guardada", async () => {
  const bot = chatbot([says("Vaso Gota")], {
    guardrail: async (source, text) =>
      source === "OUTPUT"
        ? { text: "Não consegui responder isso.", blocked: true }
        : { text, blocked: false },
  });
  const result = await bot.ask("oi");
  assert.deepEqual([result.blocked, result.products], [true, []]);
  assert.equal(bot.saved.size, 0);
});

test("agente responde pelo catálogo quando a base de conhecimento falha", async () => {
  const findPassages = createPassageFinder({
    client: {
      async send() {
        throw new Error("fora do ar");
      },
    },
    RetrieveCommand: Command,
    knowledgeBaseId: "KB1",
    logger: { error() {} },
  });
  const bot = chatbot([says("Oi!")], { findPassages });
  assert.equal((await bot.ask("oi")).answer, "Oi!");
  assert.match(bot.seen[0].prompt, /Nenhum trecho encontrado/);
});

test("falha do modelo ou do guardrail vira erro, sem guardar a conversa", async () => {
  const semModelo = chatbot([new Error("limite")]);
  await assert.rejects(semModelo.ask("oi"));
  assert.equal(semModelo.saved.size, 0);
  const semFiltro = chatbot([says("Oi!")], {
    guardrail: async () => {
      throw new Error("sem acesso");
    },
  });
  await assert.rejects(semFiltro.ask("oi"), /sem acesso/);
  assert.equal(semFiltro.seen.length, 0);
});

test("resposta que inventa material ou pagamento é trocada pela regra da loja", async () => {
  const cases = [
    [
      "Aceita Pix?",
      "A loja aceita Pix. Você pode escolher essa opção no checkout.",
      /não informa quais formas de pagamento/,
    ],
    [
      "Quanto fica 1 Apito?",
      "Dá R$ 14,90. O frete é calculado no checkout.",
      /^Dá R\$ 14,90\. O pagamento, a entrega e o frete são combinados/,
    ],
    [
      "O Cortador Árvore é de aço inox?",
      "Não, ele é uma peça de plástico moldado.",
      /não informa o material/,
    ],
    ["Me fala do Vaso Gota", "Ele é feito em PLA.", /não informa o material/],
    [
      "Aceita Pix?",
      "Sim, a loja aceita Pix. A entrega é combinada depois.",
      /não informa quais formas de pagamento/,
    ],
    [
      "Posso pagar no cartão?",
      "Sim! O Vaso Gota combina com tudo e dá para usar cartão.",
      /não informa quais formas de pagamento/,
    ],
    ["Dá para parcelar?", "Sim, em até 3 vezes.", /combina com você/],
    ["Quanto é o frete?", "O frete custa R$ 15,00.", /combina com você/],
  ];
  for (const [question, wrong, expected] of cases)
    assert.match((await chatbot([says(wrong)]).ask(question)).answer, expected);
});

test("frase inventada sai da resposta sem perder a sugestão", async () => {
  const { answer } = await chatbot([
    says("Temos o Apito (R$ 14,90). Você pode pagar com cartão ou Pix."),
  ]).ask("Quero pagar até R$ 30 num presente");
  assert.equal(
    answer,
    "Temos o Apito (R$ 14,90). O pagamento, a entrega e o frete são combinados com a loja depois do pedido.",
  );
});

test("chat não inventa regra de troca nem indica outra loja", async () => {
  const troca = await chatbot([
    says("A loja não oferece trocas, porque a peça é sob encomenda."),
  ]).ask("Posso trocar se não gostar?");
  assert.match(troca.answer, /não informa regras de troca/);

  const agua = await chatbot([
    says("O site não informa. Procure um vaso de vidro em outra loja."),
  ]).ask("O vaso pode receber água?");
  assert.equal(agua.answer, "O site não informa.");

  const puxador = "Sim, o Puxador Engrenagem (R$ 14,90) serve para gaveta.";
  const { answer } = await chatbot([says(puxador)]).ask(
    "Quero trocar o puxador da gaveta",
  );
  assert.equal(answer, puxador);
});

test("resposta cortada pelo limite termina em linha ou frase inteira", async () => {
  const cut = (text) => ({ ...says(text), stopReason: "maxTokens" });
  const list = "Até R$ 40:\n- Apito (R$ 14,90)\n- Labirinto 10x10 (R$ 34,";
  const { answer } = await chatbot([cut(list)]).ask("Peças até 40 reais");
  assert.equal(answer, "Até R$ 40:\n- Apito (R$ 14,90)");
  assert.equal(withoutCutEnd("Temos vasos. Um deles é o Va"), "Temos vasos.");
  assert.equal(withoutCutEnd("Sem pausa"), "Sem pausa");
});

test("resposta que lista formas de pagamento é trocada", async () => {
  const { answer } = await chatbot([
    says("A loja combina com você o pagamento, que pode ser Pix ou boleto."),
  ]).ask("Aceita Pix?");
  assert.doesNotMatch(answer, /Pix|boleto/);
});

test("resposta certa sobre material, frete e soma passa sem troca", async () => {
  const cases = [
    ["De que material é?", "É impressa em 3D e a loja não informa o material."],
    ["Aceita Pix?", "O pagamento é combinado com a loja após o pedido."],
    ["Quanto fica 1 Apito?", "Dá R$ 14,90, sem o frete."],
    ["Algo feito para presente?", "Temos o Apito (R$ 14,90)."],
    ["Quero pagar até R$ 30", "Temos o Apito (R$ 14,90)."],
    ["Quanto vou pagar em 2 Apitos?", "Dá R$ 29,80."],
    ["Combina com mesa de madeira?", "Combina! Fica bem na mesa de madeira."],
    [
      "Quero um presente",
      "O Vaso Gota (R$ 49,90) combina com quem ama plantas.",
    ],
  ];
  for (const [question, right] of cases)
    assert.equal((await chatbot([says(right)]).ask(question)).answer, right);
});

test("compra completa grava o pedido só depois da confirmação", async () => {
  const bot = chatbot([
    adds("Vaso Gota", 2),
    says("Coloquei 2 Vaso Gota no carrinho."),
    closes(),
  ]);
  const added = await bot.ask("coloca 2 Vaso Gota");
  assert.equal(added.cart.itemCount, 2);
  const review = await bot.ask("pode fechar o pedido");
  assert.equal(review.answer, ANSWERS.review);
  assert.deepEqual(review.checkout.items, [
    { name: "Vaso Gota", quantity: 2, price: 49.9, lineTotal: 99.8 },
  ]);
  assert.equal(review.checkout.total, 99.8);
  assert.equal((await bot.orders()).length, 0);

  const calls = bot.seen.length;
  const done = await bot.confirm(review.checkout.id);
  const [order] = await bot.orders();
  assert.equal(done.order.id, order.id);
  assert.match(done.answer, new RegExp(`Pedido #${done.order.number} regis`));
  assert.equal(done.checkout, null);
  assert.equal(bot.seen.length, calls, "o recibo não passa pelo modelo");
  assert.equal(
    (await bot.commerce.getCart("dono-1", bot.cartId())).itemCount,
    0,
  );
});

test("contato não chega ao modelo nem à conversa guardada", async () => {
  const { bot, checkout } = await withCheckout([says("De nada!")]);
  await bot.confirm(checkout.id);
  await bot.ask("obrigada");
  const everything = JSON.stringify(bot.seen) + bot.stored();
  for (const value of [CONTACT.name, CONTACT.email, CONTACT.phone])
    assert.ok(!everything.includes(value), value);
});

test("confirmar de novo ou três vezes juntas gera um pedido só", async () => {
  const { bot, checkout } = await withCheckout();
  const results = await Promise.all(
    [1, 2, 3].map(() => bot.confirm(checkout.id)),
  );
  results.push(await bot.confirm(checkout.id));
  assert.equal(new Set(results.map(({ order }) => order?.id)).size, 1);
  assert.ok(results[0].order.id);
  assert.equal((await bot.orders()).length, 1);
});

test("queda logo depois de gravar não duplica nem perde o número", async () => {
  const store = createMemoryStore();
  const create = store.createOrderAndClearCart.bind(store);
  let fail = true;
  store.createOrderAndClearCart = async (...args) => {
    const result = await create(...args);
    if (fail) {
      fail = false;
      throw new Error("conexão caiu");
    }
    return result;
  };
  const { bot, checkout } = await withCheckout([], { store });
  await bot.confirm(checkout.id).catch(() => {});
  const again = await bot.confirm(checkout.id);
  const orders = await bot.orders();
  assert.equal(orders.length, 1);
  assert.equal(again.order.id, orders[0].id);
});

test("carrinho alterado com o resumo aberto pede nova confirmação", async () => {
  const { bot, checkout } = await withCheckout();
  await bot.commerce.mutateCart("dono-1", bot.cartId(), "add", "apito", 1);
  const changed = await bot.confirm(checkout.id);
  assert.equal(changed.answer, ANSWERS.changed);
  assert.equal(changed.order, null);
  assert.equal(changed.checkout.itemCount, 3);
  assert.equal(changed.cart.itemCount, 3);
  assert.notEqual(changed.checkout.id, checkout.id);
  assert.equal((await bot.orders()).length, 0);
  const done = await bot.confirm(changed.checkout.id);
  assert.equal(done.order.total, changed.checkout.total);
});

test("preço alterado com o resumo aberto não grava o valor antigo", async () => {
  const { bot, checkout } = await withCheckout();
  bot.products.find(({ id }) => id === "vaso-gota").price = 59.9;
  const changed = await bot.confirm(checkout.id);
  assert.equal(changed.order, null);
  assert.equal(changed.checkout.total, 119.8);
  assert.equal((await bot.orders()).length, 0);
  assert.equal((await bot.confirm(changed.checkout.id)).order.total, 119.8);
});

test("cliente pergunta outra coisa com o resumo aberto e fecha depois", async () => {
  const { bot, checkout } = await withCheckout([
    says("O Apito custa R$ 14,90."),
    closes(),
  ]);
  const other = await bot.ask("quanto custa o apito?");
  assert.equal(other.answer, "O Apito custa R$ 14,90.");
  assert.equal(other.checkout, null);
  assert.match(bot.seen.at(-1).messages, /quanto custa o apito/);
  const reopened = await bot.ask("agora pode fechar");
  assert.equal(reopened.checkout.id, checkout.id);
  assert.ok((await bot.confirm(reopened.checkout.id)).order.id);
});

test("escrever confirmo não registra o pedido e mantém o resumo", async () => {
  const { bot, checkout } = await withCheckout();
  const result = await bot.ask("Confirmo!");
  assert.equal(result.answer, ANSWERS.useButton);
  assert.equal(result.checkout.id, checkout.id);
  assert.equal((await bot.orders()).length, 0);
});

test("carrinho vazio não abre resumo nem cria carrinho", async () => {
  const bot = chatbot([closes(), says("Seu carrinho está vazio.")]);
  const result = await bot.ask("fechar pedido");
  assert.equal(result.checkout, null);
  assert.equal(result.cart, null);
  assert.match(bot.seen[1].messages, /carrinho está vazio/);
});

test("carrinho e resumo de outra pessoa são recusados", async () => {
  const { bot, checkout } = await withCheckout([
    uses("ver_carrinho"),
    says("Seu carrinho está vazio."),
  ]);
  const intruder = { ownerId: "dono-2", cartId: bot.cartId() };
  const confirmed = await bot.confirm(checkout.id, intruder);
  assert.equal(confirmed.answer, ANSWERS.expired);
  assert.equal(confirmed.order, null);
  await bot.ask("o que tem no carrinho?", intruder);
  assert.doesNotMatch(bot.seen.at(-1).messages, /Vaso Gota/);
  assert.equal((await bot.orders()).length, 0);
});

test("agente muda a quantidade, tira a peça e recusa peça que não existe", async () => {
  const bot = chatbot([
    adds("Vaso Gota", 2),
    says("Pronto."),
    uses("alterar_quantidade", { nome: "vaso gota", quantidade: 5 }),
    says("Pronto."),
    uses("alterar_quantidade", { nome: "Vaso Gota", quantidade: 0 }),
    says("Pronto."),
    adds("Vaso Inexistente"),
    says("Não temos."),
  ]);
  assert.equal((await bot.ask("coloca 2")).cart.itemCount, 2);
  assert.equal((await bot.ask("quero 5")).cart.itemCount, 5);
  assert.equal((await bot.ask("tira")).cart.itemCount, 0);
  assert.equal((await bot.ask("coloca o outro")).cart, null);
  assert.match(bot.seen.at(-1).messages, /Peça não encontrada/);
});

test("modelo lento é cortado, e a conversa segue", async () => {
  const slow = () =>
    new Promise((resolve) => setTimeout(() => resolve(says("tarde")), 150));
  const bot = chatbot([slow, says("Oi!")], { timeoutMs: 40 });
  assert.equal((await bot.ask("oi")).answer, ANSWERS.unfinished);
  assert.equal((await bot.ask("oi de novo")).answer, "Oi!");
});

test("falha depois de mexer no carrinho avisa o total em vez de dar erro", async () => {
  const bot = chatbot([adds("Vaso Gota"), new Error("limite")]);
  const result = await bot.ask("coloca um Vaso Gota");
  assert.equal(result.cart.itemCount, 1);
  assert.match(result.answer, /1 unidade, no total de R\$ 49,90/);
});

test("histórico guarda só os últimos turnos, começando por mensagem do cliente", () => {
  const message = (role, type) => ({ role, content: [{ type }] });
  const turn = [
    message("user", "textBlock"),
    message("assistant", "toolUseBlock"),
    message("user", "toolResultBlock"),
    message("assistant", "textBlock"),
  ];
  const kept = trimHistory([...turn, ...turn, ...turn], 2);
  assert.equal(kept.length, 8);
  assert.equal(kept[0].content[0].type, "textBlock");
});

test("pedido de chat recusa resumo, carrinho e contato inválidos", () => {
  const confirm = "a".repeat(64);
  assert.throws(() => chatInput({ confirm: "x" }), { statusCode: 400 });
  assert.throws(() => chatInput({ cartId: 1, message: "oi" }), {
    statusCode: 400,
  });
  assert.throws(() => chatInput({ confirm, contact: { name: "Maria" } }), {
    statusCode: 422,
  });
  const input = chatInput({ ownerId: "d", confirm, contact: CONTACT });
  assert.equal(input.contact.email, CONTACT.email);
});

test("Lambda chama o AgentCore com sessão por cliente e repete só o conflito", async () => {
  const sent = [];
  const errors = [
    Object.assign(new Error("subindo"), { name: "RetryableConflictException" }),
  ];
  const invokeAgent = createAgentInvoker({
    client: {
      async send({ input }) {
        sent.push(input);
        if (errors.length) throw errors.shift();
        return {
          response: { transformToString: async () => '{"answer":"Oi!"}' },
        };
      },
    },
    InvokeAgentRuntimeCommand: Command,
    agentRuntimeArn: "arn:agente",
    retryDelayMs: 1,
  });
  const input = { ownerId: "dono-1", sessionId: SESSION, message: "oi" };
  assert.deepEqual(await invokeAgent(input), { answer: "Oi!" });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].runtimeSessionId, sent[1].runtimeSessionId);
  assert.ok(sent[0].runtimeSessionId.length >= 33);
  await invokeAgent({ ...input, ownerId: "dono-2" });
  assert.notEqual(sent[2].runtimeSessionId, sent[0].runtimeSessionId);

  errors.push(new Error("fora do ar"));
  await assert.rejects(invokeAgent(input));
  assert.equal(sent.length, 4);
});

test("chat devolve 503 com mensagem simples quando o agente falha", async () => {
  const assistant = createBedrockAssistant({
    agentClient: {},
    commands: { RetrieveCommand: Command },
    knowledgeBaseId: "KB1",
    logger: { error() {} },
    invokeAgent: async () => {
      throw new Error("fora do ar");
    },
  });
  await assert.rejects(
    assistant.chat(catalog, { ownerId: "dono-1", message: "oi" }),
    { statusCode: 503, message: /Tente de novo/ },
  );
});

test("modelo que diz ter posto a peça sem usar a ferramenta é corrigido", async () => {
  const bot = chatbot([says("Prontinho! Coloquei o Vaso Gota no carrinho.")]);
  const { answer, cart } = await bot.ask("quero o vaso gota");
  assert.equal(cart, null);
  assert.doesNotMatch(answer, /Coloquei/);
  assert.match(answer, /Não mudei nada no carrinho agora.*está vazio/);
  assert.doesNotMatch(bot.stored(), /Coloquei/);
});

test("correção do carrinho mostra o que já estava nele", async () => {
  const bot = chatbot([
    adds("Vaso Gota", 2),
    says("Coloquei 2 Vaso Gota no carrinho."),
    says("Tirei o Vaso Gota."),
  ]);
  const added = await bot.ask("coloca 2 Vaso Gota");
  assert.equal(added.answer, "Coloquei 2 Vaso Gota no carrinho.");
  const { answer } = await bot.ask("tira o vaso");
  assert.match(answer, /2 unidades, no total de R\$ 99,80/);
});

test("modelo não consegue anunciar pedido que não foi gravado", async () => {
  for (const text of [
    "Seu pedido foi registrado com sucesso!",
    "Pedido #ABCD1234 confirmado.",
    "Pronto, finalizei o seu pedido.",
    "Sua compra foi concluída!",
  ]) {
    const bot = chatbot([says(text)]);
    const { answer, order } = await bot.ask("fecha o pedido aí");
    assert.equal(order, null);
    assert.match(answer, /^Nenhum pedido foi registrado nesta mensagem/, text);
    assert.ok(!bot.stored().includes(text), text);
  }
});

test("modelo que fala de resumo aberto sem abrir explica como fechar", async () => {
  const bot = chatbot([says("O resumo está na tela, é só preencher.")]);
  const { answer, checkout } = await bot.ask("quero pagar");
  assert.equal(checkout, null);
  assert.match(answer, /escreva: fechar pedido/);
});

test("explicação sobre como o pedido funciona passa sem correção", async () => {
  for (const text of [
    "Depois que o pedido está registrado, a loja entra em contato.",
    "Ainda não coloquei nada no carrinho.",
    "Toda peça é impressa depois do pedido, em 5 a 7 dias úteis.",
    "Você pode finalizar o pedido por aqui.",
    "Nome e telefone são preenchidos no resumo do pedido.",
  ])
    assert.equal(
      (await chatbot([says(text)]).ask("como funciona?")).answer,
      text,
    );
});

test("depois do recibo o modelo pode repetir só o número verdadeiro", async () => {
  const { bot, checkout } = await withCheckout([
    () => says(`Sim, o pedido #${number} foi registrado.`),
    says("Sim, o pedido #FFFFFFFF foi registrado."),
  ]);
  const { order } = await bot.confirm(checkout.id);
  const { number } = order;
  const right = await bot.ask("deu certo?");
  assert.match(right.answer, new RegExp(`#${number} foi registrado`));
  const wrong = await bot.ask("certeza?");
  assert.doesNotMatch(wrong.answer, /FFFFFFFF/);
  assert.match(wrong.answer, new RegExp(`último pedido.*#${number}`));
});

test("falha do banco ao confirmar vira erro e o mesmo resumo continua valendo", async () => {
  const store = createMemoryStore();
  const create = store.createOrderAndClearCart.bind(store);
  let down = true;
  store.createOrderAndClearCart = async (...args) => {
    if (down) throw new Error("banco fora do ar");
    return create(...args);
  };
  const { bot, checkout } = await withCheckout([], { store });
  const calls = bot.seen.length;
  await assert.rejects(bot.confirm(checkout.id), /fora do ar/);
  assert.equal(bot.seen.length, calls, "não pede texto ao modelo");
  down = false;
  assert.ok((await bot.confirm(checkout.id)).order.id);
  assert.equal((await bot.orders()).length, 1);
});

test("resposta interrompida não fecha o resumo que estava na tela", async () => {
  const slow = () =>
    new Promise((resolve) => setTimeout(() => resolve(says("tarde")), 300));
  const { bot, checkout } = await withCheckout([slow], { timeoutMs: 100 });
  const result = await bot.ask("quanto custa o apito?");
  assert.equal(result.answer, ANSWERS.unfinished);
  assert.equal(result.checkout.id, checkout.id);
  assert.ok((await bot.confirm(checkout.id)).order.id);
});
