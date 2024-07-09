import fp from 'fastify-plugin';
import { S2StatsPeriod, S2StatsPeriodKind } from '../../../entity/S2StatsPeriod';
import { S2StatsPeriodRegion } from '../../../entity/S2StatsPeriodRegion';
import { S2Region } from '../../../entity/S2Region';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/stats/regions', {
        schema: {
            querystring: {
                type: 'object',
                required: ['kind'],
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
        let qb = server.conn.getRepository(S2StatsPeriod)
            .createQueryBuilder('stPer')
            .select([])
            // .leftJoinAndMapMany('stPer.regionStats', S2StatsPeriodRegion, 'stRegion', 'stRegion.periodId = stPer.id')
            .leftJoin(S2StatsPeriodRegion, 'stRegion', 'stRegion.periodId = stPer.id')
            .addSelect('CAST(stPer.dateFrom AS CHAR)', 'date')
            .addSelect('GROUP_CONCAT(stRegion.regionId SEPARATOR \',\')', 'regions')
            .addSelect('GROUP_CONCAT(stRegion.lobbiesHosted SEPARATOR \',\')', 'lobbiesHosted')
            .addSelect('GROUP_CONCAT(stRegion.lobbiesStarted SEPARATOR \',\')', 'lobbiesStarted')
            .addSelect('GROUP_CONCAT(stRegion.participantsTotal SEPARATOR \',\')', 'participantsTotal')
            .addSelect('GROUP_CONCAT(stRegion.participantsUniqueTotal SEPARATOR \',\')', 'participantsUniqueTotal')
            .andWhere('stPer.kind = :kind', { kind: request.query.kind })
            .andWhere('stPer.completed = 1')
            .addOrderBy('stPer.dateFrom', 'ASC')
            .groupBy('stPer.id')
        ;

        if (request.query.from) {
            qb.andWhere('stPer.dateFrom >= :dateFrom', { dateFrom: request.query.from})
        }
        if (request.query.to) {
            qb.andWhere('stPer.dateFrom <= :dateTo', { dateTo: request.query.to})
        }

        let tmpResult = await qb.getRawMany();

        const regionsGlobal = await server.conn.getRepository(S2Region)
            .createQueryBuilder('region')
            .addOrderBy('region.id')
            .getMany()
        ;

        const regionGroupedKeys = [
            'lobbiesHosted',
            'lobbiesStarted',
            'participantsTotal',
            'participantsUniqueTotal',
        ];

        tmpResult.forEach(record => {
            const recordRegions = record['regions'] === null ? [] : (record['regions'] as string).split(',').map(Number);

            for (const key of regionGroupedKeys) {
                let values = [];

                if (typeof record[key] === 'string') {
                    values = (<string>record[key]).split(',').map(x => {
                        if (x === 'null') return null;
                        return Number(x);
                    });
                }
                else if (record[key] === null) {
                }
                else {
                    throw new Error('???');
                }

                for (const idx in regionsGlobal) {
                    const valIdx = recordRegions.indexOf(regionsGlobal[idx].id);
                    record[key + regionsGlobal[idx].code] = valIdx >= 0 ? values[idx] : null;
                }

                delete record[key];
            }

            delete record['regions'];
        });

        // const organizedResult = Array.from(tmpResult.entries()).sort((a, b) => a[0] - b[0]).map(x => x[1]);
        const organizedResult = tmpResult;

        const finalResult: {[key: string]: number[]} = {};
        for (const k in organizedResult[0]) {
            finalResult[k] = organizedResult.flatMap(x => x[k]);
        }

        return reply.type('application/json').code(200).send(finalResult);
    });
});
