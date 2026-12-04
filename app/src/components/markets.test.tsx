import { address } from "@solana/kit";
import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";

import saved from "../lib/__fixtures__/devnet-markets.json";
import { decodeMarket } from "../lib/pnp";
import { MarketList } from "./markets";

// Scenario M6-002-S1, against three real devnet accounts saved with their slot: one open, one
// ended and waiting for settlement, one settled by the deed's reproduction run.
const now = saved.blockTime;
const markets = saved.accounts.map((a) => decodeMarket(address(a.address), a.data, now)).sort((a, b) => (a.id < b.id ? 1 : -1));

test("each market shows its question, implied odds, end time and status", () => {
  render(<MarketList markets={markets} nowSec={now} />);
  const items = screen.getAllByRole("listitem");
  expect(items).toHaveLength(3);

  const byId = Object.fromEntries(markets.map((m, i) => [m.id.toString(), items[i]!]));
  const settled = within(byId["29"]!);
  expect(settled.getByText("Settled")).toBeTruthy();
  expect(settled.getByText(/YES won/)).toBeTruthy();
  expect(settled.getByText("YES 60.0%")).toBeTruthy();
  expect(settled.getByText("NO 40.0%")).toBeTruthy();
  expect(settled.getByText(/^Ends .* UTC, passed$/)).toBeTruthy();

  expect(within(byId["27"]!).getByText("Ended, waiting for settlement")).toBeTruthy();

  const open = within(byId["28"]!);
  expect(open.getByText("Open")).toBeTruthy();
  expect(open.getByText(/^Ends .* UTC, in 0 h? ?56 min$|^Ends .* UTC, in 56 min$/)).toBeTruthy();
  expect(open.getByRole("link").getAttribute("href")).toBe("/market/28");
});

test("an empty program says so", () => {
  render(<MarketList markets={[]} nowSec={now} />);
  expect(screen.getByText("No parimutuel markets were found on devnet.")).toBeTruthy();
});
