import { ChatInputCommandInteraction, AutocompleteInteraction } from 'discord.js';
import { SlashSubcommand } from '../../slash';
import { GameRegion } from '../../../common';

export const regionChoices = [
    { name: 'ANY', value: 'ANY' },
    { name: 'US', value: 'US' },
    { name: 'EU', value: 'EU' },
    { name: 'KR', value: 'KR' },
];

/**
 * Shared base for the `/sub` subcommands. Holds the helpers that used to be private methods
 * on the single `SubscriptionCommand` class, so each subcommand file can stay focused on its
 * own `data` + `execute` while reusing the subscription lookup/autocomplete logic.
 */
export abstract class SubscriptionSubcommand extends SlashSubcommand {
    protected get lreporter() {
        return this.client.tasks.lreporter;
    }

    protected getChannelSubscription(ix: ChatInputCommandInteraction | AutocompleteInteraction, id: number) {
        const sub = this.lreporter.subscriptions.get(id);
        if (!sub) return;
        // use `guildId` truthiness rather than the `inGuild()` type guard: the latter collapses
        // the union's false-branch to `never`, which then loses `.user`.
        if (ix.guildId) {
            if (String(sub.guildId) !== ix.guildId) return;
        }
        else {
            if (String(sub.userId) !== ix.user.id) return;
        }
        return sub;
    }

    protected subscriptionsForContext(ix: ChatInputCommandInteraction | AutocompleteInteraction) {
        const guildId = ix.guildId;
        const userId = ix.user.id;
        return [...this.lreporter.subscriptions.values()].filter(x => {
            return guildId ? String(x.guildId) === guildId : String(x.userId) === userId;
        });
    }

    protected async autocompleteSubscription(ix: AutocompleteInteraction) {
        const focused = ix.options.getFocused().toString().toLowerCase();
        const choices = this.subscriptionsForContext(ix)
            .filter(sub => !focused || String(sub.id).includes(focused) || sub.mapName.toLowerCase().includes(focused))
            .slice(0, 25)
            .map(sub => ({
                name: `#${sub.id} — ${sub.mapName} [${sub.regionId === null ? 'ANY' : GameRegion[sub.regionId]}]`.slice(0, 100),
                value: sub.id,
            }));
        await ix.respond(choices);
    }
}
