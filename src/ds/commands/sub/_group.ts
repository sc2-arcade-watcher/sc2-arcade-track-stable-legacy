import { InteractionContextType, PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import { SlashGroup } from '../../slash';

export default class extends SlashGroup {
    readonly name = 'sub';
    readonly description = 'Manage game lobby reporting subscriptions.';

    configure(builder: SlashCommandBuilder) {
        builder
            .setContexts(InteractionContextType.Guild)
            .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);
    }
}
