import { z } from 'zod';
import { GameRegionSite } from '@app/common';

const schGameRegionSite = z.nativeEnum(GameRegionSite);

export const BattleWebAPIConfig = z
    .object({
        clients: z.array(
            z.object({
                active: z.boolean(),
                name: z.string().min(1),
                region: z.array(schGameRegionSite).min(1).transform((v) => new Set(v)),
                client: z.object({
                    id: z.string().min(1).or(z.null()),
                    secret: z.string().min(1).or(z.null()),
                }).optional(),
                network: z.object({
                    proxyUri: z.string().optional(),
                    httpAgent: z.object({
                        keepAlive: z.boolean().optional(),
                    }),
                }).optional()
            })
        ),
        preferredGameRegionSite: schGameRegionSite
    })
    .required()
    .strict()
    .describe('Battle.net WebAPI config')
;
