import { EntityRepository, Repository, SelectQueryBuilder } from 'typeorm';
import { S2MapReview } from '../entity/S2MapReview';
import { S2MapReviewRevision } from '../entity/S2MapReviewRevision';
import { S2Profile } from '../entity/S2Profile';
import { localProfileId } from '@app/common';
import { S2Map } from '@app/entity/S2Map';

@EntityRepository(S2MapReview)
export class S2MapReviewRepository extends Repository<S2MapReview> {
    prepareListByMap(params: {
        regionId: number;
        mapId: number;
    }) {
        const qb = this
            .createQueryBuilder('review')
            .leftJoinAndMapOne('review.author', S2Profile, 'author', 'review.regionId = author.regionId AND review.authorLocalProfileId = author.localProfileId')
            .select([
                'review.regionId',
                'review.mapId',
                'review.createdAt',
                'review.updatedAt',
                'review.rating',
                'review.helpfulCount',
                'review.body',
                'author.regionId',
                'author.realmId',
                'author.profileId',
                'author.name',
                'author.discriminator',
                'author.avatar',
            ])
            .andWhere('review.regionId = :regionId AND review.mapId = :mapId', {
                regionId: params.regionId,
                mapId: params.mapId,
            })
        ;
        return qb;
    }

    prepareListByAuthor(params: {
        regionId: number;
        realmId: number;
        profileId: number;
    }) {
        const qb = this
            .createQueryBuilder('review')
            .innerJoinAndMapOne('review.author', S2Profile, 'author', 'review.regionId = author.regionId AND review.authorLocalProfileId = author.localProfileId')
            .leftJoinAndMapOne('review.map', S2Map, 'map', 'map.regionId = review.regionId AND map.bnetId = review.mapId')
            .select([
                'review.regionId',
                'review.mapId',
                'review.createdAt',
                'review.updatedAt',
                'review.rating',
                'review.helpfulCount',
                'review.body',
                'author.regionId',
                'author.realmId',
                'author.profileId',
                'author.name',
                'author.discriminator',
                'author.avatar',
                'map.regionId',
                'map.bnetId',
                'map.name',
                'map.iconHash',
                'map.thumbnailHash',
                'map.type',
            ])
            .andWhere('review.regionId = :regionId AND review.authorLocalProfileId = :localProfileId', {
                regionId: params.regionId,
                localProfileId: localProfileId(params),
            })
        ;
        return qb;
    }
}
