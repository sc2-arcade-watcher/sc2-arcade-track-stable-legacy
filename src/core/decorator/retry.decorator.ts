import pRetry from '@fullstax/p-retry';
import type { Options as RetryOptions } from '@fullstax/p-retry';

const globalAbortController = new AbortController();

export function retry(options?: RetryOptions) {
    return function (target: any, propertyKey: string, descriptor: PropertyDescriptor) {
        const fn = <Function>descriptor.value;

        descriptor.value = function(this: any, ...args: any[]) {
            return pRetry(input => fn.apply(this, args), Object.assign(<RetryOptions>{
                signal: globalAbortController.signal,
            }, options));
        };
    };
}

process.once('SIGINT', (signal) => {
    globalAbortController.abort(new Error(`received SIGINT`));
});
