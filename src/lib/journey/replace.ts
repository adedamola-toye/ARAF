/**
 * Which document a journey upload replaces. A statement that needs attention is the default target so the
 * obvious "Replace" action fixes the file ARAF could not read; the user can still pick another file or add a
 * new one (an empty selection) when the category holds more than one document.
 */
export interface ReplaceableFile {
  id: string;
  needsAttention?: boolean;
}

export function replacementTarget(files: ReplaceableFile[], selected: string | null): string {
  if (selected !== null && (selected === "" || files.some((f) => f.id === selected))) return selected;
  return files.find((f) => f.needsAttention)?.id ?? files[0]?.id ?? "";
}
