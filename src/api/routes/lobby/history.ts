import * as orm from 'typeorm';
import fp from 'fastify-plugin';
import { stripIndents } from 'common-tags';
import { S2GameLobbyRepository } from '../../../repository/S2GameLobbyRepository';
import { S2GameLobbyMap } from '../../../entity/S2GameLobbyMap';
import { S2GameLobbySlot } from '../../../entity/S2GameLobbySlot';
import { parseProfileHandle } from '../../../bnet/common';
import { S2Profile } from '../../../entity/S2Profile';
import { ProfileAccessAttributes, LobbyMaxAgeDays } from '../../plugins/accessManager';
import { AccountPrivileges } from '../../../entity/AppAccount';
import { S2GameLobby } from '../../../entity/S2GameLobby';
import { subDays } from 'date-fns';
import { CursorPaginationQuery } from '../../plugins/cursorPagination';
import { S2GameLobbyPlayerJoin } from '../../../entity/S2GameLobbyPlayerJoin';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/lobbies/history', {
        schema: {
            tags: ['Lobbies'],
            summary: 'History of public lobbies.',
            querystring: {
                type: 'object',
                properties: {
                    regionId: {
                        type: 'number',
                    },
                    mapId: {
                        type: 'number',
                    },
                    profileHandle: {
                        type: 'string',
                    },
                    orderDirection: {
                        type: 'string',
                        enum: [
                            'asc',
                            'desc',
                        ],
                        default: 'desc',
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
                    // declared so that it's coerced - undeclared, any value including "false" passed as truthy
                    includeSlotsJoinInfo: {
                        type: 'boolean',
                        default: false,
                    },
                    // includeJoinHistory: {
                    //     type: 'boolean',
                    //     default: false,
                    // },
                    includeMatchResult: {
                        type: 'boolean',
                        default: false,
                    },
                    includeMatchPlayers: {
                        type: 'boolean',
                        default: false,
                    },
                },
            },
        },
    }, async (request, reply) => {
        // join trails - same restriction as on `/lobbies/active`
        if (request.query.includeSlotsJoinInfo) {
            const isRequestPermitted = await server.accessManager.isAuthorized({
                userAccount: request.userAccount,
                kind: AccountPrivileges.Overseer,
            });
            if (!isRequestPermitted) {
                return reply.type('application/json').code(403).send();
            }
        }

        const lobbyRepo = server.conn.getCustomRepository(S2GameLobbyRepository);
        let pQuery: CursorPaginationQuery;
        let qb: orm.SelectQueryBuilder<any>;

        if (typeof request.query.regionId === 'number' && typeof request.query.mapId === 'number') {
            pQuery = request.parseCursorPagination({
                paginationKeys: ['lobMap.lobby'],
                toRawKey: (x) => 'id',
                toQueryKey: (x) => x,
                toFieldKey: (x) => x,
            });

            qb = server.conn.getRepository(S2GameLobbyMap)
                .createQueryBuilder('lobMap')
                .andWhere('lobMap.regionId = :regionId AND lobMap.bnetId = :bnetId', {
                    regionId: request.query.regionId,
                    bnetId: request.query.mapId,
                })
                .select('lobMap.lobby', 'id')
            ;
        }
        else if (typeof request.query.regionId === 'number') {
            pQuery = request.parseCursorPagination({
                paginationKeys: ['lobby.id'],
                toRawKey: (x) => 'id',
                toQueryKey: (x) => x,
                toFieldKey: (x) => x,
            });

            qb = lobbyRepo
                .createQueryBuilder('lobby')
                .andWhere('lobby.regionId = :regionId', {
                    regionId: request.query.regionId,
                })
                .select('lobby.id', 'id')
            ;
        }
        else if (typeof request.query.profileHandle === 'string') {
            pQuery = request.parseCursorPagination({
                paginationKeys: ['lobProfile.lobby'],
                toRawKey: (x) => 'id',
                toQueryKey: (x) => x,
                toFieldKey: (x) => x,
            });

            const requestedProfile = parseProfileHandle(request.query.profileHandle) ?? { regionId: 0, realmId: 0, profileId: 0 };

            const canAccessDetails = await server.accessManager.isProfileAccessGranted(
                ProfileAccessAttributes.Details,
                requestedProfile,
                request.userAccount
            );
            if (!canAccessDetails) {
                return reply.code(403).send();
            }

            const profileQuery = server.conn.getRepository(S2Profile).createQueryBuilder().subQuery()
                .from(S2Profile, 'profile')
                .select('profile.id')
                .andWhere('profile.regionId = :regionId AND profile.realmId = :realmId AND profile.profileId = :profileId')
                .limit(1)
                .getQuery()
            ;

            // started lobbies where player has participated
            if (true) {
                qb = server.conn.getRepository(S2GameLobbySlot)
                    .createQueryBuilder('lobProfile')
                    .andWhere('lobProfile.profile = ' + profileQuery, {
                        regionId: requestedProfile.regionId,
                        realmId: requestedProfile.realmId,
                        profileId: requestedProfile.profileId,
                    })
                    .select('lobProfile.lobby', 'id')
                ;
            }

            // ANY lobbies where player was seen
            if (false) {
                qb = server.conn.getRepository(S2GameLobbyPlayerJoin)
                    .createQueryBuilder('lobProfile')
                    .andWhere('lobProfile.profile = ' + profileQuery, {
                        regionId: requestedProfile.regionId,
                        realmId: requestedProfile.realmId,
                        profileId: requestedProfile.profileId,
                    })
                    .select('lobProfile.lobby', 'id')
                    .distinct()
                ;
            }
        }
        else {
            return reply.code(400).send();
        }

        // lobbies older than `LobbyMaxAgeDays` are withheld, as on the single lobby routes - lifted entirely for `Overseer`
        const isHistoryUnrestricted = await server.accessManager.isAuthorized({
            userAccount: request.userAccount,
            kind: AccountPrivileges.Overseer,
        });
        if (!isHistoryUnrestricted) {
            const maxAgeDays = request.userAccount ? LobbyMaxAgeDays.authenticated : LobbyMaxAgeDays.anonymous;
            const minCreatedAt = subDays(Date.now(), maxAgeDays);

            // ids don't follow `createdAt` - regions are ingested concurrently and runner feeds may arrive late - so the
            // bound has to be the exact minimum, which scans the window through `created_at_idx`. It's cached, and a stale
            // bound is only lower, thus still correct; `null` (empty window) matches nothing.
            // https://github.com/typeorm/typeorm/blob/0.2.28/docs/caching.md
            const { minLobbyId } = await lobbyRepo.createQueryBuilder('lobby')
                .select('MIN(lobby.id)', 'minLobbyId')
                .andWhere('lobby.createdAt >= :minCreatedAt', { minCreatedAt })
                .cache(`lobby_history_min_id_${maxAgeDays}`, 1000 * 3600)
                .getRawOne()
            ;

            // every branch paginates by a single key - the lobby id it holds. Bounding it lets the existing indexes skip
            // older rows ahead of the join, which then applies the exact cutoff to stragglers above the bound.
            const lobbyIdKey = pQuery.paginationKeys![0];
            qb.andWhere(`${lobbyIdKey} >= :minLobbyId`, { minLobbyId });
            if (lobbyIdKey !== 'lobby.id') {
                qb.innerJoin(S2GameLobby, 'lobby', `lobby.id = ${lobbyIdKey}`);
            }
            qb.andWhere('lobby.createdAt >= :minCreatedAt', { minCreatedAt });
        }

        qb.limit(pQuery.fetchLimit);
        pQuery.applyQuery(qb, request.query.orderDirection?.toUpperCase() ?? 'DESC');
        const lbIds = await qb.getRawMany();

        const qbFinal = server.conn.getCustomRepository(S2GameLobbyRepository).createQueryBuilder('lobby').select([]);
        qbFinal.andWhereInIds(lbIds.length ? lbIds.map(x => x.id) : [0]);
        qbFinal.addOrderBy('lobby.id', pQuery.getOrderDirection(request.query.orderDirection?.toUpperCase() ?? 'DESC'));

        if (request.query.includeMatchResult) {
            lobbyRepo.addMatchResult(qbFinal, {
                playerProfiles: request.query.includeMatchPlayers,
            });
        }

        if (request.query.includeMapInfo) {
            lobbyRepo.addMapInfo(qbFinal);
        }

        qbFinal.addSelect([
            // 'lobby.id',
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
            'lobby.slotsHumansTaken',
            'lobby.slotsHumansTotal',
        ]);

        if (request.query.includeSlots) {
            lobbyRepo.addSlots(qbFinal);
            if (request.query.includeSlotsProfile) {
                lobbyRepo.addSlotsProfile(qbFinal);
            }
            if (request.query.includeSlotsJoinInfo) {
                lobbyRepo.addSlotsJoinInfo(qbFinal);
            }
        }

        // if (request.query.includeJoinHistory) {
        //     lobbyRepo.addJoinHistory(qbFinal);
        // }

        // availability varies with the requester (age limit above) - must not be served from a shared cache
        reply.header('Cache-control', 'private');
        return reply.code(200).sendWithCursorPagination({
            raw: lbIds,
            entities: (await qbFinal.getRawAndEntities()).entities,
        }, pQuery);
    });
});
