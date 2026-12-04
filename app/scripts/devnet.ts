// Devnet runs for M6-002. Never mainnet: every command checks the RPC's genesis hash first.
//
//   DEVNET_PAYER_KEYPAIR=/path/to/payer.json pnpm run devnet reproduce
//   DEVNET_PAYER_KEYPAIR=/path/to/payer.json pnpm run devnet browser-market --owner <devnet wallet address>
//   DEVNET_PAYER_KEYPAIR=/path/to/payer.json pnpm run devnet settle --market <id> --winner yes|no
//
// `reproduce` is scenario M6-002-S4: a test mint, a market with the deed's own settler, two
// throwaway traders on opposite sides, settlement, the winner's redemption and the program refusing
// what it should refuse (scenario S3, shown by signed simulations that change nothing).
// `browser-market` opens a market for the owner to try from his wallet (S2) and sends his wallet
// test collateral; `settle` settles it afterwards with the settler key it saved.
//
// The payer keypair is read by path and never printed. Spend is capped (D-16): the script stops
// before any send that would take the payer's spend for this run past CAP_LAMPORTS.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import {
  type Address,
  type Instruction,
  type KeyPairSigner,
  type TransactionSigner,
  address,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  type RpcTransport,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  TOKEN_PROGRAM_ADDRESS,
  getBurnInstruction,
  getCloseAccountInstruction,
  getCreateAssociatedTokenIdempotentInstruction,
  getInitializeMint2Instruction,
  getMintSize,
  getMintToInstruction,
} from "@solana-program/token";

import { fetchGlobalConfig, findGlobalConfigPda } from "../src/generated/pnp";
import {
  DEVNET_GENESIS_HASH,
  DEVNET_RPC_URL,
  type MarketView,
  P2P_ADMIN,
  type Side,
  buildBuy,
  buildCreateMarket,
  buildRedeem,
  buildSetEndTime,
  buildSettle,
  decodeMarket,
  findMarketPda,
  tokenAccount,
} from "../src/lib/pnp";

const CAP_LAMPORTS = 100_000_000n; // 0.1 SOL, the owner's cap for M6-002 (D-16)
const DECIMALS = 6;
const units = (n: number) => BigInt(Math.round(n * 10 ** DECIMALS));
const explorer = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;

const rpcUrl = process.env.SOLANA_RPC_URL ?? DEVNET_RPC_URL;
// The public devnet RPC answers bursts with 429. A request it refused that way never reached the
// cluster, so asking again is safe; a transaction is still sent once only (see `send`).
const transport = createDefaultRpcTransport({ url: rpcUrl });
const patientTransport: RpcTransport = async (config) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await transport(config);
    } catch (e) {
      if (attempt >= 8 || !String(e instanceof Error ? e.message : e).includes("429")) throw e;
      await sleep(1000 * attempt);
    }
  }
};
const rpc = createSolanaRpcFromTransport(patientTransport);

const log = (...a: unknown[]) => console.log(...a);

async function loadPayer(): Promise<KeyPairSigner> {
  const path = process.env.DEVNET_PAYER_KEYPAIR;
  if (!path) throw new Error("Set DEVNET_PAYER_KEYPAIR to the shared devnet payer's keypair file.");
  return createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(path, "utf8"))));
}

let payer: KeyPairSigner;
let startLamports = 0n;
const balance = async (a: Address) => (await rpc.getBalance(a, { commitment: "finalized" }).send()).value;

async function tokenBalance(owner: Address, mint: Address): Promise<bigint> {
  const ata = await tokenAccount(owner, mint);
  const info = await rpc.getAccountInfo(ata, { encoding: "base64", commitment: "finalized" }).send();
  if (!info.value) return 0n;
  return Buffer.from(info.value.data[0], "base64").readBigUInt64LE(64);
}

async function message(instructions: Instruction[], feePayer: TransactionSigner) {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(feePayer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 400_000 }), ...instructions], m),
  );
}

/** Simulate, signed, and fail loudly if the program refuses. Then send, print, and wait for finalized. */
async function send(label: string, instructions: Instruction[]): Promise<string> {
  const spent = startLamports - (await balance(payer.address));
  if (spent > CAP_LAMPORTS - 10_000_000n) {
    throw new Error(`Stopping before "${label}": ${spent} lamports spent, within 0.01 SOL of the cap.`);
  }
  const signed = await signTransactionMessageWithSigners(await message(instructions, payer));
  const sim = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", sigVerify: true, commitment: "confirmed" })
    .send();
  if (sim.value.err) {
    log((sim.value.logs ?? []).slice(-6).join("\n"));
    throw new Error(`"${label}" would fail: ${JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
  }
  const sig = getSignatureFromTransaction(signed);
  log(`→ ${label}\n  signature ${sig}\n  ${explorer(sig)}`);
  // Sent once. If anything after this fails, the signature above is what to look up; never resend blindly.
  await rpc.sendTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", skipPreflight: true }).send();
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    const [status] = (await rpc.getSignatureStatuses([sig]).send()).value;
    if (status?.err) throw new Error(`"${label}" failed on-chain: ${JSON.stringify(status.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}`);
    if (status?.confirmationStatus === "finalized") {
      log("  finalized");
      return sig;
    }
  }
  throw new Error(`"${label}" not finalized after three minutes; look up ${sig} before doing anything else.`);
}

/** A refusal shown without sending: a signed simulation that must fail. Reports the program's error. */
async function refused(label: string, instructions: Instruction[], expected: RegExp): Promise<string> {
  const signed = await signTransactionMessageWithSigners(await message(instructions, payer));
  const sim = await rpc
    .simulateTransaction(getBase64EncodedWireTransaction(signed), { encoding: "base64", sigVerify: true, commitment: "confirmed" })
    .send();
  if (!sim.value.err) throw new Error(`"${label}" was expected to be refused and was not.`);
  const programLine =
    (sim.value.logs ?? []).find((l) => /AnchorError|Error Message|custom program error|failed:/.test(l)) ?? "(no program log)";
  // A refusal for some other reason (a missing account, no SOL for rent) proves nothing about the rule.
  if (!expected.test(programLine)) throw new Error(`"${label}" was refused for another reason: ${programLine}`);
  const err = JSON.stringify(sim.value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  log(`✗ refused, as expected: ${label}\n  error ${err}\n  log   ${programLine.trim()}`);
  await sleep(500);
  return programLine;
}

async function checkDevnet() {
  const genesis = await rpc.getGenesisHash().send();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error(`Refusing to run: genesis ${genesis} is not devnet's.`);
  log(`RPC ${rpcUrl}, genesis ${genesis} (devnet)`);
}

async function createTestMint(): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = BigInt(getMintSize());
  const rent = await rpc.getMinimumBalanceForRentExemption(space).send();
  await send("create the test collateral mint", [
    getCreateAccountInstruction({ payer, newAccount: mint, lamports: rent, space, programAddress: TOKEN_PROGRAM_ADDRESS }),
    getInitializeMint2Instruction({ mint: mint.address, decimals: DECIMALS, mintAuthority: payer.address }),
  ]);
  log(`  test mint ${mint.address} (${DECIMALS} decimals, mint authority: the payer; not a real stablecoin)`);
  return mint.address;
}

async function fund(owners: Address[], mint: Address, amount: bigint) {
  const ixs: Instruction[] = [];
  for (const owner of owners) {
    const ata = await tokenAccount(owner, mint);
    ixs.push(getCreateAssociatedTokenIdempotentInstruction({ payer, owner, mint, ata }));
    ixs.push(getMintToInstruction({ mint, token: ata, mintAuthority: payer, amount }));
  }
  await send(`mint ${Number(amount) / 10 ** DECIMALS} test tokens to ${owners.length} wallet(s)`, ixs);
}

/** The program pays part of each redemption fee to its fixed admin's token account for the collateral. */
async function openFeeAccount(mint: Address) {
  const ata = await tokenAccount(P2P_ADMIN, mint);
  await send("open the program admin's fee account for the test mint", [
    getCreateAssociatedTokenIdempotentInstruction({ payer, owner: P2P_ADMIN, mint, ata }),
  ]);
}

/** The payer creates the buyer's outcome-token accounts, so a trader needs no SOL of its own. */
async function openTokenAccounts(owner: Address, market: MarketView) {
  const ixs: Instruction[] = [];
  for (const mint of [market.yesMint, market.noMint]) {
    ixs.push(getCreateAssociatedTokenIdempotentInstruction({ payer, owner, mint, ata: await tokenAccount(owner, mint) }));
  }
  return ixs;
}

async function readMarket(id: bigint): Promise<MarketView> {
  const addr = await findMarketPda(id);
  const info = await rpc.getAccountInfo(addr, { encoding: "base64", commitment: "finalized" }).send();
  if (!info.value) throw new Error(`Market ${id} not found`);
  const slot = await rpc.getSlot({ commitment: "finalized" }).send();
  const now = Number((await rpc.getBlockTime(slot).send()) ?? BigInt(Math.floor(Date.now() / 1000)));
  return decodeMarket(addr, info.value.data[0], now);
}

const show = (m: MarketView) =>
  log(
    `  market ${m.id} ${m.address}: ${m.status}, YES pot ${Number(m.yesPot) / 1e6}, NO pot ${Number(m.noPot) / 1e6}, ` +
      `implied YES ${(m.impliedYes * 100).toFixed(1)}%, winner ${m.winner ?? "none"}`,
  );

async function createMarket(question: string, mint: Address, settler: Address, endTime: bigint, seed: bigint) {
  const cfgAddr = (await findGlobalConfigPda())[0];
  const marketId = (await fetchGlobalConfig(rpc, cfgAddr, { commitment: "finalized" })).data.globalId;
  await send(`create market ${marketId}, the payer seeding YES with ${Number(seed) / 1e6}`, [
    await buildCreateMarket({
      payer, marketId, question, collateralMint: mint, initialAmount: seed, side: "yes", endTime, oracle: settler,
      creatorSideCap: seed * 100n, // pnp-core passes 0 here by default, which the program refuses
      maxPotRatio: 1_000_000, // up to 100:1 between the pots, as PNP's own devnet markets use
    }),
  ]);
  return marketId;
}

async function reproduce() {
  const settler = await generateKeyPairSigner();
  const alice = await generateKeyPairSigner();
  const bob = await generateKeyPairSigner();
  log(`settler ${settler.address}\nalice   ${alice.address} (buys YES)\nbob     ${bob.address} (buys NO)\nAll three are throwaway keys made for this run; none holds SOL.`);

  const mint = await createTestMint();
  await fund([payer.address, alice.address, bob.address], mint, units(20));
  await openFeeAccount(mint);

  const now = BigInt(Math.floor(Date.now() / 1000));
  const id = await createMarket(`Deed 11 reproduction ${new Date().toISOString().slice(0, 16)}Z`, mint, settler.address, now + 3600n, units(5));
  let m = await readMarket(id);
  show(m);

  const aliceIxs = [...(await openTokenAccounts(alice.address, m)), await buildBuy({ buyer: alice, market: m, side: "yes", amount: units(4), minTokensOut: 0n })];
  await send("alice buys YES with 4", aliceIxs);
  await send("bob buys NO with 6", [
    ...(await openTokenAccounts(bob.address, m)),
    await buildBuy({ buyer: bob, market: m, side: "no", amount: units(6), minTokensOut: 0n }),
  ]);
  m = await readMarket(id);
  show(m);
  const aliceYes = await tokenBalance(alice.address, m.yesMint);
  const bobNo = await tokenBalance(bob.address, m.noMint);
  log(`  alice holds ${aliceYes} YES units, bob holds ${bobNo} NO units`);

  log("\nRefusals while the market is open (signed simulations; nothing is sent):");
  const aliceCollateralBefore = await tokenBalance(alice.address, mint);
  await refused("a buy with a floor of 1,000 tokens for 1 unit of collateral", [
    await buildBuy({ buyer: alice, market: m, side: "yes", amount: units(1), minTokensOut: units(1000) }),
  ], /Error Code: Slippage\./);
  await refused("a redeem before the market is settled", [await buildRedeem({ redeemer: alice, market: m })], /Error Code: MarketNotResolved\./);
  const unchanged = (await tokenBalance(alice.address, mint)) === aliceCollateralBefore;
  log(`  alice's collateral unchanged after both: ${unchanged}`);
  if (!unchanged) throw new Error("a refused simulation changed a balance");

  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const chainNow = (await rpc.getBlockTime(slot).send()) ?? now;
  await send("the settler moves the end time to now", [
    await buildSetEndTime({ authority: settler, marketId: id, endTime: BigInt(chainNow) - 5n, hasExtension: true }),
  ]);
  m = await readMarket(id);
  show(m);
  log("\nRefusal after the end time:");
  await refused("a buy after the end time", [await buildBuy({ buyer: bob, market: m, side: "no", amount: units(1), minTokensOut: 0n })], /Error Code: MarketEnded\./);

  await send("the settler settles the market: YES wins", [await buildSettle({ settler, marketId: id, winner: "yes", hasExtension: true })]);
  m = await readMarket(id);
  show(m);

  log("\nRefusal of the losing side:");
  await refused("bob redeems his NO tokens", [await buildRedeem({ redeemer: bob, market: m })], /Error Code: NoWinningTokens\./);

  const aliceBefore = await tokenBalance(alice.address, mint);
  await send("alice redeems her YES tokens", [await buildRedeem({ redeemer: alice, market: m })]);
  const aliceAfter = await tokenBalance(alice.address, mint);
  log(`  alice's collateral: ${Number(aliceBefore) / 1e6} → ${Number(aliceAfter) / 1e6} (+${Number(aliceAfter - aliceBefore) / 1e6})`);
  log(`  alice's YES units after redeem: ${await tokenBalance(alice.address, m.yesMint)}`);

  // Give back the rent of the throwaway traders' token accounts to the payer.
  const closes: Instruction[] = [];
  for (const [owner, mints] of [[alice, [m.yesMint, m.noMint, mint]], [bob, [m.yesMint, m.noMint, mint]]] as const) {
    for (const mt of mints) {
      const ata = await tokenAccount(owner.address, mt);
      const amt = await tokenBalance(owner.address, mt);
      if (amt > 0n) closes.push(getBurnInstruction({ account: ata, mint: mt, authority: owner, amount: amt }));
      closes.push(getCloseAccountInstruction({ account: ata, destination: payer.address, owner }));
    }
  }
  await send("close the traders' token accounts, rent back to the payer", closes);
  return id;
}

const settlerDir = join(homedir(), ".config", "solana-m6", "settlers");

async function browserMarket(owner: Address) {
  const settler = await generateKeyPairSigner(true);
  const mint = await createTestMint();
  await fund([payer.address, owner], mint, units(25));
  await openFeeAccount(mint);
  const end = BigInt(Math.floor(Date.now() / 1000)) + 6n * 3600n;
  const id = await createMarket("Deed 11 browser market: will YES win?", mint, settler.address, end, units(5));
  const bytes = new Uint8Array(await crypto.subtle.exportKey("pkcs8", settler.keyPair.privateKey)).slice(-32);
  const pub = new Uint8Array(await crypto.subtle.exportKey("raw", settler.keyPair.publicKey));
  mkdirSync(settlerDir, { recursive: true, mode: 0o700 });
  const file = join(settlerDir, `${id}.json`);
  writeFileSync(file, JSON.stringify([...bytes, ...pub]), { mode: 0o600 });
  log(`  settler key for market ${id} saved outside the repository (${file.replace(homedir(), "~")}); it is a throwaway devnet key.`);
  show(await readMarket(id));
}

async function settle(id: bigint, winner: Side) {
  const settler = await createKeyPairSignerFromBytes(new Uint8Array(JSON.parse(readFileSync(join(settlerDir, `${id}.json`), "utf8"))));
  const slot = await rpc.getSlot({ commitment: "confirmed" }).send();
  const chainNow = (await rpc.getBlockTime(slot).send()) ?? BigInt(Math.floor(Date.now() / 1000));
  const m = await readMarket(id);
  if (m.status === "open") {
    await send("the settler moves the end time to now", [await buildSetEndTime({ authority: settler, marketId: id, endTime: BigInt(chainNow) - 5n, hasExtension: true })]);
  }
  await send(`the settler settles market ${id}: ${winner.toUpperCase()} wins`, [await buildSettle({ settler, marketId: id, winner, hasExtension: true })]);
  show(await readMarket(id));
}

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const command = process.argv[2];
  await checkDevnet();
  payer = await loadPayer();
  startLamports = await balance(payer.address);
  log(`payer balance before: ${Number(startLamports) / 1e9} SOL (cap for M6-002: ${Number(CAP_LAMPORTS) / 1e9} SOL)\n`);
  try {
    if (command === "reproduce") await reproduce();
    else if (command === "browser-market") await browserMarket(address(arg("owner") ?? ""));
    else if (command === "settle") await settle(BigInt(arg("market") ?? ""), (arg("winner") ?? "") as Side);
    else throw new Error("Usage: devnet reproduce | browser-market --owner ADDRESS | settle --market ID --winner yes|no");
  } finally {
    const end = await balance(payer.address);
    log(`\npayer balance after: ${Number(end) / 1e9} SOL; this run spent ${Number(startLamports - end) / 1e9} SOL`);
  }
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  },
);
