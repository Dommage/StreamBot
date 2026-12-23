// Run after npm run build: node --test tests/panel-rename.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import express from 'express';
import session from 'express-session';
import ejs from 'ejs';
import config from '../dist/config.js';
import renameRoutes from '../dist/server/routes/rename.js';
import dashboardRoutes from '../dist/server/routes/dashboard.js';
import { requireAuth } from '../dist/server/middleware/auth.js';
import { createHash } from 'node:crypto';

test('the authenticated panel renames videos without overwriting files or losing download identity', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'panel-rename-'));
    const previousDirectory = config.videosDir;
    config.videosDir = directory;
    const app = express();
    app.use(express.urlencoded({ extended: true }));
    app.use(session({ secret: 'test', resave: false, saveUninitialized: false }));
    app.post('/test-session', (req, res) => {
        req.session.user = 'test';
        res.sendStatus(204);
    });
    app.use(requireAuth);
    app.use(renameRoutes);
    app.set('view engine', 'ejs');
    app.set('views', path.resolve('src/server/views'));
    app.use(dashboardRoutes);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const url = `http://127.0.0.1:${server.address().port}`;
    const rename = (filename, name, cookie = '', action = 'rename') => fetch(url + '/api/rename', {
        method: 'POST', redirect: 'manual',
        headers: { 'Content-Type': 'application/json', 'X-StreamBot-Action': action, Cookie: cookie },
        body: JSON.stringify({ filename, name })
    });
    try {
        fs.writeFileSync(path.join(directory, 'original.mp4'), 'video contents');
        assert.equal((await rename('original.mp4', 'changed')).status, 302);
        const login = await fetch(url + '/test-session', { method: 'POST' });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        assert.equal((await rename('original.mp4', 'changed', cookie, '')).status, 403);
        const name = "L'été #1 & suite";
        const result = await rename('original.mp4', name, cookie);
        assert.equal(result.status, 200);
        assert.equal((await result.json()).filename, name + '.mp4');
        assert.equal(fs.readFileSync(path.join(directory, name + '.mp4'), 'utf8'), 'video contents');
        assert.equal(fs.existsSync(path.join(directory, 'original.mp4')), false);
        const page = await fetch(url, { headers: { Cookie: cookie } }).then(response => response.text());
        assert.ok(page.includes(`data-copy-file="${ejs.escapeXML(path.join(directory, name + '.mp4'))}"`));
        assert.equal((await rename(name + '.mp4', name, cookie)).status, 200);
        fs.writeFileSync(path.join(directory, 'taken.mp4'), 'other contents');
        assert.equal((await rename(name + '.mp4', 'taken', cookie)).status, 409);
        assert.equal(fs.readFileSync(path.join(directory, 'taken.mp4'), 'utf8'), 'other contents');
        for (const invalid of ['', '  ', '../outside', '.hidden', 'a/b', 'a\\b', 'a\0b', 'é'.repeat(200)]) {
            assert.equal((await rename(name + '.mp4', invalid, cookie)).status, 400);
        }
        assert.equal((await rename('../outside.mp4', 'test', cookie)).status, 400);
        assert.equal((await rename('missing.mp4', 'test', cookie)).status, 404);
        fs.mkdirSync(path.join(directory, 'folder.mp4'));
        fs.symlinkSync(path.join(directory, name + '.mp4'), path.join(directory, 'link.mp4'));
        assert.equal((await rename('folder.mp4', 'test', cookie)).status, 400);
        assert.equal((await rename('link.mp4', 'test', cookie)).status, 400);

        const sourceUrl = 'https://example.org/watch';
        const id = createHash('sha256').update(sourceUrl).digest('hex').slice(0, 20);
        const downloaded = `Film [${id}].mkv`;
        fs.writeFileSync(path.join(directory, downloaded), 'downloaded');
        assert.equal((await rename(downloaded, 'Nouveau titre', cookie)).status, 200);
        assert.equal(fs.readFileSync(path.join(directory, `Nouveau titre [${id}].mkv`), 'utf8'), 'downloaded');
        const html = await ejs.renderFile('src/server/views/pages/dashboard.ejs', {
            files: [{ name: name + '.mp4', path: './videos/' + name + '.mp4', size: '14 B' }]
        });
        assert.ok(html.includes('id="renameForm"'));
        assert.ok(html.includes('data-rename-file="L&#39;été #1 &amp; suite.mp4"'));
        assert.ok(html.includes('data-copy-file="./videos/L&#39;été #1 &amp; suite.mp4"'));
        assert.ok(!html.includes('onclick="copyFileName('));
    } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        config.videosDir = previousDirectory;
        fs.rmSync(directory, { recursive: true, force: true });
    }
});
