export enum AppDataKind {
    config = 'config',
    lbstream = 'lbstream',
    logs = 'logs',
    tmp = 'tmp',
    public = 'public',
    publicDepot = 'public/depot',
    publicContent = 'public/content',
    publicBnet = 'public/bnet',
    publicMedia = 'public/media',
}

export type AppDataType = (
    'config' |
    'lbstream' |
    'logs' |
    'tmp' |
    'public' |
    'public/depot' |
    'public/content' |
    'public/bnet' |
    'public/media'
);

const appDataItems = Object.values(AppDataKind).filter((v) => isNaN(Number(v))).map(x => x as AppDataType);

function appDataDir(t: AppDataType) {
    return `${appDataRootDir}/${t}`;
}

export const appDataRootDir = `./data`;

export const appDataMap: ReadonlyMap<AppDataType, string> = (
    appDataItems.reduce<Map<AppDataType, string>>((prev, curr, idx, items) => prev.set(curr, appDataDir(curr)), new Map())
);
