import {type JSX, Show} from "solid-js";

import type {AssetResolver} from "../assets.ts";
import {hasTierBadge, tierColorVar} from "../tiers.ts";
import {useUIEnv} from "./env.ts";

export interface TierBadgeProps {
    tier: number;
    /** Tooltip text, e.g. a translated "Tier 3". */
    title?: string;
    class?: string;
    /** Class of the number drawn on the blank badge (untiered and tier 0), e.g. a text color. */
    numberClass?: string;
    /** Defaults to the `UIEnvProvider`'s. */
    assets?: AssetResolver;
}

/**
 * The game's 1rem tier badge: the numbered badge on its tier color for tiers 1-10, else the blank
 * badge tinted to the page with the number (or "-" for untiered) drawn over it. Needs `colors.css`.
 */
export function TierBadge(props: TierBadgeProps): JSX.Element {
    const env = useUIEnv();
    const assets = () => props.assets ?? env.assets;
    const alt = () => `T${props.tier}`;

    return (
        <Show
            when={hasTierBadge(props.tier)}
            fallback={
                <span class={props.class} title={props.title} style={{position: "relative", display: "inline-block", "flex-shrink": 0}}>
                    <img
                        src={assets().tierBadgeContainer()}
                        alt={alt()}
                        style={{width: "1rem", height: "1rem", filter: "var(--bc-tier-badge-blank-filter)"}}
                    />
                    <span
                        class={props.numberClass}
                        style={{
                            position: "absolute",
                            top: "50%",
                            left: "50%",
                            transform: "translate(-50%, -50%)",
                            "font-size": "0.75rem",
                            "line-height": "1rem",
                            "user-select": "none",
                        }}
                    >
                        {props.tier === -1 ? "-" : props.tier}
                    </span>
                </span>
            }
        >
            <img
                class={props.class}
                src={assets().tierBadge(props.tier)}
                alt={alt()}
                title={props.title}
                style={{
                    display: "inline",
                    width: "1rem",
                    height: "1rem",
                    "flex-shrink": 0,
                    "background-color": tierColorVar(props.tier),
                    mask: `url('${assets().tierBadgeContainer()}') center/contain no-repeat`,
                }}
            />
        </Show>
    );
}
