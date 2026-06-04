import {
    ChatInputCommandInteraction,
    SlashCommandSubcommandBuilder,
    MessageFlags,
    AttachmentBuilder,
    DiscordAPIError,
    escapeMarkdown,
} from 'discord.js';
import { SubscriptionSubcommand } from './_shared';
import { DiscordErrorCode, csvCombineRow } from '../../dscommon';
import { stripIndents } from 'common-tags';

export default class extends SubscriptionSubcommand {
    readonly data = new SlashCommandSubcommandBuilder()
        .setName('status')
        .setDescription('Display reporting status.')
        .addStringOption(o => o.setName('target').setDescription('Staff only: "all" or a guild/user ID'));

    async execute(ix: ChatInputCommandInteraction) {
        const target = ix.options.getString('target');
        let targetId: string = ix.guildId;
        let targetDesc: { guildId?: string, userId?: string };

        if (this.client.isStaff(ix.user) && target?.length) {
            if (target === 'all') {
                const out: string[] = [];
                out.push(csvCombineRow(
                    'ID',
                    'G/U',
                    'Name',
                    'Lobby publish requests (5m)',
                    'Lobby content requests (5m)',
                    'Active subscriptions',
                ));

                for (const targetId of Array.from(this.lreporter.actionCountersLastFiveMin).sort((a, b) => b[1] - a[1]).map(x => x[0])) {
                    const subs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === targetId);
                    const isGuild = this.client.guilds.cache.has(targetId);
                    out.push(csvCombineRow(
                        targetId,
                        isGuild ? 'Guild' : 'User',
                        isGuild ? this.client.guilds.cache.get(targetId)?.name : this.client.users.cache.get(targetId)?.username,
                        (this.lreporter.postCountersLastFiveMin.get(targetId) ?? 0).toFixed(3),
                        (this.lreporter.actionCountersLastFiveMin.get(targetId) ?? 0).toFixed(3),
                        subs.reduce<number>((x) => x + 1, 0),
                    ));
                }

                await ix.reply({
                    files: [new AttachmentBuilder(Buffer.from(out.join('\n')), { name: `aw-stats-${Date.now()}.csv` })],
                    flags: MessageFlags.Ephemeral,
                });
                return;
            }
            else if (target.trim().match(/^\d+$/)) {
                targetId = target.trim();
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
                            await ix.reply({ content: `${err.message}`, flags: MessageFlags.Ephemeral });
                            return;
                        }
                        throw err;
                    }
                }
            }
            else {
                await ix.reply({
                    content: `Unknown argument: "${escapeMarkdown(target)}"\nExpected "all" or valid guild/user ID.`,
                    flags: MessageFlags.Ephemeral,
                    allowedMentions: { parse: [] },
                });
                return;
            }
        }
        else {
            targetDesc = { guildId: ix.guildId };
        }

        const subs = Array.from(this.lreporter.subscriptions.values()).filter(x => x.targetId === targetId);
        const limits = this.lreporter.getPostingLimits(targetDesc);

        const postedMsgsTotal = Array.from(this.lreporter.trackedLobbies.values())
            .map(x => Array.from(x.postedMessages.values()))
            .flat(1)
        ;
        const postedMsgsCurrent = postedMsgsTotal.filter(x => x.msg.targetId === targetId);

        const scheduledLobbiesTotal = Array.from(this.lreporter.trackedLobbies.values())
            .map(x => Array.from(x.candidates.values()))
            .flat(1)
        ;
        const scheduledLobbiesCurrent = scheduledLobbiesTotal.filter(x => x.targetId === targetId);

        const body = stripIndents`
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
             - Lobby publish requests (5m) : ${Array.from(this.lreporter.postCountersLastFiveMin.values()).reduce((prev, curr) => prev + curr, 0).toFixed(3)}
             - Lobby content requests (5m) : ${Array.from(this.lreporter.actionCountersLastFiveMin.values()).reduce((prev, curr) => prev + curr, 0).toFixed(3)}
             - Tracked lobbies total       : ${this.lreporter.trackedLobbies.size}
             - Discord requests            : ${this.lreporter.postingQueue.size} | ${this.lreporter.postingQueue.pending}
             - Battle match qsize          : ${(await this.lreporter.matchReceiver.queue.getWaitingCount())}
        `;

        await ix.reply({ content: '```ts\n' + body + '\n```', flags: MessageFlags.Ephemeral });
    }
}
