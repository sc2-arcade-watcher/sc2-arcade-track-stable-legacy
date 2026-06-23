import fp from 'fastify-plugin';
import * as fastifyOAS from 'fastify-oas';
import { stripIndents } from 'common-tags';

export default fp(async (server, opts?: {
    webapiPort?: number,
}) => {
    server.register(fastifyOAS, <fastifyOAS.FastifyOASOptions>{
        routePrefix: '/docs/api',
        exposeRoute: true,
        hideUntagged: true,
        swagger: {
            info: {
                title: 'StarCraft II Arcade API (Unofficial)',
            },
            servers: [
                {
                    url: process.env.ENV === 'dev' ? `http://localhost:${opts?.webapiPort ?? 80}` : `https://api.sc2arcade.com`,
                    description: process.env.ENV ?? ''
                },
            ],
            schemes: [
                process.env.ENV === 'dev' ? 'http' : 'https'
            ],
            consumes: ['application/json'],
            produces: ['application/json'],
            tags: [
                {
                    name: 'Lobbies',
                    description: stripIndents`
                        **Publicly** hosted games on Arcade.
                    `,
                },
                {
                    name: 'Maps',
                    description: stripIndents`
                        Maps & mods published on Arcade.
                    `,
                },
                {
                    name: 'Profiles',
                },
            ],
        }
    });
});
