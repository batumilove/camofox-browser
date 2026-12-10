import { jest } from '@jest/globals';
import { createOriginPolicy, installOriginPolicy } from '../../lib/egress.js';

test('a scoped listener needs an explicit list of HTTPS origins', () => {
  expect(() => createOriginPolicy([], true)).toThrow();
  expect(createOriginPolicy([], false)).toBeNull();
  expect(() => createOriginPolicy(['http://docs.example'], true)).toThrow();
});

test('installs the approved-origin and socket policy on a new context', async () => {
  const context = { route: jest.fn(), routeWebSocket: jest.fn() };
  const allow = createOriginPolicy(['https://docs.example'], true);
  await installOriginPolicy(context, allow);
  const route = url => ({ request: () => ({ url: () => url }), continue: jest.fn(), abort: jest.fn() });
  const approved = route('https://docs.example/article');
  const other = route('https://other.example/article');
  const handler = context.route.mock.calls[0][1];
  handler(approved);
  handler(other);
  expect(approved.continue).toHaveBeenCalledTimes(1);
  expect(other.abort).toHaveBeenCalledTimes(1);
  const socket = { close: jest.fn() };
  context.routeWebSocket.mock.calls[0][1](socket);
  expect(socket.close).toHaveBeenCalledTimes(1);
});
