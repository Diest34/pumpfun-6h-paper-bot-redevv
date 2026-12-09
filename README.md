# pumpfun-6h-paper-bot-redevv

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Diest34/pumpfun-6h-paper-bot-redevv/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/Diest34/pumpfun-6h-paper-bot-redevv/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for pump.fun bonding curves, built for make.fun's "Pump.fun 6H Paper Bot Sprint" bounty. It snipes organic early launches (rug filter: real SOL reserve, modest creator buy, few distinct buyers, no creator sell), takes one small 0.02 SOL stake per coin, and exits fast on a stop-loss, take-profit, trailing stop, hold limit, or creator sell — while letting runners ride with an extended hold and trailing stop. Paper money only; no real funds are traded.

## Run it

```sh
node main.ts
```

The grader runs `node /bot/main.ts` (Node 22+). The bot speaks `agent-fun/replay/v2` on stdin/stdout via the vendored SDK shim (`vendor/makefun-bot.ts`); it needs no dependencies, no network, and no configuration. Local tests: `node --test tests/strategy.test.ts`. Offline backtest against the kit's dev window with the kit's simulator (see STRATEGY.md).

---

<sub>Entered on [make.fun](https://make.fun/?ref=y12bs3e6&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
