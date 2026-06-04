import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    PermissionFlagsBits,
    ChannelType,
    MessageFlags,
    TextChannel,
} from 'discord.js';
import { SubscriptionSubcommand, regionChoices } from './_shared';
import { DsGameLobbySubscription } from '../../../entity/DsGameLobbySubscription';
import { stripIndents } from 'common-tags';
import { GameRegion } from '../../../common';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('new')
        .setDescription('Create a new subscription for game lobbies.')
        .addStringOption(o => o.setName('map_name').setDescription('Full name of the map or extension mod').setRequired(true).setMinLength(3).setMaxLength(64))
        .addChannelOption(o => o.setName('target_channel').setDescription('Text channel to post reported lobbies in (defaults to current channel)').addChannelTypes(ChannelType.GuildText))
        .addStringOption(o => o.setName('region').setDescription('Game region, or ANY').addChoices(...regionChoices));

    async execute(ix: ChatInputCommandInteraction) {
        const mapName = ix.options.getString('map_name', true);
        const region = ix.options.getString('region');

        const sub = new DsGameLobbySubscription();

        // The command is guild-only (see `_group` + the guild interaction context applied by the
        // loader), but execution stays robust to a DM context in case that config is relaxed later.
        if (ix.guildId) {
            const targetChannel = (ix.options.getChannel('target_channel') ?? ix.channel) as TextChannel;

            const perms = targetChannel.permissionsFor(this.client.user);
            if (
                !perms?.has(PermissionFlagsBits.ViewChannel) ||
                !perms?.has(PermissionFlagsBits.SendMessages) ||
                !perms?.has(PermissionFlagsBits.EmbedLinks)
            ) {
                await ix.reply({
                    content: `Error: The bot is not allowed to view/send/embed messages in <#${targetChannel.id}>. Correct its permissions in order to continue.`,
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }

            sub.guildId = ix.guildId;
            sub.channelId = targetChannel.id;
        }
        else {
            sub.userId = ix.user.id;
        }

        const limits = this.lreporter.getPostingLimits(sub);
        const allTargetSubs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === sub.targetId);
        if (allTargetSubs.length >= limits.subLimit) {
            await ix.reply({
                content: `You've reached maximum number of subscriptions of ${limits.subLimit} for this channel/server.`,
                flags: MessageFlags.Ephemeral,
            });
            return;
        }

        if (this.client.isStaff(ix.user) && mapName.length >= 3 && mapName.startsWith('/') && mapName.endsWith('/')) {
            sub.mapName = mapName.substring(1, mapName.length - 1);
            sub.isMapNameRegex = true;
            try {
                new RegExp(sub.mapName);
            }
            catch (e) {
                await ix.reply({ content: `Invalid regex: ${e}`, flags: MessageFlags.Ephemeral });
                return;
            }
        }
        else {
            sub.mapName = mapName;
        }

        if (region && region !== 'ANY') {
            sub.regionId = GameRegion[region as keyof typeof GameRegion];
        }
        else {
            sub.regionId = null;
        }

        await this.conn.getRepository(DsGameLobbySubscription).save(sub);
        this.lreporter.subscriptions.set(sub.id, sub);
        this.lreporter.testSubscription(sub);

        await ix.reply({
            content: stripIndents`
                Success! Subscription has been setup, assigned ID: \`${sub.id}\`.
                From now on you'll be reported about game lobbies which match the configuration.
                To customize its parameters use \`/sub config\`.
            `,
            flags: MessageFlags.Ephemeral,
        });
    }
}
