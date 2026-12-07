# Prediction market mini-app on Solana devnet

A web app for Yes/No prediction markets on Solana devnet. It lists markets with their odds, lets a trader take a side from a browser wallet, and lets the winner redeem the payout after the market is settled. It runs on [PNP Exchange](https://docs.pnp.exchange)'s parimutuel program, and every transaction is built with [`@solana/kit`](https://github.com/anza-xyz/kit) from the program's published interface.

This is **Deed #11** of The Solana Deeds, a series of one-day builds on Solana. Devnet only: nothing here moves real money, and nothing here is advice to bet on anything. It has a [write-up](https://reddi.tech/blog/solana-m6-prediction-miniapp) and a [demo](https://youtu.be/EiM0Io47kfg), a little over six minutes.

## Run it

Prerequisites: git and [mise](https://mise.jdx.dev) (or Node 22.23.5 and pnpm 12.26.0 on your `PATH`; any other Node major is refused).

```sh
mise install                                  # Node and pnpm at the versions in mise.toml
cd app
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm run ci                      # regenerate the program client, typecheck, 24 tests, production build
mise exec -- pnpm run start                   # the app on http://localhost:3000, reading devnet
```

`mise install` does not put the tools on your `PATH`; `mise exec --` runs a command with them. The tests and the build need no network once packages are installed. The page reads devnet through `https://api.devnet.solana.com`, or `NEXT_PUBLIC_SOLANA_RPC_URL` if set at build time. To buy or redeem from the page you need a devnet browser wallet that holds the market's collateral.

The whole flow on devnet, from the command line, with a devnet keypair file holding about 0.02 SOL (one run spends about 0.009 SOL):

```sh
DEVNET_PAYER_KEYPAIR=/path/to/devnet-keypair.json mise exec -- pnpm run devnet reproduce
```

It makes a test collateral mint and opens a market whose settler is a throwaway key. Then two throwaway traders buy opposite sides, the market is settled, and the winner redeems. Along the way it shows the program refusing four things, each as a signed simulation that changes nothing: a buy below its floor, a redeem before settlement, a buy after the end, and the losing side's redeem. Every transaction is simulated first, sent once, and polled until finalized. The script refuses to sign unless the RPC is devnet, and reads the keypair file by path without printing it.

`pnpm run devnet browser-market --owner <your devnet address>` sends your wallet some test collateral and opens a market for you to try from the page. `pnpm run devnet settle --market <id> --winner yes|no` settles it afterwards.

## How it works

- **Parimutuel.** Each side's buyers pool collateral, and each buyer gets one outcome token per unit spent. When the market is settled, the winning side shares both pots in proportion to its tokens, less a 2% fee. The odds shown are each side's share of the pooled money. There is no sale before the end; a trader exits by redeeming.
- **The program** is PNP Exchange's, `8PyE2dizL52ga7ytqLtqRyjwWp4yXEx8M5Z4BAHgHuTb` on devnet. It is not part of this repository.
- **The client.** `app/idl/pnp_protocol_solana.json` is the program's Anchor IDL, unchanged from the `pnp-core` 0.1.0 package (Apache-2.0; licence and provenance beside it). `app/scripts/generate-client.mjs` uses [Codama](https://github.com/codama-idl/codama) to render a Kit client for the five instructions used into `app/src/generated/pnp`. `pnpm run ci` regenerates it.
- **`app/src/lib/pnp.ts`** holds what the IDL does not say: market addresses by id, the vault and token accounts, the program's fixed fee recipient, status, odds, and the checks made before a wallet signs.
- **`app/src/lib/trade.ts`** puts every buy and redeem from the page through those checks, then through a simulation of the exact transaction, before the wallet is asked to sign.
- **The tests** compare each instruction with what PNP's own SDK builds for the same inputs. The reference was captured against devnet by `docs/evidence/M6-002/reference/capture.ts`, run by hand, and saved as `app/src/lib/__fixtures__/reference.json`.

## What this is

A snapshot of the source at commit `1b752dc7f13098fd329aa0edeb95d4bedbe89aa1` of the private repository it was built in. That commit's hosted checks (tests, build, secret scan) passed. Every source file here is byte-identical to that commit.

Not included: the build journal, the planning records and the evidence pages, except the saved output of the devnet run shown in the video (`docs/evidence/M6-002/reproduce.txt`). Comments that name an outcome (M6-002) or a decision (D-15) refer to those records.

## Limitations

- **Devnet test tokens only.** The collateral is a mint the script makes; its mint authority is the payer you run it with.
- **No early exit.** There is no sale before a market ends; the program does not offer one.
- **Every market is listed.** That includes markets other people made on the program, which only wallets holding their collateral can trade.
- **Gated markets.** Market ids from 79 follow the program's gated rules, and the app refuses them.
- **Settlement.** Markets made by the script are settled by a key it holds, not by an independent oracle.
- **Beta library.** UI SDK is a beta release, pinned exactly.

## Licence

MIT. See [LICENSE](LICENSE). The program's IDL in `app/idl/` is Apache-2.0, from `pnp-core`.
