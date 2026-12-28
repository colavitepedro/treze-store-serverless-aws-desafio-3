import { normalizeText } from "../../public/assets/js/catalog.js";
import { formatPrice } from "../ai/catalog-tools.js";

const DONE =
  "(registrad|confirmad|finalizad|concluid|realizad|fechad|feit|efetuad|enviad)[oa]s?";
const ORDER_DONE = [
  /\bacabei de (registrar|confirmar|finalizar|fechar|concluir|enviar)\b/,
  /\b(registrei|confirmei|finalizei|fechei|conclui|enviei|fiz)\b.*\b(pedido|compra)\b/,
  new RegExp(`\\b(pedido|compra)\\b.*\\b(foi|esta) (\\w+ )?${DONE}\\b`),
  new RegExp(`\\b(pedido|compra)( #\\S+)? ${DONE}\\b`),
];
const CART_DONE = [
  /\b(coloquei|adicionei|acrescentei|tirei|removi|retirei|atualizei|alterei|mudei|troquei|aumentei|esvaziei)\b/,
  /\b(foi|foram) (adicionad|colocad|incluid|removid|retirad)[oa]s?\b/,
  /\b(adicionad|colocad|incluid)[oa]s? (ao|no) (seu )?carrinho\b/,
];
const IN_CART = [/\b(esta|estao|tem|ficou|ficaram)\b.*\bno (seu )?carrinho\b/];
const CART_DONE_ACCENTED = /(?<!\p{L})(incluí|diminuí)(?!\p{L})/iu;
const REVIEW_OPEN = [
  /\bresumo\b.*\b(na tela|aberto|abaixo|acima)\b/,
  /\b(abri|mostrei|enviei)\b.*\bresumo\b/,
];
const NOT_A_FACT =
  /\b(depois|apos|quando|assim que|ate|se|com o|antes|so|nao|nenhum|nenhuma|enquanto)\b/;
const ORDER_NUMBER = /#[0-9a-f]{8}\b/gi;

const HOW_TO_CLOSE = "Para fechar a compra, escreva: fechar pedido.";

export const cartNote = ({ itemCount, total }) =>
  itemCount
    ? `Seu carrinho tem ${itemCount} ${itemCount === 1 ? "unidade" : "unidades"}, no total de ${formatPrice(total)}, sem o frete.`
    : "Seu carrinho está vazio.";

function states(sentence, patterns) {
  return patterns.some((pattern) => {
    const match = pattern.exec(sentence);
    return (
      match &&
      !NOT_A_FACT.test(sentence.slice(0, match.index + match[0].length))
    );
  });
}

export function falseClaim(text, { cartChanged, cartEmpty, lastOrder }) {
  const sentences = text.split(/(?<=[.!?])\s|\n/);
  const says = (patterns) =>
    sentences.some((sentence) => states(normalizeText(sentence), patterns));
  const numbers = text.match(ORDER_NUMBER) ?? [];
  const isLast = (number) => number.toUpperCase() === `#${lastOrder}`;
  if (numbers.some((number) => !isLast(number))) return "pedido";
  if (!numbers.length && says(ORDER_DONE)) return "pedido";
  if (says(REVIEW_OPEN)) return "resumo";
  if (!cartChanged && (says(CART_DONE) || CART_DONE_ACCENTED.test(text)))
    return "carrinho";
  if (cartEmpty && says(IN_CART)) return "carrinho";
  return null;
}

export function correction(claim, { cart, lastOrder }) {
  if (claim === "carrinho")
    return `Não mudei nada no carrinho agora. ${cartNote(cart)}`;
  if (claim === "resumo") return HOW_TO_CLOSE;
  return lastOrder
    ? `O último pedido registrado nesta conversa foi o #${lastOrder}. Para fechar outro, escreva: fechar pedido.`
    : `Nenhum pedido foi registrado nesta mensagem. ${HOW_TO_CLOSE}`;
}
