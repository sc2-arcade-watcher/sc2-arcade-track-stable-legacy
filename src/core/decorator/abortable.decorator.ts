import { globalAbortController } from '@app/core/appContext';

export class AbortSignalError extends Error {
	// constructor() {
	// 	super();
	// }
}

export interface IAbortHandler {
    readonly abortSignal: AbortSignal;
    // abort(reason?: any): void;
}

type Constructor = { new (...args: any[]): any };

export function Abortable(opts: {
    abortCtrl?: AbortController
} = {}) {
    return function<T extends Constructor>(ctor: T, ...args: any[]) {
        Object.assign(ctor.prototype, {
            abortSignal: (opts.abortCtrl ?? globalAbortController).signal,
        })
        const cls = class extends ctor {
            // abortSignal = (opts.abortCtrl ?? globalAbortController).signal;
        };
        return cls;
    };
}
// export function Abortable<T extends Constructor>(ctor: T);
