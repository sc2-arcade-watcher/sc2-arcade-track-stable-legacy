import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
} from 'discord.js';
import { SlashSubcommand } from '../../../slash';
import { DsGameLobbySubscription } from '../../../../entity/DsGameLobbySubscription';

export default class extends SlashSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('restore')
        .setDescription('Restore a deleted subscription.')
        .addIntegerOption(o => o.setName('id').setDescription('Subscription ID to restore').setRequired(true).setMinValue(1));

    async execute(ix: ChatInputCommandInteraction) {
        const lreporter = this.tasks.lreporter;
        const id = ix.options.getInteger('id', true);
        if (lreporter.subscriptions.has(id)) {
            await ix.reply({ content: 'That subscription is already active.', flags: MessageFlags.Ephemeral });
            return;
        }
        const sub = await this.conn.getRepository(DsGameLobbySubscription).findOne(id);
        if (!sub) {
            await ix.reply({ content: 'Invalid ID.', flags: MessageFlags.Ephemeral });
            return;
        }
        sub.deletedAt = null;
        lreporter.subscriptions.set(sub.id, sub);
        await this.conn.getRepository(DsGameLobbySubscription).save(sub);
        await ix.reply({ content: `Subscription \`${sub.id}\` restored.`, flags: MessageFlags.Ephemeral });
    }
}
