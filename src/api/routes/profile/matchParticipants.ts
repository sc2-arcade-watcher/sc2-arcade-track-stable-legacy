import fp from 'fastify-plugin';
import { stripIndents } from 'common-tags';
import { S2ProfileMatch, S2MatchType, S2MatchDecision } from '../../../entity/S2ProfileMatch';
import { S2Profile } from '../../../entity/S2Profile';
import { S2Map } from '../../../entity/S2Map';
import { S2GameLobby } from '../../../entity/S2GameLobby';
import { S2ProfileRepository } from '../../../repository/S2ProfileRepository';
import { localProfileId } from '../../../common';
import { PlayerProfileParams } from '../../../bnet/common';
import { BnetAccountLinkPrivileges, MatchTrackingPrivileges } from '../../plugins/accessManager';

/** the most a lobby can hold is 16 - anything beyond this is a polluted timestamp, not a big game */
const cohortSizeLimit = 64;

interface CohortSignals {
    /** distinct profiles at this timestamp which aren't attributed to a public lobby */
    cohortSize: number;
    /** rows at this timestamp already claimed by a public lobby, thus excluded from the cohort */
    pairedCount: number;
    /** profiles contributing more than one row at this timestamp */
    duplicateProfileCount: number;
    /** the cohort hit `cohortSizeLimit` and was cut short */
    truncated: boolean;
    decisions: { [key in S2MatchDecision]?: number };
}

/**
 * An exact-second timestamp collision on the same map is strong evidence but not proof - two independent
 * private games of a popular map can end in the same second. Turn the raw signals into caller-facing
 * warnings.
 *
 * Trade-off: a permissive classifier makes the endpoint useful but invites over-trust; a strict one warns
 * so often the warnings get ignored. Note `cohortSize === 1` is legitimate - a solo private game - rather
 * than a failure, and `pairedCount > 0` means some player at this exact timestamp was in a *public* lobby,
 * which is the strongest available hint that the remaining rows may belong to a different game.
 * `duplicateProfileCount > 0` is the same condition `processLobby` treats as
 * `UncertainTimestampPlayerDuplicates` (src/bnet/battleTracker.ts).
 *
 * TODO: unimplemented - returns no warnings, so the endpoint currently reports the raw `signals` only.
 */
function classifyCohort(signals: CohortSignals): string[] {
    return [];
}

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/profiles/:regionId/:realmId/:profileId/matches/:date/participants', {
        config: {
            rateLimit: {
                max: 10,
                timeWindow: 1000 * 10,
            },
        },
        schema: {
            tags: ['Profiles'],
            summary: 'Infer participants of a match with no public lobby',
            description: stripIndents`
                Infers who else took part in one of a profile's matches which isn't attributed to a publicly listed lobby, by grouping match history on the exact \`(region, map, second)\` the match completed at. Requires elevated privileges - it responds with \`403\` otherwise.

                \`:date\` is the \`date\` of the match as returned by the profile match history endpoint, given either as unix seconds or an ISO timestamp. Where a profile holds several matches at that instant on different maps, it responds with \`400\` and expects \`mapId\` - the \`map.bnetId\` value - to pick one.

                This is an inference, never a record. It responds with \`409\` where one cannot be attempted at all: the match is already attributed to a lobby, its map couldn't be resolved, or it isn't a custom game. Otherwise \`signals\` carries what the guess rests on - most importantly \`pairedCount\`, which counts rows at the same instant that *were* attributed to a public lobby and therefore suggest the remaining ones may belong to a different game. Rows attributed to a lobby are always excluded from \`participants\`.
            `,
            params: {
                type: 'object',
                required: ['regionId', 'realmId', 'profileId', 'date'],
                properties: {
                    regionId: {
                        type: 'number',
                        enum: [1, 2, 3],
                    },
                    realmId: {
                        type: 'number',
                    },
                    profileId: {
                        type: 'number',
                    },
                    date: {
                        type: 'string',
                    },
                },
            },
            querystring: {
                type: 'object',
                properties: {
                    mapId: {
                        type: 'integer',
                        minimum: 1,
                    },
                },
            },
        },
    }, async (request, reply) => {
        const isAuthorized = await server.accessManager.isAuthorizedAny({
            userAccount: request.userAccount,
            kinds: MatchTrackingPrivileges,
        });
        if (!isAuthorized) {
            return reply.code(403).send();
        }
        // the per-profile `isProfileAccessGranted` check the match history endpoint applies is deliberately
        // not repeated - the access manager short-circuits Moderator/DataHoarder to `true` for every
        // profile, so it could only ever cost a join per participant and return the same answer

        // unix seconds or an ISO timestamp, same as the map match history endpoint accepts
        const mDate = new Date(
            !isNaN(Number(request.params.date)) ? Number(request.params.date) * 1000 : request.params.date
        );
        if (isNaN(mDate.getTime())) {
            return reply.code(400).send();
        }

        const profileParams: PlayerProfileParams = {
            regionId: request.params.regionId,
            realmId: request.params.realmId,
            profileId: request.params.profileId,
        };

        const anchorQb = server.conn.getRepository(S2ProfileMatch)
            .createQueryBuilder('profMatch')
            .leftJoinAndMapOne('profMatch.map', S2Map, 'map', 'map.regionId = profMatch.regionId AND map.bnetId = profMatch.mapId')
            .leftJoin('profMatch.lobbyMatchProfile', 'lobMatchProf')
            .leftJoinAndMapOne('profMatch.lobby', S2GameLobby, 'lobby', 'lobby.id = lobMatchProf.lobbyId')
            .select([
                'profMatch.id',
                'profMatch.date',
                'profMatch.type',
                'profMatch.decision',
                'profMatch.mapId',
                'map.regionId',
                'map.bnetId',
                'map.name',
                'map.iconHash',
                'lobby.regionId',
                'lobby.bnetBucketId',
                'lobby.bnetRecordId',
            ])
            .andWhere('profMatch.regionId = :regionId AND profMatch.localProfileId = :localProfileId AND profMatch.date = :date', {
                regionId: request.params.regionId,
                localProfileId: localProfileId(profileParams),
                date: mDate,
            })
        ;
        if (request.query.mapId !== void 0) {
            anchorQb.andWhere('profMatch.mapId = :mapId', { mapId: request.query.mapId });
        }
        const anchorRows = await anchorQb.getMany();

        if (!anchorRows.length) {
            return reply.code(404).send();
        }

        // a profile cannot genuinely be in two games ending the same second on different maps, but the
        // data allows it - let the caller pick rather than guessing which one they meant
        const anchorMapIds = Array.from(new Set(anchorRows.map(x => x.mapId)));
        if (anchorMapIds.length > 1) {
            return reply.code(400).send({
                message: `Several matches recorded at this timestamp, on different maps. Retry with \`mapId\` set to one of: ${anchorMapIds.join(', ')}.`
            });
        }

        const anchor = anchorRows[0];

        // the participants are on record rather than inferred - the lobby match endpoint has them
        if (anchor.lobby) {
            const lobbyHandle = `${anchor.lobby.regionId}/${anchor.lobby.bnetBucketId}/${anchor.lobby.bnetRecordId}`;
            return reply.code(409).send({
                message: `This match is attributed to a publicly listed lobby, thus its participants are on record rather than inferred. See \`/lobbies/${lobbyHandle}/match\`.`
            });
        }
        // `mapId` is 0 when the map name couldn't be resolved; grouping every unresolved row by timestamp
        // would fuse unrelated maps into one cohort
        if (anchor.mapId === 0) {
            return reply.code(409).send({
                message: `The map this match was played on couldn't be resolved, thus participants cannot be inferred from it.`
            });
        }
        // ladder and co-op games aren't arcade lobbies and have no participants worth inferring
        if (anchor.type !== S2MatchType.Custom) {
            return reply.code(409).send({
                message: `Participants can only be inferred for custom games, whereas this match is of type '${anchor.type}'.`
            });
        }

        const canRevealAccount = await server.accessManager.isAuthorizedAny({
            userAccount: request.userAccount,
            kinds: BnetAccountLinkPrivileges,
        });

        const profileRepo = server.conn.getCustomRepository(S2ProfileRepository);
        // covered end to end by `map_region_date_idx` on (map_id, region_id, date)
        const cohortQb = server.conn.getRepository(S2ProfileMatch)
            .createQueryBuilder('profMatch')
            .leftJoinAndMapOne(
                'profMatch.profile',
                S2Profile,
                'profile',
                'profile.regionId = profMatch.regionId AND profile.localProfileId = profMatch.localProfileId'
            )
            .leftJoin('profMatch.lobbyMatchProfile', 'lobMatchProf')
            .select([
                'profMatch.id',
                'profMatch.localProfileId',
                'profMatch.decision',
                'profile.regionId',
                'profile.realmId',
                'profile.profileId',
                'profile.name',
                'profile.discriminator',
                'profile.avatar',
                // both halves of the composite primary key, otherwise the relation doesn't hydrate and
                // every row would read as unattributed - the same pair `getPlayerMatches` selects
                'lobMatchProf.lobbyId',
                'lobMatchProf.profileMatchId',
            ])
            .andWhere('profMatch.mapId = :mapId AND profMatch.regionId = :regionId AND profMatch.date = :date', {
                mapId: anchor.mapId,
                regionId: request.params.regionId,
                date: mDate,
            })
            .andWhere('profMatch.type = :mType', { mType: S2MatchType.Custom })
            // without an order the truncated subset would differ between identical calls
            .orderBy('profMatch.id', 'ASC')
            // one over the limit, so a truncated cohort is distinguishable from an exactly-full one
            .limit(cohortSizeLimit + 1)
        ;
        if (canRevealAccount) {
            // maps onto the `profile` alias joined above, thus it has to come after it
            profileRepo.addAccountLink(cohortQb, 'profile');
        }

        const cohortRows = await cohortQb.getMany();
        const truncated = cohortRows.length > cohortSizeLimit;
        const rows = truncated ? cohortRows.slice(0, cohortSizeLimit) : cohortRows;

        const unpaired = rows.filter(x => !x.lobbyMatchProfile);
        if (canRevealAccount) {
            profileRepo.flattenAccountLink(unpaired.map(x => x.profile));
        }

        const perProfile = new Map<number, number>();
        const decisions: CohortSignals['decisions'] = {};
        for (const item of unpaired) {
            perProfile.set(item.localProfileId, (perProfile.get(item.localProfileId) ?? 0) + 1);
            decisions[item.decision] = (decisions[item.decision] ?? 0) + 1;
        }

        const signals: CohortSignals = {
            cohortSize: perProfile.size,
            pairedCount: rows.length - unpaired.length,
            duplicateProfileCount: Array.from(perProfile.values()).filter(x => x > 1).length,
            truncated,
            decisions,
        };

        reply.header('Cache-control', 'private, max-age=60');
        return reply.code(200).send({
            anchor: {
                date: anchor.date,
                type: anchor.type,
                decision: anchor.decision,
                mapId: anchor.mapId,
                map: anchor.map ?? null,
            },
            signals,
            warnings: classifyCohort(signals),
            participants: unpaired.map(x => ({
                profile: x.profile ?? null,
                decision: x.decision,
                isAnchor: x.id === anchor.id,
            })),
        });
    });
});
