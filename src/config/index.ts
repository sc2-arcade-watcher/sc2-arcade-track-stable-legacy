import { appDataMap } from '@app/shared';
import assert = require('assert');
import { readJSON, readJSONSync } from 'fs-extra';
import { z } from 'zod';
import { APIAccess } from './api-access';
import { BattleWebAPIConfig } from './battle-webapi';

export class ConfigSchemaDefinition<T extends z.ZodTypeAny = z.ZodTypeAny> {
    // readonly _type = this.type._type;
    // readonly _output = this.type._output;
    // readonly _input = this.type._input;
    // readonly _def = this.type._def;

    constructor(
        public readonly type: T,
        public readonly name: string,
    ) {
    }

    public get filename(): string {
        return `${this.name}.json`;
    }

    public get absFilename(): string {
        return `${appDataMap.get('config')}/${this.name}.json`;
    }

    public readContentSync() {
        return readJSONSync(this.absFilename, { encoding: 'utf8' });
    }

}

export const registeredConfigSchemas = {
    'api-access': new ConfigSchemaDefinition(APIAccess, 'api-access'),
    'battle-webapi': new ConfigSchemaDefinition(BattleWebAPIConfig, 'battle-webapi'),
};
