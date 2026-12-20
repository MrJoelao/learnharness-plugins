/**
 * The answer a widget reports to its host (`widget-answer` bridge message)
 * and how a `widget_check` answer is graded. Pure: the iframe is untrusted,
 * so every message is validated here before it becomes the learner's answer.
 */
import type { JsonValue } from "./plugin-questions.ts";
export declare const MAX_WIDGET_ANSWER_BYTES: number;
export declare const MAX_WIDGET_ANSWER_SUMMARY = 300;
export declare const MAX_WIDGET_ANSWER_ARRAY = 200;
export declare const MAX_WIDGET_ANSWER_DEPTH = 8;
/** What the widget currently holds as its answer; `summary` is what the learner reads. */
export interface WidgetAnswer {
    value: JsonValue;
    summary: string;
}
/** A value a widget may report or a check may expect, within the answer limits. */
export declare const isJsonValue: (value: unknown) => value is JsonValue;
/**
 * Fold one posted message into the widget's current answer. A `widget-answer`
 * with a null value means "not ready" and clears it, and so does an invalid one
 * (non-JSON, too large or deep, a bad summary): the widget shows an answer the
 * host cannot send, so none is sendable. Other message types are ignored.
 */
export declare function reduceWidgetAnswer(state: WidgetAnswer | null, data: unknown): WidgetAnswer | null;
/** The submitted value as compact JSON, cut to `max` characters, so a summary that says nothing does not lose the answer. */
export declare function widgetValueText(value: JsonValue, max?: number): string;
/** Deep equality of two JSON values; object key order does not matter. */
export declare function jsonEqual(a: JsonValue, b: JsonValue): boolean;
