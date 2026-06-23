import fp from 'fastify-plugin';
import { S2MapReview } from '../../../entity/S2MapReview';
import { S2Profile } from '../../../entity/S2Profile';
import { S2MapReviewRepository } from '@app/repository/S2MapReviewRepository';
import type { PlayerProfileParams } from '@app/bnet/common';
import { ProfileAccessAttributes } from '@app/api/plugins/accessManager';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/profiles/:regionId/:realmId/:profileId/map-reviews', {
        schema: {
            tags: ['Profiles'],
            summary: `Player's map reviews`,
            params: {
                type: 'object',
                required: ['regionId', 'realmId', 'profileId'],
                properties: {
                    regionId: {
                        type: 'number',
                    },
                    realmId: {
                        type: 'number',
                    },
                    profileId: {
                        type: 'number',
                    },
                },
            },
            querystring: {
                orderDirection: {
                    type: 'string',
                    enum: [
                        'asc',
                        'desc',
                    ],
                    default: 'desc',
                },
                orderBy: {
                    type: 'string',
                    enum: [
                        'created',
                        'updated',
                        'rating',
                        'helpful',
                    ],
                    default: 'updated',
                },
            },
        },
    }, async (request, reply) => {
        const canAccessDetails = await server.accessManager.isProfileAccessGranted(
            ProfileAccessAttributes.Details,
            {
                regionId: request.params.regionId,
                realmId: request.params.realmId,
                profileId: request.params.profileId,
            },
            request.userAccount
        );
        if (!canAccessDetails) {
            return reply.code(403).send();
        }

        let orderByKey: string[] = [];
        switch (request.query.orderBy) {
            case 'created': {
                orderByKey.push('review.createdAt');
                break;
            }
            case 'updated': {
                orderByKey.push('review.updatedAt');
                break;
            }
            case 'rating': {
                orderByKey.push('review.rating');
                break;
            }
            case 'helpful': {
                orderByKey.push('review.helpfulCount');
                break;
            }
        }
        orderByKey.push('review.id');
        const pQuery = request.parseCursorPagination({
            paginationKeys: orderByKey,
        });

        const qb = server.conn.getCustomRepository(S2MapReviewRepository)
            .prepareListByAuthor({
                regionId: request.params.regionId,
                realmId: request.params.realmId,
                profileId: request.params.profileId,
            })
            .limit(pQuery.fetchLimit)
        ;

        pQuery.applyQuery(qb, request.query.orderDirection?.toUpperCase());

        const entries = await qb.getRawAndEntities();
        for (const item of entries.entities) {
            if (item.mapId && !item?.map) {
                item.map = null;
            }
        }

        return reply.code(200).sendWithCursorPagination(entries, pQuery);
    });
});
