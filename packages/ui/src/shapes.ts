/** Icon frame shapes: `tall` for items, abilities and combat actions, `wide` for cargo, `square` for buildings, resources, creatures and the like. */
export type IconShape = "tall" | "wide" | "square";

export type IconSize = "large" | "small";

export interface Box {
    readonly width: number;
    readonly height: number;
}

export interface ShapeSize {
    /** The whole icon, frame included. */
    readonly container: Box;
    /** The sprite and its tier background, centered in the container; the frame's cutout reveals it. */
    readonly sprite: Box;
}

export interface ShapeInfo {
    /** Frame file name prefix (`<frame>-<rarity slug>-<light|dark>.webp` under `UI/Frames`). */
    readonly frame: string;
    readonly large: ShapeSize;
    readonly small: ShapeSize;
}

/**
 * Icon sizes in CSS pixels. Containers are a little smaller than the game's own (item 108x136,
 * cargo 208x128, square 130x130 at large size), which closes the gaps the game leaves between frame
 * and sprite.
 */
export const SHAPES: Readonly<Record<IconShape, ShapeInfo>> = {
    tall: {
        frame: "item-frame",
        large: {container: {width: 88, height: 116}, sprite: {width: 78, height: 104}},
        small: {container: {width: 44, height: 58}, sprite: {width: 38, height: 52}},
    },
    wide: {
        frame: "cargo-frame",
        large: {container: {width: 200, height: 120}, sprite: {width: 184, height: 104}},
        small: {container: {width: 100, height: 60}, sprite: {width: 97, height: 52}},
    },
    square: {
        frame: "creaturebuildingresource-frame",
        large: {container: {width: 130, height: 130}, sprite: {width: 120, height: 120}},
        small: {container: {width: 65, height: 65}, sprite: {width: 60, height: 60}},
    },
};

export function shapeSize(shape: IconShape, size: IconSize): ShapeSize {
    return SHAPES[shape][size];
}

/** `{width: "88px", height: "116px"}`, for a Solid or DOM `style`. */
export function boxStyle(box: Box): {width: string; height: string} {
    return {width: `${box.width}px`, height: `${box.height}px`};
}
