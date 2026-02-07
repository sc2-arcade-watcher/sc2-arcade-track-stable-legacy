import type { AuthManager } from '@app/api/plugins/authManager';
import type { AppAccount } from '@app/entity/AppAccount';
import type { AppAccountToken } from '@app/entity/AppAccountToken';

declare module 'fastify' {
    export interface FastifyInstance {
        authManager: AuthManager;
    }

    export interface FastifyRequest {
        userToken?: AppAccountToken | undefined;
        userAccount?: AppAccount | undefined;
    }
}
