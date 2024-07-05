import * as path from 'path';
import * as fs from 'fs-extra';
import fp from 'fastify-plugin';
import { BattleDepot, NestedHashDir, convertImage } from '../../depot';
import { logger } from '../../logger';
import { GameRegion } from '../../common';
import { isAxiosError } from '../../helpers';
import { appDataMap } from '@app/shared';

const bnDepot = new BattleDepot(appDataMap.get('public/depot'));
const pubBnetDir = new NestedHashDir(appDataMap.get('public/bnet'));
const pubMediaS2Dir = new NestedHashDir(path.join(appDataMap.get('public/media'), 's2'), 3);

export default fp(async (server, opts) => {
    async function getDepotImage(hash: string, region?: GameRegion, removeOrg: boolean = false) {
        const s2mvPath = bnDepot.ndir.pathTo(`${hash}.s2mv`);
        const pngPath = pubMediaS2Dir.pathTo(`${hash}.png`);
        const jpgPath = pubBnetDir.pathTo(`${hash}.jpg`);

        if (!(await fs.pathExists(s2mvPath))) {
            if (!region) return 400;

            try {
                await bnDepot.getPathOrRetrieve(
                    GameRegion[region].toLowerCase(),
                    `${hash}.s2mv`
                );
            }
            catch (err) {
                try {
                    const res = await bnDepot.retrieveHead(
                        GameRegion[region].toLowerCase(),
                        `${hash}.s2mv`
                    );
                }
                catch (secErr) {
                    if (isAxiosError(secErr)) {
                        logger.warn(`bnDepot retrieve head`, secErr);
                        return secErr.response.status;
                    }
                }

                throw err;
            }
        }

        // if (!(await fs.pathExists(pngPath))) {
        //     await convertImage(s2mvPath, pngPath, {
        //         identifySrc: true,
        //         convertArgs: ['-format', 'png', '-resize', '2560>x', '-strip'],
        //     });
        // }

        if (!(await fs.pathExists(jpgPath))) {
            await convertImage(s2mvPath, jpgPath, {
                identifySrc: true,
                convertArgs: ['-format', 'jpg', '-resize', '2560>x', '-strip'],
            });
        }

        if (removeOrg) {
            await fs.unlink(s2mvPath);
        }

        return jpgPath;
    }

    server.get<{
        Querystring: any,
        Params: any,
    }>('/dimg/:hash(^\\w+).jpg', {
        config: {
            rateLimit: false,
        },
        schema: {
            hide: true,
            params: {
                type: 'object',
                properties: {
                    hash: {
                        type: 'string',
                    },
                },
            },
            querystring: {
                type: 'object',
                properties: {
                    region: {
                        type: 'string',
                        enum: ['us', 'eu', 'kr', 'cn'],
                    },
                },
            },
        },
    }, async (request, reply) => {
        let regionCode: GameRegion;
        if (request.query.region) {
            regionCode = (GameRegion as any)[request.query.region.toUpperCase()];
        }

        try {
            const dpResult = await getDepotImage(request.params.hash, regionCode);
            if (typeof dpResult === 'number') {
                return reply.code(dpResult).send();
            }

            reply.header('Cache-control', 'public, max-age=2592000, s-maxage=2592000');
            return reply.sendFile(dpResult, path.resolve('.'));
        }
        catch (err) {
            logger.error(err);
            return reply.code(500).send();
        }
    });
});
