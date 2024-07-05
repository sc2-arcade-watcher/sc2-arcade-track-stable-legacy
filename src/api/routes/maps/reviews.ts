import fp from 'fastify-plugin';
import { S2MapReview } from '../../../entity/S2MapReview';
import { S2Profile } from '../../../entity/S2Profile';
import { S2MapReviewRepository } from '@app/repository/S2MapReviewRepository';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/maps/:regionId/:mapId/reviews', {
        schema: {
            tags: ['Maps'],
            summary: `User reviews`,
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
        let orderByKey: string;
        switch (request.query.orderBy) {
            case 'created': {
                orderByKey = 'review.createdAt';
                break;
            }
            case 'updated': {
                orderByKey = 'review.updatedAt';
                break;
            }
            case 'rating': {
                orderByKey = 'review.rating';
                break;
            }
            case 'helpful': {
                orderByKey = 'review.helpfulCount';
                break;
            }
            default: {
                orderByKey = 'review.id';
                break;
            }
        }
        const pQuery = request.parseCursorPagination({
            paginationKeys: orderByKey,
        });

        const qb = server.conn.getCustomRepository(S2MapReviewRepository).prepareListByMap({
            regionId: request.params.regionId,
            mapId: request.params.mapId,
        });
        qb.limit(pQuery.fetchLimit)

        pQuery.applyQuery(qb, request.query.orderDirection?.toUpperCase());

        reply.header('Cache-control', 'public, s-maxage=60');
        return reply.code(200).sendWithCursorPagination(await qb.getRawAndEntities(), pQuery);
    });
});
