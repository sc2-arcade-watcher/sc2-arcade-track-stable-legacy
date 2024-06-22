import * as program from 'commander';
import * as fs from 'fs-extra';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { APIAccess } from '../model/api-access';


program.command('model:schema-update')
    .action(async (cmd: program.Command) => {
        await fs.writeJson(`schema/api-access.schema.json`, zodToJsonSchema(APIAccess), { spaces: 2 });
    })
;
