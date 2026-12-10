import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { jest } from '@jest/globals';

const source = readFileSync(new URL('../../workers/crash-reporter/index.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
const { default: worker, ReportLedger } = await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));

const report = { type: 'crash', version: '1.15.0', signature: '11223344' };
const request = (body, headers = {}) => new Request('https://relay.example/report', {
  method: 'POST', headers, body: JSON.stringify(body),
});
const env = { GH_REPO: 'example/project', REPORT_TOKEN: 'fixture', REPORTS: {
  idFromName: name => name,
  get: () => ({ fetch: async (_url, init) => Response.json(JSON.parse(init.body)) }),
} };

test('requires a configured producer and destination', async () => {
  expect((await worker.fetch(request(report), {})).status).toBe(503);
  expect((await worker.fetch(request(report), env)).status).toBe(401);
});

test('forwards only validated report metadata to the repository ledger', async () => {
  const headers = { Authorization: 'Bearer fixture' };
  const res = await worker.fetch(request({ ...report, title: 'client title', body: 'details', labels: ['label'] }, headers), env);
  expect(await res.json()).toEqual(report);
  expect((await worker.fetch(request({ ...report, version: 'unknown' }, headers), env)).status).toBe(400);
  expect((await worker.fetch(request({ ...report, body: 'x'.repeat(96 * 1024) }, headers), env)).status).toBe(413);
});

function fakeStorage() {
  const values = new Map();
  return {
    get: async key => values.get(key), put: async (key, value) => values.set(key, value),
    getAlarm: async () => null, setAlarm: jest.fn(),
    transaction(fn) { return fn(this); },
  };
}

test('retries failed delivery and remembers success across ledger instances', async () => {
  const state = { storage: fakeStorage() };
  const ledger = new ReportLedger(state, env);
  const publish = jest.spyOn(ledger, 'deliver').mockRejectedValueOnce(new Error('fixture'))
    .mockResolvedValueOnce(Response.json({ status: 'created' }));
  expect((await ledger.fetch(request(report))).status).toBe(502);
  expect(await (await ledger.fetch(request(report))).json()).toEqual({ status: 'created' });
  const replacement = new ReportLedger(state, env);
  const laterPublish = jest.spyOn(replacement, 'deliver').mockRejectedValue(new Error('unexpected'));
  expect(await (await replacement.fetch(request(report))).json()).toEqual({ status: 'deduped' });
  expect(publish).toHaveBeenCalledTimes(2);
  expect(laterPublish).not.toHaveBeenCalled();
});
