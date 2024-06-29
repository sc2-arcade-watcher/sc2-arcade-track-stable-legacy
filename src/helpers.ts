import * as util from 'util';
import * as childProc from 'child_process';
import * as orm from 'typeorm';
import { isPromise, logger } from './logger';
import { AxiosError } from 'axios';
import * as assert from 'node:assert';
import * as mysql2 from 'mysql2';

export const sleep = util.promisify(setTimeout);

export async function sleepUnless(ms: number, condCheck: () => boolean, inopts: { sleepInterval?: number } = {}) {
    return new Promise((resolve, reject) => {
        const opts: { sleepInterval: number } = Object.assign({
            sleepInterval: 100,
        }, inopts);
        let i = 0;
        // Type 'number' is not assignable to type 'Timeout'
        // (due to DOM typings in tsconfig)
        // @ts-ignore
        let tim: NodeJS.Timeout = setInterval(() => {
            ++i;
            if (!condCheck()) {
                logger.info(`sleep interval interrupted; curr=${(i * opts.sleepInterval)} target=${ms}`);
            }
            else if ((i * opts.sleepInterval) < ms) {
                return;
            }
            else {
            }
            clearInterval(tim);
            resolve(void 0);
        }, opts.sleepInterval);
    });
}

export interface Listener<T> {
    (event: T): any;
}

export interface Disposable {
    dispose(): void;
}

export class TypedEvent<T> {
    private listeners: Listener<T>[] = [];
    private listenersOncer: Listener<T>[] = [];

    on(listener: Listener<T>): Disposable {
        this.listeners.push(listener);
        return {
            dispose: () => this.off(listener)
        };
    }

    once(listener: Listener<T>): Disposable {
        this.listenersOncer.push(listener);
        return {
            dispose: () => {
                let callbackIndex = this.listenersOncer.indexOf(listener);
                if (callbackIndex > -1) this.listenersOncer.splice(callbackIndex, 1);
            }
        };
    }

    off(listener: Listener<T>) {
        let callbackIndex = this.listeners.indexOf(listener);
        if (callbackIndex > -1) this.listeners.splice(callbackIndex, 1);
    }

    emit(event: T) {
        this.listeners.forEach((listener) => listener(event));

        this.listenersOncer.forEach((listener) => listener(event));
        this.listenersOncer = [];
    }

    async emitAsync(event: T) {
        const ps: Promise<any>[] = [];
        this.listeners.forEach((listener) => {
            const x = listener(event);
            if (isPromise(x)) {
                ps.push(x);
            }
        });

        this.listenersOncer.forEach((listener) => listener(event));
        this.listenersOncer = [];

        if (ps.length) {
            await Promise.all(ps);
        }
    }

    pipe(te: TypedEvent<T>): Disposable {
        return this.on((e) => te.emit(e));
    }
}

export const execAsync = util.promisify(childProc.exec);

export interface SpawnWaitOptions {
    captureStdout?: boolean;
    captureStderr?: boolean;
    checkStatus?: boolean | ((code: number) => boolean);
}

export interface SpawnWaitResult<T> {
    proc: T;
    rcode: number | null;
    signal: NodeJS.Signals | null;
    stdout?: string;
    stderr?: string;
}

export function spawnWaitExit<T extends childProc.ChildProcess>(proc: T, opts: SpawnWaitOptions = {}): Promise<SpawnWaitResult<T>> {
    const stdout: string[] = [];
    const stderr: string[] = [];

    if (opts.captureStdout) {
        assert.ok(typeof proc.stdout !== 'undefined');
        proc.stdout!.on('data', buff => {
            if (buff instanceof Buffer) {
                stdout.push(buff.toString('utf8'));
            }
        });
    }
    if (opts.captureStderr) {
        assert.ok(typeof proc.stderr !== 'undefined');
        proc.stderr!.on('data', buff => {
            if (buff instanceof Buffer) {
                stderr.push(buff.toString('utf8'));
            }
        });
    }

    return new Promise((resolve, reject) => {
        proc.once('exit', async (code, signal) => {
            if (opts.captureStdout && !proc.stdout!.destroyed) {
                await new Promise(resolve => { proc.stdout!.once('close', resolve); });
            }

            const res: SpawnWaitResult<T> = {
                proc,
                rcode: code,
                signal,
                stdout: opts.captureStdout ? stdout.join('') : void 0,
                stderr: opts.captureStderr ? stderr.join('') : void 0,
            };

            let successful: boolean;
            if (typeof opts.checkStatus !== 'undefined') {
                if (typeof opts.checkStatus === 'boolean') {
                    successful = opts.checkStatus ? code === 0 : true;
                }
                else {
                    successful = opts.checkStatus(code);
                }
            }

            if (typeof successful === 'boolean' && successful === false) {
                const err = Object.assign(new Error(`unsuccessful proc status code=${code})`), res);
                reject(err);
            }
            else {
                resolve(res);
            }
        });
    });
}

export function setupProcessTerminator(handler: () => void) {
    function terminationProxy(sig: NodeJS.Signals) {
        logger.info(`${sig} received`);
        handler();
        process.once('SIGINT', function () {
            logger.error(`${sig} received for the second time, forcing shutdown..`);
            process.exit(1);
        });
    }

    process.once('SIGTERM', terminationProxy);
    process.once('SIGINT', terminationProxy);
}

// https://www.freedesktop.org/software/systemd/man/sd_notify.html
export type SystemdNotifyVariable = (
    'READY' | 'RELOADING' | 'STOPPING' | 'STATUS' | 'ERRNO' | 'BUSERROR' | 'MAINPID' | 'WATCHDOG' | 'WATCHDOG'
);

export async function systemdNotify(variable: SystemdNotifyVariable, value: string = '1') {
    logger.debug(`systemd-notify call ${variable}=${value}`);
    if (!process.env.NOTIFY_SOCKET) return;
    await execAsync(`systemd-notify ${variable}=${value}`);
}

let lastWatchdogCall = Date.now();
export async function systemdNotifyWatchdog(period: number) {
    const now = Date.now();
    if (now - lastWatchdogCall >= period) {
        lastWatchdogCall = now;
        await systemdNotify('WATCHDOG');
    }
}

/**
 * @deprecated use `systemdNotify`
 */
export async function systemdNotifyReady() {
    await systemdNotify('READY');
}

export function atob(value: string): string {
    return Buffer.from(value, 'base64').toString();
}

export function btoa(value: string): string {
    return Buffer.from(value).toString('base64');
}

export function deepCopy<T>(a: T): T {
    return JSON.parse(JSON.stringify(a));
}

export function getEnv(name: string, defValue?: string, opts?: { requireNonEmpty?: boolean }) {
    let value = process.env[name];

    if (typeof value !== 'undefined') {
        if (opts?.requireNonEmpty && value.length <= 0) {
            if (typeof defValue === 'undefined') {
                throw new Error(`expected env "${name}" to not be empty`);
            }
            else {
                value = defValue;
            }
        }
    }
    else {
        if (defValue) {
            value = defValue
        }
        else {
            throw new Error(`expected env "${name}" to be defined`);
        }
    }

    return value;
}

//
// axios stuff
//

export function isAxiosError(err: any): err is AxiosError {
    return (err as AxiosError)?.isAxiosError === true;
}

//
// ORM stuff
//

declare module 'typeorm' {
    export interface MysqlQueryError extends Omit<mysql2.QueryError, 'code'> {
        // https://github.com/sidorares/node-mysql2/blob/a14f35429445a4e42c2b1978426daee8b1e07a88/lib/constants/errors.js#L3
        code?: 'ER_DUP_ENTRY' | 'ER_LOCK_DEADLOCK';
    }
};

function isOrmQueryFailerError(err: Error | unknown): err is orm.QueryFailedError {
    return err instanceof orm.QueryFailedError;
}

export function isOrmError(err: Error | unknown): err is orm.MysqlQueryError {
    if (!isOrmQueryFailerError(err)) return;
    assert.ok(typeof (err as orm.MysqlQueryError).code === 'string');
    return true;
}

/** @deprecated */
export function isErrDuplicateEntry(err: Error | unknown) {
    if (!(err instanceof orm.QueryFailedError)) return;
    return (<any>err).code === 'ER_DUP_ENTRY';
}

/** @deprecated */
export function throwErrIfNotDuplicateEntry(err: Error | unknown) {
    if (isErrDuplicateEntry(err)) return;
    throw err;
}
