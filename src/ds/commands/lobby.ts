import { ChatInputCommandInteraction, GuildMember, InteractionContextType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { SlashCommand } from '../slash';
import { RateLimiter } from '../throttle';
import { S2GameLobbyRepository } from '../../repository/S2GameLobbyRepository';
import { GameLobbyStatus, battleMapLink } from '../../common';
import { stripIndents } from 'common-tags';
import { sleep } from '../../helpers';
import { S2GameLobby } from '../../entity/S2GameLobby';
import { S2Map } from '../../entity/S2Map';

enum LobbyQueryMethod {
    LobbyHandle,
    DocumentLink,
    MapName,
    ModName,
    PlayerName,
    PlayerBattletag,
}

interface LobbyIdParams {
    regionId: number;
    bucketId: number;
    recordId: number;
}

interface MapOrModLinkParams {
    regionId: number;
    documentId: number;
}

interface PlayerBattleTagParams {
    name: string;
    discriminator: number;
}

interface LobbyQueryParams {
    method: LobbyQueryMethod;
    lobbyHandle?: LobbyIdParams;
    mapName?: string;
    documentLink?: MapOrModLinkParams;
    modName?: string;
    playerName?: string | string[];
    playerBattletag?: PlayerBattleTagParams;
}

function parseQuery(query: string): LobbyQueryParams | string {
    const bnetLinkMatches = query.trim().match(/^battlenet::\/\/starcraft\/map\/(\d+)\/(\d+)$/);
    if (bnetLinkMatches) {
        return {
            method: LobbyQueryMethod.DocumentLink,
            documentLink: {
                regionId: Number(bnetLinkMatches[1]) | 0,
                documentId: Number(bnetLinkMatches[2]) | 0,
            },
        };
    }

    const m = query.split('#').filter(x => x.length).map(x => x.trim());
    if (m.length === 1) {
        return {
            method: LobbyQueryMethod.PlayerName,
            playerName: m[0],
        };
    }
    else if (m.length === 2) {
        return {
            method: LobbyQueryMethod.PlayerBattletag,
            playerBattletag: {
                name: m[0],
                discriminator: Number(m[1]) | 0,
            },
        };
    }
    else {
        return 'Player name must be in the format `Username` or `Username#1234`.';
    }

    //

    const matches = query.trim().match(/^\s*(\w+)\s+(.*)$/);
    if (!matches) {
        return 'Invalid query';
    }

    const [methodName, methodParam] = [matches[1].toLowerCase(), matches[2]];
    if (!methodParam.length) {
        return `Please specify the argument for a choosen query method`;
    }

    switch (methodName) {
        case 'handle': {
            const m = methodParam.match(/^(\d+)\/(\d+)\/(\d+)$/i);
            if (!m) return `Lobby handle must be in the format of \`{regionId}/{bucketId}/{recordId}\``;
            return {
                method: LobbyQueryMethod.LobbyHandle,
                lobbyHandle: {
                    regionId: Number(m[1]) | 0,
                    bucketId: Number(m[2]) | 0,
                    recordId: Number(m[3]) | 0,
                },
            };
        }

        case 'mod': {
            return {
                method: LobbyQueryMethod.MapName,
                mapName: methodParam,
            };
        }

        case 'mod': {
            return {
                method: LobbyQueryMethod.ModName,
                modName: methodParam,
            };
        }

        case 'player': {
            const m = methodParam.split('#').filter(x => x.length).map(x => x.trim());
            if (m.length === 1) {
                return {
                    method: LobbyQueryMethod.PlayerName,
                    playerName: m[0],
                };
            }
            else if (m.length === 2) {
                return {
                    method: LobbyQueryMethod.PlayerBattletag,
                    playerBattletag: {
                        name: m[0],
                        discriminator: Number(m[1]) | 0,
                    },
                };
            }
            else {
                return 'Player name must be in the format `Username` or `Username#1234`.';
            }
        }

        default: {
            return `Unknown query method`;
        }
    }
}

export default class LobbyPublishCommand extends SlashCommand {
    // 4 uses / 60s per user, matching the old commando `throttling`.
    private readonly throttle = new RateLimiter(4, 60 * 1000);

    readonly data = new SlashCommandBuilder()
        .setName('lobby')
        .setDescription('Post the currently open lobby that matches your username or a Battle.net map link.')
        .setContexts(InteractionContextType.Guild)
        .addStringOption(opt => opt
            .setName('query')
            .setDescription('PlayerName, Player#1234, or battlenet://starcraft/map/<region>/<id>. Defaults to your name.')
            .setRequired(false)
        );

    public async execute(ix: ChatInputCommandInteraction) {
        if (this.throttle.isThrottled(ix.user.id)) {
            await ix.reply({ content: `You're doing that too often. Please wait a moment before trying again.`, flags: MessageFlags.Ephemeral });
            return;
        }

        const query = ix.options.getString('query') ?? '';
        let qparams: LobbyQueryParams;
        if (query.length) {
            const tmp = parseQuery(query);
            if (typeof tmp === 'string') {
                await ix.reply({ content: tmp, flags: MessageFlags.Ephemeral });
                return;
            }
            else {
                qparams = tmp as LobbyQueryParams;
            }
        }
        else {
            qparams = {
                method: LobbyQueryMethod.PlayerName,
                playerName: ix.user.username,
            };
            if (ix.inGuild()) {
                const nickname = (ix.member as GuildMember)?.nickname;
                if (nickname && nickname !== ix.user.username) {
                    qparams.playerName = [
                        ix.user.username,
                        nickname,
                    ];
                }
            }
        }

        let criteriaText = '?';
        switch (qparams.method) {
            case LobbyQueryMethod.LobbyHandle: {
                criteriaText = `Lobby handle: \`${qparams.lobbyHandle.regionId}/${qparams.lobbyHandle.bucketId}/${qparams.lobbyHandle.recordId}\``;
                break;
            }
            case LobbyQueryMethod.DocumentLink: {
                criteriaText = `Document link: \`${battleMapLink(qparams.documentLink.regionId, qparams.documentLink.documentId)}\``;
                break;
            }
            case LobbyQueryMethod.MapName: {
                criteriaText = `Map name: \`${qparams.mapName}\``;
                break;
            }
            case LobbyQueryMethod.ModName: {
                criteriaText = `Mod name: \`${qparams.modName}\``;
                break;
            }
            case LobbyQueryMethod.PlayerName: {
                criteriaText = `Player name: `;
                if (typeof qparams.playerName === 'string') {
                    criteriaText += `\`${qparams.playerName}\``;
                }
                else {
                    criteriaText += qparams.playerName.map(x => `\`${x}\``).join(' or ');
                }
                break;
            }
            case LobbyQueryMethod.PlayerBattletag: {
                criteriaText = `Player: \`${qparams.playerBattletag.name}#${qparams.playerBattletag.discriminator}\``;
                break;
            }
        }

        /* the DB poll below can run up to ~10s, well past the 3s interaction ACK deadline,
         * so defer first, then edit the deferred reply in place.
         * Also keep in mids that the ephemeral flag is set on defer and can't be changed.
         * This means it's impossible to send ephemeral errors, they will be non-ephemeral.
         */
        await ix.deferReply();
        await ix.editReply(stripIndents`
            Looking for lobby which matches following criteria:
            > ${criteriaText}
            Hold on.. if the lobby was just made public, it might take few seconds before it'll appear.`
        );
        const tmpMessage = await ix.fetchReply();

        let qb = this.conn.getCustomRepository(S2GameLobbyRepository)
            .createQueryBuilder('lobby')
            .andWhere('lobby.status = :status', { status: GameLobbyStatus.Open })
            .limit(5)
        ;

        switch (qparams.method) {
            case LobbyQueryMethod.LobbyHandle: {
                qb = this.conn.getCustomRepository(S2GameLobbyRepository)
                    .createQueryBuilder('lobby')
                ;
                qb.andWhere('lobby.regionId = :regionId AND lobby.bnetBucketId = :bnetBucketId AND lobby.bnetRecordId = :bnetRecordId', {
                    regionId: qparams.lobbyHandle.regionId,
                    bnetBucketId: qparams.lobbyHandle.bucketId,
                    bnetRecordId: qparams.lobbyHandle.recordId,
                });
                break;
            }

            case LobbyQueryMethod.DocumentLink: {
                qb.andWhere('lobby.regionId = :regionId AND (lobby.mapBnetId = :documentId OR lobby.extModBnetId = :documentId)', {
                    regionId: qparams.documentLink.regionId,
                    documentId: qparams.documentLink.documentId,
                });
                break;
            }

            case LobbyQueryMethod.MapName: {
                qb.innerJoinAndMapOne('lobby.map', S2Map, 'map', 'map.regionId = lobby.regionId AND map.bnetId = lobby.mapBnetId');
                qb.andWhere('map.name = :name', {
                    name: qparams.mapName,
                });
                break;
            }

            case LobbyQueryMethod.ModName: {
                qb.innerJoinAndMapOne('lobby.extMod', S2Map, 'extMod', 'extMod.regionId = lobby.regionId AND extMod.bnetId = lobby.extModBnetId');
                qb.andWhere('extMod.name = :name', {
                    name: qparams.mapName,
                });
                break;
            }

            case LobbyQueryMethod.PlayerName: {
                qb.innerJoin('lobby.slots', 'slot');
                qb.andWhere(`slot.name IN (:name)`, {
                    name: typeof qparams.playerName === 'string' ? [qparams.playerName] : qparams.playerName,
                });
                break;
            }

            case LobbyQueryMethod.PlayerBattletag: {
                qb.innerJoin('lobby.slots', 'slot');
                qb.innerJoin('slot.profile', 'profile');
                qb.andWhere(`profile.name = :name AND profile.discriminator = :discriminator`, {
                    name: qparams.playerBattletag.name,
                    discriminator: qparams.playerBattletag.discriminator,
                });
                break;
            }
        }

        let results: S2GameLobby[];
        for (let i = 0; i < 10; i++) {
            results = await qb.getMany();
            if (results.length) {
                await this.tasks.lreporter.bindMessageWithLobby(tmpMessage, results[0].id);
                return;
            }
            await sleep(1000);
        }

        await ix.editReply({
            content: stripIndents`
                Couldn't find a public game lobby which meets requested criteria:
                > ${criteriaText}
                Try again?`,
        });
    }
}
