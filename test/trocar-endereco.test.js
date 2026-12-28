import test from "node:test";
import assert from "node:assert/strict";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SITE_ORIGIN } from "../scripts/build-product-pages.mjs";
import { changeOrigin } from "../scripts/trocar-endereco.mjs";

test("trocar o endereço da loja não deixa o antigo em nenhuma página", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "treze-endereco-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ["public", "scripts/build-product-pages.mjs"])
    await cp(new URL(`../${file}`, import.meta.url), path.join(root, file), {
      recursive: true,
    });
  const { to } = await changeOrigin(root, "https://nova.example.com/carrinho");
  assert.equal(to, "https://nova.example.com");
  const files = (await readdir(path.join(root, "public"))).filter((name) =>
    /\.(html|txt|xml)$/.test(name),
  );
  for (const name of [
    ...files.map((file) => `public/${file}`),
    "scripts/build-product-pages.mjs",
  ])
    assert.ok(
      !(await readFile(path.join(root, name), "utf8")).includes(SITE_ORIGIN),
      name,
    );
  await assert.rejects(changeOrigin(root, "http://nova.example.com"), /https/);
});
