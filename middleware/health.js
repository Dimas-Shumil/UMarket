// Single-flight database probe with bounded response time, adapted from SibDel.
export function createHealthHandler({ probe, timeoutMs = 3000 }) {
  let pending;
  return async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    let timer;
    try {
      if (!pending) pending = Promise.resolve().then(probe).finally(() => { pending = undefined; });
      await Promise.race([pending, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Health timeout')), timeoutMs);
      })]);
      return res.status(200).json({ ok: true, service: 'jewelry-market', database: 'ok' });
    } catch {
      return res.status(503).json({ ok: false, service: 'jewelry-market', database: 'unavailable' });
    } finally { clearTimeout(timer); }
  };
}
