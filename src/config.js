export const CONFIG = Object.freeze({
  app: {
    name: 'Kuttyma Solana Hunter',
    version: '2.8.0',
    host: '127.0.0.1',
    port: 3016
  },

  trading: {
    mode: 'PAPER',
    liveTradingEnabled: false,
    transactionSigningEnabled: false,
    startingBalanceUsd: 1000,
    maxOpenPositions: 5,
    positionSizeUsd: 50,
    stopLossPct: 15,
    takeProfitPct: 20,
    maxHoldMinutes: 15,
    feePctPerSide: 0.3,
    slippagePct: 2,
    dailyLossLimitPct: 10
  },

  wallets: {
    evaluationLimit: 50,
    minimumClosedTrades: 100,
    minimumWinRatePct: 0,
    qualificationRequiresVerifiedHistory: true
  },

  validation: {
    checkpointsMinutes: [5, 15, 30, 60, 240],
    observationWindowHours: 72
  },

  database: {
    file: './data/kuttyma-v28.sqlite'
  }
});
