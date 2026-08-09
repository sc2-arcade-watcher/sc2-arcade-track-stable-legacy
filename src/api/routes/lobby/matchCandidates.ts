import fp from 'fastify-plugin';
import { stripIndents } from 'common-tags';
import { addSeconds } from 'date-fns';
import { S2GameLobby } from '../../../entity/S2GameLobby';
import { S2GameLobbySlotKind } from '../../../entity/S2GameLobbySlot';
import { S2LobbyMatchResult } from '../../../entity/S2LobbyMatch';
import { S2Profile } from '../../../entity/S2Profile';
import { S2ProfileMatch } from '../../../entity/S2ProfileMatch';
import { S2ProfileRepository } from '../../../repository/S2ProfileRepository';
import { BattleMatchTracker, battleMatchMaxSecs } from '../../../bnet/battleTracker';
import { BnetAccountLinkPrivileges, MatchTrackingPrivileges } from '../../plugins/accessManager';

export default fp(async (server, opts) => {
    server.get<{
        Querystring: any,
        Params: any,
    }>('/lobbies/:regionId/:bnetBucketId/:bnetRecordId/match/candidates', {
        config: {
            rateLimit: {
                max: 10,
                timeWindow: 1000 * 10,
            },
        },
        schema: {
            tags: ['Lobbies'],
            summary: 'Diagnose how a lobby correlates with player match history',
            description: stripIndents`
                Reports the candidate match timestamps considered when pairing a lobby with its participants' match history, without recording anything. Requires elevated privileges - it responds with \`403\` otherwise.

                A candidate is a timestamp at which at least one of the lobby's players has a custom match on the lobby's map. It is \`complete\` once every player has one, and \`isFinal\` marks the earliest complete candidate - the one that would be recorded as the match.

                \`existingMatch\` reflects what is already stored for this lobby, which is what makes it possible to tell a stale result apart from a fresh evaluation. \`players\` explains a lobby that yields nothing: a player who was never synced, or one skipped due to Battle.net API error backoff, cannot contribute a candidate, and a single such player makes a complete candidate unreachable.

                \`blocker\` names the reason a real sync would refuse this lobby outright, before ever looking at match history. It does not suppress the evaluation, because the blockers are derived from scraped lobby data whereas the candidates are not - a coherent candidate on a blocked lobby is evidence the blocker itself is wrong. **Where \`blocker\` is set, the candidates describe what the data shows rather than what would be recorded: nothing would be.** Two consequences worth knowing - a lobby blocked with \`HumanSlotDataCorrupted\` can never reach a \`complete\` candidate, since the duplicated player is counted twice in the total that has to be met; and a lobby whose human slots are missing profiles altogether cannot be evaluated at all, so it returns no candidates regardless.
            `,
            params: {
                type: 'object',
                required: ['regionId', 'bnetBucketId', 'bnetRecordId'],
                properties: {
                    regionId: {
                        type: 'number',
                        enum: [1, 2, 3],
                    },
                    bnetBucketId: {
                        type: 'number',
                    },
                    bnetRecordId: {
                        type: 'number',
                    },
                },
            },
            querystring: {
                type: 'object',
                properties: {
                    considerMatched: {
                        type: 'boolean',
                        default: true,
                    },
                    dontQuitEarly: {
                        type: 'boolean',
                        default: true,
                    },
                    windowSeconds: {
                        type: 'integer',
                        minimum: 60,
                        maximum: 172800,
                        default: battleMatchMaxSecs,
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

        // unlike the equivalent subquery on the lobby match endpoint this also constrains the region -
        // `bnet_id` is unique on the bucket/record pair alone, but the triple is what identifies a lobby
        const lobbyRow = await server.conn.getRepository(S2GameLobby)
            .createQueryBuilder('lobby')
            .select([
                'lobby.id',
            ])
            .leftJoin('lobby.match', 'lobMatch')
            .addSelect([
                // the primary key has to be selected for the relation to hydrate at all, which is why
                // `loadLobbyInfo` pulls it too - without it `match` comes back empty regardless
                'lobMatch.lobbyId',
                'lobMatch.result',
                'lobMatch.completedAt',
            ])
            .andWhere('lobby.regionId = :regionId AND lobby.bnetBucketId = :bnetBucketId AND lobby.bnetRecordId = :bnetRecordId', {
                regionId: request.params.regionId,
                bnetBucketId: request.params.bnetBucketId,
                bnetRecordId: request.params.bnetRecordId,
            })
            .limit(1)
            .getOne()
        ;
        if (!lobbyRow) {
            return reply.code(404).send();
        }

        // a fresh tracker per request - `findLobbyCandidates` never touches its task queue and starts no
        // timers, so it's inert, while a shared instance would let its 6h player cache serve stale data
        // right after a profile re-sync, which defeats the purpose of a diagnostic
        const tracker = new BattleMatchTracker(server.conn);
        const [lobbyInfo] = await tracker.loadLobbyInfo(lobbyRow.id);

        const responseLobby = {
            regionId: lobbyInfo.regionId,
            bnetBucketId: lobbyInfo.bnetBucketId,
            bnetRecordId: lobbyInfo.bnetRecordId,
            status: lobbyInfo.status,
            closedAt: lobbyInfo.closedAt,
            mapBnetId: lobbyInfo.mapBnetId,
            slotsHumansTaken: lobbyInfo.slotsHumansTaken,
            slotsHumansTotal: lobbyInfo.slotsHumansTotal,
        };
        const existingMatch = lobbyRow.match ? {
            result: S2LobbyMatchResult[lobbyRow.match.result],
            completedAt: lobbyRow.match.completedAt,
        } : null;

        if (lobbyInfo.closedAt === null) {
            return reply.code(409).send({
                message: `This lobby hasn't been closed yet, thus there is no window in which to look for a match.`
            });
        }

        const windowSeconds: number = request.query.windowSeconds;
        const dateThreshold = addSeconds(lobbyInfo.closedAt, windowSeconds);
        const evaluation = {
            from: lobbyInfo.closedAt,
            to: dateThreshold,
            windowSeconds,
            considerMatched: request.query.considerMatched as boolean,
            dontQuitEarly: request.query.dontQuitEarly as boolean,
            playersExpected: 0,
            quitEarly: false,
            blocker: null as string | null,
        };

        // the reason a real sync would refuse this lobby, reported without recording it
        const ineligibleReason = BattleMatchTracker.checkLobbyEligibility(lobbyInfo);
        if (ineligibleReason !== null) {
            evaluation.blocker = S2LobbyMatchResult[ineligibleReason];
        }

        // a blocker deliberately does not stop the evaluation. Blockers are derived from scraped lobby
        // data, whereas candidates come from match history - an independent source - so seeing both is
        // what tells an operator whether the blocker itself is wrong.
        //
        // gated on the precondition rather than on a list of which blockers happen to be safe:
        // `findLobbyCandidates` dereferences the profile of every human slot (and takes `closedAt` as a
        // date, handled above), so that is the whole of what it needs. Expressed this way it stays
        // correct if that function later grows another dereference
        const canEvaluate = lobbyInfo.slots
            .filter(x => x.kind === S2GameLobbySlotKind.Human)
            .every(x => x.profile)
        ;
        if (!canEvaluate) {
            return reply.code(200).send({
                lobby: responseLobby,
                existingMatch,
                evaluation,
                candidates: [],
                players: [],
            });
        }

        const findResult = await tracker.findLobbyCandidates(lobbyInfo, {
            dateThreshold,
            considerMatched: evaluation.considerMatched,
            dontQuitEarly: evaluation.dontQuitEarly,
        });

        // deliberately the same expression `findLobbyCandidates` derives its player set from - this is the
        // count a candidate has to reach to be `complete`, so any divergence would misreport that flag.
        // safe to dereference the profile: `canEvaluate` above established every human slot has one.
        // note this counts duplicates, exactly as the tracker does, which is why a lobby blocked with
        // HumanSlotDataCorrupted can never reach a `complete` candidate
        evaluation.playersExpected = lobbyInfo.slots
            .filter(x => x.kind === S2GameLobbySlotKind.Human && x.profile.localProfileId)
            .length
        ;

        // it returns nothing at all when it short-circuits, which `dontQuitEarly` suppresses
        if (!findResult) {
            evaluation.quitEarly = true;
            return reply.code(200).send({
                lobby: responseLobby,
                existingMatch,
                evaluation,
                candidates: [],
                players: [],
            });
        }

        const canRevealAccount = await server.accessManager.isAuthorizedAny({
            userAccount: request.userAccount,
            kinds: BnetAccountLinkPrivileges,
        });

        const allMatches = Array.from(findResult.allCandidates.values()).reduce((prev, curr) => prev.concat(curr), []);
        const profiles = await fetchProfiles(
            lobbyInfo.regionId,
            Array.from(new Set(
                allMatches.map(x => x.localProfileId).concat(Array.from(findResult.playerStatus.keys()))
            ))
        );
        const pairedLobbies = await fetchPairedLobbies(allMatches);

        const validCandidates = new Set(findResult.validCandidates);
        const finalCandidateTime = findResult.finalCandidate?.length ? findResult.finalCandidate[0].date.getTime() : void 0;
        const candidates = Array.from(findResult.allCandidates.keys())
            .sort((a, b) => a - b)
            .map(cTime => {
                const profileMatches = findResult.allCandidates.get(cTime);
                return {
                    date: new Date(cTime),
                    profilesMatched: (new Set(profileMatches.map(x => x.localProfileId))).size,
                    complete: validCandidates.has(cTime),
                    isFinal: cTime === finalCandidateTime,
                    participants: profileMatches.map(x => ({
                        profile: profiles.get(x.localProfileId) ?? null,
                        decision: x.decision,
                        pairedLobby: pairedLobbies.get(x.lobbyMatchProfile?.lobbyId) ?? null,
                    })),
                };
            })
        ;

        const players = Array.from(findResult.playerStatus.entries()).map(([localProfileId, status]) => ({
            profile: profiles.get(localProfileId) ?? null,
            ...status,
        }));

        return reply.code(200).send({
            lobby: responseLobby,
            existingMatch,
            evaluation,
            candidates,
            players,
        });

        async function fetchProfiles(regionId: number, localProfileIds: number[]) {
            const result = new Map<number, S2Profile>();
            if (!localProfileIds.length) return result;

            const profileRepo = server.conn.getCustomRepository(S2ProfileRepository);
            const qb = profileRepo
                .createQueryBuilder('profile')
                .select([
                    'profile.regionId',
                    'profile.realmId',
                    'profile.profileId',
                    'profile.localProfileId',
                    'profile.name',
                    'profile.discriminator',
                    'profile.avatar',
                ])
                .andWhere('profile.regionId = :regionId AND profile.localProfileId IN (:localProfileIds)', {
                    regionId,
                    localProfileIds,
                })
            ;
            if (canRevealAccount) {
                profileRepo.addAccountLink(qb);
            }

            const profileList = await qb.getMany();
            if (canRevealAccount) {
                profileRepo.flattenAccountLink(profileList);
            }
            for (const profile of profileList) {
                result.set(profile.localProfileId, profile);
                // only needed to key the lookup - it isn't part of the profile shape other endpoints emit
                delete (profile as any).localProfileId;
            }
            return result;
        }

        async function fetchPairedLobbies(profileMatches: S2ProfileMatch[]) {
            const result = new Map<number, Pick<S2GameLobby, 'regionId' | 'bnetBucketId' | 'bnetRecordId'>>();
            const lobbyIds = Array.from(new Set(
                profileMatches.map(x => x.lobbyMatchProfile?.lobbyId).filter(x => typeof x === 'number')
            ));
            if (!lobbyIds.length) return result;

            const lobbyList = await server.conn.getRepository(S2GameLobby)
                .createQueryBuilder('lobby')
                .select([
                    'lobby.id',
                    'lobby.regionId',
                    'lobby.bnetBucketId',
                    'lobby.bnetRecordId',
                ])
                .andWhere('lobby.id IN (:lobbyIds)', { lobbyIds })
                .getMany()
            ;
            for (const lobby of lobbyList) {
                result.set(lobby.id, {
                    regionId: lobby.regionId,
                    bnetBucketId: lobby.bnetBucketId,
                    bnetRecordId: lobby.bnetRecordId,
                });
            }
            return result;
        }
    });
});
