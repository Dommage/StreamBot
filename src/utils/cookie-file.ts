import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const directory = path.resolve('cookie-data');
const managedFile = path.join(directory, 'cookies.txt');

export function validCookieFile(data: Buffer): boolean {
    const lines = data.toString('utf8').split(/\r?\n/);
    if (!/^# (?:Netscape )?HTTP Cookie File\s*$/.test(lines.shift() ?? '') || data.includes(0)) return false;
    let count = 0;
    for (let line of lines) {
        if (line.startsWith('#HttpOnly_')) line = line.slice(10);
        else if (!line.trim() || line.startsWith('#')) continue;
        const fields = line.split('\t');
        if (fields.length !== 7) return false;
        const [domain, subdomains, cookiePath, secure, expiry, name, value] = fields;
        if (!domain || /\s/.test(domain) || !cookiePath.startsWith('/') ||
            !['TRUE', 'FALSE'].includes(subdomains) || domain.startsWith('.') !== (subdomains === 'TRUE') ||
            !['TRUE', 'FALSE'].includes(secure) || !/^\d*$/.test(expiry) || (!name && !value)) return false;
        count++;
    }
    return count > 0;
}

// Check dates only; a future expiry cannot guarantee that YouTube still
// accepts a session (cookies can also be revoked or rotated).
export function expiredYouTubeSignIn(data: Buffer, now = Date.now() / 1000): boolean {
    const signIn = data.toString('utf8').split(/\r?\n/)
        .map(line => line.replace(/^#HttpOnly_/, '').split('\t'))
        .filter(fields => fields.length === 7 &&
            /(^|\.)youtube\.com$/i.test(fields[0]) &&
            /^(SID|SAPISID|__Secure-[13]P(?:SID|APISID))$/.test(fields[5]));
    return signIn.length > 0 && signIn.every(fields =>
        fields[4] !== '' && fields[4] !== '0' && Number(fields[4]) <= now);
}

export function replaceCookieFile(data: Buffer) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const staging = path.join(directory, randomUUID());
    try {
        fs.writeFileSync(staging, data, { mode: 0o600, flag: 'wx' });
        fs.renameSync(staging, managedFile);
    } finally { fs.rmSync(staging, { force: true }); }
}

// yt-dlp writes back its jar on exit. Give each process its own copy so a
// download already in progress cannot overwrite a later panel update.
export function cookiesForDownload(fallback: string) {
    if (!fs.existsSync(managedFile)) return { file: fallback && fs.existsSync(fallback) ? fallback : '', cleanup() {} };
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'streambot-cookies-'));
    const file = path.join(temp, 'cookies.txt');
    const cleanup = () => fs.rmSync(temp, { recursive: true, force: true });
    try { fs.copyFileSync(managedFile, file); }
    catch (err) { cleanup(); throw err; }
    return { file, cleanup };
}
