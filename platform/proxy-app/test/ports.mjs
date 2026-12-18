import net from 'node:net';

// A port for a test that must pass an explicit PORT (not 0) to the server. Picked below the ephemeral ranges (Linux 32768+,
// macOS 49152+), so the kernel never hands it to an outgoing connection such as a Postgres client, and checked free on
// 0.0.0.0 (where the server binds) just before use. A random port in 41000-45000 collided on CI (EADDRINUSE, PR #438).
export async function freeFixedPort() {
    for (let i = 0; i < 50; i++) {
        const port = 20000 + Math.floor(Math.random() * 11000);
        const ok = await new Promise((resolve) => {
            const s = net.createServer();
            s.once('error', () => resolve(false));
            s.listen(port, '0.0.0.0', () => s.close(() => resolve(true)));
        });
        if (ok) return port;
    }
    throw new Error('no free port in 20000-30999');
}
