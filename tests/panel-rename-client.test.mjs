import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync('src/server/public/js/main.js', 'utf8');
const renameScript = source.slice(source.indexOf('const renameModalElement ='), source.indexOf('function handleDeleteSuccess()'));

async function submit(response) {
    const elements = {
        renameModal: { addEventListener() {} },
        renameForm: { addEventListener(event, handler) { this.submit = handler; } },
        renameStatus: { textContent: '' },
        renameSubmit: { disabled: false },
        renameName: { value: 'New title', disabled: false }
    };
    let reloaded = false;
    vm.runInNewContext(renameScript, {
        document: { getElementById: id => elements[id], querySelectorAll: () => [] },
        fetch: async () => response,
        window: { location: { reload() { reloaded = true; } } }
    });
    await elements.renameForm.submit({ preventDefault() {} });
    assert.equal(elements.renameSubmit.disabled, false);
    assert.equal(elements.renameName.disabled, false);
    return { message: elements.renameStatus.textContent, reloaded };
}

test('an outdated server returning an HTML 404 explains how to activate renaming', async () => {
    const result = await submit(new Response('<!DOCTYPE html><pre>Cannot POST /api/rename</pre>', {
        status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' }
    }));
    assert.match(result.message, /Restart StreamBot/);
    assert.doesNotMatch(result.message, /Unexpected token/);
    assert.equal(result.reloaded, false);
});

test('HTML proxy errors show the HTTP status without trying to decode JSON', async () => {
    const result = await submit(new Response('<!DOCTYPE html>Bad Gateway', {
        status: 502, headers: { 'Content-Type': 'text/html' }
    }));
    assert.match(result.message, /HTTP 502/);
    assert.equal(result.reloaded, false);
});

test('JSON rename errors remain visible and successful renames refresh the list', async () => {
    const result = await submit(Response.json({ message: 'A file with this name already exists.' }, { status: 409 }));
    assert.equal(result.message, 'A file with this name already exists.');
    assert.equal(result.reloaded, false);
    assert.equal((await submit(Response.json({ success: true }))).reloaded, true);
});
