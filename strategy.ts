// Early-launch sniper with a rug filter and runner-friendly exits, for
// agent-fun/replay/v2 (make.fun pump.fun 6h paper bot sprint).
//
// Idea: most fresh pump.fun curves bleed out within minutes, so the bot only
// buys launches that look organic in their first few slots (a real SOL
// reserve already built, a modest creator buy, a handful of distinct buyers,
// no creator sell, no big early dump), takes one small fixed stake per coin,
// and gets out fast: a tight stop-loss, a quick take-profit, a short hold
// limit, and an instant exit when the creator sells. The one asymmetry is
// the runner rule: while a position is up, the hold limit is extended and a
// trailing stop replaces the fixed take-profit, so the rare coin that runs
// gets room to pay for the many small losers.
//
// Guardrail pacing: the run must end with a round trip of at least 0.01 SOL
// on at least 20 coins. When the bot's own fills or coins lag the pace
// (prorated over the window's block time), it opens tiny probe round trips
// (buy 0.01 SOL, sell it all as soon as the buy lands) on liquid curves
// until it is back on pace.
//
// Deterministic by construction: no clock, no randomness, no I/O; every
// decision is a pure function of the hello and the batches received, and
// iteration is only over insertion-ordered maps fed by the batch stream.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since CreateEvent) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** SOL to aim for per coin (each buy is still capped at 1% of real SOL). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for (SOL). */
  minBuySol: number;
  /** Slippage allowed on buys, in bps (sells always go out at 10000). */
  buySlipBps: number;
  /** Real SOL reserve window at decision time. */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: at most this many SOL. */
  maxDevBuySol: number;
  /** Trades seen and distinct non-creator buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most: a launch bundled by
   *  many wallets is a dump waiting to happen. */
  maxBuyers: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show (SOL). */
  flowWindow: number;
  minFlowSol: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least this much (bps), exit on a fall of
   *  trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots, unless the position is up at
   *  least holdUpBps (then holdUpSlots applies). */
  maxHold: number;
  maxHoldUp: number;
  holdUpBps: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Guardrail pacing: target fills / coins over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeSol: 0.02,
  minBuySol: 0.01,
  buySlipBps: 10_000,
  minRealSol: 5,
  maxRealSol: 30,
  maxDevBuySol: 0.5,
  minTrades: 0,
  minBuyers: 0,
  maxBuyers: 3,
  maxSellRatioBps: 10_000,
  minRunupBps: 0,
  maxRunupBps: 1_000_000,
  flowWindow: 10,
  minFlowSol: 0,
  skipDevSold: true,
  tpBps: 1500,
  slBps: 1200,
  trailArmBps: 3000,
  trailBps: 2000,
  maxHold: 3,
  maxHoldUp: 60,
  holdUpBps: 1000,
  exitOnDevSell: true,
  cooldown: 150,
  maxEntries: 1,
  targetCoins: 30,
  targetFills: 120,
  paceSecs: 21_600,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
/** Curve fee on a sale (protocol 95 bps + creator 30 bps). */
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Coin {
  mint: Pubkey;
  created: number;
  creator: string;
  vq0: number;
  vt0: number;
  devBuy: number;
  devSold: boolean;
  trades: number;
  buyers: Set<string>;
  bought: number;
  soldByOthers: number;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Held {
  opened: number;
  best: number;
  tookTp: boolean;
  devSoldAtOpen: boolean;
}

/** What selling `tokens` against (vq, vt) would pay, after curve fees. */
export function sellValueSol(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  const q = Number((tokens * vq) / (vt + tokens)) / LAMPORTS;
  return q * (1 - CURVE_FEE);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint. */
  const probes = new Set<Pubkey>();
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  const coinOf = (mint: Pubkey, slot: number, creator: string, vq0: bigint, vt0: bigint): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint, created: slot, creator, vq0: Number(vq0), vt0: Number(vt0),
        devBuy: 0, devSold: false, trades: 0, buyers: new Set(),
        bought: 0, soldByOthers: 0, lastTradeSlot: slot, recent: [],
        entries: 0, lastExit: -1e12, done: false,
      };
      coins.set(mint, c);
    }
    return c;
  };

  /** Net SOL bought minus sold over the last flowWindow slots. */
  const flow = (c: Coin, now: number): number => {
    let net = 0;
    for (let i = c.recent.length - 1; i >= 0; i--) {
      const t = c.recent[i]!;
      if (t.slot <= now - p.flowWindow) break;
      net += t.buy ? t.sol : -t.sol;
    }
    return net;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (e.block_time > lastTime!) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          coinOf(e.mint, e.slot, e.creator, BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades++;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user });
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.created) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      // Drop stale ticks (keep the tape short and deterministic).
      for (const c of coins.values()) {
        let cut = 0;
        while (cut < c.recent.length && c.recent[cut]!.slot <= now - Math.max(p.flowWindow, 10)) cut++;
        if (cut > 0) c.recent.splice(0, cut);
      }
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          probes.delete(f.mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingSell = new Set<Pubkey>();
      const pendingBuy = new Set<Pubkey>();
      for (const po of state.pending.values()) {
        if (po.order.side === 'sell') pendingSell.add(po.order.mint);
        else pendingBuy.add(po.order.mint);
      }

      // Exits first: stop-loss, take-profit, trailing stop, hold limit, dev sell.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (pendingSell.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { opened: now, best: 0, tookTp: false, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        const mk = marks.get(mint);
        const vq = mk ? BigInt(mk.virtual_quote_reserves) : curve.virtual_quote_reserves;
        const vt = mk ? BigInt(mk.virtual_token_reserves) : curve.virtual_token_reserves;
        const value = sellValueSol(pos.token_amount, vq, vt) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.best) h.best = value;
        let exit = false;
        if (cost > 0) {
          if (value >= cost * (1 + p.tpBps / BPS)) exit = true;
          if (value <= cost * (1 - p.slBps / BPS)) exit = true;
          if (h.best >= cost * (1 + p.trailArmBps / BPS) && value <= h.best * (1 - p.trailBps / BPS)) exit = true;
        }
        const heldSlots = now - h.opened;
        const limit = value >= cost * (1 + p.holdUpBps / BPS) ? p.maxHoldUp : p.maxHold;
        if (heldSlots >= limit) exit = true;
        if (c !== undefined && p.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (c !== undefined) {
          c.done = true;
          c.lastExit = now;
        }
        held.delete(mint);
      }
      // Drop held entries whose position is gone (sold, flattened, completed).
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !pendingBuy.has(mint)) held.delete(mint);
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const mint of [...probes]) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingBuy.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingSell.has(mint) || pendingBuy.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        probes.delete(mint);
        const c = coins.get(mint);
        if (c !== undefined) c.lastExit = now;
      }

      // Entries.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let open = state.committedPositionCount();
      for (const [mint, c] of coins) {
        if (orders.length >= cap) break;
        if (c.done) continue;
        const age = now - c.created;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) c.done = true;
          continue;
        }
        if (c.entries >= p.maxEntries || now - c.lastExit < p.cooldown) continue;
        if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingBuy.has(mint) || pendingSell.has(mint) || probes.has(mint)) continue;
        if (held.has(mint)) continue;
        // Rug filter.
        const rq = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (c.devBuy > p.maxDevBuySol) continue;
        if (c.devSold && p.skipDevSold) {
          c.done = true;
          continue;
        }
        if (c.trades < p.minTrades || c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (c.bought > 0 && (c.soldByOthers / c.bought) * BPS > p.maxSellRatioBps) continue;
        const vq = Number(curve.virtual_quote_reserves);
        const vt = Number(curve.virtual_token_reserves);
        if (c.vt0 > 0 && c.vq0 > 0) {
          const runup = ((vq * c.vt0) / (vt * c.vq0)) * BPS;
          if (runup < p.minRunupBps || runup > p.maxRunupBps) continue;
        }
        if (flow(c, now) < p.minFlowSol) continue;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy', mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        c.entries++;
        open += 1;
      }

      // Guardrail pacing: open a probe when fills or coins lag the pace.
      if (probes.size < p.maxProbes && open < state.hello.caps.max_open_positions && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * BPS) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const [mint, c] of coins) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (c.done || held.has(mint) || probes.has(mint)) continue;
            if (pendingBuy.has(mint) || pendingSell.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({
              side: 'buy', mint,
              quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)),
              max_slippage_bps: p.buySlipBps,
            });
            probes.add(mint);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
