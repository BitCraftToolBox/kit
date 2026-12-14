/**
 * Messages between tabs (`@bctb/live/remote`) and the connection host (`@bctb/live/worker`).
 * Rows travel as BSATN, one buffer per batch, encoded and decoded with the table's row type, so
 * `Identity`, `Timestamp` and the like arrive as real instances.
 */
import type {LiveStatus} from "./registry.ts";
import type {RowBlock} from "./tables.ts";

/** A resource spec with its queries reduced to SQL. */
export interface WireSpec {
    key: string;
    tables: {table: string; query: string}[];
}

export type TabMessage =
    | {t: "hold"; id: number; server: string; token?: string}
    | {t: "request"; id: number; server: string; spec: WireSpec; token?: string}
    | {t: "listen"; id: number; server: string; table: string}
    /** Ends a hold, request (with grace) or listen. */
    | {t: "release"; id: number}
    /** Ends a request and drops its resource at once if no one else holds it. */
    | {t: "dispose"; id: number}
    | {t: "open" | "close" | "reconnect" | "clearToken"; server: string}
    | {t: "primeToken"; server: string; token: string}
    /** Keeps the tab's claims alive; a tab silent for longer than the host's timeout loses them until it rejoins. */
    | {t: "ping"}
    /** The tab is going away (or into the back/forward cache): release everything it claimed. */
    | {t: "bye"};

export type HostMessage =
    /** Sent once per port when the host starts serving it. */
    | {t: "hello"}
    /** The host dropped this tab's claims after it went silent: re-send every claim still in force. */
    | {t: "rejoin"}
    | {t: "state"; server: string; status: LiveStatus; error: string | null; identity: string | null}
    /** A token the host stored (`token`) or forgot (`null`) under `key`; tabs mirror it into their own store. */
    | {t: "token"; key: string; token: string | null}
    | {t: "reset"; id: number; rows: RowBlock}
    /** `before` and `after` hold the updates' old and new rows, pairwise. */
    | {t: "batch"; id: number; inserts: RowBlock; deletes: RowBlock; before: RowBlock; after: RowBlock}
    | {t: "ready"; id: number; ready: boolean}
    | {t: "change"; id: number}
    | {t: "disposed"; id: number};

/** The slice of `MessagePort` both sides use. */
export interface PortLike {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    addEventListener(type: "message", listener: (event: {data: any}) => void): void;
    start?(): void;
    close?(): void;
}

export function toSql(query: string | {toSql(): string}): string {
    return typeof query === "string" ? query : query.toSql();
}
