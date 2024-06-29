export const globalAbortController = new AbortController();

function onProcessSignal(signal: NodeJS.Signals) {
    process.removeListener('SIGINT', onProcessSignal);
    process.removeListener('SIGTERM', onProcessSignal);
    globalAbortController.abort(new Error(`received ${signal}`));
}

process.once('SIGINT', onProcessSignal);
process.once('SIGTERM', onProcessSignal);
