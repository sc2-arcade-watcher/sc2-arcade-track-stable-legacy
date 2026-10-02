import fp from 'fastify-plugin';
import { stripIndents } from 'common-tags';
import { GameLobbyStatus } from '../../../common';
import { S2GameLobbyRepository } from '../../../repository/S2GameLobbyRepository';
import { TypedEvent } from '../../../helpers';
import { AccountPrivileges } from '@app/entity/AppAccount';

export default fp(async (server, opts) => {
    type lCacheData = {
        d?: any;
        date?: Date;
        processEvent?: TypedEvent<boolean>;
    };
    const lcData = new Map<string, lCacheData>();
    const lcDuration = 1500;

    server.get<{
        Querystring: any,
        Params: any,
    }>('/lobbies/active', {
        config: {
            rateLimit: {
                max: 10,
                timeWindow: 1000 * 10,
            },
        },
        schema: {
            tags: ['Lobbies'],
            summary: 'Open and recently closed lobbies',
            querystring: {
                type: 'object',
                properties: {
                    regionId: {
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
                    recentlyClosedThreshold: {
                        type: 'number',
                        minimum: 0,
                        maximum: 30,
                        default: 0,
                    },
                }
            },
        },
    }, async (request, reply) => {
        // TODO: this forces `includeSlotsProfile` off for every request - when it was asked for, and whenever the
        // requester is logged in. Likely meant `&& !request.userAccount` (anonymous only); decide whether to
        // restore it for logged-in users (then `Cache-control: public` below must become private), gate it
        // behind a privilege, or drop the option outright.
        if (request.query.includeSlotsProfile || request?.userAccount) {
            request.query.includeSlotsProfile = false;
        }

        if (
            request.query.includeSlotsJoinInfo ||
            request.query.includeJoinHistory ||
            request.query.recentlyClosedThreshold > 0
        ) {
            const isRequestPermitted = await server.accessManager.isAuthorized({
                userAccount: request.userAccount,
                kind: AccountPrivileges.Overseer
            });
            if (!isRequestPermitted) {
                return reply.type('application/json').code(403).send();
            }
        }

        // that's really disgusting way of caching, but should do the job for now
        const cacheKey = JSON.stringify(Object.keys(request.query).sort().map(x => [x, request.query[x]]));
        let cReq = lcData.get(cacheKey);
        if (!cReq || (cReq.date && new Date().getTime() - cReq.date.getTime() > lcDuration)) {
            cReq = {
                processEvent: new TypedEvent(),
            };
            lcData.set(cacheKey, cReq);
        }
        else {
            if (!cReq.d && cReq.processEvent) {
                let timeout: NodeJS.Timeout;
                try {
                    await Promise.race([
                        new Promise<boolean>((resolve, reject) => { cReq.processEvent.once(resolve); }),
                        new Promise<boolean>((resolve, reject) => {
                            timeout = setTimeout(reject, lcDuration * 2) as any;
                        })
                    ]);
                }
                catch (err) {
                    return reply.type('application/json').code(500).send();
                }
                finally {
                    clearTimeout(timeout);
                }
            }
            reply.header('Cache-control', 'public, s-maxage=4');
            return reply.type('application/json').code(200).send(cReq.d);
        }

        const lobbyRepo = server.conn.getCustomRepository(S2GameLobbyRepository);
        const qb = lobbyRepo
            .createQueryBuilder('lobby')
            .select([])
            .addOrderBy('lobby.id', 'ASC')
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
        }

        if (request.query.recentlyClosedThreshold) {
            qb.andWhere('(lobby.closedAt IS NULL OR lobby.closedAt >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL :threshold SECOND))', {
                threshold: request.query.recentlyClosedThreshold
            });
        }
        else {
            qb.andWhere('lobby.status = :status', { status: GameLobbyStatus.Open });
        }

        if (request.query.regionId !== void 0) {
            qb.andWhere('lobby.regionId = :regionId', { regionId: request.query.regionId });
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
            'lobby.slotsHumansTaken',
            'lobby.slotsHumansTotal',
        ]);

        const result = await qb.getMany();

        cReq.d = result;
        cReq.date = new Date();
        cReq.processEvent.emit(true);
        cReq.processEvent = void 0;
        if (lcData.size > 20) {
            for (const [k, v] of lcData) {
                if (v.date && new Date().getTime() - v.date.getTime() > lcDuration * 2) {
                    lcData.delete(k);
                }
            }
        }

        reply.header('Cache-control', 'public, maxage=2, s-maxage=3');
        return reply.type('application/json').code(200).send(result);
    });
});
