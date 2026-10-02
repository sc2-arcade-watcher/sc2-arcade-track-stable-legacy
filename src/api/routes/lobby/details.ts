import fp from 'fastify-plugin';
import { S2GameLobbyRepository } from '../../../repository/S2GameLobbyRepository';
import { GameLobbyStatus } from '../../../common';
import { AccountPrivileges } from '@app/entity/AppAccount';
import { differenceInDays, differenceInHours } from 'date-fns';
import { LobbyMaxAgeDays } from '../../plugins/accessManager';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/lobbies/:regionId/:bnetBucketId/:bnetRecordId', {
        schema: {
            tags: ['Lobbies'],
            summary: 'Lobby details',
            params: {
                type: 'object',
                required: ['regionId', 'bnetBucketId', 'bnetRecordId'],
                properties: {
                    regionId: {
                        type: 'number',
                    },
                    bnetBucketId: {
                        type: 'number',
                    },
                    bnetRecordId: {
                        type: 'number',
                    },
                    includeMapInfo: {
                        type: 'boolean',
                        default: false,
                    },
                    includeSlots: {
                        type: 'boolean',
                        default: false,
                    },
                    includeSlotsProfile: {
                        type: 'boolean',
                        default: false,
                    },
                    includeSlotsJoinInfo: {
                        type: 'boolean',
                        default: false,
                    },
                    includeJoinHistory: {
                        type: 'boolean',
                        default: false,
                    },
                    includeMatchResult: {
                        type: 'boolean',
                        default: false,
                    },
                    includeMatchPlayers: {
                        type: 'boolean',
                        default: false,
                    },
                }
            },
        },
    }, async (request, reply) => {
        const lobbyRepo = server.conn.getCustomRepository(S2GameLobbyRepository);
        const qb = lobbyRepo
            .createQueryBuilder('lobby')
            .select([])
            .andWhere('lobby.regionId = :regionId AND lobby.bnetBucketId = :bnetBucketId AND lobby.bnetRecordId = :bnetRecordId', {
                regionId: request.params.regionId,
                bnetBucketId: request.params.bnetBucketId,
                bnetRecordId: request.params.bnetRecordId,
            })
        ;

        if (request.query.includeMapInfo) {
            lobbyRepo.addMapInfo(qb);
        }

        if (request.query.includeSlots) {
            lobbyRepo.addSlots(qb);
            qb.addOrderBy('slot.slotNumber', 'ASC');
            if (request.query.includeSlotsProfile) {
                lobbyRepo.addSlotsProfile(qb);
            }
            if (request.query.includeSlotsJoinInfo) {
                lobbyRepo.addSlotsJoinInfo(qb);
            }
        }

        if (request.query.includeJoinHistory) {
            lobbyRepo.addJoinHistory(qb);
            qb.addOrderBy('joinHistory.id', 'ASC');

            lobbyRepo.addTitleHistory(qb);
        }

        if (request.query.includeMatchResult) {
            lobbyRepo.addMatchResult(qb, {
                playerProfiles: request.query.includeMatchPlayers,
            });
        }

        qb.addSelect([
            'lobby.regionId',
            'lobby.bnetBucketId',
            'lobby.bnetRecordId',
            'lobby.mapBnetId',
            'lobby.extModBnetId',
            'lobby.multiModBnetId',
            'lobby.createdAt',
            'lobby.closedAt',
            'lobby.status',
            'lobby.mapVariantIndex',
            'lobby.mapVariantMode',
            'lobby.lobbyTitle',
            'lobby.hostName',
        ]);

        qb.addSelect([
            'lobby.slotsUpdatedAt',
            'lobby.slotsHumansTaken',
            'lobby.slotsHumansTotal',
            'lobby.snapshotUpdatedAt',
        ]);


        const result = await qb.getOne();
        if (!result) {
            return reply.type('application/json').code(404).send();
        }

        if (
            differenceInDays(Date.now(), result.createdAt) >= (!!(request?.userAccount) ? LobbyMaxAgeDays.authenticated : LobbyMaxAgeDays.anonymous)
        ) {
            const isAuthorized = await server.accessManager.isAuthorized({
                userAccount: request?.userAccount,
                kind: AccountPrivileges.Overseer,
            });
            if (!isAuthorized) {
                return reply.type('application/json').code(403).send();
            }
        }

        if (result.status !== GameLobbyStatus.Open) {
            // availability varies with the requester (age gate above) - must not be served from a shared cache
            reply.header('Cache-control', 'private, max-age=10');
        }

        return reply.type('application/json').send(result);
    });
});
