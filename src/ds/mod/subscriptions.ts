import { ChatInputCommandInteraction, PermissionFlagsBits, SlashCommandBuilder, TextChannel, ChannelType, DiscordAPIError } from 'discord.js';
import { DsBot } from '../../bin/dsbot';
import { BotTask, DiscordErrorCode, SlashCommand, csvCombineRow } from '../dscommon';
import { logger } from '../../logger';
import { DsGameLobbySubscription } from '../../entity/DsGameLobbySubscription';
import { stripIndents } from 'common-tags';
import { GameRegion } from '../../common';

const REGION_CHOICES = [
    { name: 'Any', value: 'ANY' },
    { name: 'US', value: 'US' },
    { name: 'EU', value: 'EU' },
    { name: 'KR', value: 'KR' },
] as const;

export class SubscriptionSlashCommand extends SlashCommand {
    constructor(client: DsBot) {
        super(client);
    }

    get lreporter() {
        return this.client.tasks.lreporter;
    }

    buildCommand() {
        return new SlashCommandBuilder()
            .setName('sub')
            .setDescription('Manage game lobby subscriptions')
            .addSubcommand(sub => sub
                .setName('new')
                .setDescription('Create a new subscription for a game lobby')
                .addStringOption(opt => opt
                    .setName('map_name')
                    .setDescription('Full name of the map or extension mod (min 3 characters)')
                    .setMinLength(3)
                    .setMaxLength(64)
                    .setRequired(true)
                )
                .addChannelOption(opt => opt
                    .setName('channel')
                    .setDescription('Channel to post lobby notifications (defaults to current channel)')
                    .addChannelTypes(ChannelType.GuildText)
                    .setRequired(false)
                )
                .addStringOption(opt => opt
                    .setName('region')
                    .setDescription('Game region (default: Any)')
                    .addChoices(...REGION_CHOICES)
                    .setRequired(false)
                )
            )
            .addSubcommand(sub => sub
                .setName('config')
                .setDescription('Configure an existing subscription (omitted options keep their current value)')
                .addIntegerOption(opt => opt
                    .setName('id')
                    .setDescription('Subscription ID')
                    .setRequired(true)
                )
                .addBooleanOption(opt => opt
                    .setName('exact_match')
                    .setDescription('Match map name exactly? (false = substring match)')
                    .setRequired(false)
                )
                .addStringOption(opt => opt
                    .setName('region')
                    .setDescription('Game region')
                    .addChoices(...REGION_CHOICES)
                    .setRequired(false)
                )
                .addStringOption(opt => opt
                    .setName('variant')
                    .setDescription('Game variant name, or "ANY" to ignore')
                    .setMaxLength(64)
                    .setRequired(false)
                )
                .addBooleanOption(opt => opt
                    .setName('delete_started')
                    .setDescription('Delete message once the game starts')
                    .setRequired(false)
                )
                .addBooleanOption(opt => opt
                    .setName('delete_abandoned')
                    .setDescription('Delete message if lobby is abandoned')
                    .setRequired(false)
                )
                .addBooleanOption(opt => opt
                    .setName('show_leavers')
                    .setDescription('Show players who left the lobby')
                    .setRequired(false)
                )
                .addIntegerOption(opt => opt
                    .setName('time_delay')
                    .setDescription('Seconds lobby must be open before posting (0-3600)')
                    .setMinValue(0)
                    .setMaxValue(3600)
                    .setRequired(false)
                )
                .addIntegerOption(opt => opt
                    .setName('human_slots_min')
                    .setDescription('Minimum human players before posting (0-16)')
                    .setMinValue(0)
                    .setMaxValue(16)
                    .setRequired(false)
                )
            )
            .addSubcommand(sub => sub
                .setName('delete')
                .setDescription('Remove an existing subscription')
                .addIntegerOption(opt => opt
                    .setName('id')
                    .setDescription('Subscription ID')
                    .setRequired(true)
                )
            )
            .addSubcommand(sub => sub
                .setName('details')
                .setDescription('Show details of a subscription')
                .addIntegerOption(opt => opt
                    .setName('id')
                    .setDescription('Subscription ID')
                    .setRequired(true)
                )
            )
            .addSubcommand(sub => sub
                .setName('list')
                .setDescription('List your active subscriptions')
            )
            .addSubcommand(sub => sub
                .setName('status')
                .setDescription('Display subscription and posting statistics')
                .addStringOption(opt => opt
                    .setName('target')
                    .setDescription('Guild/user ID or "all" (staff only)')
                    .setRequired(false)
                )
            )
            .addSubcommand(sub => sub
                .setName('reload')
                .setDescription('[Staff] Reload subscriptions from database')
            )
            .addSubcommand(sub => sub
                .setName('restore')
                .setDescription('[Staff] Restore a deleted subscription by ID')
                .addIntegerOption(opt => opt
                    .setName('id')
                    .setDescription('Subscription ID')
                    .setRequired(true)
                )
            );
    }

    async execute(interaction: ChatInputCommandInteraction) {
        const sub = interaction.options.getSubcommand();

        // Staff-only subcommands
        if ((sub === 'reload' || sub === 'restore') && !this.client.isStaff(interaction.user)) {
            await interaction.reply({ content: 'This subcommand is restricted to staff members.', ephemeral: true });
            return;
        }

        // Subcommands requiring ManageGuild in guilds
        const managedSubs = ['new', 'config', 'delete', 'details'];
        if (managedSubs.includes(sub) && interaction.guildId) {
            const member = interaction.guild?.members.cache.get(interaction.user.id)
                ?? await interaction.guild?.members.fetch(interaction.user.id);
            if (!member?.permissions.has(PermissionFlagsBits.ManageGuild) && !this.client.isStaff(interaction.user)) {
                await interaction.reply({ content: 'You need the **Manage Server** permission to use this command.', ephemeral: true });
                return;
            }
        }

        switch (sub) {
            case 'new':     return this.execNew(interaction);
            case 'config':  return this.execConfig(interaction);
            case 'delete':  return this.execDelete(interaction);
            case 'details': return this.execDetails(interaction);
            case 'list':    return this.execList(interaction);
            case 'status':  return this.execStatus(interaction);
            case 'reload':  return this.execReload(interaction);
            case 'restore': return this.execRestore(interaction);
        }
    }

    private resolveSubscription(interaction: ChatInputCommandInteraction, id: number): DsGameLobbySubscription | null {
        const sub = this.lreporter.subscriptions.get(id);
        if (!sub) return null;

        // Scope check: guild subscriptions scoped to guild, DM subscriptions scoped to user
        if (interaction.guildId) {
            if (String(sub.guildId) !== interaction.guildId) return null;
        }
        else {
            if (String(sub.userId) !== interaction.user.id) return null;
        }

        return sub;
    }

    private parseRegion(val: string | null): number | null {
        if (!val || val === 'ANY') return null;
        return GameRegion[val as keyof typeof GameRegion];
    }

    private async execNew(interaction: ChatInputCommandInteraction) {
        if (!interaction.guildId) {
            await interaction.reply({ content: 'This command can only be used in a server.', ephemeral: true });
            return;
        }

        const mapName = interaction.options.getString('map_name', true);
        const targetChannel = (interaction.options.getChannel('channel') ?? interaction.channel) as TextChannel;
        const regionVal = interaction.options.getString('region');

        if (
            !targetChannel.permissionsFor(this.client.user)?.has(PermissionFlagsBits.ViewChannel) ||
            !targetChannel.permissionsFor(this.client.user)?.has(PermissionFlagsBits.SendMessages) ||
            !targetChannel.permissionsFor(this.client.user)?.has(PermissionFlagsBits.EmbedLinks)
        ) {
            await interaction.reply({
                content: `Error: The bot lacks view/send/embed permissions in <#${targetChannel.id}>. Correct its permissions to continue.`,
                ephemeral: true,
            });
            return;
        }

        const sub = new DsGameLobbySubscription();
        sub.guildId = interaction.guildId;
        sub.channelId = targetChannel.id;

        const limits = this.lreporter.getPostingLimits(sub);
        const allTargetSubs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === sub.targetId);
        if (allTargetSubs.length >= limits.subLimit) {
            await interaction.reply({
                content: `You've reached the maximum of ${limits.subLimit} subscriptions for this server.`,
                ephemeral: true,
            });
            return;
        }

        if (this.client.isStaff(interaction.user) && mapName.length >= 3 && mapName.startsWith('/') && mapName.endsWith('/')) {
            sub.mapName = mapName.substring(1, mapName.length - 1);
            sub.isMapNameRegex = true;
            try {
                new RegExp(sub.mapName);
            }
            catch (e) {
                await interaction.reply({ content: `Invalid regex: ${e}`, ephemeral: true });
                return;
            }
        }
        else {
            sub.mapName = mapName;
        }

        sub.regionId = this.parseRegion(regionVal);

        await this.client.conn.getRepository(DsGameLobbySubscription).save(sub);
        this.lreporter.subscriptions.set(sub.id, sub);
        this.lreporter.testSubscription(sub);

        await interaction.reply({
            content: stripIndents`
                Success! Subscription created with ID: \`${sub.id}\`.
                You'll receive lobby notifications matching this configuration.
                Use \`/sub config id:${sub.id}\` to customize its parameters.
            `,
            ephemeral: true,
        });
    }

    private async execConfig(interaction: ChatInputCommandInteraction) {
        const id = interaction.options.getInteger('id', true);
        const sub = this.resolveSubscription(interaction, id);
        if (!sub) {
            await interaction.reply({ content: `No subscription with ID \`${id}\` found in this server.`, ephemeral: true });
            return;
        }

        const exactMatch  = interaction.options.getBoolean('exact_match');
        const regionVal   = interaction.options.getString('region');
        const variantVal  = interaction.options.getString('variant');
        const delStarted  = interaction.options.getBoolean('delete_started');
        const delAbandoned = interaction.options.getBoolean('delete_abandoned');
        const showLeavers = interaction.options.getBoolean('show_leavers');
        const timeDelay   = interaction.options.getInteger('time_delay');
        const humanSlots  = interaction.options.getInteger('human_slots_min');

        if (exactMatch !== null)   sub.isMapNamePartial = !exactMatch;
        if (regionVal !== null)    sub.regionId = this.parseRegion(regionVal);
        if (variantVal !== null)   sub.variant = variantVal.trim().toUpperCase() === 'ANY' ? null : variantVal;
        if (delStarted !== null)   sub.deleteMessageStarted = delStarted;
        if (delAbandoned !== null) sub.deleteMessageAbandoned = delAbandoned;
        if (showLeavers !== null)  sub.showLeavers = showLeavers;
        if (timeDelay !== null)    sub.timeDelay = timeDelay;
        if (humanSlots !== null)   sub.humanSlotsMin = humanSlots;

        await this.client.conn.getRepository(DsGameLobbySubscription).save(sub);
        this.lreporter.subscriptions.set(sub.id, sub);

        await interaction.reply({ content: 'Subscription updated. Use `/sub details` to verify its parameters.', ephemeral: true });
    }

    private async execDelete(interaction: ChatInputCommandInteraction) {
        const id = interaction.options.getInteger('id', true);
        const sub = this.resolveSubscription(interaction, id);
        if (!sub) {
            await interaction.reply({ content: `No subscription with ID \`${id}\` found in this server.`, ephemeral: true });
            return;
        }

        await this.lreporter.removeSubscription(sub);
        await interaction.reply({ content: 'Subscription removed.', ephemeral: true });
    }

    private async execDetails(interaction: ChatInputCommandInteraction) {
        const id = interaction.options.getInteger('id', true);
        const sub = this.resolveSubscription(interaction, id);
        if (!sub) {
            await interaction.reply({ content: `No subscription with ID \`${id}\` found in this server.`, ephemeral: true });
            return;
        }

        await interaction.reply({
            embeds: [{
                title: `Subscription ID: **${sub.id}**`,
                fields: [
                    { name: 'Channel', value: `<#${sub.channelId}>` },
                    { name: 'Name of the map/mod', value: sub.mapName },
                    { name: 'Partial match of the name', value: String(sub.isMapNamePartial) },
                    { name: 'Region', value: sub.regionId === null ? 'ANY' : GameRegion[sub.regionId] },
                    { name: 'Map variant', value: sub?.variant ?? 'ANY' },
                    { name: 'Delay before posting (seconds)', value: String(Number(sub.timeDelay)) },
                    { name: 'Minimum human slots', value: String(Number(sub.humanSlotsMin)) },
                    { name: 'Show players who left', value: String(sub.showLeavers) },
                    { name: 'Delete message after start', value: String(sub.deleteMessageStarted) },
                    { name: 'Delete message if abandoned', value: String(sub.deleteMessageAbandoned) },
                ],
            }],
            ephemeral: true,
        });
    }

    private async execList(interaction: ChatInputCommandInteraction) {
        const subs = Array.from(this.lreporter.subscriptions.values()).filter(x => {
            if (interaction.guildId) {
                return String(x.guildId) === interaction.guildId;
            }
            else {
                return String(x.userId) === interaction.user.id;
            }
        });

        if (!subs.length) {
            await interaction.reply({ content: `You have no active subscriptions.`, ephemeral: true });
            return;
        }

        const out = subs.map(cs =>
            `#\`${cs.id}\` <#${cs.channelId}> ${cs.mapName} \`${cs.regionId === null ? 'GLOBAL' : GameRegion[cs.regionId]}\``
        );

        await interaction.reply({ content: `Active subscriptions:\n${out.join('\n')}`, ephemeral: true });
    }

    private async execStatus(interaction: ChatInputCommandInteraction) {
        const targetArg = interaction.options.getString('target');
        const isStaff = this.client.isStaff(interaction.user);

        let targetId: string = interaction.guildId ?? interaction.user.id;
        let targetDesc: { guildId?: string, userId?: string };

        if (isStaff && targetArg?.length) {
            if (targetArg === 'all') {
                const out: string[] = [];
                out.push(csvCombineRow('ID', 'G/U', 'Name', 'Lobby publish requests (5m)', 'Lobby content requests (5m)', 'Active subscriptions'));

                for (const tid of Array.from(this.lreporter.actionCountersLastFiveMin).sort((a, b) => b[1] - a[1]).map(x => x[0])) {
                    const subs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === tid);
                    const isGuild = this.client.guilds.cache.has(tid);
                    out.push(csvCombineRow(
                        tid,
                        isGuild ? 'Guild' : 'User',
                        isGuild ? this.client.guilds.cache.get(tid)?.name : this.client.users.cache.get(tid)?.username,
                        (this.lreporter.postCountersLastFiveMin.get(tid) ?? 0).toFixed(3),
                        (this.lreporter.actionCountersLastFiveMin.get(tid) ?? 0).toFixed(3),
                        subs.reduce<number>((x) => x + 1, 0),
                    ));
                }

                await interaction.reply({
                    files: [{ name: `aw-stats-${Date.now()}.csv`, attachment: Buffer.from(out.join('\n')) }],
                    ephemeral: true,
                });
                return;
            }
            else if (targetArg.trim().match(/^\d+$/)) {
                targetId = targetArg.trim();
                if (this.client.guilds.cache.has(targetId)) {
                    targetDesc = { guildId: targetId };
                }
                else if (this.client.users.cache.has(targetId)) {
                    targetDesc = { userId: targetId };
                }
                else {
                    try {
                        targetDesc = { userId: (await this.client.users.fetch(targetId)).id };
                    }
                    catch (err) {
                        if (err instanceof DiscordAPIError && err.code === DiscordErrorCode.UnknownUser) {
                            await interaction.reply({ content: err.message, ephemeral: true });
                            return;
                        }
                        throw err;
                    }
                }
            }
            else {
                await interaction.reply({
                    content: `Unknown argument: \`${targetArg}\`\nExpected "all" or a valid guild/user ID.`,
                    ephemeral: true,
                });
                return;
            }
        }
        else {
            targetDesc = interaction.guildId ? { guildId: interaction.guildId } : { userId: interaction.user.id };
        }

        const subs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === targetId);
        const limits = this.lreporter.getPostingLimits(targetDesc);

        const postedMsgsTotal = Array.from(this.lreporter.trackedLobbies.values())
            .map(x => Array.from(x.postedMessages.values()))
            .flat(1);
        const postedMsgsCurrent = postedMsgsTotal.filter(x => x.msg.targetId === targetId);

        const scheduledLobbiesTotal = Array.from(this.lreporter.trackedLobbies.values())
            .map(x => Array.from(x.candidates.values()))
            .flat(1);
        const scheduledLobbiesCurrent = scheduledLobbiesTotal.filter(x => x.targetId === targetId);

        await interaction.reply({
            content: stripIndents`
                \`\`\`ts
                // ${this.lreporter.getPostingTargetName(targetDesc)}
                 - Active lobby messages       : ${postedMsgsCurrent.length}
                 - Scheduled lobby posts       : ${scheduledLobbiesCurrent.length}
                 - Active subscriptions        : ${subs.length}
                 -                  limited to : ~${limits.subLimit}
                 - Lobby publish requests (5m) : ${(this.lreporter.postCountersLastFiveMin.get(targetId) ?? 0).toFixed(3)}
                 -                  limited to : ~${limits.postLimit * 5}
                 - Lobby content requests (5m) : ${(this.lreporter.actionCountersLastFiveMin.get(targetId) ?? 0).toFixed(3)}
                 -                  limited to : ~${limits.actionLimit * 5}

                // GLOBAL
                 - Active lobby messages       : ${postedMsgsTotal.length}
                 - Scheduled lobby posts       : ${scheduledLobbiesTotal.length}
                 - Active subscriptions        : ${this.lreporter.subscriptions.size}
                 - Lobby publish requests (5m) : ${Array.from(this.lreporter.postCountersLastFiveMin.values()).reduce((p, c) => p + c, 0).toFixed(3)}
                 - Lobby content requests (5m) : ${Array.from(this.lreporter.actionCountersLastFiveMin.values()).reduce((p, c) => p + c, 0).toFixed(3)}
                 - Tracked lobbies total       : ${this.lreporter.trackedLobbies.size}
                 - Discord requests            : ${this.lreporter.postingQueue.size} | ${this.lreporter.postingQueue.pending}
                 - Battle match qsize          : ${(await this.lreporter.matchReceiver.queue.getWaitingCount())}
                \`\`\`
            `,
            ephemeral: true,
        });
    }

    private async execReload(interaction: ChatInputCommandInteraction) {
        await this.lreporter.reloadSubscriptions();
        await interaction.reply({ content: `Done. Active subscriptions: ${this.lreporter.subscriptions.size}.`, ephemeral: true });
    }

    private async execRestore(interaction: ChatInputCommandInteraction) {
        const id = interaction.options.getInteger('id', true);

        if (this.lreporter.subscriptions.has(id)) {
            await interaction.reply({ content: 'That subscription is already active.', ephemeral: true });
            return;
        }

        const sub = await this.client.conn.getRepository(DsGameLobbySubscription).findOne(id);
        if (!sub) {
            await interaction.reply({ content: 'Invalid ID.', ephemeral: true });
            return;
        }

        sub.deletedAt = null;
        this.lreporter.subscriptions.set(sub.id, sub);
        await this.client.conn.getRepository(DsGameLobbySubscription).save(sub);
        await interaction.reply({ content: `Subscription \`${sub.id}\` restored.`, ephemeral: true });
    }
}

export class SubscriptionsTask extends BotTask {
    async load() {
        this.client.registerCommand(new SubscriptionSlashCommand(this.client));
    }
}
