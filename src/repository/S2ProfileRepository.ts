import { EntityRepository, Repository, SelectQueryBuilder } from 'typeorm';
import { S2Profile, BareS2Profile } from '../entity/S2Profile';
import { BnAccount } from '../entity/BnAccount';
import { S2ProfileAccountLink } from '../entity/S2ProfileAccountLink';

@EntityRepository(S2Profile)
export class S2ProfileRepository extends Repository<S2Profile> {
    async findByBattleAccount(bnAccountId: number, params?: { regionId?: number }) {
        const qb = this.createQueryBuilder('profile')
            .innerJoin(
                S2ProfileAccountLink,
                'pal',
                'profile.regionId = pal.regionId AND profile.realmId = pal.realmId AND profile.profileId = pal.profileId'
            )
            .andWhere('pal.account = :account', { account: bnAccountId })
        ;

        if (params?.regionId) {
            qb.andWhere('profile.regionId = :regionId', { regionId: params.regionId });
        }

        return qb.getMany();
    }

    /**
     * joins the account link under the `plink` alias, restricted to associations which have been
     * verified through Blizzard API - inferred ones are deliberately kept out of the API surface
     *
     * the link table is keyed by `(regionId, realmId, profileId)`, thus it can match at most one
     * row per profile and cannot multiply the result set
     */
    addAccountLink(qb: SelectQueryBuilder<S2Profile>) {
        return qb.leftJoinAndMapOne(
            'profile.accountLink',
            S2ProfileAccountLink,
            'plink',
            'plink.regionId = profile.regionId AND plink.realmId = profile.realmId AND plink.profileId = profile.profileId AND plink.accountVerified = 1'
        );
    }

    /**
     * replaces the relation mapped by `addAccountLink` with a flat `bnetAccountId` field
     *
     * `null` denotes a profile without a verified association - which is distinct from the field
     * being absent entirely, what happens when requesting user isn't allowed to see it at all
     */
    flattenAccountLink(profiles: S2Profile[]) {
        for (const profile of profiles) {
            (profile as any).bnetAccountId = profile.accountLink?.accountId ?? null;
            delete profile.accountLink;
        }
    }
}
