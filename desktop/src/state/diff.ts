export interface DiffLine {
  kind: "add" | "del" | "ctx" | "hunk";
  text: string;
  /** Line number in the old file (absent for added lines and hunk headers). */
  oldNo?: number;
  /** Line number in the new file (absent for deleted lines and hunk headers). */
  newNo?: number;
}

/**
 * Turn one file's unified diff into numbered lines. The file header
 * (diff --git, index, ---, +++) is dropped: the panel already names the file.
 */
export function parseDiff(patch: string): DiffLine[] {
  const lines: DiffLine[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const raw of patch.split("\n")) {
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      lines.push({ kind: "hunk", text: hunk[3].trim() });
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) continue; // header, or "\ No newline at end of file"
    const text = raw.slice(1);
    if (raw.startsWith("+")) lines.push({ kind: "add", text, newNo: newNo++ });
    else if (raw.startsWith("-")) lines.push({ kind: "del", text, oldNo: oldNo++ });
    else if (raw.startsWith(" ")) lines.push({ kind: "ctx", text, oldNo: oldNo++, newNo: newNo++ });
  }
  return lines;
}
