import * as fs from 'fs-extra';
import * as orm from 'typeorm';
import { z } from 'zod';
import fp from 'fastify-plugin';
import { AppAccount, AccountPrivileges } from '../../entity/AppAccount';
import { S2Map } from '../../entity/S2Map';
import { S2Profile } from '../../entity/S2Profile';
import { logger, logIt } from '../../logger';
import { defaultAccountSettings, UserPrivacyPreferences } from '../../entity/BnAccountSettings';
import { S2MapHeader } from '../../entity/S2MapHeader';
import { BnAccount } from '../../entity/BnAccount';
import { PlayerProfileParams, profileHandle } from '../../bnet/common';
import { realmIdFromLocalProfileId } from '../../common';
import { S2ProfileAccountLink } from '../../entity/S2ProfileAccountLink';
import { APIAccessActionPolicy } from '../../config/api-access';
import { registeredConfigSchemas } from '../../config';

const MapAbandonedDownloadTimeOffset = 365 * 4

export enum MapAccessAttributes {
    Details,
    Download,
    DownloadPrivateRevision,
}

export enum ProfileAccessAttributes {
    Details,
    PublicMapList,
    PrivateMapList,
}

/**
 * privileges which permit learning the Battle.net account a profile belongs to
 */
export const BnetAccountLinkPrivileges = [
    AccountPrivileges.Moderator,
    AccountPrivileges.DataHoarder,
];

/**
 * privileges which permit inspecting how player match history correlates with game lobbies - including
 * participants of games which were never publicly listed, thus have no lobby to attribute them to
 *
 * deliberately kept apart from `BnetAccountLinkPrivileges` despite holding the same members today - the
 * two authorize different disclosures and should be free to diverge
 */
export const MatchTrackingPrivileges = [
    AccountPrivileges.Moderator,
    AccountPrivileges.DataHoarder,
];

/**
 * how far back (in days) match history listings reach - lifted entirely for `Overseer`
 */
export const MatchHistoryMaxAgeDays = {
    anonymous: 30,
    authenticated: 45,
};

/**
 * age (in days) from which a single lobby, or its match result, is withheld - lifted entirely for `Overseer`
 */
export const LobbyMaxAgeDays = {
    anonymous: 45,
    authenticated: 90,
};

export type IAccessManager = {
    init(): Promise<void>;
    isAuthorized(params: { userAccount: AppAccount, kind: AccountPrivileges }): Promise<boolean>;
    isAuthorizedAny(params: { userAccount?: AppAccount, kinds: AccountPrivileges[] }): Promise<boolean>;
    isMapAccessGranted(kind: MapAccessAttributes, mapOrHeadermap: S2Map | S2MapHeader, userAccount?: AppAccount): Promise<boolean>;
    isMapAccessGranted(kind: MapAccessAttributes[], mapOrHeader: S2Map | S2MapHeader, userAccount?: AppAccount): Promise<boolean[]>;
    isProfileAccessGranted(kind: ProfileAccessAttributes, profile: S2Profile | PlayerProfileParams, userAccount?: AppAccount): Promise<boolean>;
    isProfileAccessGranted(kind: ProfileAccessAttributes[], profile: S2Profile | PlayerProfileParams, userAccount?: AppAccount): Promise<boolean[]>;
}

type RestrictionOverrides = {
    profiles: { [handle: string]: 'allow' | 'deny' };
};

function getEffectiveAccountPreferences(account: BnAccount | null, profile?: S2Profile): Required<UserPrivacyPreferences> {
    const preferences: Required<UserPrivacyPreferences> = {} as any;
    const dayDiff = (Date.now() - (profile?.lastOnlineAt?.getTime() ?? 0)) / 1000 / 3600 / 24;

    for (const key of Object.keys(defaultAccountSettings)) {
        if (account?.settings && (account.settings as any)[key] !== null) {
            (preferences as any)[key] = (account.settings as any)[key];
        }
        else {
            if (
                ['mapPubDownload', 'mapPrivDownload'].indexOf(key) !== -1 &&
                dayDiff <= MapAbandonedDownloadTimeOffset
            ) {
                (preferences as any)[key] = false;
            }
            else {
                (preferences as any)[key] = (defaultAccountSettings as any)[key];
            }
        }
    }

    return preferences;
}

class AccessManager implements IAccessManager {
    protected readonly cfgDef = registeredConfigSchemas['api-access'];
    protected readonly restrictions = this.readConfig();

    constructor(protected conn: orm.Connection) {
    }

    protected readConfig() {
        return this.cfgDef.type.parse(this.cfgDef.readContentSync());
    }

    async init() {
    }

    matchRule(phandle: string) {
        for (const rule of this.restrictions.rules!) {
            if (rule.value && !rule.value.has(phandle)) continue;
            return rule.action;
        }
    }

    async isAuthorized(params: { userAccount?: AppAccount , kind: AccountPrivileges }): Promise<boolean> {
        if (typeof params.userAccount === 'undefined') return false;

        return (params.userAccount.privileges & params.kind) === params.kind;
    }

    /**
     * privileges are independent flags rather than a hierarchy - this grants access when the user
     * holds at least one out of several which are considered equivalent for a given purpose
     */
    async isAuthorizedAny(params: { userAccount?: AppAccount, kinds: AccountPrivileges[] }): Promise<boolean> {
        for (const kind of params.kinds) {
            if (await this.isAuthorized({ userAccount: params.userAccount, kind: kind })) {
                return true;
            }
        }

        return false;
    }

    // @ts-ignore
    async isMapAccessGranted(kind: MapAccessAttributes | MapAccessAttributes[], mapOrHeader: S2Map | S2MapHeader, userAccount?: AppAccount) {
        let mhead: S2MapHeader;

        if (mapOrHeader instanceof S2Map) {
            mhead = mapOrHeader.currentVersion;
        }
        else {
            mhead = mapOrHeader;
        }
        const isMapPublic = mhead.isPrivate === false;

        // exit early for public maps when only Details are wanted
        // if (isMapPublic && kind === MapAccessAttributes.Details) {
        //     return true;
        // }

        const qbAuthorProfile = this.conn.getRepository(S2Profile)
            .createQueryBuilder('profile')
            .leftJoinAndMapOne(
                'profile.accountLink',
                S2ProfileAccountLink,
                'plink',
                'plink.regionId = profile.regionId AND plink.realmId = profile.realmId AND plink.profileId = profile.profileId AND plink.accountVerified = 1'
            )
            .leftJoinAndSelect('plink.account', 'bnAccount')
            .leftJoinAndSelect('bnAccount.settings', 'bnSettings')
        ;

        if (
            mapOrHeader instanceof S2Map &&
            typeof mapOrHeader?.regionId === 'number' &&
            typeof mapOrHeader?.authorLocalProfileId === 'number'
        ) {
            qbAuthorProfile.andWhere('profile.regionId = :regionId AND profile.realmId = :realmId AND profile.profileId = :profileId', {
                regionId: mapOrHeader.regionId,
                ...realmIdFromLocalProfileId(mapOrHeader.authorLocalProfileId)
            });
        }
        else if (mhead.regionId && mhead.bnetId) {
            qbAuthorProfile
                .innerJoin(S2Map, 'map', 'map.regionId = :regionId AND map.bnetId = :bnetId', {
                    regionId: mhead.regionId,
                    bnetId: mhead.bnetId,
                })
                .andWhere('map.regionId = profile.regionId AND map.authorLocalProfileId = profile.localProfileId')
            ;
        }
        else {
            throw new Error(`isMapAccessGranted, missing map params`);
        }

        // TODO: cache the result
        const authorProfile = await qbAuthorProfile.limit(1).getOne();
        if (!authorProfile) {
            throw new Error(`map author unknown`);
        }
        const authorBattleAccount = authorProfile?.accountLink?.account;

        const results: boolean[] = [];
        const kinds = Array.isArray(kind) ? kind : [kind];
        for (const currKind of kinds) {
            if (
                userAccount &&
                (
                    await this.isAuthorized({ userAccount: userAccount, kind: AccountPrivileges.Moderator }) ||
                    await this.isAuthorized({ userAccount: userAccount, kind: AccountPrivileges.DataHoarder })
                )
            ) {
                results.push(true);
                continue;
            }

            // allow access to author's own content
            if (userAccount && userAccount.bnAccountId === authorBattleAccount?.id) {
                results.push(true);
                continue;
            }

            const crestrict = this.matchRule(profileHandle(authorProfile));
            if (typeof crestrict !== 'undefined') {
                results.push(crestrict === APIAccessActionPolicy.Allow ? true : false);
                continue;
            }

            const preferences = getEffectiveAccountPreferences(authorBattleAccount ?? null, authorProfile);

            switch (currKind) {
                case MapAccessAttributes.Details: {
                    results.push(isMapPublic ? true : preferences.mapPrivDetails);
                    break;
                }

                case MapAccessAttributes.Download: {
                    results.push(isMapPublic ? preferences.mapPubDownload : preferences.mapPrivDownload);
                    break;
                }

                case MapAccessAttributes.DownloadPrivateRevision: {
                    results.push(preferences.mapPrivDownload);
                    break;
                }
            }
        }

        return Array.isArray(kind) ? results : results.shift();
    }

    // @ts-ignore
    async isProfileAccessGranted(kind: ProfileAccessAttributes | ProfileAccessAttributes[], profile: PlayerProfileParams, userAccount?: AppAccount): Promise<boolean | boolean[]> {
        // allow access if requesting user is privileged regardless of privacy settings
        if (
            userAccount && (
                await this.isAuthorized({ userAccount: userAccount, kind: AccountPrivileges.Moderator }) ||
                await this.isAuthorized({ userAccount: userAccount, kind: AccountPrivileges.DataHoarder })
            )
        ) {
            return Array.isArray(kind) ? kind.map(() => true) : true;
        }

        const profileBattleAccount = await this.conn.getRepository(BnAccount)
            .createQueryBuilder('bnAccount')
            .leftJoinAndSelect('bnAccount.settings', 'bnSettings')
            .innerJoin('bnAccount.profileLinks', 'plink', 'plink.accountVerified = 1')
            .andWhere('plink.regionId = :regionId AND plink.realmId = :realmId AND plink.profileId = :profileId', {
                regionId: profile.regionId,
                realmId: profile.realmId,
                profileId: profile.profileId,
            })
            .limit(1)
            .getOne()
        ;

        // allow access to author's own content
        if (userAccount && userAccount.bnAccountId === profileBattleAccount?.id) {
            return Array.isArray(kind) ? kind.map(() => true) : true;
        }

        const crestrict = this.matchRule(profileHandle(profile));
        const preferences = getEffectiveAccountPreferences(profileBattleAccount);

        const results: boolean[] = [];
        const kinds = Array.isArray(kind) ? kind : [kind];
        for (const currKind of kinds) {
            if (typeof crestrict !== 'undefined') {
                results.push(crestrict === APIAccessActionPolicy.Allow ? true : false);
                continue;
            }

            switch (currKind) {
                case ProfileAccessAttributes.Details: {
                    if (preferences.profilePrivate) {
                        results.push(false);
                    }
                    else {
                        results.push(true);
                    }
                    break;
                }

                case ProfileAccessAttributes.PrivateMapList: {
                    if (preferences.profilePrivate || !preferences.mapPrivListed) {
                        results.push(false);
                    }
                    else {
                        results.push(true);
                    }
                    break;
                }

                case ProfileAccessAttributes.PublicMapList: {
                    if (preferences.profilePrivate) {
                        results.push(false);
                    }
                    else {
                        results.push(true);
                    }
                    break;
                }

                default: {
                    throw new Error(`Unhandled profile access attribute: ${currKind}`);
                }
            }
        }

        if (Array.isArray(kind)) {
            return results;
        }
        else {
            return results.shift();
        }
    }
}


export default fp(async (server, opts) => {
    server.decorate('accessManager', new AccessManager(server.conn));
    await server.accessManager.init();
});

//
// PER REQUEST
//

// declare module 'fastify' {
//     interface FastifyRequest {
//         // parseCursorPagination(this: FastifyRequest, opts?: CursorPaginationParams): CursorPaginationQuery;
//     }
// }

// export default fp(async (server, opts) => {
//     // server.decorateRequest('parseCursorPagination', function (this: FastifyRequest<{ Querystring: any }>, opts: CursorPaginationParams = {}) {
//     });
// });
