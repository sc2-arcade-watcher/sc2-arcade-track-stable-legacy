import { ChatInputCommandInteraction, SlashCommandBuilder } from 'discord.js';
import { SlashCommand } from '../dscommon';
import { DsBot } from '../../bin/dsbot';

export class HelpSlashCommand extends SlashCommand {
    constructor(client: DsBot) {
        super(client);
    }

    buildCommand() {
        return new SlashCommandBuilder()
            .setName('help')
            .setDescription('Lists available commands or shows details for a specific command.')
            .addStringOption(opt => opt
                .setName('command')
                .setDescription('Name of a specific command to look up')
                .setRequired(false)
            );
    }

    async execute(interaction: ChatInputCommandInteraction) {
        const query = interaction.options.getString('command')?.toLowerCase().replace(/^\//, '');

        if (query) {
            const cmd = this.client.commands.get(query);
            if (!cmd) {
                await interaction.reply({ content: `No command named \`${query}\` found.`, ephemeral: true });
                return;
            }
            const data = cmd.buildCommand() as SlashCommandBuilder;
            await interaction.reply({ content: `**/${data.name}** — ${data.description}`, ephemeral: true });
            return;
        }

        const isStaff = this.client.isStaff(interaction.user);
        const lines: string[] = [];
        for (const cmd of this.client.commands.values()) {
            const data = cmd.buildCommand() as SlashCommandBuilder;
            if (data.name === 'admin' && !isStaff) continue;
            lines.push(`\`/${data.name}\` — ${data.description}`);
        }

        await interaction.reply({ content: lines.join('\n'), ephemeral: true });
    }
}
