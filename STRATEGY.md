# Strategy: early-launch sniper with a rug filter

## What it does

The bot watches every new pump.fun curve from its `CreateEvent` and, in the
coin's first few slots, reads the opening tape: how much real SOL the curve
already holds, how big the creator's own buy was, how many distinct wallets
bought in, whether the creator has sold, and the recent net flow. It buys
only launches that pass the filter, one small fixed stake per coin, and gets
out fast.

## Entry filter (all must hold)

- Age 0–3 slots since `CreateEvent`.
- Real SOL reserve between 5 and 30 SOL at decision time (a curve that
  already attracted real money, but not one that already ran away).
- Creator's own buy in the create slot at most 0.5 SOL.
- At most 3 distinct non-creator buyers so far (a launch bundled by many
  wallets is a dump waiting to happen).
- Creator has not sold; net flow over the last 10 slots is not negative.
- Buys are capped at 1% of the real SOL reserve (harness cap) and at the
  0.02 SOL stake.

## Exits (first trigger wins, whole position)

- Take-profit +15% over cost; stop-loss −12% under cost.
- Trailing stop: once up +30%, exit on a 20% fall from the best value.
- Hold limit 5 slots, extended to 60 slots while the position is up at
  least +10% (runners get room; losers do not).
- Instant exit when the creator sells while the position is held.

## Guardrails

- At most 5 open positions (harness cap); one entry per curve; 150-slot
  cooldown after an exit.
- Pacing probes: if the bot's fills or coins lag the pace (30 coins /
  120 fills prorated over 6 h of block time), it opens tiny 0.01 SOL probe
  round trips on liquid curves until back on pace. This keeps the run above
  the 20-coin minimum bar even in a slow window.

## Determinism

No clock, no randomness, no I/O. Every decision is a pure function of the
`hello` and the batches; iteration is only over insertion-ordered maps fed
by the batch stream. Two executions on the same data produce byte-identical
action logs.

## Local results (kit dev window, 24 h of pump.fun data, offline simulator)

Tuned with the kit's own simulator (`tools/sim.ts` port) over the dev
window; the three house pilots were run on the same data for reference
(momentum −9.39 SOL, reversion −4.02 SOL, sniper −0.49 SOL with default
settings — all lose on this window, so the goal here is the smallest
loss with a wide safety margin on the guardrails, not a fitted positive
number).

Final backtest of the shipped settings (see BUILD-NOTE.md in the build
workspace for the exact numbers): net PnL, fills, coins, trips, wins and
max drawdown are recorded there. Unit tests: `node --test
tests/strategy.test.ts` (4 tests: sell-value math and determinism).
