import type { IAccessManager } from '@app/api/plugins/accessManager';

declare module 'fastify' {
    export interface FastifyInstance {
        accessManager: IAccessManager;
    }
}
