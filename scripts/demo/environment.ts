export function required(name: string): string {
    const value = process.env[name];
    if (!value)
        throw new Error(`${name} is unset; scripts/demo/record.sh sets it`);
    return value;
}
