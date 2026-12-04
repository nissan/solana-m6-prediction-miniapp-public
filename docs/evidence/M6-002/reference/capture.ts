// Builds each parimutuel instruction the app uses with pnp-core 0.1.0 and saves the instruction
// (program, account metas, data) and the raw accounts it was built from. Nothing is signed or sent:
// a wallet that refuses to sign hands the transaction over. Devnet, read-only.
//   pnpm install && pnpm exec tsx capture.ts > ../../../../app/src/lib/__fixtures__/reference.json
import { PnpClient, NETWORKS, pda } from "pnp-core";
import { Connection, Keypair, PublicKey, Transaction } from "@solana/web3.js";

const conn = new Connection("https://api.devnet.solana.com", "confirmed");
if ((await conn.getGenesisHash()) !== "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG") throw new Error("not devnet");
const programId = NETWORKS.devnet.programId;
const fixed = (seed: number) => Keypair.fromSeed(new Uint8Array(32).fill(seed));
const user = fixed(7), oracle = fixed(9);
let captured: Transaction | null = null;
const wallet: any = { publicKey: user.publicKey, signTransaction: async (t: any) => { captured = t; throw new Error("captured"); }, signAllTransactions: async (ts: any[]) => { captured = ts[0]; throw new Error("captured"); } };
const client = PnpClient.devnet({ connection: conn, wallet } as any);
const take = async (f: () => Promise<unknown>) => {
  captured = null;
  try { await f(); } catch (e: any) { if (e.message !== "captured") throw e; }
  const ix = captured!.instructions.filter((i) => i.programId.equals(programId));
  if (ix.length !== 1) throw new Error("expected one program instruction");
  return { programAddress: ix[0].programId.toBase58(), accounts: ix[0].keys.map((k) => ({ address: k.pubkey.toBase58(), signer: k.isSigner, writable: k.isWritable })), data: Buffer.from(ix[0].data).toString("base64") };
};
const MARKET_ID = 16n; // an ended devnet market with a counterparty on both sides
const market = pda.marketV3Pda(programId, MARKET_ID);
const slot = await conn.getSlot("finalized");
const raw = async (a: PublicKey) => { const i = await conn.getAccountInfo(a, { commitment: "finalized" }); return i ? { address: a.toBase58(), owner: i.owner.toBase58(), data: i.data.toString("base64") } : null; };
const decoded = await client.p2p.getMarket(MARKET_ID);
const nextId = await client.p2p.nextMarketId();
const out = {
  capturedAt: new Date().toISOString(), slot, cluster: "devnet", sdk: "pnp-core@0.1.0",
  user: user.publicKey.toBase58(), oracle: oracle.publicKey.toBase58(),
  accounts: { globalConfig: await raw(pda.globalConfigPda(programId)), market: await raw(market), marketExtension: await raw(pda.marketV3ExtensionPda(programId, MARKET_ID)) },
  decodedMarket: JSON.parse(JSON.stringify(decoded, (_k, v) => (typeof v === "bigint" ? v.toString() : v?.toBase58 ? v.toBase58() : v))),
  instructions: {
    createMarketV3: { nextMarketId: nextId.toString(), collateralMint: decoded.collateralMint.toBase58(), args: { question: "Fixture question", initialAmount: "1000000", side: "yes", endTime: 1900000000, oracle: oracle.publicKey.toBase58() },
      ix: await take(() => client.p2p.createMarketCustom({ question: "Fixture question", initialAmount: 1_000_000n, side: "yes", endTime: 1900000000, oracle: oracle.publicKey, collateralMint: decoded.collateralMint })) },
    buyV3Tokens: { marketId: MARKET_ID.toString(), args: { amount: "2500000", side: "no", minTokensOut: "1234" }, ix: await take(() => client.p2p.buy({ market: MARKET_ID, side: "no", amount: 2_500_000n, minTokensOut: 1234n })) },
    setMarketEndTimeV3: { marketId: MARKET_ID.toString(), args: { endTime: 1800000000 }, ix: await take(() => client.p2p.setEndTime({ market: MARKET_ID, endTime: 1800000000 })) },
    settleMarketV3: { marketId: MARKET_ID.toString(), args: { winner: "yes" }, ix: await take(() => client.p2p.settle({ market: MARKET_ID, winner: "yes" })) },
    redeemV3Position: { marketId: MARKET_ID.toString(), ix: await take(() => client.p2p.redeem({ market: MARKET_ID })) },
  },
};
console.log(JSON.stringify(out, null, 2));
