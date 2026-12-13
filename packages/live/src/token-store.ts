/**
 * Where a connection keeps the token the server issued, so a restarted process reconnects as the
 * same identity. Tokens are credentials: implementations must never log them.
 *
 * `createFileTokenStore` (in `@bctb/live/node`) is the one for long-running Node processes.
 */
export interface TokenStore {
    read(key: string): string | undefined;
    write(key: string, token: string): void;
}

/** Keeps tokens for the life of the process only. For tests and one-off scripts. */
export function createMemoryTokenStore(): TokenStore {
    const tokens = new Map<string, string>();
    return {
        read: key => tokens.get(key),
        write: (key, token) => {
            tokens.set(key, token);
        },
    };
}
