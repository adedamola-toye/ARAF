"use client";
import { useEffect } from "react";

/** Press "/" anywhere (outside a text field) to jump to the search box in the top bar. */
export function SearchShortcut() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (t && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName))) return;
      const box = document.getElementById("top-q") as HTMLInputElement | null;
      if (!box || box.offsetParent === null) return;
      e.preventDefault();
      box.focus();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  }, []);
  return null;
}
