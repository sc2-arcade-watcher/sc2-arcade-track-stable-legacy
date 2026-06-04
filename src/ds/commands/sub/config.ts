import {
    ChatInputCommandInteraction,
    AutocompleteInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
} from 'discord.js';
import { SubscriptionSubcommand, regionChoices } from './_shared';
import { DsGameLobbySubscription } from '../../../entity/DsGameLobbySubscription';
import { GameRegion } from '../../../common';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('config')
        .setDescription('Configure an existing subscription.')
        .addIntegerOption(o => o.setName('subscription').setDescription('Subscription to configure').setRequired(true).setAutocomplete(true))
        .addBooleanOption(o => o.setName('is_map_name_exact').setDescription('Match the map name exactly? (otherwise substring match)'))
        .addStringOption(o => o.setName('region').setDescription('Game region, or ANY').addChoices(...regionChoices))
        .addStringOption(o => o.setName('variant').setDescription('Name of game variant (ANY to ignore)').setMaxLength(64))
        .addBooleanOption(o => o.setName('delete_message_started').setDescription('Delete the message once the game has started?'))
        .addBooleanOption(o => o.setName('delete_message_abandoned').setDescription('Delete the message if the lobby is abandoned?'))
        .addBooleanOption(o => o.setName('show_leavers').setDescription('Show the full list of players who left the lobby?'))
        .addIntegerOption(o => o.setName('time_delay').setDescription('How long the lobby must be open before posting (seconds)').setMinValue(0).setMaxValue(3600))
        .addIntegerOption(o => o.setName('human_slots_min').setDescription('How many players must join before posting').setMinValue(0).setMaxValue(16));

    autocomplete(ix: AutocompleteInteraction) {
        return this.autocompleteSubscription(ix);
    }

    async execute(ix: ChatInputCommandInteraction) {
        const sub = this.getChannelSubscription(ix, ix.options.getInteger('subscription', true));
        if (!sub) {
            await ix.reply({ content: 'Incorrect ID of a subscription', flags: MessageFlags.Ephemeral });
            return;
        }

        // Only touch fields the user actually supplied; omitted options (getters return `null`)
        // keep the subscription's existing value rather than resetting to a default.
        const isMapNameExact = ix.options.getBoolean('is_map_name_exact');
        if (isMapNameExact !== null) {
            sub.isMapNamePartial = !isMapNameExact;
        }

        const region = ix.options.getString('region');
        if (region !== null) {
            sub.regionId = region !== 'ANY' ? GameRegion[region as keyof typeof GameRegion] : null;
        }

        const variant = ix.options.getString('variant');
        if (variant !== null) {
            sub.variant = variant.trim().toUpperCase() !== 'ANY' ? variant : null;
        }

        const timeDelay = ix.options.getInteger('time_delay');
        if (timeDelay !== null) {
            sub.timeDelay = timeDelay;
        }

        const humanSlotsMin = ix.options.getInteger('human_slots_min');
        if (humanSlotsMin !== null) {
            sub.humanSlotsMin = humanSlotsMin;
        }

        const showLeavers = ix.options.getBoolean('show_leavers');
        if (showLeavers !== null) {
            sub.showLeavers = showLeavers;
        }

        const deleteMessageStarted = ix.options.getBoolean('delete_message_started');
        if (deleteMessageStarted !== null) {
            sub.deleteMessageStarted = deleteMessageStarted;
        }

        const deleteMessageAbandoned = ix.options.getBoolean('delete_message_abandoned');
        if (deleteMessageAbandoned !== null) {
            sub.deleteMessageAbandoned = deleteMessageAbandoned;
        }

        await this.conn.getRepository(DsGameLobbySubscription).save(sub);
        this.lreporter.subscriptions.set(sub.id, sub);

        await ix.reply({ content: 'Subscription reconfigured. You can use `/sub list` to verify its parameters.', flags: MessageFlags.Ephemeral });
    }
}
