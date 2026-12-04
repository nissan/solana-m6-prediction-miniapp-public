// Generates the Kit client for PNP Exchange's parimutuel (V3) program from its Anchor IDL.
//
//   pnpm run generate
//
// The IDL is idl/pnp_protocol_solana.json, taken unchanged from the pnp-core 0.1.0 package
// (see idl/SOURCE.md). Only the instructions and accounts this app uses are kept, so the
// generated code stays small; everything else in the program is left out. CI runs this and
// fails if the committed output differs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { rootNodeFromAnchor } from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import { createFromRoot } from "codama";

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, "..");

const INSTRUCTIONS = new Set([
  "create_market_v3",
  "buy_v3_tokens",
  "set_market_end_time_v3",
  "settle_market_v3",
  "redeem_v3_position",
]);
const ACCOUNTS = new Set(["GlobalConfig", "MarketV3", "MarketV3Extension"]);

const idl = JSON.parse(readFileSync(join(app, "idl/pnp_protocol_solana.json"), "utf8"));

// Keep every type the kept instructions and accounts refer to, and nothing else.
const typesByName = new Map(idl.types.map((t) => [t.name, t]));
const keep = new Set();
const walk = (node) => {
  if (Array.isArray(node)) return node.forEach(walk);
  if (!node || typeof node !== "object") return;
  if (node.defined) {
    const name = typeof node.defined === "string" ? node.defined : node.defined.name;
    if (!keep.has(name) && typesByName.has(name)) {
      keep.add(name);
      walk(typesByName.get(name));
    }
  }
  Object.values(node).forEach(walk);
};
const instructions = idl.instructions.filter((i) => INSTRUCTIONS.has(i.name));
const accounts = idl.accounts.filter((a) => ACCOUNTS.has(a.name));
if (instructions.length !== INSTRUCTIONS.size || accounts.length !== ACCOUNTS.size) {
  throw new Error("The IDL is missing an instruction or account this app needs.");
}
walk(instructions);
for (const name of ACCOUNTS) {
  keep.add(name);
  walk(typesByName.get(name));
}

const pruned = {
  ...idl,
  instructions,
  accounts,
  events: [],
  types: idl.types.filter((t) => keep.has(t.name)),
};

const codama = createFromRoot(rootNodeFromAnchor(pruned));
await codama.accept(
  renderVisitor(app, {
    generatedFolder: "src/generated/pnp",
    deleteFolderBeforeRendering: true,
    formatCode: true,
    syncPackageJson: false,
  }),
);
console.log(`Generated src/generated/pnp: ${instructions.length} instructions, ${accounts.length} accounts, ${pruned.types.length} types.`);
