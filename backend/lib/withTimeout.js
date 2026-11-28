/** Resolves to `fallback` when `promise` takes longer than `ms` (or rejects). Never rejects, and never leaves a timer running. */
export function withTimeout(promise, ms, fallback) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, ms, fallback); timer.unref?.(); });
    return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
}
