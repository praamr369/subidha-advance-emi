import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// Runs all 20 remaining ESM frontend unit/guard tests under frontend/tests/unit/
// using an in-memory TypeScript transpilation hook (Node 20.18+ & Node 22+ compatible).
// Keeps import.meta.url pointing at the REAL source file paths (no .js artifacts).
const cwd = process.cwd();
const req = createRequire(join(cwd, "package.json"));
const tsUrl = pathToFileURL(req.resolve("typescript")).href;
const cfg = JSON.parse(readFileSync(join(cwd, "tsconfig.extra-unit-tests.json"), "utf8"));
const testFiles = (cfg.include ?? []).filter((f) => f.endsWith(".test.ts"));

const loaderCode = `
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from ${JSON.stringify(tsUrl)};

export async function load(url, context, nextLoad) {
  if (url.endsWith(".ts") && !url.includes("/node_modules/")) {
    const filePath = fileURLToPath(url);
    const source = readFileSync(filePath, "utf8");
    const { outputText } = ts.transpileModule(source, {
      fileName: filePath,
      compilerOptions: {
        module: ts.ModuleKind.ESNext,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
        sourceMap: false,
      },
    });
    return { format: "module", source: outputText, shortCircuit: true };
  }
  return nextLoad(url, context);
}
`;

const registerDataUrl = `data:text/javascript;base64,${Buffer.from(
  `import { register } from "node:module"; register(${JSON.stringify(
    `data:text/javascript;base64,${Buffer.from(loaderCode).toString("base64")}`
  )}, ${JSON.stringify(new URL("./package.json", `file://${cwd}/`).href)});`
).toString("base64")}`;

const result = spawnSync(
  process.execPath,
  ["--import", registerDataUrl, "--test", ...testFiles],
  { cwd, stdio: "inherit", env: process.env }
);

if (result.signal) {
  console.error(`[extra-unit-tests] failed via signal ${result.signal}`);
  process.exit(1);
}
if ((result.status ?? 1) !== 0) {
  console.error(`[extra-unit-tests] failed with exit code ${result.status ?? 1}`);
  process.exit(result.status ?? 1);
}
console.log(`[extra-unit-tests] passed (${testFiles.length} files)`);
