import type { TSchema } from "typebox";

/** A structured cheap-model worker. The assistant workers register it; its owner builds the prompt and parses the result. */
export interface WorkerSpec {
  id: string;
  instructions: string;
  resultSchema: TSchema;
}
