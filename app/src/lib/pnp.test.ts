import { type Instruction, AccountRole, address, createNoopSigner } from "@solana/kit";
import { describe, expect, test } from "vitest";

import reference from "./__fixtures__/reference.json";
import {
  buildBuy,
  buildCreateMarket,
  buildRedeem,
  buildSetEndTime,
  buildSettle,
  checkBuy,
  checkFloor,
  checkRedeem,
  decodeMarket,
  findMarketPda,
  type MarketView,
} from "./pnp";

// reference.json was built by PNP's own SDK (pnp-core 0.1.0) against devnet and saved; see
// docs/evidence/M6-002/reference/capture.ts. Each builder here must produce the same instruction.
const user = createNoopSigner(address(reference.user));
const capturedAt = Date.parse(reference.capturedAt) / 1000;
const market16 = decodeMarket(
  address(reference.accounts.market!.address),
  reference.accounts.market!.data,
  capturedAt,
);

type Ref = { programAddress: string; accounts: { address: string; signer: boolean; writable: boolean }[]; data: string };
const shape = (ix: Instruction) => ({
  programAddress: ix.programAddress,
  accounts: (ix.accounts ?? []).map((a) => ({
    address: a.address,
    signer: a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER,
    writable: a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER,
  })),
  data: Buffer.from(ix.data ?? []).toString("base64"),
});
const expectSame = (ix: Instruction, ref: Ref) => expect(shape(ix)).toEqual(ref);

describe("market accounts", () => {
  test("decode the saved devnet market as PNP's SDK decoded it", () => {
    const d = reference.decodedMarket;
    expect(market16).toMatchObject({
      id: BigInt(d.id),
      question: d.question,
      status: "ended",
      endTime: d.endTime,
      yesPot: BigInt(d.yesPot),
      noPot: BigInt(d.noPot),
      impliedYes: d.impliedYesProbability,
      impliedNo: d.impliedNoProbability,
      winner: d.winner,
      creator: d.creator,
      collateralMint: d.collateralMint,
      yesMint: d.yesMint,
      noMint: d.noMint,
    });
  });

  test("the market address is the program address derived from its id", async () => {
    expect(await findMarketPda(16n)).toBe(reference.accounts.market!.address);
  });

  test("status follows the clock: open before the end time, ended from it", () => {
    const { data, address: a } = reference.accounts.market!;
    expect(decodeMarket(address(a), data, market16.endTime - 1).status).toBe("open");
    expect(decodeMarket(address(a), data, market16.endTime).status).toBe("ended");
  });
});

describe("instructions match PNP's SDK", () => {
  const ix = reference.instructions;

  test("create a market with its own settler", async () => {
    const c = ix.createMarketV3;
    expectSame(
      await buildCreateMarket({
        payer: user,
        marketId: BigInt(c.nextMarketId),
        question: c.args.question,
        collateralMint: address(c.collateralMint),
        initialAmount: BigInt(c.args.initialAmount),
        side: "yes",
        endTime: BigInt(c.args.endTime),
        oracle: address(c.args.oracle),
        // pnp-core's defaults; the program refuses a cap below the initial amount (see the devnet run).
        creatorSideCap: 0n,
        maxPotRatio: 0,
      }),
      c.ix,
    );
  });

  test("buy", async () => {
    const b = ix.buyV3Tokens;
    expectSame(
      await buildBuy({ buyer: user, market: market16, side: "no", amount: BigInt(b.args.amount), minTokensOut: BigInt(b.args.minTokensOut) }),
      b.ix,
    );
  });

  test("set the end time and settle, on a market without an extension", async () => {
    expectSame(
      await buildSetEndTime({ authority: user, marketId: 16n, endTime: BigInt(ix.setMarketEndTimeV3.args.endTime), hasExtension: false }),
      ix.setMarketEndTimeV3.ix,
    );
    expectSame(await buildSettle({ settler: user, marketId: 16n, winner: "yes", hasExtension: false }), ix.settleMarketV3.ix);
  });

  test("redeem", async () => {
    expectSame(await buildRedeem({ redeemer: user, market: market16 }), ix.redeemV3Position.ix);
  });
});

describe("checks before the wallet is asked to sign", () => {
  const open: MarketView = { ...market16, status: "open", endTime: 2_000_000_000 };
  const now = 1_900_000_000;

  test("a buy on an open market within the wallet's balance passes", () => {
    expect(checkBuy(open, now, 5n, 10n)).toEqual({ ok: true });
  });

  test("a buy at or after the end time is refused, and says why", () => {
    const r = checkBuy(open, open.endTime, 5n, 10n);
    expect(r).toEqual({ ok: false, reason: "This market has passed its end time. Nothing can be bought." });
  });

  test("a buy on a settled market is refused", () => {
    expect(checkBuy({ ...open, status: "settled", winner: "yes" }, now, 5n, 10n).ok).toBe(false);
  });

  test("a buy above the wallet's collateral is refused", () => {
    expect(checkBuy(open, now, 11n, 10n)).toMatchObject({ ok: false, reason: expect.stringContaining("does not hold") });
  });

  test("a gated market is refused", () => {
    expect(checkBuy({ ...open, id: 79n }, now, 5n, 10n).ok).toBe(false);
  });

  test("a buy whose simulated tokens fall below the floor is refused", () => {
    expect(checkFloor(2_999_999n, 3_000_000n, 6)).toEqual({
      ok: false,
      reason: "At the current pots this buy gives 2.999999 tokens, below your floor of 3. Nothing was sent.",
    });
    expect(checkFloor(3_000_000n, 3_000_000n, 6)).toEqual({ ok: true });
  });

  test("redeem: refused before settlement, refused for the losing side, allowed for the winner", () => {
    expect(checkRedeem(open, 5n, 0n)).toMatchObject({ ok: false, reason: expect.stringContaining("not settled") });
    const settled: MarketView = { ...open, status: "settled", winner: "yes" };
    expect(checkRedeem(settled, 0n, 7n)).toMatchObject({ ok: false, reason: expect.stringContaining("holds none") });
    expect(checkRedeem(settled, 3n, 0n)).toEqual({ ok: true });
  });
});
