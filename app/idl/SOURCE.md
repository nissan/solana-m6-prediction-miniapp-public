# The PNP program's IDL

`pnp_protocol_solana.json` is the Anchor IDL of PNP Exchange's program, `8PyE2dizL52ga7ytqLtqRyjwWp4yXEx8M5Z4BAHgHuTb` (the same address on devnet and mainnet). It is taken unchanged from the published package `pnp-core` 0.1.0, where it ships as `src/idl/pnp_protocol_solana.devnet.json` inside the package's source map; the package's mainnet IDL is byte-for-byte the same.

| | |
|---|---|
| Package | `pnp-core@0.1.0` on the npm registry, published 12 July 2026 |
| Tarball SHA-256 | `92e5e923a46ec50e1ac01de680a503d3fd36b05e658803ee6952b4626a3eeba5` |
| Registry integrity | `sha512-kvFk1sEZhdlp/E6NliMu/xdfcV8FDhDRyzpILiqia9MSJ7ZNm/iHda8mHI+Spdng635/OqoP1HFZfeHxY4zfVg==` |
| IDL SHA-256 | `8407cc6067d0819f2052852af94d964287b5779a1a6e4d665472a030e0efeb9b` |
| Licence | Apache-2.0, copied beside it as `LICENSE-pnp-core` |
| Taken | 4 December 2026 |

The app does not depend on `pnp-core`. `scripts/generate-client.mjs` renders a `@solana/kit` client from this file, and `src/lib/pnp.test.ts` checks the app's instructions against ones `pnp-core` built (see `docs/evidence/M6-002/reference/`).

The IDL lists only three of the program's errors. The others (for example `MarketEnded` 6000, `MarketNotResolved` 6003, `NoWinningTokens` 6004, `CapBelowInitial` 6005, `Slippage` 6007) were read from the program's own logs on devnet.
