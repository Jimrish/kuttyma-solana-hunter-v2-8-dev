import { randomUUID } from 'node:crypto';
import { checkPaperEntryRisk, resetDailyPaperPnlIfNeeded } from './paper-risk-manager.js';

function state(database, key) {
  const row = database.prepare(
    'SELECT value FROM system_state WHERE key = ?'
  ).get(key);

  if (!row) throw new Error(`Missing system state: ${key}`);
  return JSON.parse(row.value);
}

function saveState(database, key, value) {
  database.prepare(`
    UPDATE system_state
    SET value = ?, updated_at = CURRENT_TIMESTAMP
    WHERE key = ?
  `).run(JSON.stringify(value), key);
}

function assertPaperSafety(database) {
  if (state(database, 'tradingMode') !== 'PAPER') {
    throw new Error('PAPER mode required');
  }

  if (state(database, 'liveTradingEnabled') !== false) {
    throw new Error('Live trading must remain disabled');
  }

  if (state(database, 'transactionSigningEnabled') !== false) {
    throw new Error('Transaction signing must remain disabled');
  }

  if (state(database, 'paperRunning') !== true) {
    throw new Error('Paper trading is not enabled');
  }
}

function assertPaperModeSafety(database) {
  if (state(database, 'tradingMode') !== 'PAPER' ||
      state(database, 'liveTradingEnabled') !== false ||
      state(database, 'transactionSigningEnabled') !== false) {
    throw new Error('Paper-only safety checks failed');
  }
}

function validatePrice(price) {
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error('Invalid market price');
  }
}

export function ensurePaperExecutionTable(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS paper_signal_executions (
      signal_id INTEGER PRIMARY KEY,
      position_id TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      closed_at TEXT
    )
  `);
}

export function openPaperPosition({
  database,
  signalId,
  tokenAddress,
  symbol,
  marketPrice,
  config,
  now = new Date().toISOString()
}) {
  validatePrice(marketPrice);

  if (!Number.isInteger(signalId) || signalId < 1) {
    throw new Error('Valid signal ID required');
  }

  if (!tokenAddress || !config?.trading) {
    throw new Error('Token address and trading configuration required');
  }

  assertPaperSafety(database);
  ensurePaperExecutionTable(database);

  const signal = database.prepare(`
    SELECT id, token_address, pool_address, validation_status, strategy
    FROM signals
    WHERE id = ?
  `).get(signalId);

  if (!signal) throw new Error('Signal not found');

  const approved =
    (signal.strategy === 'MOMENTUM' &&
      signal.validation_status === 'MOMENTUM_APPROVED') ||
    (signal.strategy === 'SMART_MONEY' &&
      signal.validation_status === 'PAPER_APPROVED');

  if (!approved) {
    throw new Error('Signal is not explicitly approved for paper trading under its strategy');
  }
  if (signal.token_address !== tokenAddress) {
    throw new Error('Signal token address mismatch');
  }

  if (!signal.pool_address) {
    throw new Error('Approved signal has no originating pool address');
  }

  const trading = config.trading;
  const positionId = randomUUID();
  const notional = trading.positionSizeUsd;
  const feeRate = trading.feePctPerSide / 100;
  const slippage = trading.slippagePct / 100;
  const entryPrice = marketPrice * (1 + slippage);
  const entryFee = notional * feeRate;
  const totalCost = notional + entryFee;
  const quantity = notional / entryPrice;

  const execute = database.transaction(() => {
    checkPaperEntryRisk({ database, config, now: new Date(now) });

    if (state(database, 'paperBalanceUsd') < totalCost) {
      throw new Error('Insufficient paper balance');
    }

    const duplicate = database.prepare(
      'SELECT signal_id FROM paper_signal_executions WHERE signal_id = ?'
    ).get(signalId);

    if (duplicate) throw new Error('Signal already executed');

    database.prepare(`
      INSERT INTO paper_positions
      (id, token_address, pool_address, symbol, entry_price, quantity,
       cost_basis_usd, opened_at, last_price, highest_price, status, strategy)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OPEN', ?)
    `).run(
      positionId, tokenAddress, signal.pool_address, symbol || null,
      entryPrice, quantity, totalCost, now, entryPrice, entryPrice,
      signal.strategy
    );

    database.prepare(`
      INSERT INTO paper_signal_executions
      (signal_id, position_id, status, created_at)
      VALUES (?, ?, 'OPEN', ?)
    `).run(signalId, positionId, now);

    saveState(database, 'paperBalanceUsd',
      state(database, 'paperBalanceUsd') - totalCost);
  });

  execute();

  return {
    positionId,
    signalId,
    side: 'BUY',
    entryPrice,
    quantity,
    investedUsd: totalCost,
    feesUsd: entryFee
  };
}

export function closePaperPosition({
  database,
  positionId,
  marketPrice,
  config,
  reason = 'MANUAL',
  now = new Date().toISOString()
}) {
  validatePrice(marketPrice);
  assertPaperModeSafety(database);

  const position = database.prepare(`
    SELECT * FROM paper_positions
    WHERE id = ? AND status = 'OPEN'
  `).get(positionId);

  if (!position) throw new Error('Open paper position not found');

  const trading = config.trading;
  const exitPrice = marketPrice * (1 - trading.slippagePct / 100);
  const grossProceeds = position.quantity * exitPrice;
  const exitFee = grossProceeds * trading.feePctPerSide / 100;
  const netProceeds = grossProceeds - exitFee;
  const entryFee = position.cost_basis_usd -
    (position.quantity * position.entry_price);
  const totalFees = entryFee + exitFee;
  const pnl = netProceeds - position.cost_basis_usd;
  const pnlPct = pnl / position.cost_basis_usd * 100;

  const execute = database.transaction(() => {
    resetDailyPaperPnlIfNeeded(database, new Date(now));
    const current = database.prepare(`
      SELECT status FROM paper_positions WHERE id = ?
    `).get(positionId);

    if (current?.status !== 'OPEN') {
      throw new Error('Position already closed');
    }

    database.prepare(`
      INSERT INTO paper_trades
      (id, token_address, symbol, entry_price, exit_price,
       invested_usd, proceeds_usd, pnl_usd, pnl_pct,
       fees_usd, reason, opened_at, closed_at, strategy)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      randomUUID(), position.token_address, position.symbol,
      position.entry_price, exitPrice, position.cost_basis_usd,
      netProceeds, pnl, pnlPct, totalFees, reason,
      position.opened_at, now, position.strategy || 'LEGACY'
    );

    database.prepare(`
      UPDATE paper_positions SET
        last_price = ?, status = 'CLOSED'
      WHERE id = ? AND status = 'OPEN'
    `).run(exitPrice, positionId);

    database.prepare(`
      UPDATE paper_signal_executions
      SET status = 'CLOSED', closed_at = ?
      WHERE position_id = ?
    `).run(now, positionId);

    saveState(database, 'paperBalanceUsd',
      state(database, 'paperBalanceUsd') + netProceeds);

    saveState(database, 'realizedPnlUsd',
      state(database, 'realizedPnlUsd') + pnl);

    saveState(database, 'dailyRealizedPnlUsd',
      state(database, 'dailyRealizedPnlUsd') + pnl);
  });

  execute();

  return {
    positionId,
    side: 'SELL',
    exitPrice,
    proceedsUsd: netProceeds,
    feesUsd: totalFees,
    pnlUsd: pnl,
    pnlPct
  };
}
