// Stand-in for lib/api in render tests: nothing is sent anywhere. Every call is recorded in `calls`.
export const calls: Array<{ method: string; path: string; body?: unknown }> = [];
export const api = {
  get: async (path: string) => { calls.push({ method: 'GET', path }); throw new Error('offline'); },
  post: async (path: string, body?: unknown) => { calls.push({ method: 'POST', path, body }); return {}; },
};
