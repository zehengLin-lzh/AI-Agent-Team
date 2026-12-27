import { describe, expect, it } from "vitest";
import { localLabels, localRule } from "./labels";

describe("localRule", () => {
  // The sentences `projects/rules.py` writes, one of each shape.
  it.each([
    ["Run the Python tests with `uv run pytest`", "用 `uv run pytest` 运行 Python 测试"],
    ["Run the Python tests with `pytest`; it runs only `tests/`", "用 `pytest` 运行 Python 测试，只跑 `tests/`"],
    ["Run the Python tests in `api/` with `cd api && pytest`; it runs only `api/a/`, `api/b/`", "用 `cd api && pytest` 运行 Python 测试（`api/`），只跑 `api/a/`、`api/b/`"],
    ["Run the Rust tests in `src-tauri/` with `cargo test --manifest-path src-tauri/Cargo.toml`", "用 `cargo test --manifest-path src-tauri/Cargo.toml` 运行 Rust 测试（`src-tauri/`）"],
    ["Run the Go tests with `go test ./...`", "用 `go test ./...` 运行 Go 测试"],
    ["Python >=3.11", "Python >=3.11"],
    ["Python >=3.12,<4; the package lives in `src/agent_team`", "Python >=3.12,<4，包在 `src/agent_team`"],
    ["Python >=3.11 in `api/`; the package lives in `api/src/shop`", "Python >=3.11（`api/`），包在 `api/src/shop`"],
    ["`web/`: tests `npm --prefix web test`, type check `npm --prefix web run typecheck`, build `npm --prefix web run build`",
      "`web/`：测试 `npm --prefix web test`，类型检查 `npm --prefix web run typecheck`，构建 `npm --prefix web run build`"],
    ["The JavaScript project: lint `npm run lint`", "JavaScript 项目：代码检查 `npm run lint`"],
    ["Make targets: `make test`, `make lint`", "可用的 make 命令：`make test`、`make lint`"],
    ["Do not edit lock files by hand: `uv.lock`, `web/package-lock.json` and others", "不要手动修改锁文件：`uv.lock`、`web/package-lock.json` 等"],
    ["Secrets go in `.env`, which is not committed; add every new variable to `.env.example`", "密钥放在 `.env` 里，不提交；每个新变量都要加到 `.env.example`"],
  ])("says %s in Chinese", (text, said) => {
    expect(localRule(text, "zh-CN")).toBe(said);
    expect(localRule(text, "en")).toBe(text);
  });

  it("leaves a sentence it does not know as it is", () => {
    expect(localRule("Keep Python helpers small", "zh")).toBe("Keep Python helpers small");
  });
});

describe("the words of a review", () => {
  it("are said in Chinese", () => {
    expect(localLabels([
      "Disagreements between the two reviews:",
      "- `store.py`: MINOR ISSUES -- 少一个索引",
      "- 迁移: NEEDS REVISION -- 没有处理旧表",
      "  论证: SOUND -- 有依据",
      "- 性能: NOT VERIFIED",
      "Non-blocking observations:",
    ].join("\n"), "zh")).toBe([
      "两份评审的分歧:",
      "- `store.py`: 有小问题 -- 少一个索引",
      "- 迁移: 需要修改 -- 没有处理旧表",
      "  论证: 站得住 -- 有依据",
      "- 性能: 未核实",
      "不影响通过的意见:",
    ].join("\n"));
  });

  it("keep the strength of an argument apart from a verdict", () => {
    expect(localLabels("Strength of argument: WEAK\n**Strength of argument:** WEAK\n证据: WEAK", "zh"))
      .toBe("论证强度: 弱\n**论证强度:** 弱\n证据: 站不住");
  });
});

describe("a heading with the prompt's instruction still on it", () => {
  it("is translated like the heading alone", () => {
    expect(localLabels("Assumptions (one line each)\n- 无", "zh")).toBe("假设\n- 无");
    expect(localLabels("Assumptions (one line each)", "en")).toBe("Assumptions (one line each)");
  });
});

describe("the plan's own label, half translated by the agent", () => {
  it("is said in Chinese", () => {
    expect(localLabels("  - Done 标准：`pytest` 退出码为 0", "zh")).toBe("  - 完成标准：`pytest` 退出码为 0");
    expect(localLabels("- **Done 标准：** 三个测试通过", "zh-CN")).toBe("- **完成标准：** 三个测试通过");
    expect(localLabels("- 完成标准（Done）：输出 `0`", "zh")).toBe("- 完成标准：输出 `0`");
    expect(localLabels("- 完成标准（done）：输出 `0`", "zh")).toBe("- 完成标准：输出 `0`");
  });

  it("leaves a sentence and an English page alone", () => {
    expect(localLabels("按 Done 标准：检查", "zh")).toBe("按 Done 标准：检查");
    expect(localLabels("- Done 标准：x", "en")).toBe("- Done 标准：x");
  });
});

describe("the words of an architecture review", () => {
  it("are in the reader's language, with what the agent wrote left as it is", () => {
    const text = [
      "Architecture review:", "  Storage: SOLID -- 够用", "  Cache: CONCERNS -- 没有过期时间", "",
      "Scalability: 单进程够用", "- **Security**: 只监听本机", "Complexity: over-engineered，可以更简单", "Complexity: 低",
    ].join("\n");
    expect(localLabels(text, "zh")).toBe([
      "架构评审:", "  Storage: 稳妥 -- 够用", "  Cache: 有顾虑 -- 没有过期时间", "",
      "可扩展性: 单进程够用", "- **安全**: 只监听本机", "复杂度: 过度设计，可以更简单", "复杂度: 低",
    ].join("\n"));
    expect(localLabels(text, "en")).toBe(text);
  });

  it("leaves words alone that only look like a label", () => {
    for (const line of ["Next to it: 说明", "The fix: 说明", "performance: 说明", "`Security: x`"]) {
      expect(localLabels(line, "zh")).toBe(line);
    }
  });
});

describe("marks of the formats inside Chinese text", () => {
  it("are named in Chinese, once", () => {
    const pairs: [string, string][] = [
      ["- 说明:项目未声明 Python 版本 [UNVERIFIED],保险起见。", "- 说明:项目未声明 Python 版本 [未核实],保险起见。"],
      ["- 版本均未声明/未核实 [UNVERIFIED]。", "- 版本均未声明/未核实。"],
      ["- FastAPI [UNVERIFIED: 没有工具可查]", "- FastAPI [未核实: 没有工具可查]"],
      ["- UNVERIFIED:测试实际通过情况", "- 未核实:测试实际通过情况"],
      ["**UNVERIFIED check:** 没有发现", "**未核实内容检查:** 没有发现"],
      ["**发现(Findings)**", "**发现**"],
      ["集成说明（Integration notes）:", "集成说明:"],
    ];
    for (const [written, read] of pairs) expect(localLabels(written, "zh")).toBe(read);
  });

  it("leaves code, English sentences and other brackets alone", () => {
    for (const line of [
      "去掉 `[UNVERIFIED]` 标记", "The version is UNVERIFIED here", "人工服务(Concierge MVP)：先做", "来源（Origin）不允许",
    ]) expect(localLabels(line, "zh")).toBe(line);
    expect(localLabels("Python [UNVERIFIED]", "en")).toBe("Python [UNVERIFIED]");
  });
});
