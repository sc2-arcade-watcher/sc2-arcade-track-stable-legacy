import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
} from 'discord.js';
import { SubscriptionSubcommand } from './_shared';
import { GameRegion } from '../../../common';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('list')
        .setDescription('List your existing subscriptions.');

    async execute(ix: ChatInputCommandInteraction) {
        const subs = this.subscriptionsForContext(ix);
        if (!subs.length) {
            await ix.reply({ content: `You've no active subscriptions.`, flags: MessageFlags.Ephemeral });
            return;
        }

        const out = subs.map(cs => `#\`${cs.id}\` ${cs.channelId ? `<#${cs.channelId}>` : 'DM'} ${cs.mapName} \`${cs.regionId === null ? 'GLOBAL' : GameRegion[cs.regionId]}\``);
        await ix.reply({ content: `Active subscriptions:\n${out.join('\n')}`, flags: MessageFlags.Ephemeral });
    }
}
