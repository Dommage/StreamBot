import { expect, test } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('cancelling a download kills yt-dlp and its child process, removes partials, and permits retry', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'download-cancel-'));
    const module = path.resolve('src/utils/video-library.ts');
    fs.mkdirSync(path.join(directory, 'scripts'));
    fs.writeFileSync(path.join(directory, 'scripts/yt-dlp'), `#!/usr/bin/env python3
import sys, pathlib, subprocess, time
out = pathlib.Path(sys.argv[sys.argv.index('--output') + 1].replace('%(ext)s', 'mkv'))
if pathlib.Path('retry').exists():
    out.write_text('complete')
    sys.exit(0)
out.with_suffix('.part').write_text('partial')
child = subprocess.Popen([sys.executable, '-c', "import signal,pathlib,os,time; signal.signal(signal.SIGTERM, signal.SIG_IGN); pathlib.Path('child-ready').write_text(str(os.getpid())); time.sleep(60)"])
while not pathlib.Path('child-ready').exists(): time.sleep(0.01)
pathlib.Path('ready').write_text(str(child.pid))
time.sleep(60)
`, { mode: 0o700 });
    try {
        const proc = Bun.spawn([process.execPath, '-e', `
            import fs from 'node:fs';
            import {downloadToLibrary, libraryFiles} from ${JSON.stringify(module)};
            const controller = new AbortController();
            const download = downloadToLibrary('https://example.org/movie', 'Film');
            const duplicate = downloadToLibrary('https://example.org/movie', 'Film', {}, controller.signal);
            const settled = Promise.all([download, duplicate].map(task => task.then(() => 'success', error => error.name)));
            const deadline = Date.now() + 5000;
            while (!fs.existsSync('ready')) {
                if (Date.now() > deadline) throw new Error('Downloader did not start');
                await Bun.sleep(10);
            }
            controller.abort();
            const outcome = await settled;
            const child = Number(fs.readFileSync('child-ready', 'utf8'));
            const childState = fs.existsSync('/proc/' + child + '/stat') ? fs.readFileSync('/proc/' + child + '/stat', 'utf8').split(' ')[2] : 'gone';
            const partials = fs.readdirSync('videos');
            fs.writeFileSync('retry', 'yes');
            const retry = await downloadToLibrary('https://example.org/movie', 'Film');
            console.log(JSON.stringify({outcome, childState, partials, files:libraryFiles(), content:fs.readFileSync(retry, 'utf8')}));
        `], { cwd: directory, env: { ...process.env, VIDEOS_DIR: './videos', YTDLP_COOKIES_PATH: '' }, stdout: 'pipe', stderr: 'pipe' });
        const output = await new Response(proc.stdout).text();
        const errors = await new Response(proc.stderr).text();
        expect(await proc.exited).toBe(0);
        expect(errors).toBe('');
        const result = JSON.parse(output.trim());
        expect(result.outcome).toEqual(['AbortError', 'AbortError']);
        expect(['gone', 'Z', 'X']).toContain(result.childState);
        expect(result.partials).toEqual([]);
        expect(result.files).toHaveLength(1);
        expect(result.content).toBe('complete');
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}, 15000);

test('Discord cancel stops preparation before voice joins, preserves the next item, and handles repeated requests', async () => {
    const { StreamingService } = await import('../src/services/streaming.js');
    const { QueueService } = await import('../src/services/queue.js');
    const { CommandManager } = await import('../src/commands/manager.js');
    const { handleMessageCreate } = await import('../src/events/messageCreate.js');
    const config = (await import('../src/config.js')).default;
    const oldPrefix = config.prefix;
    config.prefix = '!!';
    try {
        const service: any = Object.create(StreamingService.prototype);
        service.playbackSession = 0;
        service.failedVideos = new Set();
        service.streamStatus = { playing: false, joined: false, manualStop: false, channelInfo: {} };
        service.queueService = new QueueService();
        let joined = false;
        service.streamer = { stopStream() {}, leaveVoice() {}, client: { user: { setActivity() {} } } };
        service.ensureVoiceConnection = async () => { joined = true; };
        let signal: AbortSignal | undefined;
        service.mediaService = {
            resolveMediaSource: async () => ({ type: 'youtube', title: 'Film', url: 'https://example.org/movie' }),
            downloadYouTubeVideo: async (_url: string, _title: string, _headers: unknown, currentSignal: AbortSignal) => {
                signal = currentSignal;
                await new Promise<void>((_resolve, reject) => currentSignal.addEventListener('abort', () => reject(currentSignal.reason), { once: true }));
            }
        };
        await service.queueService.add('https://example.org/movie', 'Film', 'viewer', 'youtube');
        await service.queueService.add('next.mkv', 'Next', 'viewer', 'local');
        const messages: string[] = [];
        const message: any = { author: { id: 'viewer', username: 'viewer' }, client: { user: { id: 'bot' } },
            channel: { send: async (text: string) => { messages.push(text); } }, react: async () => {},
            reply: async (text: string) => { messages.push(text); return { delete: async () => {}, edit: async (text: string) => { messages.push(text); } }; } };
        const manager = new CommandManager();
        const deadline = Date.now() + 5000;
        while (!manager.getCommand('cancel')) {
            if (Date.now() > deadline) throw new Error('Cancel command was not registered');
            await Bun.sleep(10);
        }
        const playback = service.playFromQueue(message);
        while (!signal) await Bun.sleep(10);
        await handleMessageCreate({ ...message, content: '!!cancel' }, [], service.streamStatus, service, manager);
        await playback;
        expect(signal.aborted).toBe(true);
        expect(joined).toBe(false);
        expect(service.failedVideos.size).toBe(0);
        expect(service.queueService.getQueue().map((item: any) => item.title)).toEqual(['Next']);
        expect(service.queueService.getQueueStatus().isPlaying).toBe(false);
        expect(service.streamStatus.playing).toBe(false);
        expect(messages.some(text => text.includes('Download cancelled'))).toBe(true);
        expect(messages.some(text => text.includes('Failed to download'))).toBe(false);
        await handleMessageCreate({ ...message, content: '!!cancel' }, [], service.streamStatus, service, manager);
        expect(messages.at(-1)).toContain('No download is currently in progress');
        let resumed = false;
        service.playFromQueue = async () => { resumed = true; };
        await handleMessageCreate({ ...message, content: '!!queue play' }, [], service.streamStatus, service, manager);
        expect(resumed).toBe(true);
    } finally {
        config.prefix = oldPrefix;
    }
});

test('cancel works while the initial download notification is still being sent', async () => {
    const { StreamingService } = await import('../src/services/streaming.js');
    const service: any = Object.create(StreamingService.prototype);
    let acknowledge!: (value: any) => void;
    let started = false;
    let edited = '';
    service.mediaService = { downloadYouTubeVideo: async () => { started = true; } };
    const task = service.handleDownload({ reply: () => new Promise(resolve => { acknowledge = resolve; }) }, 'https://example.org/movie');
    const outcome = task.then(() => 'success', (error: Error) => error.name);
    expect(service.cancelDownload()).toBe(true);
    expect(service.cancelDownload()).toBe(false);
    acknowledge({ edit: async (text: string) => { edited = text; } });
    expect(await outcome).toBe('AbortError');
    expect(started).toBe(false);
    expect(edited).toContain('Download cancelled');
    expect(service.cancelDownload()).toBe(false);
});
