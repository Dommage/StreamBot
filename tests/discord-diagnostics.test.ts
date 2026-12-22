import { expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';

test('Discord diagnostics preserve event behavior and redact secrets', async () => {
    const oldToken = process.env.TOKEN;
    const oldPassword = process.env.SERVER_PASSWORD;
    process.env.TOKEN = 'diagnostic-test-token';
    process.env.SERVER_PASSWORD = 'diagnostic-test-password';
    const output: string[] = [];
    const log = console.log;
    console.log = line => { output.push(String(line)); };
    try {
        const { installDiscordDiagnostics } = await import('../src/utils/discord-diagnostics.mjs');
        const client = new EventEmitter();
        installDiscordDiagnostics(client);
        expect(client.listenerCount('invalidated')).toBe(0);
        expect(client.emit('invalidated')).toBe(false);
        let delivered = 0;
        client.on('shardDisconnect', () => delivered++);
        expect(client.emit('shardDisconnect', {
            code: 4004, reason: 'diagnostic-test-token diagnostic-test-password', wasClean: false
        }, 0)).toBe(true);
        expect(delivered).toBe(1);
        client.emit('debug', '[CLOSE]\n Event Code: 4009\n Clean : false\n Reason : Session time out.');
        client.emit('debug', 'send packet SECRET_PACKET');
        client.emit('raw', { op: 0, d: { secret: 'SECRET_PACKET' } }, 0);
        client.emit('raw', { op: 9, d: false }, 0);
        expect(() => client.emit('error', new Error('diagnostic-test-token'))).toThrow();
        const lines = output.join('\n');
        expect(lines).not.toContain('diagnostic-test-token');
        expect(lines).not.toContain('diagnostic-test-password');
        expect(lines).not.toContain('SECRET_PACKET');
        expect(lines).toContain('4004');
        expect(lines).toContain('4009');
        expect(lines).toContain('invalidSession');
    } finally {
        console.log = log;
        if (oldToken === undefined) delete process.env.TOKEN;
        else process.env.TOKEN = oldToken;
        if (oldPassword === undefined) delete process.env.SERVER_PASSWORD;
        else process.env.SERVER_PASSWORD = oldPassword;
    }
});
