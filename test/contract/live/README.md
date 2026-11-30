# Vendored live-worker contract

`dealer.ts`, `ticket.ts`, `protocol.ts` and `codes.ts` are **verbatim** copies of `live/src/*.ts`,
the Open House worker (on main since PR #14). Don't edit them here.

- `http-dealer.contract.test.ts` runs the worker's `HttpDealer` against this app's internal routes
  over real HTTP, and the worker's `verifyTicket` on tickets from the ticket route. It also
  requires the app's status enum to equal the worker's `StatusPayload` union exactly.
- `drift.test.ts` requires `src/lib/open-house/{protocol,codes}.ts` to equal these copies, and
  each copy to equal its `live/src` original. A contract change on either side then fails CI
  until both are updated.
- Refresh with `scripts/sync-live-contract.sh [git-ref]`.

This directory is excluded from the root `tsc` (like `live/`): the worker typechecks under its own
config (Workers types; `Uint8Array` → `BufferSource` differs from lib.dom). Vitest still runs the
tests, and the zod schemas they use are the real contract check.
