import express, { Router } from 'express';
import fs from 'node:fs/promises';
import path from 'node:path';
import config from '../../config.js';
import logger from '../../utils/logger.js';

const router = Router();
const readChunk = express.raw({ type: 'application/octet-stream', limit: '32mb', inflate: false });
const idleLimit = 30 * 60_000;
type Upload = { directory: string; name: string; size: number; offset: number; busy: boolean; cancelled: boolean; expires: number };
const uploads = new Map<string, Upload>();

async function discard(key: string, upload: Upload) {
    uploads.delete(key);
    if (upload.directory) {
        await fs.rm(upload.directory, { recursive: true, force: true }).catch(error => logger.warn(`Upload cleanup failed: ${error.code}`));
    }
}

setInterval(() => {
    for (const [key, upload] of uploads) {
        if (!upload.busy && upload.expires <= Date.now()) void discard(key, upload);
    }
}, 60_000).unref();

router.post('/api/upload/chunk', (req, res, next) => {
    if (!req.get('X-StreamBot-Upload-ID')) {
        res.sendStatus(400);
        return;
    }
    readChunk(req, res, error => {
        if (error) res.status(error.status === 413 ? 413 : 400).json({ message: 'Invalid upload block.' });
        else next();
    });
}, async (req, res) => {
    const id = req.get('X-StreamBot-Upload-ID');
    const offset = Number(req.get('X-StreamBot-Upload-Offset'));
    const size = Number(req.get('X-StreamBot-Upload-Size'));
    let name: string;
    try { name = decodeURIComponent(req.get('X-StreamBot-Upload-Name') || ''); }
    catch { name = ''; }
    if (!/^[a-f0-9]{32}$/.test(id) || !Number.isSafeInteger(offset) || offset < 0 ||
        !Number.isSafeInteger(size) || !Buffer.isBuffer(req.body) || !req.body.length || offset + req.body.length > size ||
        !name || name.startsWith('.') || /[\\/\x00-\x1f\x7f]/.test(name) || Buffer.byteLength(name) > 255) {
        res.status(400).json({ message: 'Invalid file name or upload block.' });
        return;
    }

    const key = `${req.sessionID}:${id}`;
    let upload = uploads.get(key);
    if ((!upload && offset !== 0) || (upload && (upload.busy || upload.offset !== offset || upload.size !== size || upload.name !== name))) {
        res.status(409).json({ message: 'Upload expired or out of sequence. Select the file and try again.' });
        return;
    }
    if (!upload) {
        // Reserve the ID before awaiting filesystem operations.
        upload = { directory: '', name, size, offset: 0, busy: true, cancelled: false, expires: 0 };
        uploads.set(key, upload);
    }
    upload.busy = true;
    try {
        upload.directory ||= await fs.mkdtemp(path.join(path.resolve(config.videosDir), '.upload-'));
        const temporary = path.join(upload.directory, 'video');
        await fs.appendFile(temporary, req.body, { mode: 0o644 });
        if (upload.cancelled) {
            await discard(key, upload);
            res.status(409).json({ message: 'Upload cancelled.' });
            return;
        }
        upload.offset += req.body.length;
        const complete = upload.offset === upload.size;
        if (complete) {
            await fs.rename(temporary, path.join(path.dirname(upload.directory), upload.name));
            await discard(key, upload);
        }
        res.json({ offset: upload.offset, complete });
    } catch (error) {
        await discard(key, upload);
        const code = (error as NodeJS.ErrnoException)?.code;
        logger.error(`Video upload failed: ${code || 'unknown error'}`);
        res.status(code === 'ENOSPC' ? 507 : 500).json({ message: code === 'ENOSPC'
            ? 'There is not enough disk space to save this file.' : 'The server could not save this file.' });
    } finally {
        upload.busy = false;
        upload.expires = Date.now() + idleLimit;
    }
});

router.delete('/api/upload/chunk', async (req, res) => {
    const key = `${req.sessionID}:${req.get('X-StreamBot-Upload-ID')}`;
    const upload = uploads.get(key);
    if (upload) {
        upload.cancelled = true;
        if (!upload.busy) await discard(key, upload);
    }
    res.sendStatus(204);
});

export default router;
