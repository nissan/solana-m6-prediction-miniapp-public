"use client";

import { type Address, createSolanaRpc } from "@solana/kit";
import { useWalletAccountTransactionSendingSigner } from "@solana/react";
import { Button } from "@ui-sdk/react/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";
import { SegmentedControl, SegmentedControlItem } from "@ui-sdk/react/segmented-control";
import { type UiWallet, type UiWalletAccount, useConnect, useDisconnect, useWallets } from "@wallet-standard/react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

import { formatEnd, formatUnits, parseUnits } from "../lib/format";
import { explorerAddress, explorerTx, RPC_URL } from "../lib/links";
import { type MarketView, type Side, decodeMarket, findMarketPda } from "../lib/pnp";
import { type Outcome, buy, quoteBuy, redeem, tokenBalance } from "../lib/trade";
import { Odds } from "./odds";

const CHAIN = "solana:devnet";
const rpc = createSolanaRpc(RPC_URL);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Loaded = { market: MarketView; decimals: number; nowSec: number };

async function load(id: bigint): Promise<Loaded | null> {
  const address = await findMarketPda(id);
  const info = await rpc.getAccountInfo(address, { encoding: "base64", commitment: "confirmed" }).send();
  if (!info.value) return null;
  const nowSec = Math.floor(Date.now() / 1000);
  const market = decodeMarket(address, info.value.data[0], nowSec);
  const mint = await rpc.getAccountInfo(market.collateralMint, { encoding: "base64", commitment: "confirmed" }).send();
  // An SPL mint keeps its decimals in byte 44.
  const decimals = mint.value ? Uint8Array.from(atob(mint.value.data[0]), (c) => c.charCodeAt(0))[44]! : 0;
  return { market, decimals, nowSec };
}

/** Wait until the cluster has confirmed the transaction, so the page shows its effect. */
async function confirmed(signature: string) {
  for (let i = 0; i < 60; i++) {
    const [status] = (await rpc.getSignatureStatuses([signature as never]).send()).value;
    if (status?.err) throw new Error(`The transaction failed on-chain: ${JSON.stringify(status.err)}`);
    if (status?.confirmationStatus === "confirmed" || status?.confirmationStatus === "finalized") return;
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 1000);
    await promise;
  }
  throw new Error("The transaction was not confirmed within a minute. Look it up before trying again.");
}

export function MarketPage({ id }: { id: string }) {
  const [loaded, setLoaded] = useState<Loaded | null | "loading" | { error: string }>("loading");
  const [account, setAccount] = useState<{ wallet: UiWallet; account: UiWalletAccount } | null>(null);
  const reload = useCallback(() => {
    load(BigInt(id)).then(setLoaded, (e: unknown) => setLoaded({ error: message(e) }));
  }, [id]);
  useEffect(reload, [reload]);

  if (loaded === "loading") return <p role="status">Reading the market from devnet…</p>;
  if (loaded === null) return <p role="alert">There is no parimutuel market {id} on devnet.</p>;
  if ("error" in loaded) return <p role="alert">Could not read the market: {loaded.error}</p>;
  const { market: m, decimals, nowSec } = loaded;

  return (
    <article className="detail">
      <p>
        <Link href="/">All markets</Link>
      </p>
      <h1>{m.question}</h1>
      <dl>
        <dt>Status</dt>
        <dd>
          {m.status === "open" ? "Open" : m.status === "ended" ? "Ended, waiting for settlement" : `Settled: ${m.winner?.toUpperCase()} won`}
        </dd>
        <dt>Ends</dt>
        <dd>{formatEnd(m.endTime, nowSec)}</dd>
        <dt>{m.status === "settled" ? "Pots left to redeem" : "Pots"}</dt>
        <dd>
          YES {formatUnits(m.yesPot, decimals)} · NO {formatUnits(m.noPot, decimals)} (collateral{" "}
          <a href={explorerAddress(m.collateralMint)} target="_blank" rel="noreferrer">
            {m.collateralMint.slice(0, 6)}…
          </a>
          , a devnet test token)
        </dd>
        <dt>Implied chance</dt>
        <dd>
          <Odds yes={m.impliedYes} no={m.impliedNo} />
        </dd>
      </dl>
      <p className="note">
        The chance is each side's share of the money pooled so far. When the market settles, the winning side shares the whole
        pot in proportion to its tokens, less a 2% fee.
      </p>

      {account ? (
        <Trading key={account.account.address} connected={account} loaded={loaded} onChanged={reload} onDisconnected={() => setAccount(null)} />
      ) : (
        <WalletList onConnected={setAccount} />
      )}
    </article>
  );
}

function WalletList({ onConnected }: { onConnected: (c: { wallet: UiWallet; account: UiWalletAccount }) => void }) {
  const wallets = useWallets().filter((w) => w.chains.includes(CHAIN) && w.features.includes("solana:signAndSendTransaction"));
  if (wallets.length === 0) return <p>No wallet that can sign on Solana devnet was found in this browser.</p>;
  return (
    <section>
      <h2>Connect a wallet to trade</h2>
      <ul className="wallets">
        {wallets.map((w) => (
          <li key={w.name}>
            <ConnectButton wallet={w} onConnected={onConnected} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function ConnectButton({ wallet, onConnected }: { wallet: UiWallet; onConnected: (c: { wallet: UiWallet; account: UiWalletAccount }) => void }) {
  const [, connect] = useConnect(wallet);
  const [error, setError] = useState<string | null>(null);
  async function go() {
    setError(null);
    try {
      const account = (await connect()).find((a) => a.chains.includes(CHAIN));
      if (account) onConnected({ wallet, account });
      else setError(`${wallet.name} shared no devnet account.`);
    } catch (e) {
      setError(message(e));
    }
  }
  return (
    <>
      <Button onClick={go} pendingAnnouncement={`Connecting ${wallet.name}`}>
        Connect {wallet.name}
      </Button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

type Position = { yes: bigint; no: bigint; collateral: bigint };

function Trading({
  connected,
  loaded,
  onChanged,
  onDisconnected,
}: {
  connected: { wallet: UiWallet; account: UiWalletAccount };
  loaded: Loaded;
  onChanged: () => void;
  onDisconnected: () => void;
}) {
  const { market: m, decimals } = loaded;
  const signer = useWalletAccountTransactionSendingSigner(connected.account, CHAIN);
  const [, disconnect] = useDisconnect(connected.wallet);
  const [position, setPosition] = useState<Position | null>(null);
  const [side, setSide] = useState<Side>("yes");
  const [amountText, setAmountText] = useState("1");
  const [floorText, setFloorText] = useState("");
  const [quote, setQuote] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const owner = connected.account.address as Address;

  const readPosition = useCallback(async () => {
    const [yes, no, collateral] = await Promise.all([
      tokenBalance(rpc, owner, m.yesMint),
      tokenBalance(rpc, owner, m.noMint),
      tokenBalance(rpc, owner, m.collateralMint),
    ]);
    setPosition({ yes, no, collateral });
  }, [owner, m]);
  useEffect(() => {
    readPosition().catch((e: unknown) => setOutcome({ kind: "refused", reason: `Could not read the wallet: ${message(e)}` }));
  }, [readPosition]);

  const amount = parseUnits(amountText, decimals);
  const floor = floorText.trim() === "" ? 0n : parseUnits(floorText, decimals);

  async function getQuote() {
    setOutcome(null);
    if (amount === null) return setQuote("Enter the amount as a number.");
    try {
      const q = await quoteBuy(rpc, signer, m, side, amount);
      if (q.refusal !== null) return setQuote(q.refusal);
      setQuote(`At the current pots, ${formatUnits(amount, decimals)} buys ${formatUnits(q.tokensOut, decimals)} ${side.toUpperCase()} tokens.`);
      // Prefill the floor 1% under the quote, so a move against the trader stops the buy.
      setFloorText(formatUnits((q.tokensOut * 99n) / 100n, decimals));
    } catch (e) {
      setQuote(message(e));
    }
  }

  async function finish(result: Outcome) {
    setOutcome(result);
    if (result.kind === "sent") {
      await confirmed(result.signature);
      await readPosition();
      onChanged();
    }
  }

  async function doBuy() {
    setOutcome(null);
    if (amount === null || floor === null) return setOutcome({ kind: "refused", reason: "Enter the amount and the floor as numbers. Nothing was sent." });
    try {
      await finish(await buy(rpc, signer, { market: m, side, amount, minTokensOut: floor, nowSec: Math.floor(Date.now() / 1000), decimals }));
    } catch (e) {
      setOutcome({ kind: "refused", reason: message(e) });
    }
  }

  async function doRedeem() {
    setOutcome(null);
    try {
      await finish(await redeem(rpc, signer, m));
    } catch (e) {
      setOutcome({ kind: "refused", reason: message(e) });
    }
  }

  return (
    <section className="trading">
      <h2>Your position</h2>
      <p className="wallet">
        {connected.wallet.name} · <span className="mono">{owner}</span>{" "}
        <Button onClick={() => disconnect().finally(onDisconnected)} pendingAnnouncement="Disconnecting">
          Disconnect
        </Button>
      </p>
      {position ? (
        <dl className="position">
          <dt>YES tokens</dt>
          <dd>{formatUnits(position.yes, decimals)}</dd>
          <dt>NO tokens</dt>
          <dd>{formatUnits(position.no, decimals)}</dd>
          <dt>Collateral in the wallet</dt>
          <dd>{formatUnits(position.collateral, decimals)}</dd>
        </dl>
      ) : (
        <p role="status">Reading the wallet…</p>
      )}

      {m.status === "settled" ? (
        <>
          <h2>Redeem</h2>
          <p>
            {m.winner?.toUpperCase()} won. Redeeming burns your {m.winner?.toUpperCase()} tokens and pays your share of the pot.
          </p>
          <Button onClick={doRedeem} pendingAnnouncement="Redeeming">
            Redeem
          </Button>
        </>
      ) : (
        <>
          <h2>Buy</h2>
          <SegmentedControl value={side} onValueChange={(v) => v && setSide(v as Side)} aria-label="Side">
            <SegmentedControlItem value="yes">YES</SegmentedControlItem>
            <SegmentedControlItem value="no">NO</SegmentedControlItem>
          </SegmentedControl>
          <Field invalid={amount === null ? true : undefined}>
            <FieldLabel>Amount of collateral to spend</FieldLabel>
            <Input value={amountText} onValueChange={(v) => { setAmountText(v); setQuote(null); }} inputMode="decimal" autoComplete="off" />
            {amount === null && <FieldError match>Enter a number with at most {decimals} decimals.</FieldError>}
          </Field>
          <Button onClick={getQuote} pendingAnnouncement="Asking the program">
            See what it buys
          </Button>
          {quote && <p role="status">{quote}</p>}
          <Field invalid={floor === null ? true : undefined}>
            <FieldLabel>Least tokens I will accept</FieldLabel>
            <Input value={floorText} onValueChange={setFloorText} inputMode="decimal" autoComplete="off" />
            <FieldDescription>If the pots move so that the buy would give fewer tokens than this, nothing is sent.</FieldDescription>
            {floor === null && <FieldError match>Enter a number with at most {decimals} decimals.</FieldError>}
          </Field>
          <Button onClick={doBuy} pendingAnnouncement="Buying">
            Buy {side.toUpperCase()}
          </Button>
          <p>
            <Button onClick={doRedeem} pendingAnnouncement="Redeeming">
              Redeem
            </Button>{" "}
            <span className="note">Redeem opens once the market is settled.</span>
          </p>
        </>
      )}

      {outcome?.kind === "refused" && (
        <p role="alert" className="refused">
          Not sent: {outcome.reason}
        </p>
      )}
      {outcome?.kind === "sent" && (
        <p role="status" className="sent">
          Sent:{" "}
          <a href={explorerTx(outcome.signature)} target="_blank" rel="noreferrer" className="mono">
            {outcome.signature}
          </a>
        </p>
      )}
    </section>
  );
}
