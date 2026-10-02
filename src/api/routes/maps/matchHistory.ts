import fp from 'fastify-plugin';
import { S2ProfileMatch } from '../../../entity/S2ProfileMatch';
import { S2Profile } from '../../../entity/S2Profile';
import { S2LobbyMatch } from '../../../entity/S2LobbyMatch';
import { AccountPrivileges } from '../../../entity/AppAccount';
import { MatchHistoryMaxAgeDays, MatchTrackingPrivileges } from '../../plugins/accessManager';
import { subDays } from 'date-fns';
import { logger } from '../../../logger';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/maps/:regionId/:mapId/match-history', {
        // TODO: rosters of games which were never publicly listed remain inferable - an exact `date` is gated
        // behind `MatchTrackingPrivileges`, but paging through date-ordered rows and grouping identical
        // timestamps reconstructs the same, within `MatchHistoryMaxAgeDays`. Closing it means coarsening
        // or dropping `date` on rows not attributed to a lobby, for non-privileged callers.
        schema: {
            tags: ['Maps'],
            params: {
                type: 'object',
                required: ['regionId', 'mapId'],
                properties: {
                    regionId: {
                        type: 'number',
                    },
                    mapId: {
                        type: 'number',
                    },
                },
            },
            querystring: {
                date: {
                    type: ['number', 'string'],
                },
                orderBy: {
                    type: 'string',
                    enum: [
                        'id',
                        'date',
                    ],
                    default: 'date',
                },
                orderDirection: {
                    type: 'string',
                    enum: [
                        'asc',
                        'desc',
                    ],
                    default: 'desc',
                },
                includeMatchResult: {
                    type: 'boolean',
                    default: false,
                },
                includeMatchLobby: {
                    type: 'boolean',
                    default: false,
                },
            },
        }
    }, async (request, reply) => {
        let orderByKey: string[] = [];
        switch (request.query.orderBy) {
            case 'date': {
                orderByKey = [`profMatch.${request.query.orderBy}`];
                break;
            }
        }
        orderByKey.push(`profMatch.id`);

        const pQuery = request.parseCursorPagination({
            paginationKeys: orderByKey,
        });

        const qb = server.conn.getRepository(S2ProfileMatch)
            .createQueryBuilder('profMatch')
            .leftJoinAndMapOne(
                'profMatch.profile',
                S2Profile,
                'profile',
                'profile.regionId = profMatch.regionId AND profile.localProfileId = profMatch.localProfileId'
            )
            .select([
                'profMatch.date',
                'profMatch.type',
                'profMatch.decision',
                'profile.regionId',
                'profile.realmId',
                'profile.profileId',
                'profile.name',
                'profile.discriminator',
                'profile.avatar',
            ])
            .andWhere('profMatch.regionId = :regionId AND profMatch.mapId = :mapId', {
                regionId: request.params.regionId,
                mapId: request.params.mapId,
            })
        ;

        if (request.query.includeMatchResult) {
            qb
                .leftJoin('profMatch.lobbyMatchProfile', 'lobMatchProf')
                .leftJoinAndMapOne('profMatch.lobbyMatch', S2LobbyMatch, 'lobbyMatch', 'lobbyMatch.lobbyId = lobMatchProf.lobbyId')
            ;
            qb.expressionMap.selects.pop();
            qb.addSelect([
                'lobbyMatch.result',
                // 'lobbyMatch.lobbyId',
            ]);

            if (request.query.includeMatchLobby) {
                qb.leftJoin('lobbyMatch.lobby', 'lobby');
                qb.addSelect([
                    'lobby.regionId',
                    'lobby.bnetBucketId',
                    'lobby.bnetRecordId',
                    'lobby.closedAt',
                ]);
            }
        }

        if (request.query.date) {
            // an exact instant yields the roster of a single game - the same inference `participants` gates
            const canCorrelate = await server.accessManager.isAuthorizedAny({
                userAccount: request.userAccount,
                kinds: MatchTrackingPrivileges,
            });
            if (!canCorrelate) {
                return reply.code(403).send();
            }

            const mDate = new Date(
                !isNaN(Number(request.query.date)) ? Number(request.query.date) * 1000 : request.query.date
            );
            if (isNaN(mDate.getTime())) {
                return reply.code(400).send();
            }
            logger.debug(`match-history date filter`, request.query.date, mDate.toISOString());
            qb.andWhere('profMatch.date = :date', { date: mDate });
        }

        const isHistoryUnrestricted = await server.accessManager.isAuthorized({
            userAccount: request?.userAccount,
            kind: AccountPrivileges.Overseer,
        });
        if (!isHistoryUnrestricted) {
            qb.andWhere('profMatch.date >= :minDate', {
                minDate: subDays(Date.now(), !!(request?.userAccount) ? MatchHistoryMaxAgeDays.authenticated : MatchHistoryMaxAgeDays.anonymous),
            });
        }

        qb.limit(pQuery.fetchLimit);
        pQuery.applyQuery(qb, request.query.orderDirection!.toUpperCase());

        // results vary with the requester's privileges - must not be served from a shared cache
        reply.header('Cache-control', 'private, max-age=60');
        const results = await qb.getRawAndEntities();
        return reply.code(200).sendWithCursorPagination(results, pQuery);
    });
});
