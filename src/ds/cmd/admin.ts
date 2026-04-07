import { ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { SlashCommand, csvCombineRow } from '../dscommon';
import { DsBot } from '../../bin/dsbot';

export class AdminSlashCommand extends SlashCommand {
    constructor(client: DsBot) {
        super(client);
    }

    buildCommand() {
        return new SlashCommandBuilder()
            .setName('admin')
            .setDescription('Admin commands (staff only)')
            .addSubcommand(sub => sub
                .setName('guilds')
                .setDescription('Generate a CSV report of all connected guilds')
            );
    }

    async execute(interaction: ChatInputCommandInteraction) {
        if (!this.client.isStaff(interaction.user)) {
            await interaction.reply({ content: 'This command is restricted to staff members.', ephemeral: true });
            return;
        }

        const subcommand = interaction.options.getSubcommand();

        if (subcommand === 'guilds') {
            await this.execGuilds(interaction);
        }
    }

    private async execGuilds(interaction: ChatInputCommandInteraction) {
        const guildsData: string[] = [];

        guildsData.push(csvCombineRow(
            'ID',
            'Name',
            'Joined at',
            'Channels',
            'Members',
            'Active subscriptions',
        ));

        for (const guild of [...this.client.guilds.cache.values()].sort((a, b) => a.joinedTimestamp - b.joinedTimestamp)) {
            const subs = Array.from(this.client.tasks.lreporter.subscriptions.values())
                .filter(x => String(x.guildId) === guild.id)
            ;
            guildsData.push(csvCombineRow(
                guild.id,
                guild.name,
                guild.joinedAt,
                guild.channels.cache.size,
                guild.memberCount,
                subs.reduce<number>((x) => x + 1, 0),
            ));
        }

        await interaction.reply({
            files: [{ name: `aw-guilds-${Date.now()}.csv`, attachment: Buffer.from(guildsData.join('\n')) }],
            ephemeral: true,
        });
    }
}
