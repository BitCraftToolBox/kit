/**
 * The logger this package writes to. Structural: an app passes its own leveled logger, and
 * anything with these five methods fits.
 */
export interface Logger {
    debug(message: string, fields?: Record<string, unknown>): void;
    info(message: string, fields?: Record<string, unknown>): void;
    warn(message: string, fields?: Record<string, unknown>): void;
    error(message: string, fields?: Record<string, unknown>): void;
    /** A child logger scoped under this one. The supervisor calls it with the connection label. */
    child(name: string): Logger;
}

/** Discards everything. The default where a logger is optional. */
export const silentLogger: Logger = {debug() {}, info() {}, warn() {}, error() {}, child: () => silentLogger};
