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

const pending = new Map<string, Promise<string>>();

export function downloadToLibrary(url: string, title: string, options: Partial<YTFlags> = {}): Promise<string> {
    const existing = savedVideo(url);
    if (existing) return Promise.resolve(existing);
    const key = path.resolve(config.videosDir) + ':' + sourceId(url);
    const running = pending.get(key);
    if (running) return running;
    const promise = saveDownload(url, title, options).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
}

async function saveDownload(url: string, title: string, options: Partial<YTFlags>): Promise<string> {
    await downloadExecutable();
    const directory = path.resolve(config.videosDir);
    fs.mkdirSync(directory, { recursive: true });
    // A hidden staging directory on the same filesystem keeps partial files
    // out of the library and allows an atomic rename when the download finishes.
    const staging = fs.mkdtempSync(path.join(directory, '.download-'));
    try {
        const proc = exec(url, { ...options, output: path.join(staging, 'video.%(ext)s'),
            noPlaylist: true, quiet: true });
        proc.stdout?.resume();
        let errorText = '';
        proc.stderr?.on('data', chunk => { errorText = (errorText + chunk.toString()).slice(-8000); });
        await new Promise<void>((resolve, reject) => {
            proc.once('error', reject);
            proc.once('close', (code, signal) => {
                if (code === 0 && !signal) resolve();
                else reject(new Error(`Video download failed (${signal || code}): ${errorText.trim()}`));
            });
        });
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
