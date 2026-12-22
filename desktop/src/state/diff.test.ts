import { describe, expect, it } from "vitest";
import { parseDiff } from "./diff";

const PATCH = `diff --git a/app.py b/app.py
index 1111111..2222222 100644
--- a/app.py
+++ b/app.py
@@ -1,4 +1,5 @@ def greet():
 def greet():
-    return 'hello'
+    return 'hi there'
+
 # end
\\ No newline at end of file
@@ -20,2 +21,2 @@
 keep
-old
+new`;

describe("parseDiff", () => {
  it("drops the file header and numbers every line on its own side", () => {
    const lines = parseDiff(PATCH);
    expect(lines.slice(0, 6)).toEqual([
      { kind: "hunk", text: "def greet():" },
      { kind: "ctx", text: "def greet():", oldNo: 1, newNo: 1 },
      { kind: "del", text: "    return 'hello'", oldNo: 2 },
      { kind: "add", text: "    return 'hi there'", newNo: 2 },
      { kind: "add", text: "", newNo: 3 },
      { kind: "ctx", text: "# end", oldNo: 3, newNo: 4 },
    ]);
  });

  it("restarts numbering at each hunk and skips the no-newline marker", () => {
    const lines = parseDiff(PATCH);
    expect(lines.slice(6)).toEqual([
      { kind: "hunk", text: "" },
      { kind: "ctx", text: "keep", oldNo: 20, newNo: 21 },
      { kind: "del", text: "old", oldNo: 21 },
      { kind: "add", text: "new", newNo: 22 },
    ]);
  });

  it("handles a new file and an empty diff", () => {
    expect(parseDiff("--- /dev/null\n+++ b/x\n@@ -0,0 +1 @@\n+X = 1")).toEqual([
      { kind: "hunk", text: "" },
      { kind: "add", text: "X = 1", newNo: 1 },
    ]);
    expect(parseDiff("")).toEqual([]);
  });
});
