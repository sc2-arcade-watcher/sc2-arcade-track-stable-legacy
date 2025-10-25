import * as util from 'util';
import * as path from 'path';
import * as fs from 'fs-extra';
import * as os from 'os';
import { spawn } from 'child_process';
import axios, { AxiosInstance, AxiosRequestConfig, AxiosResponse } from 'axios';
import { execAsync, spawnWaitExit, SpawnWaitResult, isAxiosError, sleep } from './helpers';
import { logger } from './logger';
import { retry } from '@app/core/decorator';

export class NestedHashDir {
    constructor (
        public readonly rootPath: string,
        public readonly depthLevel: number = 2
    ) {
    }

    pathTo(name: string) {
        const ext = path.extname(name);
        const base = path.basename(name, ext);

        if (base.length < 2 * this.depthLevel) {
            return path.join(this.rootPath, base + ext);
        }

        const subdirs = [];
        for (let i = 0; i < this.depthLevel; i++) {
            subdirs.push(base.substring(i * this.depthLevel, (i + 1) * this.depthLevel));
        }

        return path.join(this.rootPath, ...subdirs, base + ext);
    }

    async ensurePathTo(name: string) {
        const result = this.pathTo(name);
        await fs.ensureDir(path.dirname(result));
        return result;
    }
}

function getDepotURL(region: string, filename?: string) {
    if (region.toLowerCase() === 'cn') {
        return `https://${region.toLowerCase()}-s2-depot.necdn.leihuo.netease.com/${filename ?? ''}`;
    }
    else {
        return `https://${region.toLowerCase()}-s2-depot.classic.blizzard.com/${filename ?? ''}`;
    }
}

export class BattleDepot {
    readonly ndir: NestedHashDir;

    constructor (rootPath: string, depthLevel: number = 2) {
        this.ndir = new NestedHashDir(rootPath, depthLevel);
    }

    protected async download(region: string, filename: string, targetFilename: string) {
        await fs.ensureDir(path.dirname(targetFilename));
        const wgetProc = spawn('wget', [
            '-q',
            '-O', targetFilename,
            getDepotURL(region, filename),
        ]);
        const result = await spawnWaitExit(wgetProc);
        if (result.rcode !== 0) {
            throw new Error(`Failed to download "${filename}" rcode=${result.rcode}`);
        }
    }

    @retry({
        shouldRetry: error => isAxiosError(error),
        retries: 4,
        minTimeout: 3000,
    })
    protected async readFromRemote(region: string, filename: string) {
        return (await axios.get(getDepotURL(region, filename), {
            responseType: 'text',
            timeout: 60000,
        })).data as string;
    }

    async retrieveHead(region: string, filename: string) {
        return axios.head(getDepotURL(region, filename), {
            timeout: 60000,
        });
    }

    async getPathOrRetrieve(region: string, filename: string) {
        const targetFilename = this.ndir.pathTo(filename);

        if (!(await fs.pathExists(targetFilename))) {
            const tmpFilename = path.join(os.tmpdir(), `${filename}.${Math.floor(Math.random() * 0x7FFFFFFF).toString(16)}`);
            await this.download(region, filename, tmpFilename);
            await fs.move(tmpFilename, targetFilename, { overwrite: true });
        }

        return targetFilename;
    }

    async readFile(region: string, filename: string) {
        const targetFilename = this.ndir.pathTo(filename);

        if ((await fs.pathExists(targetFilename))) {
            return fs.readFile(targetFilename, { encoding: 'utf8' });
        }

        return this.readFromRemote(region, filename);
    }
}

export interface ImagickConvertOptions {
}

const mimeToExt = {
    'image/x-tga': 'tga',
};

export async function convertImage(src: string, dst: string, opts: {
    identifySrc?: boolean,
    convertArgs?: string[],
} = {}) {
    let srcFormat: string | undefined = void 0;

    if (opts?.identifySrc) {
        const identifyProc = spawn('identify', [
            '-format', '%m',
            src,
        ]);
        const identifyResult = await spawnWaitExit(identifyProc, { captureStdout: true, captureStderr: true, });

        let fileProc: typeof identifyProc;
        let fileProcResult: typeof identifyResult;

        if (identifyResult.rcode === 0) {
            srcFormat = identifyResult.stdout!.toLowerCase();
            logger.debug(`identifyResult src=${src} format=${srcFormat}`);
        }
        else {
            fileProc = spawn('file', [
                '-b',
                '--mime-type',
                src,
            ]);
            fileProcResult = await spawnWaitExit(fileProc, { captureStdout: true, captureStderr: true, });

            if (fileProcResult.rcode === 0) {
                const srcMime = fileProcResult.stdout!.toLowerCase().trim();
                srcFormat = mimeToExt[srcMime]
                if (!srcFormat) {
                    logger.warn(`Unknown mime-type "${srcMime}" of "${src}"`);
                }
                else {
                    logger.debug(`fileProcResult src=${src} mime=${mimeToExt}`);
                }
            }
        }

        if (!srcFormat) {
            logger.warn(`Failed to identify image "${src}"`);
            srcFormat = 'tga';
        }
    }

    await fs.ensureDir(path.dirname(dst));

    let copts = [];
    copts.push(srcFormat ? `${srcFormat}:${src}` : src);
    copts.push(...(opts?.convertArgs ? [...opts.convertArgs] : [...'-strip']));
    copts.push(dst);
    logger.debug(`convert img`, copts)
    const convertProc = spawn('convert', copts, {
    });

    const convertResult = await spawnWaitExit(convertProc, { });
    if (convertResult.rcode !== 0) {
        throw new Error(`Failed to convert image "${src}" srcFormat=${srcFormat} rcode=${convertResult.rcode}`);
    }
}
