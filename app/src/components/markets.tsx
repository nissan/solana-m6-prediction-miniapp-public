"use client";

import { createSolanaRpc } from "@solana/kit";
import Link from "next/link";
import { useEffect, useState } from "react";

import { formatEnd } from "../lib/format";
import { RPC_URL } from "../lib/links";
import { type MarketView, fetchMarkets } from "../lib/pnp";
import { Odds } from "./odds";

const STATUS_LABEL = { open: "Open", ended: "Ended, waiting for settlement", settled: "Settled" } as const;

export function MarketList({ markets, nowSec }: { markets: MarketView[]; nowSec: number }) {
  if (markets.length === 0) return <p>No parimutuel markets were found on devnet.</p>;
  return (
    <ul className="markets">
      {markets.map((m) => (
        <li key={m.address} className="market" data-status={m.status}>
          <Link href={`/market/${m.id}`} className="question">
            {m.question}
          </Link>
          <p className="status">
            <span className="badge">{STATUS_LABEL[m.status]}</span>
            {m.status === "settled" && m.winner && <span> · {m.winner.toUpperCase()} won</span>}
          </p>
          <Odds yes={m.impliedYes} no={m.impliedNo} />
          <p className="end">Ends {formatEnd(m.endTime, nowSec)}</p>
        </li>
      ))}
    </ul>
  );
}

type State = { kind: "loading" } | { kind: "error"; message: string } | { kind: "ready"; markets: MarketView[]; nowSec: number };

export function MarketsPage() {
  const [state, setState] = useState<State>({ kind: "loading" });
  useEffect(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    fetchMarkets(createSolanaRpc(RPC_URL), nowSec).then(
      (markets) => setState({ kind: "ready", markets, nowSec }),
      (e: unknown) => setState({ kind: "error", message: e instanceof Error ? e.message : String(e) }),
    );
  }, []);
  if (state.kind === "loading") return <p role="status">Reading markets from devnet…</p>;
  if (state.kind === "error") return <p role="alert">Could not read markets from devnet: {state.message}</p>;
  return <MarketList markets={state.markets} nowSec={state.nowSec} />;
}
