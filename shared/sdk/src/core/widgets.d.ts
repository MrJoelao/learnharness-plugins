/**
 * Inline widgets — the spec boundary and the widget identity. Pure and shared
 * by server and client (record shapes: contracts/chat.ts).
 */
import { z } from "zod";
import type { WidgetId } from "./contracts/chat.ts";
/** Size and count limits, enforced where data enters (UTF-8 bytes). */
export declare const MAX_WIDGET_SPEC_BYTES: number;
export declare const MAX_WIDGET_HTML_BYTES: number;
/** Longest error string stored or sent to the builder. */
export declare const MAX_WIDGET_ERROR_LENGTH = 2000;
/** Widget fences built per assistant message; later ones fail. */
export declare const MAX_WIDGETS_PER_MESSAGE = 6;
/** Learner retries per widget. */
export declare const MAX_WIDGET_RETRIES = 5;
/** Place the self-contained document's policy before generated resources,
 * preserving standards mode and the explicit head in ordinary documents. */
export declare function withWidgetContentPolicy(html: string): string;
export declare function utf8Bytes(text: string): number;
/** The JSON inside a ```widget-spec fence. Unknown keys are dropped. */
declare const widgetSpecSchema: z.ZodObject<{
    title: z.ZodString;
    description: z.ZodString;
    type: z.ZodOptional<z.ZodEnum<{
        graph_stepper: "graph_stepper";
        diagram: "diagram";
        chart: "chart";
        simulation: "simulation";
        other: "other";
    }>>;
    steps: z.ZodOptional<z.ZodArray<z.ZodObject<{
        title: z.ZodString;
        state: z.ZodOptional<z.ZodUnknown>;
    }, z.core.$strip>>>;
    controls: z.ZodOptional<z.ZodArray<z.ZodString>>;
    interactions: z.ZodOptional<z.ZodArray<z.ZodString>>;
    answerFormat: z.ZodOptional<z.ZodString>;
}, z.core.$strip>;
export type WidgetSpec = z.infer<typeof widgetSpecSchema>;
export type WidgetSpecResult = {
    ok: true;
    spec: WidgetSpec;
} | {
    ok: false;
    error: string;
};
export declare function parseWidgetSpec(text: string): WidgetSpecResult;
export declare function isWidgetId(value: string): value is WidgetId;
declare const widgetPreviewSchema: z.ZodObject<{
    html: z.ZodString;
    builtAt: z.ZodString;
}, z.core.$strip>;
export type WidgetPreview = z.infer<typeof widgetPreviewSchema>;
/** The widget endpoint can include a live preview alongside the stored build state. */
export declare const widgetViewRecordSchema: z.ZodDiscriminatedUnion<[z.ZodObject<{
    status: z.ZodLiteral<"building">;
    attempt: z.ZodNumber;
    startedAt: z.ZodString;
    preview: z.ZodOptional<z.ZodObject<{
        html: z.ZodString;
        builtAt: z.ZodString;
    }, z.core.$strip>>;
    id: z.ZodCustom<WidgetId, WidgetId>;
    specText: z.ZodString;
    retries: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>, z.ZodObject<{
    status: z.ZodLiteral<"ready">;
    html: z.ZodString;
    builtAt: z.ZodString;
    repairs: z.ZodNumber;
    id: z.ZodCustom<WidgetId, WidgetId>;
    specText: z.ZodString;
    retries: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>, z.ZodObject<{
    status: z.ZodLiteral<"failed">;
    error: z.ZodString;
    kind: z.ZodEnum<{
        invalid_spec: "invalid_spec";
        build: "build";
        runtime: "runtime";
    }>;
    failedAt: z.ZodString;
    id: z.ZodCustom<WidgetId, WidgetId>;
    specText: z.ZodString;
    retries: z.ZodOptional<z.ZodNumber>;
}, z.core.$strip>], "status">;
export type WidgetViewRecord = z.infer<typeof widgetViewRecordSchema>;
/** Stable identity of one widget fence, equal on server and client, during
 * the stream and after persist. `messageTimestamp` is the assistant message's
 * pi `timestamp`: streaming messages have no record id yet (persistTurn stamps
 * it later). `index` is the message-wide ordinal of messageWidgetFences.
 * Needs WebCrypto (Node, or a browser secure context such as localhost). */
export declare function widgetId(source: {
    chatId: string;
    messageTimestamp: number;
    index: number;
    specText: string;
}): Promise<WidgetId>;
/** The identity of the widget a `widget_check` call carries: source-derived
 * from the call alone (docs/tool-content-recovery.md), so it is the same on
 * server and client, live and replayed, and a retry never changes it. */
export declare function widgetCheckId(source: {
    chatId: string;
    toolCallId: string;
}): Promise<WidgetId>;
/** The spec text a `widget_check` call builds from: its widget plus the answer format. */
export declare function widgetCheckSpecText(input: {
    widget: object;
    answerFormat: string;
}): string;
export {};
