import fp from 'fastify-plugin';
import { parseProfileHandle } from '../../../bnet/common';
import { stripIndents } from 'common-tags';
import { AccountPrivileges } from '../../../entity/AppAccount';
import { S2ProfileRepository } from '../../../repository/S2ProfileRepository';

function swapEndianess(input: number | string) {
    const a = BigInt(input).toString(16).padStart(16, '0');
    const b = [
        a.substr(0, 2),
        a.substr(2, 2),
        a.substr(4, 2),
        a.substr(6, 2),
        a.substr(8, 2),
        a.substr(10, 2),
        a.substr(12, 2),
        a.substr(14, 2)
    ].reverse().join('');
    return b;
}

const gamelinkPattern = /^(?:(?:battlenet:\/\/starcraft\/|starcraft:\/\/)profile)\/(\d+)\/(\d+)$/;
function parseGameLink(input: string) {
    const matches = input.match(gamelinkPattern);

    if (matches) {
        return {
            regionId: Number(matches[1]),
            gamelinkId: parseInt(swapEndianess(matches[2]), 16),
        };
    }

    return null;
}

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/profiles', {
        schema: {
            tags: ['Profiles'],
            summary: 'List of player profiles',
            description: stripIndents`
                NOTICE: This endpoint is not yet stable and might be changed in the future.

                ---

                Searching by \`bnetAccountId\` requires elevated privileges - it responds with \`403\` otherwise. Only associations which have been verified through Blizzard API are taken into account. The same applies to the \`bnetAccountId\` field on the returned profiles - it's included only for sufficiently privileged requests, where \`null\` denotes a profile without a verified association.
            `,
            querystring: {
                type: 'object',
                properties: {
                    regionId: {
                        type: 'number',
                        enum: [1, 2, 3],
                    },
                    name: {
                        type: 'string',
                    },
                    profileHandle: {
                        type: 'string',
                    },
                    battleTag: {
                        type: 'string',
                    },
                    bnetAccountId: {
                        type: 'integer',
                        minimum: 1,
                    },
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
                            'id',
                            'profileId',
                            'name',
                            'lastOnlineAt',
                        ],
                        default: 'name',
                    },
                },
            },
        },
    }, async (request, reply) => {
        let orderByKey: string | string[];
        switch (request.query.orderBy) {
            case 'id':
                orderByKey = `profile.${request.query.orderBy}`;
                break;

            case 'name':
            case 'lastOnlineAt': {
                orderByKey = [
                    `profile.${request.query.orderBy}`,
                ];
                break;
            }
            case 'profileId': {
                orderByKey = [
                    'profile.regionId',
                    'profile.realmId',
                    'profile.profileId',
                ];
                break;
            }
        }

        const pQuery = request.parseCursorPagination({
            paginationKeys: orderByKey,
        });

        const profileRepo = server.conn.getCustomRepository(S2ProfileRepository);

        const qb = profileRepo
            .createQueryBuilder('profile')
            .select([
                'profile.regionId',
                'profile.realmId',
                'profile.profileId',
                'profile.name',
                'profile.discriminator',
                'profile.battleTag',
                'profile.profileGameId',
                'profile.avatar',
                'profile.lastOnlineAt',
            ])
            .limit(pQuery.fetchLimit)
        ;
        qb.andWhere('profile.deleted = 0');

        const canRevealAccount = await server.accessManager.isAuthorizedAny({
            userAccount: request.userAccount,
            kinds: [AccountPrivileges.Moderator, AccountPrivileges.DataHoarder],
        });
        if (canRevealAccount) {
            profileRepo.addAccountLink(qb);
        }

        if (request.query.bnetAccountId !== void 0) {
            if (!canRevealAccount) {
                return reply.code(403).send();
            }
            // `plink` is guaranteed to be joined at this point, and constraining it here turns
            // the left join into an effective inner join
            qb.andWhere('plink.accountId = :bnetAccountId', {
                bnetAccountId: request.query.bnetAccountId,
            });
        }

        if (request.query.profileHandle !== void 0) {
            const requestedProfile = parseProfileHandle(request.query.profileHandle) ?? { regionId: 0, realmId: 0, profileId: 0 };
            qb.andWhere('profile.regionId = :regionId AND profile.realmId = :realmId AND profile.profileId = :profileId', requestedProfile);
        }

        if (request.query.battleTag !== void 0) {
            qb.andWhere('profile.battleTag = :battleTag', {
                battleTag: request.query.battleTag,
            });
        }

        if (request.query.regionId !== void 0) {
            qb.andWhere('profile.regionId = :regionId', { regionId: request.query.regionId });
        }

        if (request.query.name !== void 0 && request.query.name.trim().length > 2) {
            const nameQuery = (request.query.name as string).replace(/([\%\?])/g, '\\$1');

            if (nameQuery.length) {
                const hasDiscriminator = nameQuery.indexOf('#') != -1;

                const gamelink = parseGameLink(request.query.name);
                if (gamelink) {
                    qb.andWhere('(profile.regionId = :regionId AND profile.profileGameId = :profileGameId)', {
                        regionId: gamelink.regionId,
                        profileGameId: gamelink.gamelinkId,
                    });
                }
                else {
                    const nameWithoutDiscriminator = hasDiscriminator ? nameQuery.substring(0, nameQuery.indexOf('#')) : nameQuery;
                    qb.andWhere('(profile.name LIKE :name OR profile.battleTag LIKE :battleTag)', {
                        name: nameWithoutDiscriminator + (!hasDiscriminator ? '%' : ''),
                        battleTag: nameQuery + (!hasDiscriminator ? '%' : ''),
                    });
                }
            }
        }

        pQuery.applyQuery(qb, request.query.orderDirection?.toUpperCase());

        const rData = await qb.getRawAndEntities();
        if (canRevealAccount) {
            profileRepo.flattenAccountLink(rData.entities);
        }

        return reply.code(200).sendWithCursorPagination(rData, pQuery);
    });
});
