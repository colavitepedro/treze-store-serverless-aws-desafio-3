import { execFileSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const GENERATOR = "scripts/build-product-pages.mjs";
const CURRENT = /SITE_ORIGIN = "([^"]+)"/;

export async function changeOrigin(root, address) {
  const url = new URL(address);
  if (url.protocol !== "https:")
    throw new Error("Use o endereço completo, começando com https://");
  const generator = await readFile(path.join(root, GENERATOR), "utf8");
  const current = generator.match(CURRENT)[1];
  const pages = (await readdir(path.join(root, "public")))
    .filter((name) => /\.(html|txt|xml)$/.test(name))
    .map((name) => `public/${name}`);
  let changed = 0;
  for (const name of [GENERATOR, ...pages]) {
    const file = path.join(root, name);
    const text = await readFile(file, "utf8");
    if (current === url.origin || !text.includes(current)) continue;
    await writeFile(file, text.replaceAll(current, url.origin));
    changed += 1;
  }
  return { from: current, to: url.origin, changed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (!process.argv[2])
    throw new Error("Uso: npm run endereco -- https://endereço-da-loja");
  const root = fileURLToPath(new URL("..", import.meta.url));
  const { from, to, changed } = await changeOrigin(root, process.argv[2]);
  execFileSync(process.execPath, [path.join(root, GENERATOR)], {
    stdio: "inherit",
  });
  console.log(`${from} -> ${to}: ${changed} arquivos alterados`);
}
