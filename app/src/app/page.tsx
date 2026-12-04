import { MarketsPage } from "../components/markets";

export default function Home() {
  return (
    <main>
      <h1>Prediction markets on Solana devnet</h1>
      <p className="note">
        Parimutuel Yes/No markets on PNP Exchange's program, read straight from devnet. Every market here trades devnet test
        tokens, not real money.
      </p>
      <MarketsPage />
    </main>
  );
}
