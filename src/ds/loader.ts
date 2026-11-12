import * as fs from 'fs';
import * as path from 'path';
import { SlashCommandBuilder, SlashCommandSubcommandGroupBuilder } from 'discord.js';
import { DsBot } from '../bin/dsbot';
import { logger } from '../logger';
import {
    SlashCommand,
    SlashGroup,
    SlashSubcommand,
    SlashExecutable,
    LoadedCommand,
    CommandRegistry,
} from './slash';

/**
 * Filesystem command loader. Walks `commands/` and assembles deployable builders + a runtime
 * route table by convention:
 *   - a plain file              -> a top-level command (route key `''`)
 *   - a directory               -> a command group (its `_group` file supplies name/desc/meta)
 *   - a non-`_` file in a group  -> a subcommand (route key `'<sub>'`)
 *   - a subdirectory in a group  -> a nested subcommand-group (route key `'<group>/<sub>'`)
 *   - any other `_`-prefixed file -> ignored helper (e.g. `_shared`)
 */

/** Decide whether a directory entry is a loadable command/subcommand file. */
function isCommandFile(name: string, ext: string): boolean {
    return name.endsWith(ext) && !name.startsWith('_') && !name.endsWith('.d.ts');
}

/** `require` a module and return its default-exported class constructor. */
function loadCtor<T>(filePath: string): new (client: DsBot) => T {
    // a literal dynamic require — not an `@app/*` alias, so ts-patch leaves it alone, and it
    // resolves against the compiled `out/` tree the bot actually runs from.
    const mod = require(filePath);
    const ctor = mod.default ?? mod;
    if (typeof ctor !== 'function') {
        throw new Error(`Command module ${filePath} has no default-exported class`);
    }
    return ctor;
}

/** Build a top-level group command from a `commands/<group>/` directory. */
function loadGroup(client: DsBot, dir: string, ext: string): LoadedCommand {
    const dirName = path.basename(dir);
    const indexPath = path.join(dir, `_group${ext}`);
    if (!fs.existsSync(indexPath)) {
        throw new Error(`Command group "${dirName}" is missing its _group${ext} index`);
    }
    const group = new (loadCtor<SlashGroup>(indexPath))(client);

    const builder = new SlashCommandBuilder()
        .setName(group.name)
        .setDescription(group.description);
    if (group.configure) {
        group.configure(builder);
    }

    const routes = new Map<string, SlashExecutable>();

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            // nested subcommand-group (command -> group -> subcommand)
            const subDir = path.join(dir, entry.name);
            const subIndexPath = path.join(subDir, `_group${ext}`);
            if (!fs.existsSync(subIndexPath)) {
                throw new Error(`Subcommand group "${group.name} ${entry.name}" is missing its _group${ext} index`);
            }
            const subGroup = new (loadCtor<SlashGroup>(subIndexPath))(client);
            const groupBuilder = new SlashCommandSubcommandGroupBuilder()
                .setName(subGroup.name)
                .setDescription(subGroup.description);

            for (const subEntry of fs.readdirSync(subDir, { withFileTypes: true })) {
                if (!subEntry.isFile() || !isCommandFile(subEntry.name, ext)) continue;
                const sub = new (loadCtor<SlashSubcommand>(path.join(subDir, subEntry.name)))(client);
                groupBuilder.addSubcommand(sub.data);
                routes.set(`${subGroup.name}/${sub.data.name}`, sub);
            }
            builder.addSubcommandGroup(groupBuilder);
        }
        else if (isCommandFile(entry.name, ext)) {
            const sub = new (loadCtor<SlashSubcommand>(path.join(dir, entry.name)))(client);
            builder.addSubcommand(sub.data);
            routes.set(sub.data.name, sub);
        }
    }

    return { data: builder, meta: group.meta, routes };
}

export async function loadCommands(client: DsBot): Promise<CommandRegistry> {
    const registry: CommandRegistry = new Map();
    // bot runs from compiled `out/` (`.js`); ts-node one-offs run `.ts` — mirror ormconfig's dual mode.
    const ext = __filename.endsWith('.ts') ? '.ts' : '.js';
    const root = path.join(__dirname, 'commands');

    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            const cmd = loadGroup(client, path.join(root, entry.name), ext);
            registry.set(cmd.data.name, cmd);
        }
        else if (isCommandFile(entry.name, ext)) {
            const cmd = new (loadCtor<SlashCommand>(path.join(root, entry.name)))(client);
            registry.set(cmd.data.name, { data: cmd.data, meta: cmd.meta, routes: new Map([['', cmd]]) });
        }
    }

    logger.info(`Loaded ${registry.size} top-level command(s) from ${root}`);
    return registry;
}
