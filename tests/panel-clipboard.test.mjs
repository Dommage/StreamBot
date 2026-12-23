import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('src/server/public/js/main.js', 'utf8');
const script = source.slice(source.indexOf('async function copyFileName('), source.indexOf('function initLazyLoading()'));
const filename = "./videos/L'été & <film> #1.mp4";

function setup({ secure = false, clipboard, legacy = true } = {}) {
    const state = { successes: 0, copies: 0, removed: false, focused: false, restored: false };
    let selected;
    const originalRange = { cloneRange() { return this; } };
    const selection = {
        rangeCount: 1, getRangeAt: () => originalRange,
        removeAllRanges() {}, addRange(range) { state.restored = range === originalRange; }
    };
    const context = vm.createContext({
        navigator: { clipboard },
        window: { isSecureContext: secure, getSelection: () => selection,
            prompt(message, value) { state.prompt = value; } },
        document: {
            activeElement: { focus() { state.focused = true; } },
            createElement: () => ({ style: {}, focus() {}, select() { selected = this.value; },
                setSelectionRange(start, end) { assert.equal(end, filename.length); },
                remove() { state.removed = true; } }),
            body: { appendChild() {} },
            execCommand(command) {
                assert.equal(command, 'copy');
                assert.equal(selected, filename);
                state.copies++;
                if (legacy instanceof Error) throw legacy;
                return legacy;
            }
        },
        showSuccessToast() { state.successes++; }
    });
    vm.runInContext(script, context);
    return { state, copy: () => context.copyFileName(filename) };
}

test('HTTPS copies the exact filename with the clipboard API', async () => {
    let written;
    const { state, copy } = setup({ secure: true, clipboard: { async writeText(text) { written = text; } } });
    await copy();
    assert.equal(written, filename);
    assert.equal(state.successes, 1);
    assert.equal(state.copies, 0);
});

test('HTTP performs a real copy and restores focus and selection', async () => {
    const { state, copy } = setup();
    await copy();
    assert.equal(state.copies, 1);
    assert.equal(state.successes, 1);
    assert.equal(state.removed, true);
    assert.equal(state.focused, true);
    assert.equal(state.restored, true);
});

test('denied clipboard permissions use the legacy copy command', async () => {
    const { state, copy } = setup({ secure: true, clipboard: { async writeText() { throw new Error('Denied'); } } });
    await copy();
    assert.equal(state.copies, 1);
    assert.equal(state.successes, 1);
});

test('blocked copying keeps the filename available for manual copying without claiming success', async () => {
    for (const legacy of [false, new Error('Blocked')]) {
        const { state, copy } = setup({ legacy });
        await copy();
        assert.equal(state.successes, 0);
        assert.equal(state.prompt, filename);
        assert.equal(state.removed, true);
    }
});
