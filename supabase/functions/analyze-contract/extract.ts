// supabase/functions/analyze-contract/extract.ts
import { extractText, getDocumentProxy } from "npm:unpdf";

export const MAX_BYTES = 10 * 1024 * 1024;
export const MIN_CHARS = 100;
export const MAX_CHARS = 100_000;

// A message that is safe to show the customer as it is.
export class UserFacingError extends Error {
  constructor(message: string, public status = 422) {
    super(message);
  }
}

export async function extractContractText(bytes: Uint8Array): Promise<string> {
  if (bytes.byteLength > MAX_BYTES) {
    throw new UserFacingError("This file is larger than 10 MB.");
  }
  // Every PDF starts with the characters %PDF.
  if (new TextDecoder().decode(bytes.slice(0, 4)) !== "%PDF") {
    throw new UserFacingError("This file is not a valid PDF.");
  }

  let text: string;
  try {
    const pdf = await getDocumentProxy(bytes);
    ({ text } = await extractText(pdf, { mergePages: true }));
  } catch (_err) {
    throw new UserFacingError(
      "We could not read this PDF. It may be damaged or password-protected.",
    );
  }

  text = text.trim();
  if (text.length < MIN_CHARS) {
    throw new UserFacingError(
      "This document looks like a scanned image. Please run OCR on it and upload it again.",
    );
  }
  if (text.length > MAX_CHARS) {
    throw new UserFacingError(
      "This contract is longer than we can analyze in full. We would rather refuse than review only part of it.",
    );
  }
  return text;
}
