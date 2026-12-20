import { expect, test } from 'bun:test';
import { expiredYouTubeSignIn } from '../src/utils/cookie-file.js';

const jar = (...rows: string[]) => Buffer.from('# Netscape HTTP Cookie File\n' + rows.join('\n'));
const row = (domain: string, name: string, expiry: string) => `${domain}\tTRUE\t/\tTRUE\t${expiry}\t${name}\tfixture`;

test('detects expired YouTube login cookies including HttpOnly exports', () => {
    expect(expiredYouTubeSignIn(jar(row('.youtube.com', 'SAPISID', '10'),
        '#HttpOnly_' + row('.youtube.com', '__Secure-3PSID', '20')), 30)).toBe(true);
});

test('does not reject a jar with a current or session login cookie', () => {
    for (const expiry of ['31', '0', '']) {
        expect(expiredYouTubeSignIn(jar(row('.youtube.com', 'SAPISID', '10'),
            row('.youtube.com', '__Secure-1PSID', expiry)), 30)).toBe(false);
    }
});

test('unrelated cookies do not determine YouTube session expiry', () => {
    expect(expiredYouTubeSignIn(jar(row('.example.org', 'SID', '10')), 30)).toBe(false);
    expect(expiredYouTubeSignIn(jar(row('.notyoutube.com', 'SID', '10')), 30)).toBe(false);
    expect(expiredYouTubeSignIn(jar(row('.youtube.com', 'PREF', '10')), 30)).toBe(false);
});
