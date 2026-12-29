import { expect, test } from "@playwright/test";

const demo = "http://127.0.0.1:43102";

test("chat abre pelo botão, responde com link de produto e guarda a conversa", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route("https://**/*", (route) => route.abort());
  await page.goto(`${demo}/produto-vaso-gota.html`);
  const abrir = page.locator("[data-chat-open]");
  await expect(abrir).toBeVisible();
  await expect(abrir).toHaveAccessibleName("Comprar pelo chat");
  await abrir.click();
  const janela = page.locator("[data-chat]");
  await expect(janela).toBeVisible();
  await expect(
    janela.getByRole("heading", { name: "Assistente de compras" }),
  ).toBeVisible();

  const campo = janela.getByRole("textbox", { name: "Sua mensagem" });
  await expect(campo).toBeFocused();
  await campo.fill("Quero um vaso para presente");
  await page.keyboard.press("Enter");

  const resposta = janela.locator(".chat__message--loja p").last();
  await expect(resposta).toContainText("demonstração");
  const link = janela.locator(".chat__products a").first();
  await expect(link).toContainText("Vaso");
  await expect(campo).toHaveValue("");

  await page.screenshot({ path: "test-results/chat-390.png", fullPage: false });

  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  await expect(page.locator(".chat__message--cliente")).toHaveCount(1);
  await page.reload();
  await page.locator("[data-chat-open]").click();
  await expect(page.locator(".chat__message--cliente")).toHaveCount(1);

  await page.locator(".chat__products a").first().click();
  await expect(page).toHaveURL(/produto-/);
  await expect(page.locator("h1")).toBeVisible();
});

test("chat fecha com Escape, não aparece no checkout e cabe na tela", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  await expect(page.locator("[data-chat]")).toBeVisible();
  const box = await page.locator("[data-chat]").boundingBox();
  const view = page.viewportSize();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(view.width + 1);
  expect(box.y + box.height).toBeLessThanOrEqual(view.height + 1);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-chat]")).toBeHidden();

  await page.goto(`${demo}/checkout.html`);
  await expect(page.locator("[data-chat-open]")).toHaveCount(0);
});

test("sem Bedrock, o botão some e a busca segue por texto", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator("[data-chat-open]")).toHaveCount(0);
  const search = page.getByRole("searchbox", { name: "Buscar" });
  await search.fill("gota");
  await expect(page.locator("[data-product-grid] .product-card")).toHaveCount(
    1,
  );
});

test("compra inteira pelo chat, do carrinho ao número do pedido", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  const janela = page.locator("[data-chat]");
  const campo = janela.getByRole("textbox", { name: "Sua mensagem" });
  const enviar = async (texto) => {
    await campo.fill(texto);
    await page.keyboard.press("Enter");
  };

  await enviar("coloca 2 Vaso Gota");
  await expect(page.locator("[data-cart-count]").first()).toHaveText("2");
  await enviar("pode fechar o pedido");
  const resumo = janela.getByRole("form", { name: "Resumo do pedido" });
  await expect(resumo).toContainText("Vaso Gota × 2");
  await expect(resumo).toContainText("R$ 99,80");

  await page.reload();
  await page.locator("[data-chat-open]").click();
  await expect(resumo).toBeVisible();
  const confirmar = resumo.getByRole("button", { name: "Confirmar pedido" });
  await confirmar.click();
  await expect(resumo.getByLabel("Nome completo")).toBeFocused();

  await resumo.getByLabel("Nome completo").fill("Maria Teste");
  await resumo.getByLabel("E-mail").fill("maria.teste@example.com");
  await resumo.getByLabel("Telefone").fill("17999998888");
  await page.screenshot({ path: "test-results/chat-resumo-390.png" });
  await confirmar.click();

  await expect(janela.locator(".chat__message--loja p").last()).toContainText(
    /Pedido #\S+ registrado/,
  );
  await expect(resumo).toHaveCount(0);
  await page.screenshot({ path: "test-results/chat-pedido-390.png" });
  const guardado = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
  );
  expect(guardado).not.toContain("maria.teste@example.com");
  await janela.getByRole("link", { name: "Ver pedido" }).click();
  await expect(page).toHaveURL(/pedido\.html\?id=/);
  await expect(page.locator("main")).toContainText("Vaso Gota");
});

test("contato digitado continua no resumo quando o carrinho muda", async ({
  page,
}) => {
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  const janela = page.locator("[data-chat]");
  const campo = janela.getByRole("textbox", { name: "Sua mensagem" });
  const resumo = janela.getByRole("form", { name: "Resumo do pedido" });
  await campo.fill("coloca 1 Vaso Gota");
  await campo.press("Enter");
  await expect(page.locator("[data-cart-count]").first()).toHaveText("1");
  await campo.fill("pode fechar o pedido");
  await campo.press("Enter");
  await expect(resumo.getByRole("heading")).toBeFocused();
  await expect(resumo.getByRole("heading")).toBeInViewport({ ratio: 1 });
  await expect(resumo.getByText("Total sem frete")).toBeInViewport({
    ratio: 1,
  });
  await expect(janela.locator(".chat__message--loja p").last()).toBeInViewport({
    ratio: 1,
  });
  await resumo.getByLabel("Nome completo").fill("Maria Teste");
  await resumo.getByLabel("E-mail").fill("maria.teste@example.com");
  await resumo.getByLabel("Telefone").fill("17999998888");

  const status = await page.evaluate(async () => {
    const id = localStorage.getItem("treze-cart-id");
    const { items } = JSON.parse(localStorage.getItem("treze-cart-cache"));
    const { status } = await fetch(
      `/api/carts/${id}/items/${items[0].productId}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ quantity: 3 }),
      },
    );
    return status;
  });
  expect(status).toBe(200);

  await resumo.getByRole("button", { name: "Confirmar pedido" }).click();
  await expect(resumo).toContainText("Vaso Gota × 3");
  await expect(page.locator("[data-cart-count]").first()).toHaveText("3");
  await expect(resumo.getByLabel("E-mail")).toHaveValue(
    "maria.teste@example.com",
  );
  await resumo.getByRole("button", { name: "Confirmar pedido" }).click();
  await expect(janela.locator(".chat__message--loja p").last()).toContainText(
    /Pedido #\S+ registrado/,
  );
});

test("compra pelos botões do chat, sem digitar o nome da peça", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${demo}/`);
  await page.locator("[data-chat-open]").click();
  const janela = page.locator("[data-chat]");
  await janela.getByRole("button", { name: "Presente até R$ 60" }).click();
  await page.screenshot({ path: "test-results/chat-abertura-390.png" });
  const adicionar = janela.getByRole("button", {
    name: /^Adicionar .+ ao carrinho$/,
  });
  await expect(adicionar).toHaveCount(3);
  await adicionar.first().click();
  await expect(page.locator("[data-cart-count]").first()).toHaveText("1");
  await janela.getByRole("button", { name: "Ver meu carrinho" }).click();
  await expect(janela.locator(".chat__message--loja p").last()).toContainText(
    "Seu carrinho: 1 ×",
  );
  await page.reload();
  await page.locator("[data-chat-open]").click();
  await janela.getByRole("button", { name: "Fechar pedido" }).click();
  await expect(
    janela.getByRole("form", { name: "Resumo do pedido" }),
  ).toBeVisible();
  await expect(
    janela.getByRole("button", { name: "Fechar pedido" }),
  ).toHaveCount(0);
});
