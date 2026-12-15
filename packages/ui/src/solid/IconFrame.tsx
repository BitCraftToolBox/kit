import {type ComponentProps, createSignal, type JSX, splitProps} from "solid-js";

import {boxStyle, type IconShape, type IconSize, shapeSize} from "../shapes.ts";
import {tierColorVar} from "../tiers.ts";

export type IconFrameProps = Omit<ComponentProps<"div">, "children" | "style"> & {
    /** Sprite URL (`assets.sprite(path, quantity)`). */
    sprite: string;
    /** Frame URL (`assets.frame(shape, rarity, theme)`). */
    frame: string;
    shape: IconShape;
    /** Default `small`. */
    size?: IconSize;
    /** Background color behind the sprite; none when omitted. */
    tier?: number;
    /** Alt text of the sprite. */
    alt: string;
    /** Shown instead of a sprite that fails to load. */
    fallbackSprite?: string;
    /** Called when the sprite (not the fallback) fails to load. */
    onSpriteError?: () => void;
    style?: JSX.CSSProperties;
};

/**
 * A game-styled icon: the sprite on its tier color, inside the rarity frame, sized from `SHAPES`.
 * Head-only: links, tooltips and labels are the app's. Tier colors need `colors.css`.
 */
export function IconFrame(props: IconFrameProps): JSX.Element {
    const [local, others] = splitProps(props, ["sprite", "frame", "shape", "size", "tier", "alt", "fallbackSprite", "onSpriteError", "style"]);
    const box = () => shapeSize(local.shape, local.size ?? "small");
    const [failed, setFailed] = createSignal<string>();
    const src = () => (failed() === local.sprite && local.fallbackSprite) || local.sprite;

    return (
        <div
            data-shape={local.shape}
            style={{position: "relative", overflow: "hidden", ...boxStyle(box().container), ...local.style}}
            {...others}
        >
            <img
                src={src()}
                alt={local.alt}
                style={{
                    position: "absolute",
                    top: "50%",
                    left: "50%",
                    transform: "translate(-50%, -50%)",
                    "object-fit": "contain",
                    ...boxStyle(box().sprite),
                    "background-color": local.tier === undefined ? undefined : tierColorVar(local.tier),
                }}
                onError={() => {
                    if (failed() === local.sprite) return;
                    setFailed(local.sprite);
                    local.onSpriteError?.();
                }}
            />
            <img
                src={local.frame}
                alt=""
                aria-hidden="true"
                style={{position: "absolute", inset: "0", width: "100%", height: "100%", "object-fit": "fill", "pointer-events": "none"}}
            />
        </div>
    );
}
