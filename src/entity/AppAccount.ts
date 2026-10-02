import { Entity, PrimaryGeneratedColumn, Column, OneToOne, Index, JoinColumn } from 'typeorm';
import { BnAccount } from './BnAccount';

// TODO: move into AppAccountRole as RolePrivileges
//
// flags are independent - each one unlocks a single axis, see docs/api-access.md
// retired bits - do not reuse, as rows in the database may still carry them:
//   0x0002 - `Overseer` before 2026-01 (66575b2), afterwards `Admin` (never checked)
//   0x0004 - `SuperModerator` (never checked)
//   0x0008 - `Moderator` (was equivalent to `DataHoarder`)
export enum AccountPrivileges {
    /** The operator - passes every privilege check */
    SuperAdmin      = 1 <<  0, // 0x0001

    /** Depth - data which was public, beyond the age windows applied to everyone else */
    Overseer        = 1 << 10, // 0x0400
    /** Privacy-piercing - maps and profiles regardless of their owner's privacy preferences */
    DataHoarder     = 1 << 11, // 0x0800
}

/**
 * single predicate for every privilege check - `SuperAdmin` holds all of them
 */
export function hasPrivilege(account: AppAccount | undefined, kind: AccountPrivileges): boolean {
    if (!account) return false;
    if ((account.privileges & AccountPrivileges.SuperAdmin) === AccountPrivileges.SuperAdmin) return true;
    return (account.privileges & kind) === kind;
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
