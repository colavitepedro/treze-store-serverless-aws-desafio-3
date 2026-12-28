import test from "node:test";
import assert from "node:assert/strict";
import { falseClaim } from "../src/agent/claim-check.js";

const nothingDone = { cartChanged: false, cartEmpty: true, lastOrder: null };

test("resposta que anuncia algo que não aconteceu é barrada", () => {
  for (const text of [
    "Pedido registrado!",
    "Prontinho, seu pedido já foi registrado.",
    "Seu pedido está confirmado! A loja entra em contato quando estiver pronto.",
    "Compra finalizada com sucesso.",
    "Acabei de registrar seu pedido.",
    "Pedido realizado, obrigado!",
    "Seu pedido número #12345678 está ok.",
    "Vaso Gota adicionado ao carrinho!",
    "O Vaso Gota foi adicionado.",
    "Adicionei 2 Vaso Gota (R$ 49,90).",
    "Incluí o Apito no carrinho.",
    "O Vaso Gota já está no seu carrinho.",
    "Abri o resumo para você.",
  ])
    assert.ok(falseClaim(text, nothingDone), text);
});

test("resposta que só explica ou pergunta não é barrada", () => {
  for (const text of [
    "O Vaso Gota (R$ 49,90) serve.",
    "Posso adicionar o Vaso Gota ao carrinho?",
    "Quer mais alguma peça ou posso fechar o pedido?",
    "O pagamento é combinado depois que o pedido é registrado.",
    "Assim que o pedido for confirmado, a loja entra em contato.",
    "O pedido só é registrado quando você toca em Confirmar pedido.",
    "Produção em 5 a 7 dias úteis após o pedido confirmado.",
    "Não tem nada no carrinho ainda.",
    "O kit inclui uma peça.",
    "Seu carrinho está vazio.",
  ])
    assert.equal(falseClaim(text, nothingDone), null, text);
});

test("o que aconteceu de verdade pode ser dito", () => {
  const done = { cartChanged: true, cartEmpty: false, lastOrder: "ABCD1234" };
  for (const text of [
    "Coloquei o Vaso Gota no carrinho.",
    "O pedido #ABCD1234 foi registrado.",
  ])
    assert.equal(falseClaim(text, done), null, text);
});
