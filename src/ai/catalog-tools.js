import {
  filterCatalog,
  normalizeText,
} from "../../public/assets/js/catalog.js";

const MAX_QUANTITY = 99;

export function formatPrice(value) {
  return `R$ ${Number(value).toFixed(2).replace(".", ",")}`;
}

function searchProducts(
  products,
  { categoria, preco_min, preco_max, texto, ordem } = {},
) {
  const categories = [...new Set(products.map((item) => item.category))];
  const category = categories.find(
    (item) => normalizeText(item) === normalizeText(categoria),
  );
  if (categoria && !category)
    return { erro: `Categoria não existe. Use: ${categories.join(", ")}.` };
  const direction = ordem === "maior_preco" ? -1 : 1;
  const found = filterCatalog(products, { search: texto, category })
    .filter(
      ({ price }) =>
        price >= (preco_min ?? 0) && price <= (preco_max ?? Infinity),
    )
    .sort((a, b) => direction * (a.price - b.price));
  return {
    quantidade: found.length,
    pecas: found.map(({ name, category, price }) => ({
      nome: name,
      categoria: category,
      preco: formatPrice(price),
    })),
  };
}

function sumItems(products, { itens } = {}) {
  if (!Array.isArray(itens) || !itens.length)
    return { erro: "Informe ao menos uma peça." };
  let totalCents = 0;
  const lines = [];
  for (const { nome, quantidade } of itens) {
    const product = products.find(
      (item) => normalizeText(item.name) === normalizeText(nome),
    );
    if (!product) return { erro: `Peça não encontrada: ${nome}.` };
    if (
      !Number.isInteger(quantidade) ||
      quantidade < 1 ||
      quantidade > MAX_QUANTITY
    )
      return { erro: `Quantidade inválida para ${product.name}.` };
    const cents = Math.round(product.price * 100) * quantidade;
    totalCents += cents;
    lines.push({
      nome: product.name,
      quantidade,
      preco: formatPrice(product.price),
      subtotal: formatPrice(cents / 100),
    });
  }
  return { itens: lines, total_sem_frete: formatPrice(totalCents / 100) };
}

export function runCatalogTool(products, name, input) {
  if (name === "buscar_pecas") return searchProducts(products, input);
  if (name === "calcular_total") return sumItems(products, input);
  return { erro: `Ferramenta desconhecida: ${name}.` };
}
