import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createServer } from 'node:net';

test('Discord and the authenticated panel save single YouTube videos to the same library', async () => {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'youtube-download-'));
	const src = path.resolve('src');
	let panel: ReturnType<typeof Bun.spawn> | undefined;
	try {
		fs.symlinkSync(src, path.join(directory, 'src'));
		fs.mkdirSync(path.join(directory, 'scripts'));
		fs.writeFileSync(path.join(directory, 'scripts/yt-dlp'), `#!/usr/bin/env python3
import json, pathlib, sys
url = sys.argv[1]
if '--dump-single-json' in sys.argv:
    print(json.dumps({'id': url[-11:], 'title': 'Test video', 'is_live': 'live' in url}))
else:
    assert '--no-playlist' in sys.argv
    output = sys.argv[sys.argv.index('--output') + 1]
    pathlib.Path(output.replace('%(ext)s', 'mp4')).write_text('completed video')
`, { mode: 0o700 });
		const probe = createServer().listen(0, '127.0.0.1');
		await once(probe, 'listening');
		const { port } = probe.address() as { port: number };
		await new Promise<void>(resolve => probe.close(() => resolve()));
		const env = { ...process.env, NODE_ENV: 'test', SERVER_PORT: String(port), SERVER_USERNAME: 'test',
			SERVER_PASSWORD: 'fixture', VIDEOS_DIR: './videos', YTDLP_COOKIES_PATH: '',
			PREVIEW_CACHE_DIR: './tmp/previews', GUILD_ID: '', COMMAND_CHANNEL_ID: '' };
		const discordVideo = 'https://youtu.be/fixture0001';
		const discord = Bun.spawn([process.execPath, '-e', `
			import DownloadCommand from ${JSON.stringify(path.join(src, 'commands/download.ts'))};
			const message = { reply: async () => ({ edit: async ({content}) => console.log(content) }) };
			const context = { args: [${JSON.stringify(discordVideo)}], message };
			Object.defineProperty(context, 'streamingService', { get() { throw new Error('Touched playback'); } });
			await new DownloadCommand().execute(context);
		`], { cwd: directory, env });
		const confirmation = await new Response(discord.stdout).text();
		expect(await discord.exited).toBe(0);
		expect(confirmation).toContain('Saved to the library: Test video');
		const [discordFile] = fs.readdirSync(path.join(directory, 'videos'));

		panel = Bun.spawn([process.execPath, path.join(src, 'server/index.ts')], { cwd: directory, env });
		const baseUrl = `http://127.0.0.1:${port}`;
		for (let attempt = 0; attempt < 100; attempt++) {
			if (await fetch(baseUrl + '/login').then(response => response.ok, () => false)) break;
			await Bun.sleep(50);
		}
		const download = (url: string, cookie = '', action = 'youtube-download') => fetch(baseUrl + '/api/youtube/download', {
			method: 'POST', redirect: 'manual', body: JSON.stringify({ url }),
			headers: { Cookie: cookie, 'Content-Type': 'application/json', 'X-StreamBot-Action': action }
		});
		expect((await download(discordVideo)).status).toBe(302);
		const login = await fetch(baseUrl + '/login', { method: 'POST', redirect: 'manual',
			body: new URLSearchParams({ username: 'test', password: 'fixture' }) });
		const cookie = login.headers.get('set-cookie')!.split(';')[0];
		expect((await download(discordVideo, cookie, '')).status).toBe(403);
		expect((await download('https://www.youtube.com/playlist?list=fixture', cookie)).status).toBe(400);
		expect((await download('https://youtube.com.example.org/watch?v=fixture0001', cookie)).status).toBe(400);
		expect((await download('https://www.youtube.com/live/fixture0003', cookie)).status).toBe(422);
		expect(await download(discordVideo, cookie).then(response => response.json())).toEqual({ filename: discordFile });

		const response = await download('https://www.youtube.com/shorts/fixture0002', cookie);
		expect(response.status).toBe(200);
		const { filename } = await response.json();
		expect(filename).not.toBe(discordFile);
		expect(fs.readFileSync(path.join(directory, 'videos', filename), 'utf8')).toBe('completed video');
		expect(fs.readdirSync(path.join(directory, 'videos')).sort()).toEqual([discordFile, filename].sort());
		const dashboard = await fetch(baseUrl, { headers: { Cookie: cookie } }).then(response => response.text());
		expect(dashboard).toContain('id="youtubeDownloadForm"');
		expect(dashboard).toContain(filename);
	} finally {
		panel?.kill();
		await panel?.exited;
		fs.rmSync(directory, { recursive: true, force: true });
	}
}, 15000);
