const collators = new Map<string, Intl.Collator>();

/** A cached `Intl.Collator` for sorting display text in `locale` (BCP-47); falls back to the runtime default for an invalid tag. */
export function collatorFor(locale: string): Intl.Collator {
    let collator = collators.get(locale);
    if (!collator) {
        try {
            collator = new Intl.Collator(locale);
        } catch {
            collator = new Intl.Collator();
        }
        collators.set(locale, collator);
    }
    return collator;
}
