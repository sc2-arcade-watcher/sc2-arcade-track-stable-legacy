import * as events from 'node:events';

export const globalAbortController = new AbortController();
events.setMaxListeners(200, globalAbortController.signal);

function onProcessSignal(signal: NodeJS.Signals) {
    process.removeListener('SIGINT', onProcessSignal);
    process.removeListener('SIGTERM', onProcessSignal);
    globalAbortController.abort(new Error(`received ${signal}`));
}

process.once('SIGINT', onProcessSignal);
process.once('SIGTERM', onProcessSignal);
