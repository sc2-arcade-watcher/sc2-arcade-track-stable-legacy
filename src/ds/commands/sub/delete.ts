import {
    ChatInputCommandInteraction,
    AutocompleteInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
} from 'discord.js';
import { SubscriptionSubcommand } from './_shared';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('delete')
        .setDescription('Remove an existing subscription.')
        .addIntegerOption(o => o.setName('subscription').setDescription('Subscription to remove').setRequired(true).setAutocomplete(true));

    autocomplete(ix: AutocompleteInteraction) {
        return this.autocompleteSubscription(ix);
    }

    async execute(ix: ChatInputCommandInteraction) {
        const sub = this.getChannelSubscription(ix, ix.options.getInteger('subscription', true));
        if (!sub) {
            await ix.reply({ content: 'Incorrect ID of a subscription', flags: MessageFlags.Ephemeral });
            return;
        }
        await this.lreporter.removeSubscription(sub);
        await ix.reply({ content: 'Subscription removed.', flags: MessageFlags.Ephemeral });
    }
}
