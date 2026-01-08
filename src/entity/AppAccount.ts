import { Entity, PrimaryGeneratedColumn, Column, OneToOne, Index, JoinColumn } from 'typeorm';
import { BnAccount } from './BnAccount';

// TODO: move into AppAccountRole as RolePrivileges
export enum AccountPrivileges {
    SuperAdmin      = 1 <<  0, // 0x0001
    Admin           = 1 <<  1, // 0x0002

    SuperModerator  = 1 <<  2, // 0x0004
    Moderator       = 1 <<  3, // 0x0008

    /** Allows access to privileged/depracted endspoints/da */
    Overseer        = 1 << 10, // 0x0400
    /** Allows access to various game related data - archives and files, regardless of the restrictions */
    DataHoarder     = 1 << 11, // 0x0800
}

@Entity()
export class AppAccount {
    @PrimaryGeneratedColumn()
    id: number;

    @Column()
    createdAt: Date;

    @Column({
        nullable: true,
    })
    lastLoginAt: Date;

    @OneToOne(type => BnAccount, bnAccount => bnAccount.appAccount, {
        onDelete: 'RESTRICT',
        onUpdate: 'RESTRICT',
        cascade: false,
        persistence: false,
    })
    @JoinColumn()
    @Index('bn_account_idx')
    bnAccount: BnAccount;

    @Column({
        unsigned: true,
    })
    bnAccountId: number;

    @Column({
        unsigned: true,
        default: 0,
    })
    privileges: AccountPrivileges;
}
