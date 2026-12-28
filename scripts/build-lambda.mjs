import { build } from "esbuild";
import { mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { validateCatalog } from "../src/serverless/catalog-store.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const outdir = path.join(root, "dist/lambda");
const agentDir = path.join(root, "dist/agent");

validateCatalog(
  JSON.parse(await readFile(path.join(root, "public/products.json"), "utf8")),
);
for (const dir of [outdir, agentDir]) {
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, "package.json"),
    JSON.stringify({ type: "module" }) + "\n",
  );
}
const options = {
  absWorkingDir: root,
  bundle: true,
  platform: "node",
  target: "node22",
  format: "esm",
  sourcemap: false,
  metafile: true,
  minify: true,
  legalComments: "none",
  banner: {
    js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
  },
};
const result = await build({
  ...options,
  entryPoints: {
    http: "src/serverless/http.js",
    "publish-order-created": "src/serverless/events/publish-order-created.js",
    "process-order": "src/serverless/events/process-order.js",
    "seed-catalog": "src/serverless/seed-catalog.js",
    "sync-knowledge": "src/ai/sync-knowledge.js",
  },
  outdir,
  external: ["@aws-sdk/*"],
});
await build({
  ...options,
  entryPoints: { agent: "src/agent/runtime.js" },
  outdir: agentDir,
});
await writeFile(
  path.join(root, "dist/build-meta.json"),
  JSON.stringify(result.metafile, null, 2) + "\n",
);
console.log(
  "Build Lambda concluído: http, publish-order-created, process-order, seed-catalog e sync-knowledge em dist/lambda, e o agente em dist/agent (catálogo fora do pacote).",
);
