/**
 * Where a connection keeps the token the server issued, so a restarted process (or a reloaded
 * page) reconnects as the same identity. Tokens are credentials: implementations must never log them.
 *
 * `createFileTokenStore` (in `@bctb/live/node`) is the one for long-running Node processes,
 * `createLocalStorageTokenStore` the one for browser tabs.
 */
export interface TokenStore {
    read(key: string): string | undefined;
    write(key: string, token: string): void;
    clear(key: string): void;
}

/** Keeps tokens for the life of the process only. For tests, one-off scripts and workers fed by tabs. */
export function createMemoryTokenStore(): TokenStore {
    const tokens = new Map<string, string>();
    return {
        read: key => tokens.get(key),
        write: (key, token) => {
            tokens.set(key, token);
        },
        clear: key => {
            tokens.delete(key);
        },
    };
}

/**
 * Tokens in `localStorage`. Never throws: `localStorage` itself throws when storage is disabled
 * (Safari private mode, blocked cookies), so reads then return `undefined` and writes are dropped.
 * A lost token only costs a fresh identity.
 */
export function createLocalStorageTokenStore(): TokenStore {
    return {
        read(key) {
            try {
                return localStorage.getItem(key) ?? undefined;
            } catch {
                return undefined;
            }
        },
        write(key, token) {
            try {
                localStorage.setItem(key, token);
            } catch {
                // Not fatal: the next connect gets a fresh identity.
            }
        },
        clear(key) {
            try {
                localStorage.removeItem(key);
            } catch {
                // Not fatal: a stale token is retried once more and dropped again.
            }
        },
    };
}
