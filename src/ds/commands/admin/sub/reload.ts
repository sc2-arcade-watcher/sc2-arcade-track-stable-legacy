import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
} from 'discord.js';
import { SlashSubcommand } from '../../../slash';

export default class extends SlashSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('reload')
        .setDescription('Reload the subscriptions list from the database.');

    async execute(ix: ChatInputCommandInteraction) {
        const lreporter = this.tasks.lreporter;
        await lreporter.reloadSubscriptions();
        await ix.reply({ content: `Done. Active subscriptions count: ${lreporter.subscriptions.size}.`, flags: MessageFlags.Ephemeral });
    }
}
