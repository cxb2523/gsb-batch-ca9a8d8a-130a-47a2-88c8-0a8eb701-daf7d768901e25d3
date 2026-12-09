/**
 * Node-side runner: loads the engine into a VM context, injects the test API,
 * and executes the in-VM test bodies from level-switch-tests.vm.js.
 *
 * No external test framework and no node_modules: a plain assert-based harness
 * that exits non-zero on any failure.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");
const { loadEngine } = require("./engine-harness");
const { makeLevelData, makeGameplayData } = require("./fake-level");
const stub = require("./browser-stub");

const results = [];
function runTest(name, fn) {
  return Promise.resolve()
    .then(() => fn())
    .then(() => {
      results.push({ name, pass: true });
      console.log("  PASS  " + name);
    })
    .catch((error) => {
      results.push({ name, pass: false, error });
      console.log("  FAIL  " + name + "\n        " + error.message);
    });
}

async function main() {
  const ctx = loadEngine();
  const { infoDefinitions, states } = makeGameplayData();

  const api = {
    assert,
    makeLevelData,
    infoDefinitions,
    states,
    stub,
    tests: [],
  };
  ctx.__api__ = api;

  const source = fs.readFileSync(
    path.join(__dirname, "level-switch-tests.vm.js"),
    "utf8",
  );
  // Introduce `api` as a lexical binding in the context's global scope.
  vm.runInContext("var api = globalThis.__api__;", ctx);
  vm.runInContext(source, ctx, { filename: "level-switch-tests.vm.js" });

  for (const [name, fn] of api.tests) {
    await runTest(name, fn);
  }

  const failed = results.filter((r) => !r.pass);
  console.log(
    "\n" + (results.length - failed.length) + "/" + results.length + " tests passed",
  );
  if (failed.length) {
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error("Test harness crashed:", error);
  process.exit(1);
});
