import * as orm from 'typeorm';
import { DsBot } from '../bin/dsbot';
import { logger } from '../logger';
import { sleepUnless } from '../helpers';

export enum DiscordClientStatus {
    Ready        = 0,
    Connecting   = 1,
    Reconnecting = 2,
    Idle         = 3,
    Nearly       = 4,
    Disconnected = 5,
}

export enum DiscordErrorCode {
    UnknownAccount                                = 10001,
    UnknownApplication                            = 10002,
    UnknownChannel                                = 10003,
    UnknownGuild                                  = 10004,
    UnknownIntegration                            = 10005,
    UnknownInvite                                 = 10006,
    UnknownMember                                 = 10007,
    UnknownMessage                                = 10008,
    UnknownOverwrite                              = 10009,
    UnknownProvider                               = 10010,
    UnknownRole                                   = 10011,
    UnknownToken                                  = 10012,
    UnknownUser                                   = 10013,
    UnknownEmoji                                  = 10014,
    UnknownWebhook                                = 10015,
    BotsCannotUseThisEndpoint                     = 20001,
    OnlyBotsCanUseThisEndpoint                    = 20002,
    MaximumNumberOfGuildsReached                  = 30001,
    MaximumNumberOfFriendsReached                 = 30002,
    MaximumNumberOfPinsReached                    = 30003,
    MaximumNumberOfGuildRolesReached              = 30005,
    MaximumNumberOfReactionsReached               = 30010,
    MaximumNumberOfGuildChannelsReached           = 30013,
    MaximumNumberOfInvitesReached                 = 30016,
    Unauthorized                                  = 40001,
    TheUserIsBannedFromThisGuild                  = 40007,
    MissingAccess                                 = 50001,
    InvalidAccountType                            = 50002,
    CannotExecuteActionOnADmChannel               = 50003,
    WidgetDisabled                                = 50004,
    CannotEditAMessageAuthoredByAnotherUser       = 50005,
    CannotSendAnEmptyMessage                      = 50006,
    CannotSendMessagesToThisUser                  = 50007,
    CannotSendMessagesInAVoiceChannel             = 50008,
    ChannelVerificationLevelIsTooHigh             = 50009,
    OAuth2ApplicationDoesNotHaveABot              = 50010,
    OAuth2ApplicationLimitReached                 = 50011,
    InvalidOAuthState                             = 50012,
    MissingPermissions                            = 50013,
    InvalidAuthenticationToken                    = 50014,
    NoteIsTooLong                                 = 50015,
    ProvidedTooFewOrTooManyMessagesToDelete       = 50016,
    MessageCanOnlyBePinnedToTheChannelItWasSentIn = 50019,
    InviteCodeIsEitherInvalidOrTaken              = 50020,
    CannotExecuteActionOnASystemMessage           = 50021,
    InvalidOAuth2AccessToken                      = 50025,
    AMessageProvidedWasTooOldToBulkDelete         = 50034,
    InvalidFormBody                               = 50035,
    AnInviteWasAcceptedToAGuildTheBotIsNotIn      = 50036,
    InvalidApiVersion                             = 50041,
    ReactionBlocked                               = 90001,
    ResourceOverloaded                            = 130000,
}

export abstract class BotTask {
    readonly conn: orm.Connection;
    running = false;

    constructor(public readonly client: DsBot) {
        this.conn = this.client.conn;
    }

    protected async waitUntilReady() {
        if (this.client.doShutdown) return false;

        // discord.js' WebSocketManager#status is its own `Status` enum; compare by numeric value
        // (our DiscordClientStatus mirrors the same codes).
        let prevStatus: number | null = null;
        while ((this.client.ws.status as number) !== DiscordClientStatus.Ready) {
            const curStatus = this.client.ws.status as number;
            if (prevStatus !== curStatus) {
                logger.warn(`Task "${this.constructor.name}" cannot proceed, status: ${DiscordClientStatus[curStatus]}`);
                prevStatus = curStatus;
            }
            await sleepUnless(500, () => !this.client.doShutdown);
            if (this.client.doShutdown) {
                return false;
            }
        }
        if (prevStatus !== null) {
            logger.info(`Task "${this.constructor.name}" resumed.`);
        }

        return true;
    }

    async load() {}
    async unload() {}
}

export function formatObjectAsMessage(inp: {[k: string]: any}, escape: boolean = true) {
    const longestKey = Math.max(...Object.keys(inp).map(x => x.length));
    const out: string[] = [];
    for (const [key, val] of Object.entries(inp)) {
        let x: string = 'None';
        if (val === void 0 || val === null) {
        }
        else if (typeof val === 'object') {
            x = '?';
        }
        else {
            x = String(val);
        }
        // out.push(`${key.padStart(longestKey)} = ${x}`);
        if (escape) {
            out.push(`${key} = \`${x}\``);
        }
        else {
            out.push(`${key} = ${x}`);
        }
    }
    return out.join('\n');
}

export function csvCombineRow(...fields: (string | number | boolean | Date)[]) {
    return fields.map(x => {
        if (typeof x === 'number' || typeof x === 'boolean' || typeof x === 'undefined') {
            x = String(x);
        }
        else if (x instanceof Date) {
            x = x.toISOString();
        }
        else {
            if (x.indexOf(',') !== -1 || x.indexOf('"') !== -1) {
                x = `"${x.replace(/"/g, '""')}"`;
            }
        }
        return x;
    }).join(',');
}
