/**
 * The AI model behind the document reader. This is the only module in ARAF that talks to an AI provider.
 *
 * Provider: Anthropic Claude through the official SDK. The key comes from the server environment
 * (ANTHROPIC_API_KEY or another credential the SDK resolves); it is never sent to the browser or logged.
 * Answers are constrained to a schema (structured outputs) and validated, so the reader stores only well-formed
 * readings. Tests replace the model with a fake through setDocumentReaderModel.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import * as z from "zod/v4";

export const READER_MODEL = "claude-opus-5-5";

export const ReadingSchema = z.object({
  readable: z.boolean().describe("False when the file is blank, corrupted, too blurred or otherwise cannot be read."),
  detected_type: z.string().describe("What the document is, in a few words, e.g. 'Bank statement', 'CAC certificate', 'Supplier invoice'."),
  matches_category: z.boolean().describe("True when the document is what it was uploaded as."),
  summary: z.string().describe("Two or three plain sentences: what the document shows and anything an officer should know."),
  fields: z
    .array(z.object({ name: z.string(), value: z.string() }))
    .describe("Key details shown on the document (names, dates, amounts, account numbers, BVNs, reference numbers). Copy account numbers and BVNs in full, digit for digit, exactly as shown."),
  issues: z
    .array(z.object({ severity: z.enum(["HIGH", "MEDIUM", "LOW"]), text: z.string() }))
    .describe("Anything that looks wrong or missing: wrong document, expired, unsigned, name or amount differing from the request, signs of alteration, unreadable pages."),
});
export type Reading = z.infer<typeof ReadingSchema>;

export const ReviewSchema = z.object({
  summary: z.string().describe("Two or three sentences on whether the documents tell one consistent story."),
  findings: z
    .array(z.object({ severity: z.enum(["HIGH", "MEDIUM", "LOW"]), text: z.string(), documents: z.array(z.string()) }))
    .describe("Disagreements between documents or with the request (names, amounts, dates, accounts, addresses), and documents that seem to be missing. Empty when everything agrees."),
});
export type Review = z.infer<typeof ReviewSchema>;

export interface ReadInput {
  filename: string;
  mimeType: string;
  data: Buffer;
  categoryLabel: string;
  position: number;
  total: number;
  facility: string; // plain-text facts about the request the document should agree with
}

export interface ModelResult<T> {
  output: T;
  model: string;
  inputTokens: number;
  outputTokens: number;
}

export interface DocumentReaderModel {
  read(input: ReadInput): Promise<ModelResult<Reading>>;
  review(input: { facility: string; readings: string }): Promise<ModelResult<Review>>;
}

const SYSTEM = `You read documents for The Alternative Bank's retail financing team in Nigeria. Officers use your reading to check a financing request faster; they always look at the document themselves.
Report only what the document shows. Do not guess values that are not on the document, and say when something is unclear.
Copy account numbers and BVNs exactly as they appear on the document; officers check them before disbursement. Never write a full card number.
You do not approve, verify or reject anything; you point out what an officer should look at.`;

class ClaudeReader implements DocumentReaderModel {
  private client = new Anthropic();

  async read(i: ReadInput): Promise<ModelResult<Reading>> {
    const b64 = i.data.toString("base64");
    const file: Anthropic.Beta.BetaContentBlockParam =
      i.mimeType === "application/pdf"
        ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: b64 } }
        : { type: "image", source: { type: "base64", media_type: i.mimeType as "image/png" | "image/jpeg" | "image/gif" | "image/webp", data: b64 } };
    const res = await this.client.beta.messages.parse({
      model: READER_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(ReadingSchema) },
      messages: [
        {
          role: "user",
          content: [
            file,
            {
              type: "text",
              text: `Document ${i.position} of ${i.total} on this request: "${i.filename}", uploaded as "${i.categoryLabel}".\n\nThe request:\n${i.facility}\n\nRead the document and report on it.`,
            },
          ],
        },
      ],
    });
    return this.result(res, "read");
  }

  async review(i: { facility: string; readings: string }): Promise<ModelResult<Review>> {
    const res = await this.client.beta.messages.parse({
      model: READER_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: betaZodOutputFormat(ReviewSchema) },
      messages: [
        {
          role: "user",
          content: `The request:\n${i.facility}\n\nWhat each document on the request shows, in order:\n${i.readings}\n\nCheck the documents against each other and against the request.`,
        },
      ],
    });
    return this.result(res, "review");
  }

  private result<T>(res: { stop_reason: string | null; parsed_output: T | null; model: string; usage: { input_tokens: number; output_tokens: number } }, what: string): ModelResult<T> {
    if (res.stop_reason === "refusal") throw new Error(`The AI model declined to ${what} this document.`);
    if (res.stop_reason === "max_tokens") throw new Error(`The AI model's answer was cut off while trying to ${what} this document.`);
    if (!res.parsed_output) throw new Error(`The AI model's answer could not be understood.`);
    return { output: res.parsed_output, model: res.model, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
  }
}

let current: DocumentReaderModel | null = null;
export function documentReaderModel(): DocumentReaderModel {
  if (!current) current = new ClaudeReader();
  return current;
}
/** Tests only: replace the model with a fake. */
export function setDocumentReaderModel(m: DocumentReaderModel | null) {
  current = m;
}
/** Whether a provider credential is present on the server. Never reveals it. */
export function readerCredentialPresent() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

/** Rate limits, overload, server faults and network failures: worth retrying later rather than recording as failed. */
export function isTransientModelError(e: unknown): boolean {
  if (e instanceof Anthropic.APIConnectionError) return true;
  if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.InternalServerError) return true;
  if (e instanceof Anthropic.APIError && typeof e.status === "number" && (e.status === 529 || e.status >= 500)) return true;
  return false;
}
