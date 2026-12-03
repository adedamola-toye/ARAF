"use client";
import { useState } from "react";
import { Copy, Check } from "lucide-react";

/** Copies a block of text (e.g. a transfer instruction) to the clipboard. */
export function CopyText({ text, label = "Copy instruction" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="btn btn-sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setDone(true);
          setTimeout(() => setDone(false), 1800);
        } catch {
          setDone(false);
        }
      }}
    >
      {done ? <Check className="icon" aria-hidden="true" /> : <Copy className="icon" aria-hidden="true" />} {done ? "Copied" : label}
    </button>
  );
}
