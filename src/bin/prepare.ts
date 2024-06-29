import * as fs from 'fs-extra';
import { spawn } from 'child_process';
import { appDataMap } from '@app/shared';
import { logger } from '@app/logger';
import { registeredConfigSchemas } from '@app/config';
import { getEnv, spawnWaitExit } from '@app/helpers';
import { retry } from '@app/core/decorator';

class ApplicationInitializer {
    @retry({
        maxTimeout: 10000,
        retries: 10,
    })
    protected async waitForProcess(command: string, args?: string[]) {
        const proc = spawn(command, args, {
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        const res = await spawnWaitExit(proc, { checkStatus: true, captureStderr: true, captureStdout: true, });
        logger.info(`service ready!`);
        logger.verbose(`stdout:`, res.stdout);
        logger.verbose(`stderr:`, res.stderr);
    }

    async setup() {
        logger.info(`waiting for Redis connection ..`);
        await this.waitForProcess('redis-cli', [
            '-h', getEnv('STARC_QUEUE_REDIS_HOST'), '-p', getEnv('STARC_QUEUE_REDIS_PORT'), 'ping',
        ]);

        logger.info(`waiting for MariaDB connection ..`);
        await this.waitForProcess('mysqladmin', [
            'ping',
            '-h', getEnv('STARC_SQL_HOST'), '-P', getEnv('STARC_SQL_PORT'),
            `--user=${getEnv('STARC_SQL_USER')}`, `--password=${getEnv('STARC_SQL_PASSWORD')}`
        ]);

        logger.info('bootstrapping env ..');
        for (const [key, pdir] of appDataMap) {
            logger.info(`ensuring ${key} exists at "${pdir}" ..`);
            await fs.ensureDir(pdir, { mode: 0o755 });
        }

        for (const cfgDef of Object.values(registeredConfigSchemas)) {
            logger.info(`ensuring config ${cfgDef.filename} filename is readable ..`);
            cfgDef.type.parse(cfgDef.readContentSync());
        }
    }
}


(async () => {
    logger.info('starting ..');
    await (new ApplicationInitializer()).setup();
    logger.info('completed');
})();
