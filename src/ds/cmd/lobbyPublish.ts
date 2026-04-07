import { ChatInputCommandInteraction, Message, SlashCommandBuilder } from 'discord.js';
import { SlashCommand } from '../dscommon';
import { DsBot } from '../../bin/dsbot';
import { S2GameLobbyRepository } from '../../repository/S2GameLobbyRepository';
import { GameLobbyStatus } from '../../common';
import { stripIndents } from 'common-tags';
import { sleep } from '../../helpers';
import { S2GameLobby } from '../../entity/S2GameLobby';
import { S2Map } from '../../entity/S2Map';
import { battleMapLink } from '../../common';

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
}

export class LobbySlashCommand extends SlashCommand {
    constructor(client: DsBot) {
        super(client);
    }

    buildCommand() {
        return new SlashCommandBuilder()
            .setName('lobby')
            .setDescription('Post info about an open lobby matching your username or a Battle.net map link.')
            .setDMPermission(false)
            .addStringOption(opt => opt
                .setName('query')
                .setDescription('Player name, BattleTag (Name#1234), or battlenet:// map link')
                .setRequired(false)
            );
    }

    async execute(interaction: ChatInputCommandInteraction) {
        const queryStr = interaction.options.getString('query');

        let qparams: LobbyQueryParams;
        if (queryStr?.length) {
            const tmp = parseQuery(queryStr);
            if (typeof tmp === 'string') {
                await interaction.reply({ content: tmp, ephemeral: true });
                return;
            }
            qparams = tmp;
        }
        else {
            const username = interaction.user.username;
            const nickname = interaction.inGuild() ? (interaction.member as any)?.nickname : null;
            qparams = {
                method: LobbyQueryMethod.PlayerName,
                playerName: nickname && nickname !== username ? [username, nickname] : username,
            };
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

        await interaction.deferReply();
        await interaction.editReply(stripIndents`
            Looking for lobby which matches following criteria:
            > ${criteriaText}
            Hold on.. if the lobby was just made public, it might take a few seconds before it appears.
        `);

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
                qb.andWhere('map.name = :name', { name: qparams.mapName });
                break;
            }

            case LobbyQueryMethod.ModName: {
                qb.innerJoinAndMapOne('lobby.extMod', S2Map, 'extMod', 'extMod.regionId = lobby.regionId AND extMod.bnetId = lobby.extModBnetId');
                qb.andWhere('extMod.name = :name', { name: qparams.modName });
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
                const msg = await interaction.fetchReply() as Message;
                await this.tasks.lreporter.bindMessageWithLobby(msg, results[0].id);
                return;
            }
            await sleep(1000);
        }

        await interaction.editReply(stripIndents`
            Couldn't find a public game lobby which meets requested criteria:
            > ${criteriaText}
            Try again?
        `);
    }
}
