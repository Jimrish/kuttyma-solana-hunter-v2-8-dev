import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createWalletAnalysisHandler } from './wallet-analysis-api.js';

const walletAddress = '11111111111111111111111111111111';

const database = {
  prepare: () => ({}),
  transaction: () => () => {}
};

function makeRequest(body, options = {}) {
  const req = Readable.from(body === null ? [] : [body]);
  req.method = options.method || 'POST';
  req.headers = {
    'content-type': options.contentType || 'application/json',
    ...(options.contentLength
      ? { 'content-length': String(options.contentLength) }
      : {})
  };
  return req;
}

function makeResponse() {
  return {
    status: null,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    }
  };
}

async function invoke(handler, body, options = {}) {
  const req = makeRequest(body, options);
  const res = makeResponse();
  await handler(req, res);
  return {
    status: res.status,
    data: res.body ? JSON.parse(res.body) : null,
    headers: res.headers
  };
}

function createHandler(overrides = {}) {
  return createWalletAnalysisHandler({
    database,
    validateAddress: address => address === walletAddress,
    runner: async () => ({
      analyzed: 1,
      historicalCoverageVerified: false,
      qualifiedForWalletRanking: false,
      tradingExecuted: false
    }),
    ...overrides
  });
}

test('valid wallet request invokes runner with 50 transaction limit', async () => {
  let received;

  const handler = createHandler({
    runner: async args => {
      received = args;
      return { analyzed: 1 };
    }
  });

  const result = await invoke(
    handler,
    JSON.stringify({ walletAddress })
  );

  assert.equal(result.status, 200);
  assert.equal(received.walletAddress, walletAddress);
  assert.equal(received.limits.maxTransactions, 50);
  assert.equal(result.data.safety.transactionLimit, 50);
  assert.equal(result.data.safety.tradingExecuted, false);
});

test('invalid wallet address is rejected', async () => {
  const result = await invoke(
    createHandler(),
    JSON.stringify({ walletAddress: 'invalid' })
  );

  assert.equal(result.status, 400);
});

test('GET method is rejected', async () => {
  const result = await invoke(
    createHandler(),
    null,
    { method: 'GET' }
  );

  assert.equal(result.status, 405);
});

test('invalid JSON is rejected', async () => {
  const result = await invoke(createHandler(), '{invalid');

  assert.equal(result.status, 400);
});

test('additional request fields are rejected', async () => {
  const result = await invoke(
    createHandler(),
    JSON.stringify({ walletAddress, maxTransactions: 500 })
  );

  assert.equal(result.status, 400);
});

test('oversized request body is rejected', async () => {
  const result = await invoke(
    createHandler(),
    'x'.repeat(1025)
  );

  assert.equal(result.status, 413);
});

test('concurrent analysis requests are rejected', async () => {
  let release;
  let started;

  const startedPromise = new Promise(resolve => {
    started = resolve;
  });

  const gate = new Promise(resolve => {
    release = resolve;
  });

  const handler = createHandler({
    runner: async () => {
      started();
      await gate;
      return { analyzed: 1 };
    }
  });

  const first = invoke(handler, JSON.stringify({ walletAddress }));

  await startedPromise;

  const second = await invoke(
    handler,
    JSON.stringify({ walletAddress })
  );

  assert.equal(second.status, 409);

  release();

  const firstResult = await first;
  assert.equal(firstResult.status, 200);
});
