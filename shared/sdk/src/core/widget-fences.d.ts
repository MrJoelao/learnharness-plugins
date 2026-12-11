export interface WidgetFence {
    kind: "widget";
    index: number;
    /** The fence body without fence lines; partial while `closed` is false. */
    specText: string;
    closed: boolean;
}
export type WidgetSegment = {
    kind: "markdown";
    text: string;
} | WidgetFence;
export declare function parseWidgetSegments(text: string): WidgetSegment[];
/** The text with each widget fence's ordinal stamped on its opener line. A
 * markdown renderer that parses block by block hands it back as that code
 * block's meta (widgetFenceIndex), so identical specs stay distinct. */
export declare function numberWidgetFences(text: string): string;
/** The ordinal numberWidgetFences stamped, or null for any other meta. */
export declare function widgetFenceIndex(meta: string): number | null;
export declare function closedWidgetFences(text: string): WidgetFence[];
/** Every widget fence of one assistant message's content, indexed message-wide. */
export declare function messageWidgetFences(content: unknown): WidgetFence[];
