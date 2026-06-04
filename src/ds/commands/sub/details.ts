import {
    ChatInputCommandInteraction,
    AutocompleteInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
    APIEmbed,
} from 'discord.js';
import { SubscriptionSubcommand } from './_shared';
import { GameRegion } from '../../../common';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('details')
        .setDescription('Show details about a subscription.')
        .addIntegerOption(o => o.setName('subscription').setDescription('Subscription to inspect').setRequired(true).setAutocomplete(true));

    autocomplete(ix: AutocompleteInteraction) {
        return this.autocompleteSubscription(ix);
    }

    async execute(ix: ChatInputCommandInteraction) {
        const sub = this.getChannelSubscription(ix, ix.options.getInteger('subscription', true));
        if (!sub) {
            await ix.reply({ content: 'Incorrect ID of a subscription', flags: MessageFlags.Ephemeral });
            return;
        }

        const embed: APIEmbed = {
            title: `Subscription ID: **${sub.id}**`,
            fields: [
                { name: 'Channel', value: sub.channelId ? `<#${sub.channelId}>` : 'DM' },
                { name: 'Name of the map/mod', value: sub.mapName },
                { name: 'Partial match of the name', value: String(sub.isMapNamePartial) },
                { name: 'Region', value: sub.regionId === null ? 'ANY' : GameRegion[sub.regionId] },
                { name: 'Map variant', value: sub?.variant ?? 'ANY' },
                { name: 'Delay before posting (in seconds)', value: String(Number(sub.timeDelay)) },
                { name: 'Minimum number of human slots', value: String(Number(sub.humanSlotsMin)) },
                { name: 'Show players who left the lobby', value: String(sub.showLeavers) },
                { name: 'Delete message after start', value: String(sub.deleteMessageStarted) },
                { name: 'Delete message if abandoned', value: String(sub.deleteMessageAbandoned) },
            ],
        };
        await ix.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
    }
}
