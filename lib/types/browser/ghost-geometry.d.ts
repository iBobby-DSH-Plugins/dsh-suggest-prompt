/**
 * Geometry for the suggestion ghost.
 *
 * The ghost renders into the composer's overlay slot (`[data-composer-overlay]`,
 * `position: absolute; inset: 0 0 auto`), so its containing block is the
 * composer CARD's padding box — not the editor. The editor is NOT at the card's
 * top edge: the card is a flex column with a `gap`, and the attachments row
 * (image chips) plus the accessory slot sit above it. A fixed `top` in the
 * stylesheet therefore lands ON the attachments row as soon as the composer
 * carries one, which is exactly the overlap this module removes.
 *
 * Instead of hard-coding offsets that drift with every composer tweak, the ghost
 * measures the editor's text origin and copies it. When the DOM cannot be
 * measured (jsdom, a detached tree, an editor that has not been laid out) the
 * stylesheet defaults apply.
 */
/** Offsets, in px, from the overlay anchor box to the editor's text origin. */
export interface GhostBox {
    readonly top: number;
    readonly left: number;
    readonly width: number;
}
/**
 * The composer card that hosts `anchor`.
 *
 * The card is addressed by its `[data-composer-card]` marker. Should a future
 * composer drop that marker, the same element is still identifiable structurally
 * — it is the nearest ancestor that also contains the editor scroll layer — so
 * the ghost keeps measuring instead of silently reverting to a stylesheet offset.
 * @param anchor - any node rendered into the composer overlay slot.
 * @returns the card element, or `null` when `anchor` is detached/not a composer.
 */
export declare function findComposerCard(anchor: Element | null): HTMLElement | null;
/**
 * Measure the composer editor's text origin, relative to the card's padding box
 * (the box the absolutely positioned overlay anchor fills).
 *
 * The editor's own computed padding is included, so the ghost tracks the first
 * glyph rather than the editor border box — and it keeps working when the
 * composer moves that padding between the scroll layer and the editable host.
 *
 * @param card - the composer card, or `null` when there is none.
 * @returns the measured box, or `undefined` when there is no layout to copy.
 */
export declare function measureGhostBox(card: HTMLElement | null): GhostBox | undefined;
/**
 * Value equality for measured boxes, so a re-measure that changed nothing does
 * not re-render the ghost.
 * @param a - previous box.
 * @param b - freshly measured box.
 * @returns true when both describe the same geometry.
 */
export declare function sameGhostBox(a: GhostBox | undefined, b: GhostBox | undefined): boolean;
