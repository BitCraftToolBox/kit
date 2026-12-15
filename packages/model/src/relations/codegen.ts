/**
 * Emits `edges.generated.ts`: relgen's edges as typed extractors over the TS bindings' row shapes,
 * so the runtime graph never walks paths. The bindings type-check every extractor.
 *
 * Extractors emit every value as stored, 0 included: several tables have a real row at key 0
 * (`character_stat_desc` Maximum Health, `empire_rank_desc` Emperor, `biome_desc` Dev), and a 0 that
 * means "none" resolves to nothing in the graph. Only an enum source's `None` variant is skipped.
 */
import type {Edge} from "./relgen.ts";
import type {PathStep, SchemaModel} from "./schema.ts";

export interface CodegenOptions {
    /** Tables whose rows the graph can hold; edges from other tables are left out. */
    tables: (table: string) => boolean;
    /** Module specifier prefix of the generated table files (`@bctb/bindings/region/`). */
    bindings: string;
    /** First line(s) of the file. */
    header: string;
}

export function generateEdgesModule(schema: SchemaModel, edges: readonly Edge[], options: CodegenOptions): string {
    const selected = edges.filter(e => options.tables(e.source));
    const enumsUsed = new Set<string>();
    const sourceTables = new Set(selected.map(e => e.source));
    const targetTables = new Set<string>();
    for (const e of selected) for (const t of e.targets) if (options.tables(t.table)) targetTables.add(t.table);
    const rowTables = [...new Set([...sourceTables, ...targetTables])].sort();

    const lines: string[] = [];
    const typeName = (table: string) => `R_${table}`;

    const body: string[] = [];
    const emittedIds: string[] = [];
    for (const e of selected) {
        const code: string[] = [];
        let counter = 0;
        let parentExpr = "r";
        const fieldIndexes = e.steps.flatMap((s, i) => (s.kind === "field" ? [i] : []));
        const lastField = fieldIndexes[fieldIndexes.length - 1]!;
        const open: string[] = [];
        let expr = "r";
        let indent = "        ";
        const push = (s: string) => code.push(indent + s);
        e.steps.forEach((step: PathStep, i) => {
            if (i === lastField) parentExpr = expr;
            switch (step.kind) {
                case "field":
                    expr = `${expr}.${step.js}`;
                    break;
                case "array": {
                    const v = `a${counter++}`;
                    push(`for (const ${v} of ${expr}) {`);
                    open.push("}");
                    indent += "    ";
                    expr = v;
                    break;
                }
                case "option": {
                    const v = `o${counter++}`;
                    push(`const ${v} = ${expr};`);
                    push(`if (${v} !== undefined) {`);
                    open.push("}");
                    indent += "    ";
                    expr = v;
                    break;
                }
                case "variant": {
                    const v = `v${counter++}`;
                    push(`if (${expr}.tag === ${JSON.stringify(step.name)}) {`);
                    open.push("}");
                    indent += "    ";
                    push(`const ${v} = ${expr}.value;`);
                    expr = v;
                    break;
                }
            }
        });
        let value = expr;
        if (e.sourceEnum) {
            enumsUsed.add(e.sourceEnum);
            if (schema.enums.get(e.sourceEnum)?.includes("None")) {
                push(`if (${expr}.tag !== "None") {`);
                open.push("}");
                indent += "    ";
            }
            value = `ORDINAL_${e.sourceEnum}[${expr}.tag]!`;
        }
        const targets = e.targets.filter(t => options.tables(t.table));
        if (!targets.length) continue;
        if (e.discriminator) {
            const disc = `${parentExpr}.${e.discriminator.js}.tag`;
            const cases = targets.map(t => `${disc} === ${JSON.stringify(t.when)} ? ${JSON.stringify(t.table)}`).join(" : ");
            push(`const t = ${cases} : undefined;`);
            push(`if (t) emit(t, ${value});`);
        } else {
            for (const t of targets) push(`emit(${JSON.stringify(t.table)}, ${value});`);
        }
        while (open.length) {
            indent = indent.slice(4);
            push(open.pop()!);
        }
        emittedIds.push(e.id);
        body.push([
            `    {`,
            `        id: ${JSON.stringify(e.id)},`,
            `        source: ${JSON.stringify(e.source)},`,
            `        targets: ${JSON.stringify(targets.map(t => t.table))},`,
            `        role: ${JSON.stringify(e.role)},`,
            `        list: ${e.isList},`,
            `        refs(r: ${typeName(e.source)}, emit) {`,
            ...code.map(c => `    ${c}`),
            `        },`,
            `    } satisfies TypedEdge<${typeName(e.source)}>,`,
        ].join("\n"));
    }

    const keys: string[] = [];
    for (const table of rowTables) {
        const info = schema.tables.get(table)!;
        if (!info.primaryKey) continue;
        const leaf = info.leaves.find(l => l.path === info.primaryKey)!;
        const js = leaf.steps[0]!.kind === "field" ? leaf.steps[0]!.js : info.primaryKey;
        if (info.primaryKeyEnum) {
            enumsUsed.add(info.primaryKeyEnum);
            keys.push(`    ${table}: (r: ${typeName(table)}) => ORDINAL_${info.primaryKeyEnum}[r.${js}.tag]!,`);
        } else {
            keys.push(`    ${table}: (r: ${typeName(table)}) => r.${js},`);
        }
    }

    lines.push(options.header);
    const enums = [...enumsUsed].sort();
    lines.push(`import type {Infer} from "spacetimedb";`);
    if (enums.length) lines.push(`import {${enums.join(", ")}} from "${options.bindings}types";`);
    lines.push(`import {${enums.length ? "enumOrdinals, " : ""}type RelationEdge} from "./graph.ts";`);
    for (const t of rowTables) lines.push(`import type ${typeName(t)}Row from "${options.bindings}${t}_table";`);
    lines.push("");
    for (const t of rowTables) lines.push(`type ${typeName(t)} = Infer<typeof ${typeName(t)}Row>;`);
    lines.push(`type TypedEdge<R> = RelationEdge<EdgeId> & {refs(row: R, emit: (table: string, key: number | bigint) => void): void};`);
    lines.push("");
    for (const name of enums) lines.push(`const ORDINAL_${name} = enumOrdinals(${name});`);
    lines.push("");
    lines.push(`/** Every edge id below: \`table.path\`. */`);
    lines.push(`export type EdgeId =`);
    lines.push(...emittedIds.map((id, i) => `    | ${JSON.stringify(id)}${i === emittedIds.length - 1 ? ";" : ""}`));
    lines.push("");
    lines.push(`/** Tables the edges below connect. */`);
    lines.push(`export type EdgeTable = ${rowTables.map(t => JSON.stringify(t)).join(" | ")};`);
    lines.push("");
    lines.push(`/** Primary key of each table above that has one, as edges emit it (enum keys by ordinal). */`);
    lines.push(`export const TABLE_KEYS = {`);
    lines.push(...keys);
    lines.push(`} as const;`);
    lines.push("");
    lines.push(`export const EDGES: readonly RelationEdge<EdgeId>[] = [`);
    lines.push(...body);
    lines.push(`];`);
    lines.push("");
    return lines.join("\n");
}
