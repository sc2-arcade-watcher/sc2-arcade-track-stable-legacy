import { z } from 'zod';

export enum APIAccessActionPolicy {
    Allow = 'allow',
    Deny = 'deny',
}

const schProfileHandle = z.string().regex(/^\d+-S2-\d-\d+$/);

export const APIAccess = z
    .object({
        // profiles: z.map(z.string(), z.nativeEnum(APIAccessActionPolicy)),
        rules: z.array(
            z.object({
                name: z.string().min(1),
                // match: z.string().optional(),
                value: z.array(schProfileHandle).optional().transform((v) => new Set(v)),
                action: z.nativeEnum(APIAccessActionPolicy),
            })
        )
    })
    .required()
    .strict()
    .describe('API access restrictons policy')
;
