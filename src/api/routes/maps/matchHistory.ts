import fp from 'fastify-plugin';
import { S2ProfileMatch } from '../../../entity/S2ProfileMatch';
import { S2Profile } from '../../../entity/S2Profile';
import { S2LobbyMatch } from '../../../entity/S2LobbyMatch';
import { AccountPrivileges } from '../../../entity/AppAccount';
import { MatchHistoryMaxAgeDays } from '../../plugins/accessManager';
import { subDays } from 'date-fns';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/maps/:regionId/:mapId/match-history', {
        // TODO: this endpoint has no authorization of any kind, yet querying it with an exact `date`
        // discloses the full set of players who took part in a game at that instant - including games
        // which were never publicly listed and thus have no lobby attributing them to anyone. Every
        // other route reaching profile-adjacent data gates it; consider whether this one should too.
        // (reach is bounded by `MatchHistoryMaxAgeDays`, which narrows but does not close this)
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

        // TODO: leftover debug logging, running on every request in production. The second call is also
        // reached before the validity check below - `toISOString()` throws RangeError on an unparseable
        // `date`, so a malformed value yields a 500 rather than the 400 that was intended.
        if (request.query.date) {
            console.log(request.query);
            const mDate = new Date(
                !isNaN(Number(request.query.date)) ? Number(request.query.date) * 1000 : request.query.date
            );
            console.log(mDate.toISOString(), mDate.toUTCString(), mDate.getTime() / 1000);
            if (isNaN(mDate.getTime())) {
                return reply.code(400).send();
            }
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
