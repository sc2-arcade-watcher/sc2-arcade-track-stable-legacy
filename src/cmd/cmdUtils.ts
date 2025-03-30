const reRange = /^(\d+)-(\d+)$/;

export function commaListOrRange(value: string): number[] {
    const m = value.match(reRange);
    if (m) {
        const start = Number(m[1]);
        const length = Number(m[2]) - start + 1;
        return Array.from({ length }, (_, i) => start + i);
    }
    else {
        return value.split(',').map(Number);
    }
}
