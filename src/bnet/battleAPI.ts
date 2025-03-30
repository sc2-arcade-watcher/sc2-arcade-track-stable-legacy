import * as qs from 'querystring';
import * as fs from 'fs-extra';
import * as http from 'http';
import * as https from 'https';
import * as pThrottle from 'p-throttle';
import Axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse, type Cancel } from 'axios';
import { SocksProxyAgent, SocksProxyAgentOptions } from 'socks-proxy-agent';
import * as baseAget from 'agent-base';
import applyCaseMiddleware from 'axios-case-converter';
import * as snakecaseKeys from 'snakecase-keys';
import { GameRegionSite, regionSiteCode } from '../common';
import { isAxiosError, sleep, TypedEvent } from '../helpers';
import { logger } from '../logger';
import { version as axiosVersion } from 'axios/package.json'
import { AbortError as RetryAbortError } from '@fullstax/p-retry';
import { AbortSignalError } from '@app/core/decorator';
import { setMaxListeners } from 'events';

export type BattleAPIGateway = '{region}.battle.net'
    | 'us.battle.net'
    | 'eu.battle.net'
    | 'kr.battle.net'
    | 'www.battlenet.com.cn'
    | '{region}.api.blizzard.com'
    | 'us.api.blizzard.com'
    | 'eu.api.blizzard.com'
    | 'kr.api.blizzard.com'
    | 'tw.api.blizzard.com'
    | 'gateway.battlenet.com.cn'
    | 'starcraft2.blizzard.com/en-us/api'
;

export interface BattleAPIClientConfig {
    gateway?: {
        general?: BattleAPIGateway;
        oauth?: BattleAPIGateway;
        sc2?: BattleAPIGateway;
    };
    region?: GameRegionSite;
    clientName: string;
    clientId: string;
    clientSecret: string;
}

export type BattleAPINetworkConfigBase = Pick<AxiosRequestConfig, 'headers' | 'timeout' | 'maxRedirects' | 'signal'>;

export type BattleAPINetworkConfig = BattleAPINetworkConfigBase & {
    httpAgent?: http.AgentOptions;
    proxyUri?: string;
    proxyOptions?: Omit<SocksProxyAgentOptions, keyof http.AgentOptions>;
};

export interface BattleAPIModuleConfig {
    client: BattleAPIClientConfig;
    network: BattleAPINetworkConfig;
}

export type BattleAPIRequestConfig = BattleAPINetworkConfigBase;

function gatewayURL(gateway: BattleAPIGateway, region?: GameRegionSite) {
    if (typeof region === undefined) {
        if (gateway.includes('{region}')) {
            logger.error(`gateway URL invalid, missing {region} token for ${gateway}`);
        }
        return `https://${gateway}`;
    }
    return `https://${gateway.replace('{region}', regionSiteCode(region).toLowerCase())}`;
}

abstract class BattleAPIBase {
    readonly mConfig: BattleAPIModuleConfig;
    readonly axios: AxiosInstance;

    constructor(readonly params: BattleAPIModuleConfig) {
        this.mConfig = {
            client: Object.assign(<Partial<BattleAPIClientConfig>>{
                region: GameRegionSite.EU,
                gateway: {},
            }, params.client),
            network: params.network,
        };
        this.mConfig.client.gateway = Object.assign({
            general: '{region}.api.blizzard.com',
            oauth: '{region}.battle.net',
            sc2: '{region}.api.blizzard.com',
        }, params.client.gateway ?? {});

        this.axios = this.createAxios();
    }

    protected createAxios() {
        let netAgent: baseAget.Agent | http.Agent;
        const agentOptions = Object.assign<http.AgentOptions, http.AgentOptions>({
            keepAlive: true,
            maxSockets: 20,
        }, this.mConfig.network.httpAgent ?? {});

        if (this.mConfig.network.proxyUri) {
            netAgent = new SocksProxyAgent(this.mConfig.network.proxyUri, {
                ...agentOptions,
                ...this.mConfig.network.proxyOptions ?? {},
            });
        }
        else {
            netAgent = new https.Agent(agentOptions);
        }

        const opts: AxiosRequestConfig = {
            timeout: this.mConfig.network.timeout ?? 20000,
            maxRedirects: this.mConfig.network.maxRedirects ?? 4,
            baseURL: gatewayURL(this.mConfig.client.gateway.general, this.mConfig.client.region),
            httpAgent: netAgent,
            httpsAgent: netAgent,
            signal: this.mConfig.network.signal,
        };
        if (opts.signal) {
            setMaxListeners(50, opts.signal);
        }

        opts.headers = Object.assign({}, this.mConfig.network.headers ?? {}, {
            'Accept-Encoding': 'gzip',
            'User-Agent': `starc/0.0.0 axios/${axiosVersion}`,
        });

        return Axios.create(opts);
    }

    protected encodeParams(params: qs.ParsedUrlQueryInput) {
        return qs.encode(snakecaseKeys(params));
    }

    public get clientName(): string {
        return `${this.mConfig.client.clientName}`;
    }

    public get fullname(): string {
        return `${this.mConfig.client.clientName}-${this.mConfig.client.clientId}`;
    }
}

export interface BattleErrorResponse {
    error: string;
    errorDescription: string;
}

export type BattleGrantType = 'authorization_code' | 'client_credentials';

export enum BattleAuthScope {
    OpenID = 'openid',
    SC2Profile = 'sc2.profile',
}

export interface BattleAuthCodeBase {
    grantType: BattleGrantType;
    scope?: BattleAuthScope | BattleAuthScope[];
}

export interface BattleAuthCodeParams extends BattleAuthCodeBase {
    grantType: 'authorization_code';
    redirectUri: string;
    code: string;
}

export interface BattleAuthClientParams extends BattleAuthCodeBase {
    grantType: 'client_credentials';
}

export interface BattleAuthResponse {
    accessToken: string;
    tokenType: 'bearer';
    /** expiration in seconds */
    expiresIn: number;
    /** `clientId` (if auth via `client_credentials`) ; `accountId` (if auth via `authorization_code`) */
    sub: string;
    /** only if auth via `authorization_code` */
    id_token?: string;
    // FIXME: this should actually be array, transformed from space delimeted string on axios side, but we only care about sc2.profile
    /** only if auth via `authorization_code` */
    scope?: string;
}

export interface BattleTokenStatus {
    authorities: string[];
    clientId: string;
    exp: number;
    // this should actually be array, transformed from space delimeted string on axios side
    // but we only care about sc2.profile
    scope?: BattleAuthScope;
    userName: string;
}

export interface BattleUserInfo {
    id: number;
    battletag: string;
    sub: string;
}

export class BattleOAuth extends BattleAPIBase {
    protected createAxios() {
        let customAxios = super.createAxios();
        customAxios.defaults.baseURL = `${gatewayURL(this.mConfig.client.gateway.oauth, this.mConfig.client.region)}/oauth`;
        customAxios = applyCaseMiddleware(customAxios, {
            ignoreHeaders: true,
        });
        return customAxios;
    }

    async acquireToken(params: BattleAuthCodeParams | BattleAuthClientParams) {
        const transformedParams = {
            ...params,
            scope: typeof params.scope === 'string' ? params.scope : params.scope?.join(' ')
        };
        return this.axios.post<BattleAuthResponse>('token', this.encodeParams(transformedParams), {
            auth: {
                username: this.mConfig.client.clientId,
                password: this.mConfig.client.clientSecret,
            },
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
        });
    }

    async checkToken(accessToken: string) {
        return this.axios.post<BattleTokenStatus>('check_token', qs.encode({
            token: accessToken,
        }), {
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
        });
    }

    async userInfo(accessToken: string) {
        return this.axios.get<BattleUserInfo>('userinfo', {
            headers: {
                'Authorization': `Bearer ${accessToken}`,
            },
        });
    }
}

export interface BattleSC2AccountParams {
    accountId: number
}

export interface BattleSC2ProfileParams {
    profileId: number;
    regionId: number;
    realmId: number;
}

export interface BattleSC2ProfileBase {
    name: string;
    profileUrl: string;
    avatarUrl: string;
    profileId: number;
    regionId: number;
    realmId: number;
}

export interface BattleSC2ProfileSummary {
    id: string;
    realm: number;
    displayName: string;
    clanName?: string;
    clanTag?: string;
    portrait: string;
    decalTerran: string;
    decalProtoss: string;
    decalZerg: string;
    totalSwarmLevel: number;
    totalAchievementPoints: number;
}

export interface BattleSC2ProfileFull {
    summary: BattleSC2ProfileSummary;
}

export enum BattleSC2MatchDecision {
    Left = 'Left',
    Win = 'Win',
    Loss = 'Loss',
    Tie = 'Tie',
    Observer = 'Observer',
    Disagree = 'Disagree',
    Unknown = '(Unknown)',
}

export enum BattleSC2MatchSpeed {
    Slower = 'Slower',
    Slow = 'Slow',
    Normal = 'Normal',
    Fast = 'Fast',
    Faster = 'Faster',
}

export enum BattleSC2MatchType {
    Custom = 'Custom',
    Unknown = '(Unknown)',
    Coop = 'Co-op',
    OneVersusOne = '1v1',
    TwoVersusTwo = '2v2',
    ThreeVersusThree = '3v3',
    FourVersusFour = '4v4',
    FreeForAll = 'FFA',
}

export interface BattleSC2MatchEntry {
    map: string;
    type: BattleSC2MatchType;
    decision: BattleSC2MatchDecision;
    speed: BattleSC2MatchSpeed;
    date: number;
}

export interface BattleSC2MatchHistory {
    matches: BattleSC2MatchEntry[];
}

function fixProfileId(data: any) {
    if (Array.isArray(data)) {
        data.forEach(x => {
            x.profileId = Number(x.profileId);
        });
    }
    else if (typeof data === 'object' && data.profileId) {
        data.profileId = Number(data.profileId);
    }
    return data;
}

class BattleSC2 extends BattleAPIBase {
    protected createAxios() {
        let customAxios = super.createAxios();
        Object.assign(customAxios.defaults, <AxiosRequestConfig>{
            baseURL: `${gatewayURL(this.mConfig.client.gateway.sc2, this.mConfig.client.region)}/sc2`,
        });
        return customAxios;
    }

    async getAccount(params: BattleSC2AccountParams, reqConfig: BattleAPIRequestConfig = {}) {
        return this.axios.get<BattleSC2ProfileBase[]>(`player/${params.accountId}`, Object.assign({
            transformResponse: [].concat(
                this.axios.defaults.transformResponse,
                fixProfileId
            ),
        }, reqConfig));
    }

    async getProfileSummary(params: BattleSC2ProfileParams) {
        return this.axios.get<BattleSC2ProfileFull>(`profile/${params.regionId}/${params.realmId}/${params.profileId}`);
    }

    async getProfileMeta(params: BattleSC2ProfileParams) {
        return this.axios.get<BattleSC2ProfileBase>(`metadata/profile/${params.regionId}/${params.realmId}/${params.profileId}`, {
            transformResponse: [].concat(
                this.axios.defaults.transformResponse,
                fixProfileId
            ),
        });
    }

    async getProfileMatchHistory(params: BattleSC2ProfileParams & { locale?: string }) {
        return this.axios.get<BattleSC2MatchHistory>(`legacy/profile/${params.regionId}/${params.realmId}/${params.profileId}/matches`, {
            params: {
                'locale': params?.locale ?? 'en_US',
            },
        });
    }
}


export class BattleAPI {
    protected battleTokenRefreshEvent: TypedEvent<BattleAuthResponse> = void 0;
    protected readonly _stats/* : {
        requestsSend: number;
    } */ = {
        requestsSentTotal: 0,
        requestsSentSucceed: 0,
        requestsSentFailed: 0,
    };

    public readonly oauth: BattleOAuth;
    public readonly sc2: BattleSC2;

    protected readonly throttle: <Argument extends readonly unknown[], ReturnValue>(function_: () => ReturnValue) => pThrottle.ThrottledFunction<Argument, ReturnValue>;

    constructor(clientConfig: BattleAPIClientConfig, networkConfig: BattleAPINetworkConfig = {}) {
        const modConfig: BattleAPIModuleConfig = {
            client: { ...clientConfig },
            network: { ...networkConfig },
        };

        const isWebGateway = modConfig.client.gateway?.sc2 === 'starcraft2.blizzard.com/en-us/api';

        this.throttle = pThrottle({
            limit: isWebGateway ? 2 : 30,
            interval: 2000,
            strict: true,
        });
        this.oauth = new BattleOAuth(modConfig);
        this.sc2 = new BattleSC2(modConfig);

        this.sc2.axios.interceptors.request.use(async (config: AxiosRequestConfig) => {
            this._stats.requestsSentTotal += 1;

            if (!isWebGateway && typeof this.sc2.axios.defaults.headers['Authorization'] === 'undefined') {
                const tokenInfo = await this.readOrRefreshToken();
                if (typeof tokenInfo !== undefined) {
                    this.sc2.axios.defaults.headers['Authorization'] = `Bearer ${tokenInfo.accessToken}`;
                }
            }

            // rate limiting & aborting
            const thProxy = this.throttle((async (config: AxiosRequestConfig) => config).bind(this, config));
            function thAbort(ev: Event) { thProxy.abort(); }
            try {
                // if (config.signal) config.signal.addEventListener('abort', thAbort, { once: true })
                return await thProxy();
            }
            catch (err) {
                if (typeof err === 'object' && err instanceof RetryAbortError) {
                    throw new AbortSignalError(err.message);
                }
            }
            finally {
                // if (config.signal) config.signal.removeEventListener('abort', thAbort);
            }
        }, (error => {
            if (isAxiosError(error)) {
                logger.warn('signal req[err]', error.config.signal);
            }
            throw error;
        }));

        this.sc2.axios.interceptors.response.use((response) => {
            this._stats.requestsSentSucceed += 1;

            const retryAttempt = (response.config as any).retryAttempt || 0;
            const url = [(response.config.baseURL || ''), '/', this.sc2.axios.getUri(response.config)].join('');
            logger.verbose(`bAPI received response clientName=${this.sc2.clientName} url=${url} status=${response.status} retry=${retryAttempt}`);
            return response;
        }, async (error) => {
            this._stats.requestsSentFailed += 1;

            if (isAxiosError(error)) {
                const url = [(error.config.baseURL || ''), '/', this.sc2.axios.getUri(error.config)].join('');

                // const isWebGateway = Boolean(error.config.baseURL?.startsWith(gatewayURL('starcraft2.blizzard.com/en-us/api')));

                if ((error.config as any).retryAttempt && (error.config as any).retryAttempt > (isWebGateway ? 7 : 4)) {
                    logger.warn(`bAPI exceeded retry limit clientName=${this.sc2.clientName} url=${url} errCode=${error?.code} status=${error?.response?.status}`);
                    throw error;
                }
                (error.config as any).retryAttempt = ((error.config as any).retryAttempt ?? 0) + 1;

                if (isWebGateway) {
                    if (error?.response?.status === 404) {
                        await sleep(500 * Math.pow((error.config as any).retryAttempt, 1.05));
                    }
                    else if (error?.code === 'ECONNRESET') {
                        await sleep(1000 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else {
                        throw error;
                    }
                }
                else {
                    if (error?.response?.status === 401) {
                        const accessToken = await this.refreshToken(true);
                        if (!accessToken) {
                            throw error;
                        }
                        error.config.headers['Authorization'] = this.sc2.axios.defaults.headers['Authorization'];
                    }
                    else if (error?.response?.status === 429) {
                        await sleep(1000 * Math.pow((error.config as any).retryAttempt, 1.15));
                    }
                    else if (error?.response?.status === 500 && (error.config as any).retryAttempt <= 2) {
                        await sleep(300 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else if (error?.response?.status === 502) {
                        await sleep(300 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else if (error?.response?.status === 503) {
                        await sleep(400 * Math.pow((error.config as any).retryAttempt, 1.3));
                    }
                    else if (error?.response?.status === 504) {
                        await sleep(300 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else if (error?.code === 'ECONNRESET' && (error.config as any).retryAttempt <= 2) {
                        await sleep(1000 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else if (error?.code === 'ECONNABORTED' && (error.config as any).retryAttempt <= 2) {
                        await sleep(1000 * Math.pow((error.config as any).retryAttempt, 1.1));
                    }
                    else {
                        throw error;
                    }
                }

                return this.sc2.axios.request(error.config);
            }
            else if (typeof error === 'object' && (error as Cancel)?.message === 'canceled') {
                throw new AbortSignalError((error as Cancel)?.message);
            }

            throw error;
        });
    }

    public get stats() {
        return { ...this._stats };
    }


    protected get tokenFilename(): string {
        return `data/config/.battle_token-${this.sc2.fullname}`;
    }

    protected async readOrRefreshToken() {
        if (this.battleTokenRefreshEvent) {
            return (new Promise<BattleAuthResponse>((resolve, reject) => {
                this.battleTokenRefreshEvent.once((ev) => { resolve(ev); });
            }));
        }
        else {
            this.battleTokenRefreshEvent = new TypedEvent();
        }

        let tokenInfo = await this.readToken();

        if (tokenInfo) {
            this.battleTokenRefreshEvent.emit(tokenInfo);
            this.battleTokenRefreshEvent = void 0;
        }
        else {
            const tempEvent = this.battleTokenRefreshEvent;
            this.battleTokenRefreshEvent = void 0;
            tokenInfo = await this.refreshToken(false);
            tempEvent.emit(tokenInfo);
        }

        return tokenInfo;
    }

    protected async refreshToken(expired: boolean = false): Promise<BattleAuthResponse | undefined> {
        if (this.battleTokenRefreshEvent) {
            return (new Promise((resolve, reject) => {
                this.battleTokenRefreshEvent.once((ev) => { resolve(ev); });
            }));
        }
        else {
            this.battleTokenRefreshEvent = new TypedEvent();
        }

        try {
            if (expired) {
                try {
                    await fs.remove(this.tokenFilename);
                }
                catch {}
                logger.verbose(`[bAPI] battle accessToken expired, clientName=${this.sc2.clientName}`);
            }

            logger.verbose(`[bAPI] Refreshing Battle token.. clientName=${this.sc2.clientName} clientId=${this.sc2.mConfig.client.clientId}`);
            const tokenInfo = (await this.oauth.acquireToken({ grantType: 'client_credentials' })).data;
            logger.verbose(`[bAPI] Refreshed Battle token, clientName=${this.sc2.clientName} clientId=${this.sc2.mConfig.client.clientId} accessToken=${tokenInfo.accessToken} expiresIn=${tokenInfo.expiresIn}`);

            this.sc2.axios.defaults.headers['Authorization'] = `Bearer ${tokenInfo.accessToken}`;

            await this.persistToken(tokenInfo);
            this.battleTokenRefreshEvent.emit(tokenInfo);

            return tokenInfo;
        }
        catch (err) {
            logger.error(`[bAPI] Failed to refresh token, clientName=${this.sc2.clientName}`, err);
            this.battleTokenRefreshEvent.emit(void 0);
        }
        finally {
            this.battleTokenRefreshEvent = void 0;
        }
    }

    protected async readToken(): Promise<BattleAuthResponse | undefined> {
        try {
            const diffMinutes = (Date.now() - (await fs.stat(this.tokenFilename)).mtime.getTime()) / (1000 * 3600);
            const tokenInfo: BattleAuthResponse = await fs.readJSON(this.tokenFilename, { encoding: 'utf8' });

            if (typeof tokenInfo !== 'object') {
                logger.warn(`[bAPI] token likely invalid, clientName=${this.sc2.clientName}`);
                await fs.remove(this.tokenFilename);
                return;
            }

            if ((diffMinutes - 3600) >= (tokenInfo?.expiresIn ?? (3600 * 24))) {
                logger.warn(`[bAPI] token likely expired, clientName=${this.sc2.clientName} diffMinutes=${diffMinutes}`);
                await fs.remove(this.tokenFilename);
                return;
            }

            return tokenInfo;
        }
        catch (err) {
            logger.warn(`[bAPI] Failed to read token, clientName=${this.sc2.clientName}`, err);
        }
    }

    protected async persistToken(tokenInfo: BattleAuthResponse) {
        await fs.writeJSON(this.tokenFilename, tokenInfo, { encoding: 'utf8' });
    }
}
