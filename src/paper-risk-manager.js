function readState(database, key) {
  const row = database.prepare(
    'SELECT value FROM system_state WHERE key = ?'
  ).get(key);

  if (!row) throw new Error(`Missing state: ${key}`);
  return JSON.parse(row.value);
}

export function resetDailyPaperPnlIfNeeded(database, now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const row = database.prepare(
    "SELECT value FROM system_state WHERE key = 'dailyRealizedPnlDate'"
  ).get();

  if (!row || JSON.parse(row.value) !== today) {
    database.prepare(`
      INSERT INTO system_state (key, value, updated_at)
      VALUES ('dailyRealizedPnlDate', ?, CURRENT_TIMESTAMP)
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = CURRENT_TIMESTAMP
    `).run(JSON.stringify(today));

    database.prepare(`
      UPDATE system_state
      SET value = '0', updated_at = CURRENT_TIMESTAMP
      WHERE key = 'dailyRealizedPnlUsd'
    `).run();
    return 0;
  }

  return readState(database, 'dailyRealizedPnlUsd');
}

export function checkPaperEntryRisk({
  database,
  config,
  now = new Date()
}) {
  const trading = config.trading;

  if (readState(database, 'tradingMode') !== 'PAPER') {
    throw new Error('PAPER mode required');
  }

  if (readState(database, 'liveTradingEnabled') !== false ||
      readState(database, 'transactionSigningEnabled') !== false) {
    throw new Error('Live execution safeguards violated');
  }

  if (readState(database, 'paperRunning') !== true) {
    throw new Error('Paper trading is not enabled');
  }

  const dailyPnl = resetDailyPaperPnlIfNeeded(database, now);
  const dailyLimit = trading.startingBalanceUsd *
    trading.dailyLossLimitPct / 100;

  if (dailyPnl <= -dailyLimit) {
    throw new Error('Daily paper loss limit reached');
  }

  const open = database.prepare(
    "SELECT COUNT(*) AS count FROM paper_positions WHERE status = 'OPEN'"
  ).get().count;

  if (open >= trading.maxOpenPositions) {
    throw new Error('Maximum open positions reached');
  }

  const balance = readState(database, 'paperBalanceUsd');
  const required = trading.positionSizeUsd *
    (1 + trading.feePctPerSide / 100);

  if (balance < required) {
    throw new Error('Insufficient paper balance');
  }

  return {
    allowed: true,
    openPositions: open,
    availableBalanceUsd: balance,
    dailyRealizedPnlUsd: dailyPnl,
    dailyLossLimitUsd: dailyLimit,
    checkedAt: now.toISOString()
  };
}

export function evaluatePaperExit({
  position,
  marketPrice,
  config,
  now = new Date()
}) {
  if (!position || position.status !== 'OPEN') {
    throw new Error('An open paper position is required');
  }

  if (!Number.isFinite(marketPrice) || marketPrice <= 0) {
    throw new Error('Invalid market price');
  }

  const trading = config.trading;
  const changePct =
    (marketPrice / position.entry_price - 1) * 100;

  const heldMs = now.getTime() -
    new Date(position.opened_at).getTime();

  if (changePct <= -trading.stopLossPct) {
    return { shouldExit: true, reason: 'STOP_LOSS', changePct };
  }

  if (changePct >= trading.takeProfitPct) {
    return { shouldExit: true, reason: 'TAKE_PROFIT', changePct };
  }

  if (heldMs >= trading.maxHoldMinutes * 60 * 1000) {
    return { shouldExit: true, reason: 'MAX_HOLD_TIME', changePct };
  }

  return { shouldExit: false, reason: 'HOLD', changePct };
}
