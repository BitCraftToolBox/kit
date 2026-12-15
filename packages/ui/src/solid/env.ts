import {createContext, useContext} from "solid-js";

import {type AssetResolver, createAssetResolver} from "../assets.ts";

/** What the components need from their app. Without a provider, assets come from the default CDN. */
export interface UIEnv {
    assets: AssetResolver;
}

const defaultEnv: UIEnv = {assets: createAssetResolver()};

export const UIEnvContext = createContext<UIEnv>(defaultEnv);

/** `<UIEnvProvider value={{assets}}>`; nest it to override for a subtree. */
export const UIEnvProvider = UIEnvContext.Provider;

export function useUIEnv(): UIEnv {
    return useContext(UIEnvContext);
}
