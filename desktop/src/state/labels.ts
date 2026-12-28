/**
 * The fixed words of the agents' output formats, in the reader's language.
 *
 * Agents answer in the language of the request but keep the labels of their
 * formats in English ("Completeness check", "MET"): other stages and the
 * app read those. A reader of the Chinese interface gets them translated
 * here, at the last step, where nothing else reads the text any more.
 */

const HEADINGS_ZH: Record<string, string> = {
  "action plan for top idea": "首选方案的行动计划",
  "alternative perspective": "另一种看法",
  "analysis": "分析",
  "api contracts": "接口约定",
  "architecture review": "架构评审",
  "assumptions": "假设",
  "assumptions tested": "检验过的假设",
  "blind spots identified": "发现的盲点",
  "challenge assessment": "对方案的质疑",
  "code review": "代码检查",
  "completeness check": "完整性检查",
  "components": "组成部分",
  "constraints": "限制",
  "counterarguments considered": "考虑过的反对意见",
  "data flow": "数据流向",
  "database schema": "数据库结构",
  "delivery report": "交付报告",
  "deployment": "部署",
  "disagreements between the two reviews": "两份评审的分歧",
  "edge cases": "边界情况",
  "execution plan": "执行计划",
  "execution review": "运行检查",
  "execution risks": "执行风险",
  "risks & mitigations": "风险与应对",
  "feasibility check": "可行性",
  "feasibility issues": "可行性问题",
  "file tree": "文件结构",
  "findings": "发现",
  "findings (each with its evidence)": "发现（附依据）",
  "gaps worth noting": "值得注意的缺口",
  "idea clusters": "想法分组",
  "ideas generated": "提出的想法",
  "implicit requirements": "隐含的要求",
  "import map": "导入关系",
  "integration notes": "衔接说明",
  "key code patterns": "关键写法",
  "key insights": "要点",
  "key insights (with evidence)": "要点（附依据）",
  "logic review": "逻辑检查",
  "logical breakdown": "逻辑拆解",
  "mental compilation": "推演检查",
  "mental compilation check": "推演检查",
  "missing considerations": "没考虑到的地方",
  "non-blocking observations": "不影响通过的意见",
  "notes": "说明",
  "plan compliance": "是否按计划",
  "powerful combinations": "有力的组合",
  "quick wins missed": "漏掉的省事做法",
  "recommendations": "建议",
  "requirements analysis": "需求分析",
  "responses to challenges": "对质疑的回应",
  "revised analysis": "修订后的分析",
  "run commands": "运行命令",
  "security": "安全",
  "self-verification": "自查",
  "specificity gaps": "不够具体的地方",
  "structured analysis": "整理后的分析",
  "system architecture": "系统架构",
  "tasks": "任务",
  "technical approach": "技术方案",
  "technical corrections": "技术更正",
  "technology evaluation": "技术评估",
  "tests": "测试",
  "top picks": "首选",
  "unexpected connections": "意外的关联",
  "unknowns": "还不清楚的地方",
  "unverified check": "未核实内容检查",
  "verification": "验证",
  "verification criteria": "验收标准",
};

/** Verdict words, longest first so "NOT MET" is not read as "MET". */
const VERDICTS_ZH: [string, string][] = [
  ["PARTIALLY MET", "部分满足"],
  ["NOT MET", "未满足"],
  ["INCOMPLETE", "未完成"],
  ["COMPLETE", "完成"],
  ["PARTIAL", "部分满足"],
  ["CLEAN", "没有问题"],
  ["MINOR ISSUES", "有小问题"],
  ["NEEDS REVISION", "需要修改"],
  ["NEEDS WORK", "需要修改"],
  ["NOT VERIFIED", "未核实"],
  ["SOUND", "站得住"],
  ["STRONG", "站得住"],
  ["SOLID", "稳妥"],
  ["CONCERNS", "有顾虑"],
  ["ISSUES", "有问题"],
  ["FEASIBLE", "可行"],
  ["BLOCKED", "行不通"],
  ["WEAK", "站不住"],
  ["MET", "满足"],
];

const FIELDS_ZH: Record<string, string> = { Status: "状态", Summary: "总结", Quality: "质量" };
const MARKS_ZH: Record<string, string> = { MODIFY: "修改", CREATE: "新建", DELETE: "删除" };
const MARK_DETAILS_ZH: Record<string, string> = { "append only": "只在末尾追加" };

// A line that is nothing but a label: "#### Code review", "**Tests**", "Unknowns:",
// "Self-verification:", "Findings (each with its evidence):".
const HEADING_LINE = /^([ \t]*(?:#{1,6}[ \t]+|\*\*)?)([A-Za-z][A-Za-z &-]{2,48}?(?: \([a-z ,]+\))?)((?:\*\*)?[ \t]*[:：]?[ \t]*(?:\*\*)?[ \t]*)$/gm;
// A verdict stands right after a colon and ends the line or is followed by a remark.
const VERDICT = new RegExp(
  `([:：][ \\t]*(?:\\*\\*)?[ \\t]*)(${VERDICTS_ZH.map(([word]) => word).join("|")})(?=(?:\\*\\*)?[ \\t]*(?:$|--|—|-[ \\t]|[.。,，;；(（]))`,
  "gim",
);
// The other review format writes the verdict in small letters after the requirement:
// "加一个函数 -- met", "写测试 -- partially met -- missing: 边界情况", "文档 -- not met".
const MARKED = /(--[ \t]*)(partially met|not met|met)(?=[ \t]*(?:$|[:：.。,，;；(（]|--))/gim;
// What a "partially met" goes on to name: "-- missing: <what>".
const MISSING = /(部分满足[ \t]*--[ \t]*)missing(?=[ \t]*[:：])/gi;
const MARKED_ZH: Record<string, string> = { "partially met": "部分满足", "not met": "未满足", "met": "满足" };
// "- none found": what a check says when it has nothing to list. It may go on:
// "- none found。代码和计划里没有 …".
const NOTHING = /^([ \t]*(?:[-*][ \t]+)?)none found(?=[ \t]*(?:$|[.。,，;；:：(（]))/gim;
// A label of a format with its value on the same line: "Understanding: 你想要 …",
// "Context used: none", "Strength of argument: MODERATE". Written as the prompts
// write them, capital first: "mode: x" in an agent's own prose is left alone.
const LINE_LABELS_ZH: Record<string, string> = {
  "Alternative rejected": "没有采用的做法",
  "Alternatives considered": "考虑过的其他做法",
  "Best practices notes": "最佳实践说明",
  "Caveats": "需要注意",
  "Complexity": "复杂度",
  "Conclusion": "结论",
  "Confidence": "把握",
  "Confidence in original": "对原方案的把握",
  "Confirmed approach": "确定的做法",
  "Context used": "用到的上下文",
  "Dependencies": "依赖关系",
  "Disagreements": "分歧",
  "Dependencies needed": "需要的依赖",
  "Done": "完成标准",
  "Feasibility": "可行性",
  "Final recommendation": "最终建议",
  "Fix": "改法",
  "Functional": "功能要求",
  "Handoff": "交接",
  "Implicit requirements": "隐含的要求",
  "Key concern": "最要紧的问题",
  "Kind of work": "工作类型",
  "Maintainability": "可维护性",
  "Missing": "缺少",
  "Mode": "模式",
  "Next": "接下来",
  "Note": "说明",
  "Non-functional": "非功能要求",
  "Performance": "性能",
  "Problem": "问题",
  "Quality": "质量",
  "Reliability": "可靠性",
  "Scalability": "可扩展性",
  "Security": "安全",
  "Self-check": "自检",
  "Simplicity": "简单程度",
  "Status": "状态",
  "Strength of argument": "论证强度",
  "Summary": "总结",
  "Understanding": "理解",
  "Unknowns": "还不清楚的地方",
  "Verification": "验证",
  "Why": "原因",
};
const LINE_LABEL = new RegExp(
  `^([ \\t]*(?:[-*][ \\t]+)?(?:\\*\\*)?)(${Object.keys(LINE_LABELS_ZH).join("|")})((?:\\*\\*)?[ \\t]*[:：](?:\\*\\*)?[ \\t]*)(?=\\S)`,
);
// The value such a label has when there is nothing to say: "none", "none.", "none。…".
const NO_VALUE = /^none(?=[ \t]*(?:$|[.。,，;；(（]))/i;
// How a design's complexity is judged, at the head of the value.
const COMPLEXITY = /^(appropriate|over-engineered|under-designed)(?=[ \t]*(?:$|[.。,，;；(（]|--|—))/i;
const COMPLEXITY_ZH: Record<string, string> = {
  "appropriate": "合适", "over-engineered": "过度设计", "under-designed": "设计不足",
};
const STRENGTHS_ZH: Record<string, string> = { STRONG: "强", MODERATE: "中等", WEAK: "弱" };
const STRENGTH = /^(STRONG|MODERATE|WEAK)\b/;
// How heavy a risk is, at the head of its line: "[HIGH] ...", "- [MED] ...".
const RISK = /^([ \t]*(?:[-*][ \t]+)?)\[(HIGH|MED|MEDIUM|LOW)\](?=[ \t])/gm;
const RISKS_ZH: Record<string, string> = { HIGH: "高", MED: "中", MEDIUM: "中", LOW: "低" };
// A line of the import map: "todo.py imports: (none, pure standard library)",
// "tests/test_todo.py imports: todo (todo.add, todo.clear)".
const IMPORTS = /^([ \t]*(?:[-*][ \t]+)?`?[\w./-]+\.[A-Za-z0-9]{1,8}`?) imports[ \t]*[:：][ \t]*(?:\(none(?:,[ \t]*([^()\n]{1,60}))?\)|none(?=[ \t]*$))?/gm;
const IMPORT_DETAILS_ZH: Record<string, string> = {
  "pure standard library": "只用标准库",
  "standard library only": "只用标准库",
  "no imports": "没有导入",
};
const FIELD_LABEL = /^([ \t]*-[ \t]+\*\*)(Status|Summary|Quality)([:：]\*\*)/gm;
// "(MODIFY)", and with a remark: "(MODIFY, append only)", "(MODIFY: 追加 2 条说明)".
const FILE_MARK = /\((MODIFY|CREATE|DELETE)(?:[ \t]*[,，:：][ \t]*([^()\n]{1,80}))?\)/g;
// A step's number as plans write it: "3", and "1.2" or "1.x" in a plan with phases.
const STEP_NO = String.raw`\d+(?:\.(?:\d+|x\b))*`;
// A plan's steps: "Step 3: …", also as a list item or in bold.
const STEP = new RegExp(String.raw`^([ \t]*(?:(?:[-*]|\d+[.)])[ \t]+)?(?:\*\*)?)Step (${STEP_NO})[ \t]*(?:[:：]|\.(?![\dx]))[ \t]*`, "gm");
// A step named inside a sentence: "回到 Step 1 或 Step 2 修正", and several at once:
// "Step 1–3", "Step 2、3", "Step 2/3". Only in a line that is written in Chinese,
// so an English sentence is not left half translated.
const STEP_NAMED = new RegExp(String.raw`\bSteps? (${STEP_NO}(?:(?:[-–—~/]|[ \t]*、[ \t]*)${STEP_NO})*)`, "g");
const CHINESE = /[\u4e00-\u9fff]/;

/** A `code` span on one line, as agents write names in a sentence. */
export const CODE_SPAN = /`([^`\n]+)`/;

/** The text without the marks around its `code`, for places that show plain text only. */
export function withoutCodeMarks(text: string): string {
  return text.replace(new RegExp(CODE_SPAN.source, "g"), "$1");
}

/** Runs a change over the lines outside code fences. */
export function outsideFences(text: string, change: (prose: string) => string): string {
  return text
    .split(/(^[ \t]*(?:```|~~~)[^\n]*\n[\s\S]*?^[ \t]*(?:```|~~~)[ \t]*$)/m)
    .map((part, i) => (i % 2 ? part : change(part)))
    .join("");
}

// What an agent could not check: "[UNVERIFIED]", "[UNVERIFIED: why]", "- UNVERIFIED: …".
// "未核实 [UNVERIFIED]" says it twice already. In capitals only, as the prompts have it.
const SAID_TWICE = /(未核实|未验证)[ \t]*[[(（]UNVERIFIED[\])）]/g;
const UNVERIFIED = /\bUNVERIFIED( check)?\b/g;
// A heading in Chinese with the format's own label behind it: "**发现(Findings)**", "集成说明(Integration notes):".
const GLOSS = /^([ \t]*(?:#{1,6}[ \t]+|[-*][ \t]+)?(?:\*\*)?[\u4e00-\u9fff]{2,12})[ \t]*[(（]([A-Z][A-Za-z -]{2,40})[)）](?=(?:\*\*)?[ \t]*(?:[:：]|$))/;

/** The marks a reader does not need in English, in one line and outside `code`. */
function marksNamed(line: string): string {
  const named = line.replace(GLOSS, (found, chinese: string, label: string) =>
    HEADINGS_ZH[label.toLowerCase()] || LINE_LABELS_ZH[label] ? chinese : found);
  if (!named.includes("UNVERIFIED")) return named;
  return outsideCode(named, (part) =>
    part.replace(SAID_TWICE, "$1").replace(UNVERIFIED, (found, check: string | undefined, at: number, all: string) =>
      // Bare in an English sentence it stays: half a translation reads worse than none.
      all[at - 1] === "[" || CHINESE.test(line) ? (check ? "未核实内容检查" : "未核实") : found));
}

export function localLabels(text: string, language: string | undefined): string {
  if (!language?.toLowerCase().startsWith("zh")) return text;
  return outsideFences(text, (prose) =>
    prose
      .replace(HEADING_LINE, (line, before: string, label: string, after: string) => {
        const name = label.trim().toLowerCase();
        // "Assumptions (one line each)": what the prompt asked for, repeated with the heading.
        const known = HEADINGS_ZH[name] ?? HEADINGS_ZH[name.replace(/ \([a-z ,]+\)$/, "")];
        return known ? `${before}${known}${after}` : line;
      })
      .replace(VERDICT, (found: string, before: string, word: string, at: number, all: string) =>
        // How strong an argument is has its own words: see `lineLabel`.
        /Strength of argument(?:\*\*)?$/.test(all.slice(0, at)) ? found : before + (VERDICTS_ZH.find(([w]) => w === word.toUpperCase())?.[1] ?? word))
      .replace(MARKED, (_m, before: string, word: string) => `${before}${MARKED_ZH[word.toLowerCase()]}`)
      .replace(MISSING, "$1缺少")
      .replace(NOTHING, (_m, before: string) => `${before}没有发现`)
      .replace(RISK, (_m, before: string, level: string) => `${before}[${RISKS_ZH[level]}]`)
      .replace(IMPORTS, (found: string, file: string, detail?: string) => {
        if (!/\bnone\b/.test(found.slice(file.length))) return `${file} 导入：`;
        const said = detail?.trim();
        return `${file} 导入：（无${said ? `，${IMPORT_DETAILS_ZH[said.toLowerCase()] ?? said}` : ""}）`;
      })
      .replace(FIELD_LABEL, (_m, before: string, label: string, after: string) => `${before}${FIELDS_ZH[label]}${after}`)
      .replace(FILE_MARK, (_m, mark: string, detail?: string) =>
        `（${MARKS_ZH[mark]}${detail ? `，${MARK_DETAILS_ZH[detail.trim().toLowerCase()] ?? detail.trim()}` : ""}）`)
      .replace(STEP, (_m, before: string, n: string) => `${before}第 ${n} 步：`)
      .split("\n")
      .map((line) => lineLabel(marksNamed(CHINESE.test(line) ? stepsNamed(line) : line)))
      .join("\n"),
  );
}

// "Done 标准：…", "完成标准（Done）：…": the plan's own label, half translated by the agent.
const DONE_MIXED = /^([ \t]*(?:[-*][ \t]+)?(?:\*\*)?)(?:Done[ \t]*(?:的)?标准|(?:完成)?标准[ \t]*[（(][Dd]one[)）])(?=(?:\*\*)?[ \t]*[:：])/;

/** "Context used: none" → "用到的上下文: 无". The value itself is the agent's and stays. */
function lineLabel(line: string): string {
  line = line.replace(DONE_MIXED, "$1完成标准");
  const found = LINE_LABEL.exec(line);
  if (!found) return line;
  const [all, before, label, after] = found;
  let value = line.slice(all.length);
  if (NO_VALUE.test(value)) value = value.replace(NO_VALUE, "无");
  else if (label === "Strength of argument") value = value.replace(STRENGTH, (word) => STRENGTHS_ZH[word]);
  else if (label === "Complexity") value = value.replace(COMPLEXITY, (word) => COMPLEXITY_ZH[word.toLowerCase()]);
  return `${before}${LINE_LABELS_ZH[label]}${after}${value}`;
}

/** "Step 2" and "Step 1–3" inside a Chinese sentence, leaving `code` alone. */
function stepsNamed(line: string): string {
  return outsideCode(line, (part) => part.replace(STEP_NAMED, "第 $1 步"));
}

/** Runs a change over a line, leaving its `code` spans alone. */
function outsideCode(line: string, change: (part: string) => string): string {
  return line.split(/(`[^`\n]*`)/).map((part, i) => (i % 2 ? part : change(part))).join("");
}

/**
 * The backend's own notes on a stage ("Read the project: 4 files, …"), which
 * it writes in English whatever the request's language. Each is a fixed
 * sentence with a few values in it; a note this does not know is shown as it is.
 */
const NOTES_ZH: [RegExp, (...found: string[]) => string][] = [
  [/^Read the project: (\d+) files?, (\d+) shown to the agents in full(?:, (\d+) not shown)?\.$/,
    (all, shown, hidden) => `读了项目：共 ${all} 个文件，${shown} 个完整交给了 agent${hidden ? `，${hidden} 个没有给` : ""}。`],
  [/^The project folder is empty\.$/, () => "项目文件夹是空的。"],
  // Worded so that it stays true once the round is over: the note is still
  // there when the task has finished. The older wording said "Fixing them".
  [/^The review asked for changes(?:\. Fixing them \(one round\)\.|: one more round to fix them\.)$/, () => "评审要求修改：按评审意见重改了一轮。"],
  [/^The review asked for changes(?:\. Writing the answer again \(one round\)\.|: the answer is written once more\.)$/, () => "评审要求修改：答案重写了一次。"],
  [/^Stopped before every file was written\. Still missing: (.+)\.$/, (missing) => `文件没有写完就停了。还缺：${missing}。`],
  [/^The request names (.+), and the answer does not write (?:it|them)\.$/, (missing) => `请求里提到了 ${missing}，但这次没有写出来。`],
  [/^Warning: rewritten without the agents having seen the whole file: (.+)\. Check these changes line by line\.$/,
    (files) => `注意：这些文件在 agent 没看到全文的情况下被重写了：${files}。请逐行检查这些改动。`],
  [/^Warning: EXECUTOR output did not contain recognizable file blocks\.$/, () => "注意：执行的输出里没有找到可以写入的文件。"],
  [/^Waiting for another task to finish before going on\.$/, () => "在等另一个任务结束，然后继续。"],
  [/^(.+) could not answer \((.*)\)\. Trying it again in ([\d.]+) s\.$/, (who, why, wait) => `${who} 没能回答（${why}）。${wait} 秒后再试一次。`],
  [/^(.+) (could not answer|stopped partway) \((.*)\)\. Switching to (.+)\.$/,
    (who, what, why, next) => `${who} ${what === "stopped partway" ? "答到一半停了" : "没能回答"}（${why}）。换用 ${next}。`],
  [/^(.+) is not installed in Ollama\. Using (.+) instead\.$/, (missing, used) => `Ollama 里没有安装 ${missing}，改用 ${used}。`],
  [/^(.+) is unavailable → switching to (.+)$/, (gone, next) => `模型 ${gone} 已经不能用了，换用 ${next}。`],
  [/^Rate limited → switching to (.+)$/, (next) => `被限流，换用 ${next}。`],
  [/^Rate limited, waiting (\d+)s\.\.\. \((\d+)\/(\d+)\)$/, (wait, n, of) => `被限流，等 ${wait} 秒（第 ${n} / ${of} 次）。`],
];

/** Notes whose English wording changed: what older tasks stored, and how it reads now. */
const NOTES_REWORDED: [string, string][] = [
  ["The review asked for changes. Fixing them (one round).", "The review asked for changes: one more round to fix them."],
  ["The review asked for changes. Writing the answer again (one round).", "The review asked for changes: the answer is written once more."],
];

/**
 * What the backend says when it refuses something the page asked for: fixed
 * English sentences, like its notes. One this does not know is shown as it is.
 */
const REFUSALS_ZH: [RegExp, (...found: string[]) => string][] = [
  [/^The app was closed before the notes were read\.$/, () => "会议记录还没读完，应用就关了。"],
  [/^Folder not found: (.+)$/, (path) => `找不到文件夹：${path}`],
  [/^(.+) is a Git repository, but Git is not installed on this computer\. /,
    (path) => `${path} 是 Git 仓库，但这台电脑上没有安装 Git。请先安装（Mac 上在「终端」里运行 xcode-select --install）。`],
  [/^Git could not open the repository at (.+?): (.*)$/, (path, why) => `Git 打不开 ${path} 这个仓库：${why}`],
  [/^Not a folder: (.+)$/, (path) => `这不是文件夹：${path}`],
  [/^Task \S+ is already working in (.+)$/, (path) => `已经有任务在 ${path} 里写文件，等它结束再开始。`],
  [/^Task is not waiting for a reply$/, () => "这个任务现在没有在等回答。"],
  [/^Task is still running$/, () => "任务还在运行。"],
  [/^Task has no changes waiting for review$/, () => "这个任务没有待审的改动。"],
  [/^Task is not running$/, () => "任务已经不在运行了。"],
  [/^The task's worktree no longer exists\.$/, () => "这个任务的工作文件夹已经不存在了。"],
  [/^This name cannot be used\.$/, () => "这个名字不能用。请换一个，不超过 24 个字，也不要带方括号。"],
  [/^Another agent already has this name\.$/, () => "已经有 agent 叫这个名字了，换一个吧。"],
  [/^Each step needs at least one agent\.$/, () => "每一步至少要留一个 agent。"],
];

export function localRefusal(text: string, language: string | undefined): string {
  if (!language?.toLowerCase().startsWith("zh")) return text;
  const line = text.trim();
  for (const [pattern, say] of REFUSALS_ZH) {
    const found = pattern.exec(line);
    if (found) return say(...found.slice(1));
  }
  return text;
}

export function localNote(text: string, language: string | undefined): string {
  const line = text.trim();
  if (!language?.toLowerCase().startsWith("zh")) {
    // A task run before the note was reworded still says the round is going on.
    for (const [older, now] of NOTES_REWORDED) if (line === older) return now;
    return text;
  }
  for (const [pattern, say] of NOTES_ZH) {
    const found = pattern.exec(line);
    if (found) return say(...found.slice(1));
  }
  return text;
}

const RULE_PARTS_ZH: Record<string, string> = { "tests": "测试", "type check": "类型检查", "lint": "代码检查", "build": "构建" };
/** "（`web/`）" for a rule about one folder; nothing for one about the whole project. */
const inFolder = (folder?: string) => (folder ? `（${folder}）` : "");

/**
 * Rules the backend reads out of a project's configuration
 * (`projects/rules.py`). They are kept in English, as agents get them;
 * a sentence this does not know is shown as it is.
 */
const READ_RULES_ZH: [RegExp, (...found: string[]) => string][] = [
  [/^Run the (Python|Rust|Go) tests(?: in (`[^`]+`))? with (`[^`]+`)(?:; it runs only (.+))?$/,
    (language, folder, command, only) => `用 ${command} 运行 ${language} 测试${inFolder(folder)}${only ? `，只跑 ${only.replaceAll(", ", "、")}` : ""}`],
  [/^Python ([^`;]+?)(?: in (`[^`]+`))?(?:; the package lives in (`[^`]+`))?$/,
    (version, folder, home) => `Python ${version}${inFolder(folder)}${home ? `，包在 ${home}` : ""}`],
  [/^(`[^`]+`|The JavaScript project): ((?:(?:tests|type check|lint|build) `[^`]+`(?:, |$))+)$/,
    (subject, parts) => `${subject.startsWith("`") ? subject : "JavaScript 项目"}：${parts.replace(/(tests|type check|lint|build)(?= `)/g, (part) => RULE_PARTS_ZH[part]).replaceAll("`, ", "`，")}`],
  [/^Make targets(?: in (`[^`]+`))?: (.+)$/, (folder, targets) => `可用的 make 命令${inFolder(folder)}：${targets.replaceAll(", ", "、")}`],
  [/^Do not edit lock files by hand: (.+?)( and others)?$/, (files, more) => `不要手动修改锁文件：${files.replaceAll(", ", "、")}${more ? " 等" : ""}`],
  [/^Secrets go in `\.env`, which is not committed; add every new variable to (`[^`]+`)$/,
    (example) => `密钥放在 \`.env\` 里，不提交；每个新变量都要加到 ${example}`],
];

/** A rule read from the project's own files, in the reader's language. */
export function localRule(text: string, language: string | undefined): string {
  if (!language?.toLowerCase().startsWith("zh")) return text;
  for (const [pattern, say] of READ_RULES_ZH) {
    const found = pattern.exec(text);
    if (found) return say(...found.slice(1));
  }
  return text;
}
