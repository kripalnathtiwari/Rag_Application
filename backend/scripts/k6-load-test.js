import http from 'k6/http';
import { check, sleep } from 'k6';

/**
 * k6 Load & Performance Test Script
 *
 * Usage examples (PowerShell):
 *   k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=sustained_retrieval scripts/k6-load-test.js
 *   k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=chat_100 scripts/k6-load-test.js
 *   k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=chat_500 scripts/k6-load-test.js
 *   k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=ingest_100 scripts/k6-load-test.js
 */

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3000';
const SCENARIO = __ENV.SCENARIO || 'sustained_retrieval';

const scenarios = {
  chat_100: {
    executor: 'constant-vus',
    vus: 100,
    duration: '30s',
    exec: 'chatFlow',
  },
  chat_500: {
    executor: 'constant-vus',
    vus: 500,
    duration: '30s',
    exec: 'chatFlow',
  },
  ingest_100: {
    executor: 'per-vu-iterations',
    vus: 100,
    iterations: 1,
    exec: 'ingestFlow',
  },
  sustained_retrieval: {
    executor: 'ramping-vus',
    startVUs: 10,
    stages: [
      { duration: '15s', target: 50 },
      { duration: '30s', target: 100 },
      { duration: '15s', target: 0 },
    ],
    exec: 'retrievalFlow',
  },
};

export const options = {
  scenarios: {
    active: scenarios[SCENARIO] || scenarios.sustained_retrieval,
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(50)', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.05'],
    http_req_duration: ['p(95)<3000'],
  },
};

export function setup() {
  const email = `k6-${Date.now()}@example.com`;
  const password = 'K6LoadTestPassword123!';
  const res = http.post(
    `${BASE_URL}/api/v1/auth/register`,
    JSON.stringify({ email, password, tenantName: `K6 Load Org ${Date.now()}` }),
    { headers: { 'Content-Type': 'application/json' } },
  );

  check(res, { 'setup register 201': (r) => r.status === 201 });
  const body = res.json();
  return {
    accessToken: body?.data?.tokens?.accessToken || '',
  };
}

export function retrievalFlow(data) {
  const res = http.post(
    `${BASE_URL}/api/v1/search/hybrid`,
    JSON.stringify({ query: 'binary search time complexity', topK: 8 }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.accessToken}`,
      },
    },
  );
  check(res, { 'hybrid search 200': (r) => r.status === 200 });
  sleep(0.2);
}

export function chatFlow(data) {
  const res = http.post(
    `${BASE_URL}/api/v1/rag/chat`,
    JSON.stringify({ question: 'How does binary search work?', stream: false }),
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${data.accessToken}`,
      },
    },
  );
  check(res, { 'chat status ok': (r) => r.status === 200 });
  sleep(0.3);
}

export function ingestFlow(data) {
  const payloadText = `Load test document for VU ${__VU} iteration ${__ITER} at ${Date.now()}`;
  const res = http.post(
    `${BASE_URL}/api/v1/documents`,
    {
      file: http.file(payloadText, `k6-doc-${__VU}-${__ITER}.txt`, 'text/plain'),
      title: `K6 Doc ${__VU}`,
    },
    {
      headers: {
        Authorization: `Bearer ${data.accessToken}`,
      },
    },
  );
  check(res, { 'ingest accepted 202': (r) => r.status === 202 });
}
