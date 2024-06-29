import * as program from 'commander';
import * as fs from 'fs-extra';
import { z } from 'zod';
import { ignoreOverride, zodToJsonSchema } from 'zod-to-json-schema';
import { registeredConfigSchemas } from '../config';
import { logger } from '../logger';


program.command('model:schema-update')
    .action(async (cmd: program.Command) => {
        for (const item of await fs.readdir(`schema`)) {
            if (!item.endsWith('.schema.json')) continue;

            const name = item.replace(/\.schema\.json$/, '');
            if (typeof (registeredConfigSchemas as any)[name] === 'undefined') {
                const fname = `schema/${name}.schema.json`;
                logger.info(`writing ${fname} ..`);
                await fs.remove(fname);
            }
        }

        for (const [name, item] of Object.entries(registeredConfigSchemas)) {
            const fname = `schema/${name}.schema.json`;
            logger.info(`writing ${fname} ..`);
            await fs.writeJson(fname, zodToJsonSchema(item.type, {
                // override: (def, refs) => {
                //     console.log(refs.currentPath.join('/'));
                //     return ignoreOverride;
                // }
            }), { spaces: 2 });
        }

        logger.info(`completed`);
    })
;
