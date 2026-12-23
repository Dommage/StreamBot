import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createServer } from 'node:net';

test('the panel saves complete uploads and cleans up cancelled transfers', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'chunk-upload-'));
    const src = path.resolve('src');
    fs.symlinkSync(src, path.join(directory, 'src'));
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const port = (probe.address() as { port: number }).port;
    await new Promise<void>(resolve => probe.close(() => resolve()));
    const server = Bun.spawn([process.execPath, path.join(src, 'server/index.ts')], {
        cwd: directory, env: { ...process.env, NODE_ENV: 'test', SERVER_PORT: String(port),
            SERVER_USERNAME: 'test', SERVER_PASSWORD: 'fixture', VIDEOS_DIR: './videos', PREVIEW_CACHE_DIR: './tmp/previews' },
        stdout: 'ignore', stderr: 'inherit'
    });
    const url = `http://127.0.0.1:${port}`;
    const videos = path.join(directory, 'videos');
    const first = Buffer.alloc(32 * 1024 * 1024, 1);
    const last = Buffer.from([2, 3, 4]);
    const size = first.length + last.length;
    const file = 'Vidéo #1.mp4';
    try {
        let ready = false;
        for (let i = 0; i < 100 && !ready; i++) {
            ready = await fetch(url + '/login').then(r => r.ok, () => false);
            if (!ready) await Bun.sleep(50);
        }
        expect(ready).toBe(true);
        const login = await fetch(url + '/login', { method: 'POST', redirect: 'manual',
            body: new URLSearchParams({ username: 'test', password: 'fixture' }) });
        const cookie = login.headers.get('set-cookie')!.split(';')[0];
        const send = (id: string, body: Buffer, offset: number, session = cookie) => fetch(url + '/api/upload/chunk', {
            method: 'POST', redirect: 'manual', body,
            headers: { Cookie: session, 'Content-Type': 'application/octet-stream', 'X-StreamBot-Upload-ID': id,
                'X-StreamBot-Upload-Name': encodeURIComponent(file), 'X-StreamBot-Upload-Size': String(size),
                'X-StreamBot-Upload-Offset': String(offset) }
        });
        const id = 'a'.repeat(32);
        expect((await send(id, last, 0, '')).status).toBe(302);
        expect(await (await send(id, first, 0)).json()).toEqual({ offset: first.length, complete: false });
        expect(fs.existsSync(path.join(videos, file))).toBe(false);
        expect(await fetch(url, { headers: { Cookie: cookie } }).then(r => r.text())).not.toContain('.upload-');
        expect((await send(id, last, first.length - 1)).status).toBe(409);
        expect(await (await send(id, last, first.length)).json()).toEqual({ offset: size, complete: true });
        expect(fs.readFileSync(path.join(videos, file)).equals(Buffer.concat([first, last]))).toBe(true);

        const cancelled = 'b'.repeat(32);
        expect((await send(cancelled, first, 0)).ok).toBe(true);
        expect((await fetch(url + '/api/upload/chunk', { method: 'DELETE',
            headers: { Cookie: cookie, 'X-StreamBot-Upload-ID': cancelled } })).status).toBe(204);
        expect((await send(cancelled, last, first.length)).status).toBe(409);
        expect(fs.readdirSync(videos)).toEqual([file]);
        expect(fs.readFileSync(path.join(videos, file)).equals(Buffer.concat([first, last]))).toBe(true);
    } finally {
        server.kill();
        await server.exited;
        fs.rmSync(directory, { recursive: true, force: true });
    }
}, 15000);
