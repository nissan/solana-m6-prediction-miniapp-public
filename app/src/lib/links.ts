import { DEVNET_RPC_URL } from "./pnp";

/** The page reads devnet through this RPC. A keyed devnet RPC can be set at build time. */
export const RPC_URL = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? DEVNET_RPC_URL;

export const explorerTx = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
export const explorerAddress = (address: string) => `https://explorer.solana.com/address/${address}?cluster=devnet`;
