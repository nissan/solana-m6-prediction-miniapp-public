// What happens when the trader presses Buy or Redeem. Every refusal here happens before the wallet
// is asked to sign anything: the page's own checks first, then a simulation of the exact transaction,
// whose program error is shown as the reason if the program would refuse it.
import {
  type Address,
  type Base64EncodedWireTransaction,
  type GetAccountInfoApi,
  type GetGenesisHashApi,
  type GetLatestBlockhashApi,
  type Instruction,
  type Rpc,
  type SimulateTransactionApi,
  type TransactionSendingSigner,
  appendTransactionMessageInstructions,
  compileTransaction,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signAndSendTransactionMessageWithSigners,
} from "@solana/kit";
import { getSetComputeUnitLimitInstruction } from "@solana-program/compute-budget";

import {
  type Check,
  DEVNET_GENESIS_HASH,
  type MarketView,
  type Side,
  buildBuy,
  buildRedeem,
  checkBuy,
  checkFloor,
  checkRedeem,
  tokenAccount,
} from "./pnp";

export type TradeRpc = Rpc<GetAccountInfoApi & GetGenesisHashApi & GetLatestBlockhashApi & SimulateTransactionApi>;
export type Outcome = { kind: "sent"; signature: string } | { kind: "refused"; reason: string };

export async function tokenBalance(rpc: Rpc<GetAccountInfoApi>, owner: Address, mint: Address): Promise<bigint> {
  const info = await rpc.getAccountInfo(await tokenAccount(owner, mint), { encoding: "base64", commitment: "confirmed" }).send();
  if (!info.value) return 0n;
  return readAmount(info.value.data[0]);
}

/** An SPL token account holds its amount as a little-endian u64 at byte 64. */
const readAmount = (base64: string) => new DataView(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer).getBigUint64(64, true);

async function transaction(rpc: TradeRpc, signer: TransactionSendingSigner, instructions: Instruction[]) {
  const { value: blockhash } = await rpc.getLatestBlockhash({ commitment: "confirmed" }).send();
  return pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayerSigner(signer, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
    (m) => appendTransactionMessageInstructions([getSetComputeUnitLimitInstruction({ units: 300_000 }), ...instructions], m),
  );
}

type Simulation = { refusal: string | null; watched: bigint | null };

/** Simulate the transaction unsigned and read one token account as it would be afterwards. */
async function simulate(
  rpc: TradeRpc,
  signer: TransactionSendingSigner,
  instructions: Instruction[],
  watch?: Address,
): Promise<Simulation> {
  const message = await transaction(rpc, signer, instructions);
  const wire = getBase64EncodedWireTransaction(compileTransaction(message)) as Base64EncodedWireTransaction;
  const base = { encoding: "base64", sigVerify: false, replaceRecentBlockhash: true, commitment: "confirmed" } as const;
  const { value } = await rpc
    .simulateTransaction(wire, { ...base, accounts: { addresses: watch ? [watch] : [], encoding: "base64" } })
    .send();
  if (value.err) {
    const line = (value.logs ?? []).find((l) => l.includes("Error Message:"));
    const reason = line
      ? `The program refused it: ${line.split("Error Message:")[1]!.trim()}`
      : `The program refused it (${JSON.stringify(value.err, (_k, v) => (typeof v === "bigint" ? v.toString() : v))}).`;
    return { refusal: reason, watched: null };
  }
  const account = value.accounts[0];
  return { refusal: null, watched: account ? readAmount(account.data[0]) : null };
}

async function assertDevnet(rpc: TradeRpc) {
  const genesis = await rpc.getGenesisHash().send();
  if (genesis !== DEVNET_GENESIS_HASH) throw new Error("The RPC is not devnet. Nothing was signed.");
}

const refuse = (c: Check): Outcome | null => (c.ok ? null : { kind: "refused", reason: c.reason });

/** What a buy of `amount` would give at the current pots, without the wallet signing anything. */
export async function quoteBuy(rpc: TradeRpc, signer: TransactionSendingSigner, market: MarketView, side: Side, amount: bigint) {
  const mint = side === "yes" ? market.yesMint : market.noMint;
  const before = await tokenBalance(rpc, signer.address, mint);
  const sim = await simulate(
    rpc,
    signer,
    [await buildBuy({ buyer: signer, market, side, amount, minTokensOut: 0n })],
    await tokenAccount(signer.address, mint),
  );
  if (sim.refusal) return { refusal: sim.refusal, tokensOut: null };
  return { refusal: null, tokensOut: (sim.watched ?? before) - before };
}

export async function buy(
  rpc: TradeRpc,
  signer: TransactionSendingSigner,
  p: { market: MarketView; side: Side; amount: bigint; minTokensOut: bigint; nowSec: number; decimals: number },
  send = signAndSendTransactionMessageWithSigners,
): Promise<Outcome> {
  const collateral = await tokenBalance(rpc, signer.address, p.market.collateralMint);
  const early = refuse(checkBuy(p.market, p.nowSec, p.amount, collateral));
  if (early) return early;
  await assertDevnet(rpc);
  const quote = await quoteBuy(rpc, signer, p.market, p.side, p.amount);
  if (quote.refusal !== null) return { kind: "refused", reason: quote.refusal };
  const low = refuse(checkFloor(quote.tokensOut, p.minTokensOut, p.decimals));
  if (low) return low;
  const message = await transaction(rpc, signer, [
    await buildBuy({ buyer: signer, market: p.market, side: p.side, amount: p.amount, minTokensOut: p.minTokensOut }),
  ]);
  return { kind: "sent", signature: getBase58Decoder().decode(await send(message)) };
}

export async function redeem(
  rpc: TradeRpc,
  signer: TransactionSendingSigner,
  market: MarketView,
  send = signAndSendTransactionMessageWithSigners,
): Promise<Outcome> {
  const [yes, no] = await Promise.all([
    tokenBalance(rpc, signer.address, market.yesMint),
    tokenBalance(rpc, signer.address, market.noMint),
  ]);
  const early = refuse(checkRedeem(market, yes, no));
  if (early) return early;
  await assertDevnet(rpc);
  const instructions = [await buildRedeem({ redeemer: signer, market })];
  const sim = await simulate(rpc, signer, instructions);
  if (sim.refusal) return { kind: "refused", reason: sim.refusal };
  return { kind: "sent", signature: getBase58Decoder().decode(await send(await transaction(rpc, signer, instructions))) };
}
