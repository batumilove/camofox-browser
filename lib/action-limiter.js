export function createActionLimiter({ perUser, maxActive = 32, maxQueuedPerUser = 16, maxQueued = 128, waitMs = 30000 }) {
  const userConcurrency = new Map();
  let queuedActions = 0;
  let activeActions = 0;

  return async function run(userId, operation, response) {
    if (response?.destroyed) throw Object.assign(new Error('Client disconnected'), { statusCode: 499 });
    const key = String(userId);
    let state = userConcurrency.get(key);
    if (activeActions >= maxActive && (!state || state.active < perUser)) {
      throw Object.assign(new Error('Action capacity reached'), { statusCode: 429 });
    }
    if (!state) {
      state = { active: 0, queue: [] };
      userConcurrency.set(key, state);
    }
    if (state.active >= perUser) {
      if (state.queue.length >= maxQueuedPerUser || queuedActions >= maxQueued) throw Object.assign(new Error('Action queue full'), { statusCode: 429 });
      await new Promise((resolve, reject) => {
        function cleanup() {
          clearTimeout(timer);
          response?.off('close', disconnect);
          queuedActions--;
        }
        function wake() {
          cleanup();
          resolve();
        }
        function cancel(message, statusCode) {
          const index = state.queue.indexOf(wake);
          if (index < 0) return;
          state.queue.splice(index, 1);
          cleanup();
          reject(Object.assign(new Error(message), { statusCode }));
        }
        const disconnect = () => cancel('Client disconnected', 499);
        const timer = setTimeout(() => cancel('Action queue timed out', 429), waitMs);
        response?.once('close', disconnect);
        queuedActions++;
        state.queue.push(wake);
      });
    } else {
      state.active++;
      activeActions++;
    }
    try {
      if (response?.destroyed) throw Object.assign(new Error('Client disconnected'), { statusCode: 499 });
      return await operation();
    } finally {
      if (state.queue.length) state.queue.shift()(); // Transfer the active slot directly.
      else {
        state.active--;
        activeActions--;
      }
      if (state.active === 0 && state.queue.length === 0) {
        userConcurrency.delete(key);
      }
    }
  };
}
