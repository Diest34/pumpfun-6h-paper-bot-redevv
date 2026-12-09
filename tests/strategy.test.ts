// Unit tests for strategy.ts: sell-value math and determinism.
// Run: node --test tests/strategy.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { BotState, type Batch, type Hello } from '../vendor/makefun-bot.ts';
import { createStrategy, sellValueSol } from '../strategy.ts';

describe('sellValueSol', () => {
  it('returns 0 for no tokens or no reserves', () => {
    assert.equal(sellValueSol(0n, 1000n, 1000n), 0);
    assert.equal(sellValueSol(10n, 1000n, 0n), 0);
  });
  it('charges the 1.25% curve fee', () => {
    // Sell 1000 tokens against vq=1_000_000_000, vt=1_000_000_000:
    // q = 1000*1e9/(1e9+1000) lamports, integer-divided, minus 1.25%.
    const v = sellValueSol(1000n, 1_000_000_000n, 1_000_000_000n);
    const qLamports = (1000n * 1_000_000_000n) / (1_000_000_000n + 1000n);
    const want = Number(qLamports) / 1e9 * 0.9875;
    assert.ok(Math.abs(v - want) < 1e-12, `got ${v}, want ~${want}`);
  });
});

const hello = {
  type: 'hello',
  protocol: 'agent-fun/replay/v2',
  seed: '42',
  universe: { program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P', quote: 'SOL', mayhem: 'excluded', exclude_cashback: true, sample: { hash: 'sha256', modulus: 16, residue: 15 } },
  capital: { lamports: '10000000000' },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
} as unknown as Hello;

function fakeBatch(slot: number, mint: string): Batch {
  return {
    type: 'batch', seq: slot, slot,
    events: [
      { event: 'CreateEvent', slot, signature: 'sig', block_time: 1000 + slot, chain_seq: 0, name: 'T', symbol: 'T', uri: '', mint, bonding_curve: mint, user: 'Creator11111111111111111111111111111111', creator: 'Creator11111111111111111111111111111111', timestamp: '0', virtual_token_reserves: '1000000000000', virtual_sol_reserves: '30000000000', real_token_reserves: '1000000000000', token_total_supply: '1000000000000', token_program: mint, is_mayhem_mode: false, is_cashback_enabled: false, quote_mint: 'So11111111111111111111111111111111111111112', virtual_quote_reserves: '30000000000', creator_fee_bps: '0', is_holder_reward: false, depth: 0 },
    ],
    marks: [], fills: [],
    account: { cash_lamports: '10000000000', positions: [] },
  } as unknown as Batch;
}

describe('determinism', () => {
  it('answers the same batch sequence with byte-identical orders, twice', () => {
    const mint = 'Mint11111111111111111111111111111111111111111';
    const runOnce = () => {
      const bot = createStrategy();
      const state = new BotState(hello);
      const out: string[] = [];
      for (let slot = 100; slot < 110; slot++) {
        const batch = fakeBatch(slot, mint);
        state.applyBatch(batch);
        const orders = state.toOrders(bot.onBatch(state, batch));
        out.push(JSON.stringify(orders));
        state.recordOrders(orders);
      }
      return out.join('\n');
    };
    assert.equal(runOnce(), runOnce());
  });

  it('never emits more orders than the hello batch cap', () => {
    const bot = createStrategy();
    const state = new BotState(hello);
    const batch = fakeBatch(100, 'Mint11111111111111111111111111111111111111111');
    state.applyBatch(batch);
    const orders = bot.onBatch(state, batch) ?? [];
    assert.ok(orders.length <= hello.caps.max_orders_per_batch);
  });
});
