import express, { Router } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import config from '../../config.js';
import logger from '../../utils/logger.js';

const router = Router();

router.post('/api/rename', (req, res, next) => {
    if (req.get('X-StreamBot-Action') !== 'rename') {
        res.sendStatus(403);
        return;
    }
    next();
}, express.json({ limit: '4kb' }), (req, res) => {
    const { filename, name } = req.body || {};
    const validName = (value: unknown): value is string => typeof value === 'string' &&
        value.trim().length > 0 && !value.startsWith('.') && !/[\\/\x00-\x1f\x7f]/.test(value);
    if (!validName(filename) || !validName(name) || name !== name.trim() || /[<>:"|?*]/.test(name)) {
        res.status(400).json({ message: 'Enter a valid video name without path separators or special characters.' });
        return;
    }
    const extension = path.extname(filename);
    // Keep the source identifier so replaying a URL still finds its saved video.
    const identifier = path.basename(filename, extension).match(/ \[[a-f0-9]{20}\]$/)?.[0] || '';
    const newFilename = name + identifier + extension;
    if (Buffer.byteLength(newFilename) > 255) {
        res.status(400).json({ message: 'The video name is too long.' });
        return;
    }
    const source = path.resolve(config.videosDir, filename);
    const destination = path.resolve(config.videosDir, newFilename);
    try {
        if (!fs.lstatSync(source).isFile()) {
            res.status(400).json({ message: 'Choose a regular video file.' });
            return;
        }
        if (source !== destination) {
            // Creating a link fails if the destination exists, even if another
            // upload creates it concurrently. Never replace an existing video.
            fs.linkSync(source, destination);
            try {
                fs.unlinkSync(source);
            } catch (error) {
                fs.unlinkSync(destination);
                throw error;
            }
        }
        res.json({ success: true, filename: newFilename, message: 'Video renamed successfully.' });
    } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') res.status(404).json({ message: 'This video no longer exists. Refresh the page.' });
        else if (code === 'EEXIST') res.status(409).json({ message: 'A file with this name already exists. Choose another name.' });
        else {
            logger.error(error);
            res.status(500).json({ message: 'Could not rename the video. Try again.' });
        }
    }
});

export default router;
