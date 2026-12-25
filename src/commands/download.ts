import { BaseCommand } from './base.js';
import config from '../config.js';
import { MediaService } from '../services/media.js';
import { CommandContext } from '../types/index.js';

export default class DownloadCommand extends BaseCommand {
	name = 'download';
	description = 'Save a YouTube video to the library';
	usage = 'download <youtube_url>';
	private mediaService = new MediaService();

	async execute({ args, message }: CommandContext): Promise<void> {
		if (config.guildId && message.guild?.id !== config.guildId) return;
		if (config.cmdChannelId && message.channel.id !== config.cmdChannelId) return;
		if (!args.length) {
			await this.sendError(message, `Usage: \`${config.prefix}${this.usage}\``);
			return;
		}

		const status = await message.reply('📥 Downloading YouTube video to the library…');
		const result = await this.mediaService.saveYouTubeVideo(args.join(' '));
		await status.edit({
			content: 'error' in result ? `❌ ${result.message}` : `✅ Saved to the library: ${result.filename}`,
			allowedMentions: { parse: [] }
		});
	}
}
