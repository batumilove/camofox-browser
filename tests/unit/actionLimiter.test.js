import { EventEmitter } from 'node:events';
import { jest } from '@jest/globals';
import { createActionLimiter } from '../../lib/action-limiter.js';

test('cancelled and timed-out waiters release capacity for a later caller', async () => {
  jest.useFakeTimers();
  try {
    const run = createActionLimiter({ perUser: 1, maxActive: 1, maxQueued: 1, waitMs: 10 });
    let release;
    const running = run('reader', () => new Promise(resolve => { release = resolve; }));
    const waitingWork = jest.fn();
    const response = new EventEmitter();
    const waiting = run('reader', waitingWork, response);
    await expect(run('reader', waitingWork)).rejects.toMatchObject({ statusCode: 429 });
    await expect(run('other', waitingWork)).rejects.toMatchObject({ statusCode: 429 });
    response.emit('close');
    await expect(waiting).rejects.toMatchObject({ statusCode: 499 });
    expect(response.listenerCount('close')).toBe(0);

    const overdue = run('reader', waitingWork);
    const rejected = expect(overdue).rejects.toMatchObject({ statusCode: 429 });
    await jest.advanceTimersByTimeAsync(10);
    await rejected;
    const next = run('reader', () => 'article');
    release();
    await running;
    await expect(next).resolves.toBe('article');
    expect(waitingWork).not.toHaveBeenCalled();
    await expect(run('other', () => 'done')).resolves.toBe('done');
  } finally {
    jest.useRealTimers();
  }
});
