import { createHash } from 'crypto';
import {
    Interaction,
    ChatInputCommandInteraction,
    AutocompleteInteraction,
    SlashCommandBuilder,
    SlashCommandOptionsOnlyBuilder,
    SlashCommandSubcommandsOnlyBuilder,
    SlashCommandSubcommandBuilder,
    MessageFlags,
    Routes,
    RESTPostAPIApplicationCommandsJSONBody,
} from 'discord.js';
import { stripIndents } from 'common-tags';
import { DsBot } from '../bin/dsbot';
import { logger } from '../logger';

/**
 * A `SlashCommandBuilder` narrows its type as options/subcommands are chained on
 * (`addStringOption` → options-only, `addSubcommand` → subcommands-only). All of
 * those variants still expose `name`/`toJSON`, which is all the registry needs.
 */
export type SlashCommandData =
    | SlashCommandBuilder
    | SlashCommandOptionsOnlyBuilder
    | SlashCommandSubcommandsOnlyBuilder;

export interface SlashCommandMeta {
    /** Reject non-staff callers in the router (defence in depth on top of guild scoping). */
    staffOnly?: boolean;
    /** Deploy to the staff guild instead of globally. */
    guildScoped?: boolean;
}

/**
 * Shared base for everything the filesystem loader instantiates. Mirrors the old
 * `GeneralCommand` `conn`/`tasks` getters so command bodies keep using `this.conn`/`this.tasks`.
 */
export abstract class SlashBase {
    constructor(public readonly client: DsBot) {}

    protected get conn() {
        return this.client.conn;
    }

    protected get tasks() {
        return this.client.tasks;
    }
}

/**
 * Runtime shape the router dispatches on — implemented by both plain commands and
 * individual subcommands, so the route table can be a flat `Map`.
 */
export interface SlashExecutable {
    execute(ix: ChatInputCommandInteraction): Promise<void>;
    autocomplete?(ix: AutocompleteInteraction): Promise<void>;
}

/**
 * Base for a plain top-level command — a file directly under `commands/`. `data` is the
 * full `SlashCommandBuilder` and the source of truth for both dispatch (by `data.name`)
 * and the deploy payload (`data.toJSON()`).
 */
export abstract class SlashCommand extends SlashBase implements SlashExecutable {
    abstract readonly data: SlashCommandData;
    readonly meta: SlashCommandMeta = {};

    abstract execute(ix: ChatInputCommandInteraction): Promise<void>;

    autocomplete?(ix: AutocompleteInteraction): Promise<void>;
}

/**
 * Base for a command group root — the `_group.ts` index of a `commands/<group>/` directory.
 * Carries only name/description/meta; the loader assembles the actual builder by adding the
 * sibling subcommand files. `configure` is an optional hook to tweak the top-level builder
 * (e.g. `setDefaultMemberPermissions`).
 */
export abstract class SlashGroup extends SlashBase {
    abstract readonly name: string;
    abstract readonly description: string;
    readonly meta: SlashCommandMeta = {};

    configure?(builder: SlashCommandBuilder): void;
}

/**
 * Base for a single subcommand — a non-`_` file inside a group directory. `data` is a
 * subcommand-builder fragment (name + description + options); the loader stitches it onto the
 * parent group's builder.
 */
export abstract class SlashSubcommand extends SlashBase implements SlashExecutable {
    abstract readonly data: SlashCommandSubcommandBuilder;

    abstract execute(ix: ChatInputCommandInteraction): Promise<void>;

    autocomplete?(ix: AutocompleteInteraction): Promise<void>;
}

/**
 * A fully-assembled top-level command ready for deploy + dispatch. Produced by the loader:
 * `data` is the deployable builder, `routes` maps a route key to its handler
 * (`''` for a plain command, `'<sub>'` or `'<group>/<sub>'` for group members).
 */
export interface LoadedCommand {
    data: SlashCommandData;
    meta: SlashCommandMeta;
    routes: Map<string, SlashExecutable>;
}

export type CommandRegistry = Map<string, LoadedCommand>;

/** Compute the route key for an interaction (mirrors how the loader keys `routes`). */
function routeKey(group: string | null, sub: string | null): string {
    return group ? `${group}/${sub}` : (sub ?? '');
}

async function replyWithError(ix: ChatInputCommandInteraction, err: unknown) {
    const reportId = createHash('sha1')
        .update(JSON.stringify([(err as Error)?.name, (err as Error)?.message, Date.now()]))
        .digest('hex');
    logger.error(`Failed to execute command /${ix.commandName}. Report #${reportId}`, err);

    const content = stripIndents`
        An error occurred while running the command.
        Report ID: \`${reportId}\` (please include it, when reporting issue).
    `;
    try {
        if (ix.deferred) {
            await ix.editReply({ content });
        }
        else if (ix.replied) {
            await ix.followUp({ content, flags: MessageFlags.Ephemeral });
        }
        else {
            await ix.reply({ content, flags: MessageFlags.Ephemeral });
        }
    }
    catch (replyErr) {
        logger.error(`Failed to deliver error report #${reportId} to user`, replyErr);
    }
}

export function wireInteractionRouter(client: DsBot, registry: CommandRegistry) {
    client.on('interactionCreate', async (ix: Interaction) => {
        if (ix.isChatInputCommand()) {
            const cmd = registry.get(ix.commandName);
            if (!cmd) {
                logger.warn(`Received unknown command /${ix.commandName}`);
                return;
            }
            if (cmd.meta.staffOnly && !client.isStaff(ix.user, false)) {
                await ix.reply({ content: 'You are not allowed to use this command.', flags: MessageFlags.Ephemeral });
                return;
            }
            const key = routeKey(ix.options.getSubcommandGroup(false), ix.options.getSubcommand(false));
            const handler = cmd.routes.get(key);
            if (!handler) {
                logger.warn(`No handler registered for "${key}" of /${ix.commandName}`);
                return;
            }
            logger.info(`Command run ${ix.commandName}${key ? ` ${key}` : ''} by ${ix.user.tag} (${ix.user.id})`, ix.options.data);
            try {
                await handler.execute(ix);
            }
            catch (err) {
                await replyWithError(ix, err);
            }
        }
        else if (ix.isAutocomplete()) {
            const cmd = registry.get(ix.commandName);
            if (!cmd) {
                logger.error(`Received autocomplete for unknown command /${ix.commandName}`);
                return;
            }
            const key = routeKey(ix.options.getSubcommandGroup(false), ix.options.getSubcommand(false));
            const handler = cmd.routes.get(key);
            if (!handler) {
                logger.error(`Received autocomplete for /${ix.commandName} with no handler registered for "${key}"`);
                return;
            }
            if (!handler.autocomplete) {
                logger.error(`Received autocomplete for /${ix.commandName} "${key}" which has no autocomplete handler`);
                return;
            }
            try {
                await handler.autocomplete(ix);
            }
            catch (err) {
                logger.error(`Autocomplete failed for /${ix.commandName}`, err);
            }
        }
    });
}

/**
 * Bulk `PUT` overwrite of the application's commands: global set for user commands,
 * staff-guild set for admin commands. Removes stale commands and adds/updates current
 * ones atomically. Must run after login (needs `client.application.id` + an authed REST).
 */
export async function deployCommands(client: DsBot, registry: CommandRegistry, staffGuildId?: string) {
    const appId = client.application?.id;
    if (!appId) {
        throw new Error('Cannot deploy commands before login (application id unavailable)');
    }

    const globalCommands: RESTPostAPIApplicationCommandsJSONBody[] = [];
    const adminCommands: RESTPostAPIApplicationCommandsJSONBody[] = [];
    for (const cmd of registry.values()) {
        const json = cmd.data.toJSON();
        (cmd.meta.guildScoped ? adminCommands : globalCommands).push(json);
    }

    await client.rest.put(Routes.applicationCommands(appId), { body: globalCommands });
    logger.info(`Deployed ${globalCommands.length} global command(s).`);

    if (staffGuildId) {
        await client.rest.put(Routes.applicationGuildCommands(appId, staffGuildId), { body: adminCommands });
        logger.info(`Deployed ${adminCommands.length} staff-guild command(s) to guild ${staffGuildId}.`);
    }
    else if (adminCommands.length) {
        logger.warn(`DS_BOT_STAFF_GUILD not set; skipping deploy of ${adminCommands.length} admin command(s).`);
    }
}
