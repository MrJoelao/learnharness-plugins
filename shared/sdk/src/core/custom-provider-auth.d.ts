/** Private custom credential authorization; no credential-derived public value. */
import { type CustomProviderSettings } from "./settings.ts";
export declare const CUSTOM_AUTH_BINDING = "__learnharness_custom_provider_binding";
export interface CustomAuthBinding {
    version: 1;
    id: string;
    baseUrl?: string;
    authMode: "apiKey" | "keyless" | "disabled";
    /** A shadowed file key keeps its own destination when an env key moves. */
    fileKeyBaseUrl?: string;
}
export declare function parseCustomAuthBinding(value: unknown): CustomAuthBinding | undefined;
export declare function customBindingMatches(cp: CustomProviderSettings | undefined, binding: CustomAuthBinding | undefined): boolean;
