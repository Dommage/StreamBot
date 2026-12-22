import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('completed downloads survive replay and restart; concurrent requests share one download', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'video-library-'));
    const module = path.resolve('src/utils/video-library.ts');
    fs.mkdirSync(path.join(directory, 'scripts'));
    fs.writeFileSync(path.join(directory, 'scripts/yt-dlp'), `#!/usr/bin/env python3
import sys, pathlib, time
out = pathlib.Path(sys.argv[sys.argv.index('--output') + 1].replace('%(ext)s', 'mkv'))
with open('download-count', 'a') as counter: counter.write('download\\n')
out.with_suffix('.part').write_text('partial')
time.sleep(0.05)
if 'fail' in sys.argv[1]: sys.exit(1)
out.write_text('completed media')
`, { mode: 0o700 });
    const run = async (code: string) => {
        const proc = Bun.spawn([process.execPath, '-e', `import {downloadToLibrary, savedVideo, libraryFiles} from ${JSON.stringify(module)};${code}`], {
            cwd: directory, env: { ...process.env, VIDEOS_DIR: './videos', YTDLP_COOKIES_PATH: '' },
            stdout: 'pipe', stderr: 'pipe'
        });
        const output = await new Response(proc.stdout).text();
        const errors = await new Response(proc.stderr).text();
        expect(await proc.exited).toBe(0);
        expect(errors).toBe('');
        return JSON.parse(output.trim());
    };
    try {
        const first = await run(`
            const a=downloadToLibrary('https://example.org/film', '../../A movie');
            const b=downloadToLibrary('https://example.org/film', '../../A movie');
            const [one,two]=await Promise.all([a,b]);
            console.log(JSON.stringify({one,two,files:libraryFiles()}));`);
        expect(first.one).toBe(first.two);
        expect(path.dirname(first.one)).toBe(path.join(directory, 'videos'));
        expect(first.one.endsWith('.mkv')).toBe(true);
        expect(fs.readFileSync(first.one, 'utf8')).toBe('completed media');
        expect(first.files).toHaveLength(1);
        expect(fs.readFileSync(path.join(directory, 'download-count'), 'utf8').trim().split('\n')).toHaveLength(1);
        const replay = await run(`console.log(JSON.stringify(await downloadToLibrary('https://example.org/film','Changed title')));`);
        expect(replay).toBe(first.one);
        const mediaModule = path.resolve('src/services/media.ts');
        const resolved = await run(`const {MediaService}=await import(${JSON.stringify(mediaModule)});
            console.log(JSON.stringify(await new MediaService().resolveMediaSource('https://example.org/film')));`);
        expect(resolved.type).toBe('local');
        expect(resolved.url).toBe(first.one);
        expect(fs.readFileSync(path.join(directory, 'download-count'), 'utf8').trim().split('\n')).toHaveLength(1);
        const other = await run(`console.log(JSON.stringify(await downloadToLibrary('https://example.org/other','../../A movie')));`);
        expect(other).not.toBe(first.one);
        const failure = await run(`let failed=false;try{await downloadToLibrary('https://example.org/fail','Failure');}catch{failed=true;}console.log(JSON.stringify({failed,files:libraryFiles()}));`);
        expect(failure.failed).toBe(true);
        expect(failure.files).toHaveLength(2);
        expect(fs.readdirSync(path.join(directory, 'videos')).some(name => name.startsWith('.download-'))).toBe(false);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}, 15000);

test('recorded remote videos are downloaded, live broadcasts remain streaming, and finalization keeps the file', async () => {
    const { StreamingService } = await import('../src/services/streaming.js');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'library-finalize-'));
    const file = path.join(directory, 'saved.mp4');
    fs.writeFileSync(file, 'completed media');
    const service: any = Object.create(StreamingService.prototype);
    service.playbackSession = 1;
    service.streamStatus = { manualStop: false };
    service.controller = { signal: { aborted: false } };
    let advanced = false;
    service.handleQueueAdvancement = async () => { advanced = true; };
    const cases = [
        { type: 'youtube', isLive: false, download: true },
        { type: 'url', downloadable: true, download: true },
        { type: 'twitch', isLive: false, download: true },
        { type: 'youtube', isLive: true, download: false },
        { type: 'twitch', isLive: true, download: false },
        { type: 'url', download: false },
    ];
    try {
        for (const entry of cases) {
            let downloads = 0;
            let downloadedUrl = '';
            service.mediaService = {
                resolveMediaSource: async () => ({ ...entry, url: 'https://cdn.example.org/stream', title: 'Film' }),
                downloadYouTubeVideo: async (url: string) => { downloads++; downloadedUrl = url; return file; }
            };
            const message = { reply: async () => ({ delete: async () => {} }) };
            const prepared = await service.prepareVideoSource(message, 'https://example.org/watch');
            expect(downloads).toBe(entry.download ? 1 : 0);
            expect(prepared.inputForFfmpeg).toBe(entry.download ? file : 'https://cdn.example.org/stream');
            if (entry.download) expect(downloadedUrl).toBe(entry.type === 'youtube' ? 'https://cdn.example.org/stream' : 'https://example.org/watch');
            await service.finalizeStream(message, 1);
            expect(fs.existsSync(file)).toBe(true);
        }
        expect(advanced).toBe(true);
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
});

test('YouTube search preserves live detection instead of trying to archive a broadcast', async () => {
    const { MediaService } = await import('../src/services/media.js');
    const service: any = new MediaService();
    service.youtube = {
        searchAndGetPageUrl: async () => ({ pageUrl: 'https://www.youtube.com/watch?v=live', title: 'Live' }),
        getVideoInfo: async () => ({ title: 'Live', videoDetails: { isLiveContent: true } }),
        getLiveStreamUrl: async () => 'https://example.org/live.m3u8'
    };
    const source = await service.searchAndPlayYouTube('live broadcast');
    expect(source.isLive).toBe(true);
    expect(source.url).toBe('https://example.org/live.m3u8');
});
