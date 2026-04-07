import * as orm from 'typeorm';
import { sleep, setupProcessTerminator } from '../helpers';
import { setupFileLogger, logger } from '../logger';
import {
    Client, ClientOptions, GatewayIntentBits, Partials,
    ChatInputCommandInteraction, REST, Routes, UserResolvable,
} from 'discord.js';
import { SlashCommand } from '../ds/dscommon';
import { LobbyReporterTask } from '../ds/mod/lobbyReporter';
import { StatusTask } from '../ds/mod/status';
import { SubscriptionsTask } from '../ds/mod/subscriptions';
import { LobbySlashCommand } from '../ds/cmd/lobbyPublish';
import { HelpSlashCommand } from '../ds/cmd/help';
import { AdminSlashCommand } from '../ds/cmd/admin';

export class DsBot extends Client {
    conn: orm.Connection;
    tasks: {
        lreporter: LobbyReporterTask;
        subscription: SubscriptionsTask,
        status?: StatusTask;
    };
    doShutdown: boolean;
    readonly commands = new Map<string, SlashCommand>();

    constructor(options?: Partial<ClientOptions>) {
        super(Object.assign<ClientOptions, Partial<ClientOptions>>({
            intents: [
                GatewayIntentBits.Guilds,
                GatewayIntentBits.GuildMessages,
                GatewayIntentBits.DirectMessages,
            ],
            partials: [Partials.Channel],
            allowedMentions: { parse: ['users', 'roles'] },
        }, options ?? {}));
        this.doShutdown = false;

        this.on('error', (e) => logger.error(e.message, e));
        this.on('warn', (s) => logger.warn(s));
        this.on('debug', (s) => logger.debug(s));
        this.on('ready', () => {
            logger.info(`Logged in as ${this.user.tag} (${this.user.id}) guilds: ${this.guilds.cache.size} channels: ${this.channels.cache.size}`);
            for (const guild of [...this.guilds.cache.values()].sort((a, b) => a.joinedTimestamp - b.joinedTimestamp)) {
                logger.info(`Connected with guild "${guild.name}" (${guild.id}) members: ${guild.memberCount} createdAt: ${guild.createdAt} channels: ${guild.channels.cache.size}`);
            }
        });
        this.on('shardDisconnect', () => logger.warn('Disconnected!'));
        this.on('shardReconnecting', (id) => logger.warn(`Shard reconnecting ${id} ..`));
        this.on('shardError', (err, id) => logger.warn(`Shard error ${id} ..`, err));
        this.on('shardReady', (id: number, unavailableGuilds?: Set<string>) => {
            logger.info(`Shard ready ${id}, unavailable guilds: ${unavailableGuilds?.size ?? 0}`, unavailableGuilds);
        });
        this.on('rateLimit', (d) => logger.warn('ratelimit', d));

        this.on('interactionCreate', async (interaction) => {
            if (!interaction.isChatInputCommand()) return;
            logger.info(`Command run: ${interaction.commandName} by ${interaction.user.tag} (${interaction.user.id})`);
            const command = this.commands.get(interaction.commandName);
            if (!command) {
                await (interaction as ChatInputCommandInteraction).reply({ content: 'Unknown command.', ephemeral: true });
                return;
            }
            await command.run(interaction as ChatInputCommandInteraction);
        });

        this.on('guildCreate', (guild) => logger.info(`joined guild ${guild.name} (${guild.id})`));
        this.on('guildDelete', (guild) => logger.info(`left guild ${guild.name} (${guild.id})`));
        this.on('guildUnavailable', (guild) => logger.info(`guild unavailable ${guild.name} (${guild.id})`));
    }

    registerCommand(cmd: SlashCommand) {
        this.commands.set((cmd.buildCommand() as any).name, cmd);
    }

    async deployCommands() {
        const rest = new REST().setToken(process.env.DS_BOT_TOKEN);
        const commandData = [...this.commands.values()].map(cmd => cmd.buildCommand().toJSON());
        await rest.put(Routes.applicationCommands(this.user!.id), { body: commandData });
        logger.info(`Deployed ${commandData.length} application slash commands`);
    }

    async prepare() {
        logger.verbose(`Connecting to mariadb..`);
        this.conn = await orm.createConnection();
    }

    async install() {
        this.tasks = {
            lreporter: new LobbyReporterTask(this),
            subscription: new SubscriptionsTask(this),
            // status: new StatusTask(this)
        };

        await Promise.all(Object.values(this.tasks).map(async v => {
            logger.verbose(`Loading.. ${v.constructor.name}`);
            await v.load();
            logger.verbose(`${v.constructor.name} has loaded!`);
        }));

        // Register commands after tasks have loaded (subscriptions task registers its commands)
        this.registerCommand(new HelpSlashCommand(this));
        this.registerCommand(new LobbySlashCommand(this));
        this.registerCommand(new AdminSlashCommand(this));

        logger.verbose('All tasks loaded!');
    }

    async close() {
        if (this.doShutdown) return;
        this.doShutdown = true;
        logger.info('closing discord ..');

        if (this.tasks) {
            logger.info('stopping pending tasks..');
            const pendingRequests: Promise<void>[] = [];
            for (const task of Object.values(this.tasks)) {
                pendingRequests.push(task.unload());
            }
            await Promise.all(pendingRequests);

            logger.info('waiting for tasks to finish..');
            let prevPendingTasks = [];
            while (1) {
                await sleep(50);
                const activeTasks = Object.values(this.tasks).filter(x => x.running);
                if (!activeTasks.length) break;
                if (prevPendingTasks.length !== activeTasks.length) {
                    prevPendingTasks = activeTasks;
                    logger.info(`Pending tasks: ${String(activeTasks.map(x => `${x.constructor.name}`))}`);
                }
            }
        }

        logger.info('shutting down discord connection..');
        this.destroy();

        if (this.conn) {
            logger.info('closing mariadb connections..');
            await this.conn.close();
            this.conn = void 0;
        }

        logger.info('discord closed');
    }

    get staffMembers() {
        return (process.env.DS_BOT_STAFF || '').split(' ').map(x => {
            const tmp = x.split(':');
            return {
                id: String(tmp[0]),
                tag: tmp.length > 1 ? String(tmp[1]) : null,
            };
        });
    }

    isOwner(user: UserResolvable) {
        return this.users.resolveId(user) === process.env.DS_BOT_OWNER;
    }

    isStaff(user: UserResolvable, includeOwner = true) {
        return this.staffMembers.findIndex(x => x.id === this.users.resolveId(user)) !== -1 || (includeOwner && this.isOwner(user));
    }
}

(async function() {
    setupFileLogger('dsbot');

    const bot = new DsBot();

    process.on('unhandledRejection', e => {
        logger.error('unhandledRejection', e);
        throw e;
    });

    setupProcessTerminator(async () => {
        await bot.close();
    });

    await bot.prepare();
    logger.verbose(`Logging in..`);
    await bot.login(process.env.DS_BOT_TOKEN);
    await bot.install();
    await bot.deployCommands();
})();
