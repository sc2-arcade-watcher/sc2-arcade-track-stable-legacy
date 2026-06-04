import { InteractionContextType, SlashCommandBuilder } from 'discord.js';
import { SlashGroup, SlashCommandMeta } from '../../slash';

/**
 * `/admin` — staff-only maintenance. Deployed only to the staff guild (`guildScoped`),
 * and re-checked in the router (`staffOnly`). Hidden from regular members by requiring
 * no default permissions.
 */
export default class extends SlashGroup {
    readonly name = 'admin';
    readonly description = 'Staff-only administration commands.';
    readonly meta: SlashCommandMeta = { staffOnly: true, guildScoped: true };

    configure(builder: SlashCommandBuilder) {
        builder.setContexts(InteractionContextType.Guild);
    }
}
