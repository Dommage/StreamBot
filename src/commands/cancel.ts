import { BaseCommand } from './base.js';
import { CommandContext } from '../types/index.js';
import config from '../config.js';

export default class CancelCommand extends BaseCommand {
	name = 'cancel';
	description = 'Cancel the current download and keep the remaining queue';
	usage = 'cancel';

	async execute(context: CommandContext): Promise<void> {
		if (!context.streamingService.cancelDownload()) {
			await this.sendInfo(context.message, 'Download', 'No download is currently in progress.');
			return;
		}
		await this.sendSuccess(context.message, `Download cancellation requested. Remaining videos stay queued. Use \`${config.prefix}queue play\` to continue.`);
	}
}
