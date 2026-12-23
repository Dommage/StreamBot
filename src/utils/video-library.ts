import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import config from '../config.js';
import { downloadExecutable, exec } from './yt-dlp.js';
import { YTFlags } from '../types/index.js';

export function libraryFiles(directory = config.videosDir): string[] {
    return fs.readdirSync(directory, { withFileTypes: true })
        .filter(entry => entry.isFile() && !entry.name.startsWith('.'))
        .map(entry => entry.name);
}

function sourceId(url: string): string {
    return createHash('sha256').update(url).digest('hex').slice(0, 20);
}

export function savedVideo(url: string): string | null {
    if (!fs.existsSync(config.videosDir)) return null;
    const suffix = ` [${sourceId(url)}].`;
    const file = libraryFiles().find(name => name.includes(suffix));
    return file ? path.resolve(config.videosDir, file) : null;
}

const pending = new Map<string, { promise: Promise<string>; controller: AbortController }>();

export function downloadToLibrary(url: string, title: string, options: Partial<YTFlags> = {}, signal?: AbortSignal): Promise<string> {
    signal?.throwIfAborted();
    const existing = savedVideo(url);
    if (existing) return Promise.resolve(existing);
    const key = path.resolve(config.videosDir) + ':' + sourceId(url);
    let running = pending.get(key);
    if (!running) {
        const controller = new AbortController();
        const promise = saveDownload(url, title, options, controller.signal).finally(() => pending.delete(key));
        running = { promise, controller };
        pending.set(key, running);
    }
    if (!signal) return running.promise;
    // Duplicate requests share one process, including its cancellation.
    const controller = running.controller;
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    return running.promise.finally(() => signal.removeEventListener('abort', abort));
}

async function saveDownload(url: string, title: string, options: Partial<YTFlags>, signal?: AbortSignal): Promise<string> {
    await downloadExecutable();
    signal?.throwIfAborted();
    const directory = path.resolve(config.videosDir);
    fs.mkdirSync(directory, { recursive: true });
    // A hidden staging directory on the same filesystem keeps partial files
    // out of the library and allows an atomic rename when the download finishes.
    const staging = fs.mkdtempSync(path.join(directory, '.download-'));
    try {
        const grouped = process.platform !== 'win32';
        const proc = exec(url, { ...options, output: path.join(staging, 'video.%(ext)s'),
            noPlaylist: true, quiet: true }, { detached: grouped });
        proc.stdout?.resume();
        let errorText = '';
        proc.stderr?.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(-8000); });
        await new Promise<void>((resolve, reject) => {
            let killTimer: ReturnType<typeof setTimeout> | undefined;
            const kill = (termination: NodeJS.Signals) => {
                try {
                    if (grouped && proc.pid) process.kill(-proc.pid, termination);
                    else proc.kill(termination);
                } catch (error) {
                    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') reject(error);
                }
            };
            const abort = () => {
                kill('SIGTERM');
                killTimer = setTimeout(() => kill('SIGKILL'), 2000);
                killTimer.unref();
            };
            signal?.addEventListener('abort', abort, { once: true });
            proc.once('error', reject);
            proc.once('close', (code, termination) => {
                signal?.removeEventListener('abort', abort);
                if (signal?.aborted) kill('SIGKILL');
                clearTimeout(killTimer);
                if (signal?.aborted) reject(signal.reason);
                else if (code === 0 && !termination) resolve();
                else reject(new Error(`Video download failed (${termination || code}): ${errorText.trim()}`));
            });
            if (signal?.aborted) abort();
        });
        signal?.throwIfAborted();
        const files = libraryFiles(staging).filter(name => /^video\.[a-z0-9]+$/i.test(name) &&
            !/\.(part|ytdl|json)$/i.test(name));
        if (files.length !== 1) throw new Error('Download did not produce a single completed media file.');
        let name = (title || 'Video').normalize('NFC').replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_').trim();
        while (Buffer.byteLength(name) > 150) name = name.slice(0, -1);
        name = name.replace(/^[. ]+|[. ]+$/g, '') || 'Video';
        const destination = path.join(directory, `${name} [${sourceId(url)}]${path.extname(files[0])}`);
        fs.renameSync(path.join(staging, files[0]), destination);
        return destination;
    } finally {
        fs.rmSync(staging, { recursive: true, force: true });
    }
}
