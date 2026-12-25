import express, { Router } from 'express';
import { MediaService } from '../../services/media.js';

const router = Router();
const mediaService = new MediaService();

router.post('/api/youtube/download', (req, res, next) => {
	if (req.get('X-StreamBot-Action') !== 'youtube-download') {
		res.sendStatus(403);
		return;
	}
	next();
}, express.json({ limit: '4kb' }), async (req, res) => {
	const result = await mediaService.saveYouTubeVideo(req.body?.url);
	if ('error' in result) {
		const status = { 'invalid-url': 400, live: 422, failed: 502 }[result.error];
		res.status(status).json({ message: result.message });
		return;
	}
	res.json(result);
});

export default router;
