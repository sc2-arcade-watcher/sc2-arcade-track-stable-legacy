import fp from 'fastify-plugin';
import { S2StatsPeriodMap } from '../../../entity/S2StatsPeriodMap';
import { S2StatsPeriod, S2StatsPeriodKind } from '../../../entity/S2StatsPeriod';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/maps/:regionId/:mapId/stats', {
        schema: {
            tags: ['Maps'],
            summary: 'Map statistics',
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
                type: 'object',
                properties: {
                    kind: {
                        type: 'string',
                        enum: Object.values(S2StatsPeriodKind),
                        default: S2StatsPeriodKind.Weekly,
                    },
                    from: {
                        type: 'string',
                        format: 'date',
                    },
                    to: {
                        type: 'string',
                        format: 'date',
                    },
                },
            },
        },
    }, async (request, reply) => {
        const qb = server.conn.getRepository(S2StatsPeriod)
            .createQueryBuilder('stPer')
            .select([])
            .leftJoin(S2StatsPeriodMap, 'stMap', 'stMap.periodId = stPer.id AND stMap.regionId = :regionId AND stMap.bnetId = :bnetId', {
                regionId: request.params.regionId,
                bnetId: request.params.mapId,
            })
            .addSelect('stPer.id', 'statId')
            .addSelect('CAST(stPer.dateFrom AS CHAR)', 'date')
            .addSelect('stMap.lobbiesHosted', 'lobbiesHosted')
            .addSelect('stMap.lobbiesStarted', 'lobbiesStarted')
            .addSelect('stMap.participantsTotal', 'participantsTotal')
            .addSelect('stMap.participantsUniqueTotal', 'participantsUniqueTotal')
            .addSelect('stMap.pendingTimeAverage', 'pendingTimeAverage')
            .andWhere('stPer.kind = :kind', { kind: request.query.kind })
            .andWhere('stPer.completed = 1')
            .addOrderBy('stPer.dateFrom', 'ASC')
        ;

        if (request.query.from && request.query.to) {
            qb.andWhere('stPer.dateTo > :dateFrom', { dateFrom: request.query.from})
            qb.andWhere('stPer.dateTo <= :dateTo', { dateTo: request.query.to})
        }
        else if (request.query.from) {
            qb.andWhere('stPer.dateTo > :dateFrom', { dateFrom: request.query.from})
        }
        else if (request.query.to) {
            qb.andWhere('stPer.dateTo <= :dateTo', { dateTo: request.query.to})
        }

        let tmpResult = await qb.getRawMany();

        // cast pendingTimeAverage to Number
        tmpResult.forEach(x => {
            x.pendingTimeAverage = Number(x.pendingTimeAverage);
        });

        // find first non 0 lobbies and trim the range
        if (!request.query.from) {
            const trimIndex = tmpResult.findIndex(x => x.lobbiesHosted !== null/*  && x.lobbiesHosted >= 0 */);
            if (trimIndex !== -1) {
                const tmpCut = tmpResult.splice(0, trimIndex);
            }
        }

        // const organizedResult = Array.from(statMap.entries()).sort((a, b) => a[0] - b[0]).map(x => x[1]);
        const organizedResult = tmpResult;

        const finalResult: {[key: string]: number[]} = {};
        for (const k in organizedResult[0]) {
            finalResult[k] = organizedResult.flatMap(x => x[k]);
        }

        return reply.type('application/json').code(200).send(finalResult);
    });
});
