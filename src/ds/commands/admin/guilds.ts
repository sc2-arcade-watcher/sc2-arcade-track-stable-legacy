import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    AttachmentBuilder,
    MessageFlags,
} from 'discord.js';
import { SlashSubcommand } from '../../slash';
import { csvCombineRow } from '../../dscommon';

export default class extends SlashSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('guilds')
        .setDescription('Show info about all connected guilds.');

    async execute(ix: ChatInputCommandInteraction) {
        const lreporter = this.tasks.lreporter;
        const guildsData: string[] = [];

        guildsData.push(csvCombineRow(
            'ID',
            'Name',
            'Locale',
            'Joined at',
            'Channels',
            'Members',
            'Active subscriptions',
        ));

        for (const guild of [...this.client.guilds.cache.values()].sort((a, b) => a.joinedTimestamp - b.joinedTimestamp)) {
            const subs = Array.from(lreporter.subscriptions.values())
                .filter(x => String(x.guildId) === guild.id)
            ;
            guildsData.push(csvCombineRow(
                guild.id,
                guild.name,
                guild.preferredLocale,
                guild.joinedAt,
                guild.channels.cache.size,
                guild.memberCount,
                subs.reduce<number>((x) => x + 1, 0),
            ));
        }

        await ix.reply({
            files: [new AttachmentBuilder(Buffer.from(guildsData.join('\n')), { name: `aw-guilds-${Date.now()}.csv` })],
            flags: MessageFlags.Ephemeral,
        });
    }
}
