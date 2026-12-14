/** Where static files come from. `file` is a path relative to the source's base, e.g. `item_desc.bsatn`. */
export interface DataSource {
    bytes(file: string): Promise<Uint8Array>;
    text(file: string): Promise<string>;
}

export interface HttpSourceOptions {
    /** Appended as `?v=<version>` so the files can be served with immutable caching. */
    version?: string;
    fetch?: typeof fetch;
}

/**
 * Reads files over HTTP from `base` (no trailing slash). Cloudflare Workers have no ambient origin,
 * so server-side code must pass an absolute base; a function is called on every read, for a base
 * that is only known once a request arrives.
 */
export function httpSource(base: string | (() => string), options: HttpSourceOptions = {}): DataSource {
    const query = options.version ? `?v=${encodeURIComponent(options.version)}` : "";
    const get = async (file: string): Promise<Response> => {
        const url = `${typeof base === "function" ? base() : base}/${file}${query}`;
        const response = await (options.fetch ?? fetch)(url);
        if (!response.ok) {
            throw new Error(`[static-data] ${url}: ${response.status} ${await response.text().catch(() => "")}`.trimEnd());
        }
        return response;
    };
    return {
        bytes: async file => new Uint8Array(await (await get(file)).arrayBuffer()),
        text: async file => (await get(file)).text(),
    };
}
