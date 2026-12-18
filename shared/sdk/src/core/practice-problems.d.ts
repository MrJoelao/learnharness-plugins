/** The native common practice pose fields, shared unchanged by plugin poses. */
import { Type, type Static } from "typebox";
export declare const practiceProblemInputSchema: Type.TObject<{
    statement: Type.TString;
    mode: Type.TUnion<[Type.TLiteral<"recall">, Type.TLiteral<"discrimination">, Type.TLiteral<"composition">]>;
    target: Type.TOptional<Type.TArray<Type.TString>>;
    modelSolution: Type.TString;
}>;
/** The native `problem` call: the common fields plus an optional widget the learner answers by interacting with.
 *  Plugin poses keep the common schema (no widget). */
export declare const nativeProblemInputSchema: Type.TObject<{
    widget: Type.TOptional<Type.TObject<{
        title: Type.TString;
        description: Type.TString;
        type: Type.TOptional<Type.TString>;
        steps: Type.TOptional<Type.TArray<Type.TObject<{
            title: Type.TString;
            state: Type.TOptional<Type.TUnknown>;
        }>>>;
        controls: Type.TOptional<Type.TArray<Type.TString>>;
        interactions: Type.TOptional<Type.TArray<Type.TString>>;
    }>>;
    answerFormat: Type.TOptional<Type.TString>;
    statement: Type.TString;
    mode: Type.TUnion<[Type.TLiteral<"recall">, Type.TLiteral<"discrimination">, Type.TLiteral<"composition">]>;
    target: Type.TOptional<Type.TArray<Type.TString>>;
    modelSolution: Type.TString;
}>;
export type NativeProblemInput = Static<typeof nativeProblemInputSchema>;
/** The widget authoring contract of a `problem` call, enforced at the call boundary. */
export declare function practiceProblemWidgetProblems(input: Pick<NativeProblemInput, "widget" | "answerFormat" | "modelSolution">): string[];
