import { type Address, type SignatureBytes, type TransactionSendingSigner, address } from "@solana/kit";
import { describe, expect, test, vi } from "vitest";

import saved from "./__fixtures__/devnet-markets.json";
import { DEVNET_GENESIS_HASH, type MarketView, decodeMarket, tokenAccount } from "./pnp";
import { type TradeRpc, buy, redeem } from "./trade";

// Scenario M6-002-S3 on the page's side: a refused buy or redeem never reaches the wallet.
// The RPC is a stand-in that answers from a table; `send` is the wallet and is only ever a spy.
const now = saved.blockTime;
const settled = decodeMarket(address(saved.accounts[2]!.address), saved.accounts[2]!.data, now);
const open: MarketView = { ...settled, status: "open", winner: null, endTime: now + 3600 };
const trader = address("7cpXNzfCos2QGXavNLnmK5bnxoDfcAPQSHJmof9uwZvy");
const signer = { address: trader, signAndSendTransactions: vi.fn() } as unknown as TransactionSendingSigner;

/** A token account's data, base64, holding `amount` at byte 64. */
function tokenData(amount: bigint) {
  const bytes = new Uint8Array(165);
  new DataView(bytes.buffer).setBigUint64(64, amount, true);
  return btoa(String.fromCharCode(...bytes));
}

type Fake = { balances: Map<Address, bigint>; simulation: { err: unknown; logs: string[]; after?: bigint } };

function fakeRpc(f: Fake): TradeRpc {
  const answer = <T,>(value: T) => ({ send: async () => value });
  return {
    getGenesisHash: () => answer(DEVNET_GENESIS_HASH),
    getLatestBlockhash: () => answer({ value: { blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 100n } }),
    getAccountInfo: (a: Address) => {
      const amount = f.balances.get(a);
      return answer({ value: amount === undefined ? null : { data: [tokenData(amount), "base64"] } });
    },
    simulateTransaction: () =>
      answer({
        value: {
          err: f.simulation.err,
          logs: f.simulation.logs,
          accounts: f.simulation.after === undefined ? [] : [{ data: [tokenData(f.simulation.after), "base64"] }],
        },
      }),
  } as unknown as TradeRpc;
}

async function balances(m: MarketView, collateral: bigint, yes: bigint, no: bigint) {
  return new Map<Address, bigint>([
    [await tokenAccount(trader, m.collateralMint), collateral],
    [await tokenAccount(trader, m.yesMint), yes],
    [await tokenAccount(trader, m.noMint), no],
  ]);
}

describe("buy", () => {
  test("sends once when the checks and the simulation pass", async () => {
    const send = vi.fn(async () => new Uint8Array(64).fill(1) as SignatureBytes);
    const rpc = fakeRpc({ balances: await balances(open, 10_000_000n, 0n, 0n), simulation: { err: null, logs: [], after: 4_000_000n } });
    const r = await buy(rpc, signer, { market: open, side: "yes", amount: 4_000_000n, minTokensOut: 3_960_000n, nowSec: now, decimals: 6 }, send);
    expect(r.kind).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });

  test("refuses a market past its end time without simulating or signing", async () => {
    const send = vi.fn();
    const rpc = fakeRpc({ balances: await balances(open, 10_000_000n, 0n, 0n), simulation: { err: null, logs: [], after: 1n } });
    const simulate = vi.spyOn(rpc, "simulateTransaction");
    const r = await buy(rpc, signer, { market: open, side: "yes", amount: 1_000_000n, minTokensOut: 0n, nowSec: open.endTime, decimals: 6 }, send);
    expect(r).toEqual({ kind: "refused", reason: "This market has passed its end time. Nothing can be bought." });
    expect(simulate).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  test("refuses when the simulated tokens fall below the trader's floor", async () => {
    const send = vi.fn();
    const rpc = fakeRpc({ balances: await balances(open, 10_000_000n, 0n, 0n), simulation: { err: null, logs: [], after: 3_900_000n } });
    const r = await buy(rpc, signer, { market: open, side: "yes", amount: 4_000_000n, minTokensOut: 3_960_000n, nowSec: now, decimals: 6 }, send);
    expect(r).toMatchObject({ kind: "refused", reason: expect.stringContaining("gives 3.9 tokens, below your floor of 3.96") });
    expect(send).not.toHaveBeenCalled();
  });

  test("shows the program's own refusal from the simulation and does not sign", async () => {
    const send = vi.fn();
    const logs = [
      "Program log: AnchorError thrown in programs/pnp_protocol_solana/src/instructions/buy_v3_tokens.rs:184. Error Code: MarketEnded. Error Number: 6000. Error Message: Market has ended.",
    ];
    const rpc = fakeRpc({ balances: await balances(open, 10_000_000n, 0n, 0n), simulation: { err: { InstructionError: [1, { Custom: 6000 }] }, logs } });
    const r = await buy(rpc, signer, { market: open, side: "no", amount: 1_000_000n, minTokensOut: 0n, nowSec: now, decimals: 6 }, send);
    expect(r).toEqual({ kind: "refused", reason: "The program refused it: Market has ended." });
    expect(send).not.toHaveBeenCalled();
  });

  test("refuses more than the wallet holds", async () => {
    const send = vi.fn();
    const rpc = fakeRpc({ balances: await balances(open, 1_000_000n, 0n, 0n), simulation: { err: null, logs: [], after: 0n } });
    const r = await buy(rpc, signer, { market: open, side: "yes", amount: 2_000_000n, minTokensOut: 0n, nowSec: now, decimals: 6 }, send);
    expect(r).toMatchObject({ kind: "refused", reason: expect.stringContaining("does not hold") });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("redeem", () => {
  test("refuses before settlement", async () => {
    const send = vi.fn();
    const rpc = fakeRpc({ balances: await balances(open, 0n, 4_000_000n, 0n), simulation: { err: null, logs: [] } });
    const r = await redeem(rpc, signer, open, send);
    expect(r).toMatchObject({ kind: "refused", reason: expect.stringContaining("not settled") });
    expect(send).not.toHaveBeenCalled();
  });

  test("refuses a wallet that holds only the losing side", async () => {
    const send = vi.fn();
    expect(settled.winner).toBe("yes");
    const rpc = fakeRpc({ balances: await balances(settled, 0n, 0n, 6_000_000n), simulation: { err: null, logs: [] } });
    const r = await redeem(rpc, signer, settled, send);
    expect(r).toEqual({ kind: "refused", reason: "The winning side is YES and this wallet holds none of its tokens." });
    expect(send).not.toHaveBeenCalled();
  });

  test("sends once for the winning side", async () => {
    const send = vi.fn(async () => new Uint8Array(64).fill(2) as SignatureBytes);
    const rpc = fakeRpc({ balances: await balances(settled, 0n, 4_000_000n, 0n), simulation: { err: null, logs: [] } });
    expect((await redeem(rpc, signer, settled, send)).kind).toBe("sent");
    expect(send).toHaveBeenCalledTimes(1);
  });
});
