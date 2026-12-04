// PNP Exchange's parimutuel (V3) markets, read and written with @solana/kit.
//
// The instruction builders and account decoders in ../generated/pnp come from the program's IDL
// (scripts/generate-client.mjs). This file adds what the IDL does not say: the market PDAs seeded by
// id, the reserve vault and token accounts, the fee recipient the program fixes, how a market's
// status and odds are read, and the checks the page makes before it asks a wallet to sign.
import {
  type Address,
  type Base58EncodedBytes,
  type Base64EncodedDataResponse,
  type GetProgramAccountsApi,
  type Instruction,
  type Rpc,
  type TransactionSigner,
  address,
  getBase58Decoder,
  getBase64Encoder,
  getProgramDerivedAddress,
  getUtf8Encoder,
  getU64Encoder,
} from "@solana/kit";
import { findAssociatedTokenPda } from "@solana-program/token";

import { formatUnits } from "./format";

import {
  MARKET_V3_DISCRIMINATOR,
  type MarketV3,
  PNP_PROTOCOL_SOLANA_PROGRAM_ADDRESS,
  TokenSide,
  WinningToken,
  findCreatorFeeTreasuryPda,
  findGlobalConfigPda,
  getBuyV3TokensInstruction,
  getCreateMarketV3Instruction,
  getMarketV3Decoder,
  getRedeemV3PositionInstruction,
  getSetMarketEndTimeV3Instruction,
  getSettleMarketV3Instruction,
} from "../generated/pnp";

export const PNP_PROGRAM: Address = PNP_PROTOCOL_SOLANA_PROGRAM_ADDRESS;
export const DEVNET_GENESIS_HASH = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
export const DEVNET_RPC_URL = "https://api.devnet.solana.com";
export const TOKEN_PROGRAM: Address = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
/** The program sends 40% of the 2% redemption fee here and checks the key on-chain. */
export const P2P_ADMIN: Address = address("9joX7eXbU5N9t3ksw5Aj5mdoPvcjVcVvkzdiestDqbwf");
/**
 * From market id 79 the program gates the side opposite the creator's and wants a gate account.
 * This app builds for markets below it only (the devnet counter was 27 on 4 December 2026).
 */
export const NEW_RULES_FROM_MARKET_ID = 79n;

export type Side = "yes" | "no";
export type MarketStatus = "open" | "ended" | "settled";

export type MarketView = {
  address: Address;
  id: bigint;
  question: string;
  status: MarketStatus;
  endTime: number;
  yesPot: bigint;
  noPot: bigint;
  /** Share of the pooled collateral on each side, 0 to 1. Zero for both when nothing is pooled. */
  impliedYes: number;
  impliedNo: number;
  winner: Side | null;
  creator: Address;
  collateralMint: Address;
  yesMint: Address;
  noMint: Address;
  creatorFeeTreasury: Address;
};

const u64 = getU64Encoder();
const utf8 = getUtf8Encoder();

const pda = async (seed: string, id: bigint) =>
  (await getProgramDerivedAddress({ programAddress: PNP_PROGRAM, seeds: [utf8.encode(seed), u64.encode(id)] }))[0];

export const findMarketPda = (id: bigint) => pda("market-v3", id);
export const findYesMintPda = (id: bigint) => pda("v3-yes-token", id);
export const findNoMintPda = (id: bigint) => pda("v3-no-token", id);
export const findMarketExtensionPda = (id: bigint) => pda("market_v3_ext", id);

export const tokenAccount = async (owner: Address, mint: Address, tokenProgram: Address = TOKEN_PROGRAM) =>
  (await findAssociatedTokenPda({ owner, mint, tokenProgram }))[0];

/** Turn a decoded account into what the page shows. `nowSec` is the clock the status is read against. */
export function marketView(addr: Address, m: MarketV3, nowSec: number): MarketView {
  const total = m.yesPotReserve + m.noPotReserve;
  const endTime = Number(m.endTime);
  return {
    address: addr,
    id: m.id,
    question: m.question,
    status: m.resolved ? "settled" : nowSec >= endTime ? "ended" : "open",
    endTime,
    yesPot: m.yesPotReserve,
    noPot: m.noPotReserve,
    impliedYes: total === 0n ? 0 : Number(m.yesPotReserve) / Number(total),
    impliedNo: total === 0n ? 0 : Number(m.noPotReserve) / Number(total),
    winner: m.winningTokenId === WinningToken.Yes ? "yes" : m.winningTokenId === WinningToken.No ? "no" : null,
    creator: m.creator,
    collateralMint: m.collateralToken,
    yesMint: m.yesTokenMint,
    noMint: m.noTokenMint,
    creatorFeeTreasury: m.creatorFeeTreasury,
  };
}

const marketDecoder = getMarketV3Decoder();
const base64 = getBase64Encoder();

export function decodeMarket(addr: Address, dataBase64: string, nowSec: number): MarketView {
  return marketView(addr, marketDecoder.decode(base64.encode(dataBase64)), nowSec);
}

/** Every parimutuel market the program holds, newest first. */
export async function fetchMarkets(rpc: Rpc<GetProgramAccountsApi>, nowSec: number): Promise<MarketView[]> {
  const accounts = await rpc
    .getProgramAccounts(PNP_PROGRAM, {
      encoding: "base64",
      filters: [
        {
          memcmp: {
            offset: 0n,
            bytes: getBase58Decoder().decode(MARKET_V3_DISCRIMINATOR) as Base58EncodedBytes,
            encoding: "base58",
          },
        },
      ],
    })
    .send();
  return accounts
    .map((a) => decodeMarket(a.pubkey, (a.account.data as Base64EncodedDataResponse)[0], nowSec))
    .sort((a, b) => (a.id < b.id ? 1 : -1));
}

const side = (s: Side) => (s === "yes" ? TokenSide.Yes : TokenSide.No);

export async function buildCreateMarket(p: {
  payer: TransactionSigner;
  marketId: bigint;
  question: string;
  collateralMint: Address;
  initialAmount: bigint;
  side: Side;
  endTime: bigint;
  oracle: Address;
  /** Most collateral the creator's side may hold. The program refuses one below `initialAmount`. */
  creatorSideCap: bigint;
  /** Largest ratio between the two pots, in basis points (10000 = 1:1). */
  maxPotRatio: number;
  tokenProgram?: Address;
}): Promise<Instruction> {
  const tp = p.tokenProgram ?? TOKEN_PROGRAM;
  const creator = p.payer.address;
  const market = await findMarketPda(p.marketId);
  const yesMint = await findYesMintPda(p.marketId);
  const noMint = await findNoMintPda(p.marketId);
  return getCreateMarketV3Instruction({
    payer: p.payer,
    creator,
    market,
    marketExtension: await findMarketExtensionPda(p.marketId),
    globalConfig: (await findGlobalConfigPda())[0],
    collateralTokenMint: p.collateralMint,
    yesTokenMint: yesMint,
    noTokenMint: noMint,
    payerCollateralTokenAccount: await tokenAccount(creator, p.collateralMint, tp),
    marketReserveVault: await tokenAccount(market, p.collateralMint, tp),
    creatorYesTokenAccount: await tokenAccount(creator, yesMint, tp),
    creatorNoTokenAccount: await tokenAccount(creator, noMint, tp),
    creatorFeeTreasury: (await findCreatorFeeTreasuryPda({ creator, collateralTokenMint: p.collateralMint }))[0],
    tokenProgram: tp,
    question: p.question,
    initialAmount: p.initialAmount,
    side: side(p.side),
    creatorSideCap: p.creatorSideCap,
    endTime: p.endTime,
    maxPotRatio: p.maxPotRatio,
    creatorArg: creator,
    oddsBps: null,
    oracle: p.oracle,
  });
}

export async function buildBuy(p: {
  buyer: TransactionSigner;
  market: MarketView;
  side: Side;
  amount: bigint;
  minTokensOut: bigint;
  tokenProgram?: Address;
}): Promise<Instruction> {
  if (p.market.id >= NEW_RULES_FROM_MARKET_ID) {
    throw new Error(`Market ${p.market.id} follows the program's gated rules, which this app does not build for.`);
  }
  const tp = p.tokenProgram ?? TOKEN_PROGRAM;
  const buyer = p.buyer.address;
  return getBuyV3TokensInstruction({
    buyer: p.buyer,
    market: p.market.address,
    globalConfig: (await findGlobalConfigPda())[0],
    yesTokenMint: p.market.yesMint,
    noTokenMint: p.market.noMint,
    buyerYesTokenAccount: await tokenAccount(buyer, p.market.yesMint, tp),
    buyerNoTokenAccount: await tokenAccount(buyer, p.market.noMint, tp),
    marketReserveVault: await tokenAccount(p.market.address, p.market.collateralMint, tp),
    collateralTokenMint: p.market.collateralMint,
    buyerCollateralTokenAccount: await tokenAccount(buyer, p.market.collateralMint, tp),
    tokenProgram: tp,
    amount: p.amount,
    side: side(p.side),
    minimumTokensOut: p.minTokensOut,
  });
}

// A market made with its own settler has an extension account, and the program only recognises
// that settler when the extension is passed. Markets without one get the program's placeholder.
export async function buildSetEndTime(p: {
  authority: TransactionSigner;
  marketId: bigint;
  endTime: bigint;
  hasExtension: boolean;
}) {
  return getSetMarketEndTimeV3Instruction({
    authority: p.authority,
    market: await findMarketPda(p.marketId),
    marketExtension: p.hasExtension ? await findMarketExtensionPda(p.marketId) : undefined,
    globalConfig: (await findGlobalConfigPda())[0],
    newEndTime: p.endTime,
  });
}

export async function buildSettle(p: {
  settler: TransactionSigner;
  marketId: bigint;
  winner: Side;
  hasExtension: boolean;
}) {
  return getSettleMarketV3Instruction({
    settler: p.settler,
    market: await findMarketPda(p.marketId),
    marketExtension: p.hasExtension ? await findMarketExtensionPda(p.marketId) : undefined,
    globalConfig: (await findGlobalConfigPda())[0],
    yesWinner: p.winner === "yes",
  });
}

export async function buildRedeem(p: { redeemer: TransactionSigner; market: MarketView; tokenProgram?: Address }) {
  const tp = p.tokenProgram ?? TOKEN_PROGRAM;
  const redeemer = p.redeemer.address;
  return getRedeemV3PositionInstruction({
    redeemer: p.redeemer,
    market: p.market.address,
    globalConfig: (await findGlobalConfigPda())[0],
    yesTokenMint: p.market.yesMint,
    noTokenMint: p.market.noMint,
    redeemerYesTokenAccount: await tokenAccount(redeemer, p.market.yesMint, tp),
    redeemerNoTokenAccount: await tokenAccount(redeemer, p.market.noMint, tp),
    marketReserveVault: await tokenAccount(p.market.address, p.market.collateralMint, tp),
    collateralTokenMint: p.market.collateralMint,
    redeemerCollateralTokenAccount: await tokenAccount(redeemer, p.market.collateralMint, tp),
    admin: P2P_ADMIN,
    adminCollateralTokenAccount: await tokenAccount(P2P_ADMIN, p.market.collateralMint, tp),
    creatorFeeTreasury: p.market.creatorFeeTreasury,
    tokenProgram: tp,
  });
}

// ── Checks the page makes before a wallet is asked to sign ─────────────────────────────────────

export type Check = { ok: true } | { ok: false; reason: string };

export function checkBuy(m: MarketView, nowSec: number, amount: bigint, collateralBalance: bigint): Check {
  if (m.status === "settled") return { ok: false, reason: "This market is settled. Nothing can be bought." };
  if (nowSec >= m.endTime || m.status === "ended") {
    return { ok: false, reason: "This market has passed its end time. Nothing can be bought." };
  }
  if (m.id >= NEW_RULES_FROM_MARKET_ID) return { ok: false, reason: "This market is gated; this app does not trade it." };
  if (amount <= 0n) return { ok: false, reason: "Enter an amount above zero." };
  if (amount > collateralBalance) return { ok: false, reason: "The wallet does not hold that much of this market's collateral." };
  return { ok: true };
}

/**
 * `tokensOut` comes from simulating the buy as it would be sent; the floor is the trader's. Outcome
 * tokens have the collateral's decimals (the program mints them one for one), so both are shown in it.
 */
export function checkFloor(tokensOut: bigint, minTokensOut: bigint, decimals: number): Check {
  if (tokensOut < minTokensOut) {
    return {
      ok: false,
      reason: `At the current pots this buy gives ${formatUnits(tokensOut, decimals)} tokens, below your floor of ${formatUnits(minTokensOut, decimals)}. Nothing was sent.`,
    };
  }
  return { ok: true };
}

export function checkRedeem(m: MarketView, yesBalance: bigint, noBalance: bigint): Check {
  if (m.status !== "settled" || m.winner === null) {
    return { ok: false, reason: "This market is not settled yet. Redeem opens after the settler names the winner." };
  }
  const held = m.winner === "yes" ? yesBalance : noBalance;
  if (held === 0n) {
    return { ok: false, reason: `The winning side is ${m.winner.toUpperCase()} and this wallet holds none of its tokens.` };
  }
  return { ok: true };
}

