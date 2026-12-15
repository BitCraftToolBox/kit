/**
 * Item lists as edges: opening an item with an `item_list_id` rolls its list at once, so whatever
 * produces or rewards that item effectively produces the list's contents.
 */
import type {EdgeId} from "./edges.generated.ts";
import type {Key, Ref, RelationGraph} from "./graph.ts";

// Typed so a renamed or dropped edge fails the typecheck instead of silently finding no containers.
const LIST_CONTENTS = "item_list_desc.possibilities.items.item_id" satisfies EdgeId;
const ITEM_LIST = "item_desc.item_list_id" satisfies EdgeId;

/**
 * Items whose item list contains `ref` (an `item_desc` or `cargo_desc` ref), following lists of
 * list items to any depth, nearest first. Needs `item_list_desc` and `item_desc` loaded.
 */
export function itemListContainers(g: RelationGraph<any>, ref: Ref): Ref[] {
    const id = (r: Ref) => `${r.table}\u0000${String(r.key as Key)}`;
    const seen = new Set([id(ref)]);
    const out: Ref[] = [];
    let frontier = [ref];
    while (frontier.length) {
        const next: Ref[] = [];
        for (const r of frontier) {
            for (const item of g.follow(r, [{in: LIST_CONTENTS}, {in: ITEM_LIST}])) {
                const container = g.refOf(item.table, item.row);
                if (!container || seen.has(id(container))) continue;
                seen.add(id(container));
                out.push(container);
                next.push(container);
            }
        }
        frontier = next;
    }
    return out;
}

/** `ref` and every item whose item list contains it: what to query when asking what produces `ref`. */
export function withItemListContainers(g: RelationGraph<any>, ref: Ref): Ref[] {
    return [ref, ...itemListContainers(g, ref)];
}
