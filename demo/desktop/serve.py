"""A backend for recording the desktop demo: the real server, a scripted team.

Everything the recording shows is the real app: the task list, the live
stream, the worktree, the diff, the merge. Only the agents are stand-ins.
They say prepared lines and write prepared files into the task's worktree,
so the demo is the same every time and needs no model, key or network.

    uv run python demo/desktop/serve.py [--port 8765] [--home DIR] [--lang zh]

It makes a small git repository (`shop-api`) and a data folder under --home
(a temporary folder by default) and never touches this checkout's data. The
server runs from inside --home, so the project can be named on the new-task
screen as plain `shop-api`, without a path from this machine in the picture.
"""
import argparse
import asyncio
import os
import subprocess
import sys
import tempfile
from contextlib import asynccontextmanager
from pathlib import Path

# name, colour and the model label shown beside each speaker
AGENTS = {
    "ORCH_LUMUSI": ("Lumusi", "#9333ea"),
    "THINK_SOREN": ("Soren", "#3b82f6"),
    "PLAN_ATLAS": ("Atlas", "#f59e0b"),
    "EXEC_KAI": ("Kai", "#22c55e"),
    "REV_QUINN": ("Quinn", "#f43f5e"),
}
MODEL = "demo-script"

SEED_FILES = {
    "README.md": "# shop-api\n\nCart and checkout for a small shop.\n\n## Checkout\n\n`checkout(cart)` returns the amount to charge.\n",
    "cart.py": (
        "def subtotal(items):\n"
        "    \"\"\"Sum of price * quantity for every line in the cart.\"\"\"\n"
        "    return sum(item[\"price\"] * item[\"qty\"] for item in items)\n"
    ),
    "checkout.py": (
        "from cart import subtotal\n\n\n"
        "def checkout(cart):\n"
        "    \"\"\"The amount to charge for a cart.\"\"\"\n"
        "    return round(subtotal(cart[\"items\"]), 2)\n"
    ),
    "tests/test_checkout.py": (
        "from checkout import checkout\n\n\n"
        "def test_checkout_charges_the_subtotal():\n"
        "    cart = {\"items\": [{\"price\": 4.5, \"qty\": 2}]}\n"
        "    assert checkout(cart) == 9.0\n"
    ),
}

TEXT = {
    "en": {
        "discount_prompt": "Add discount codes to checkout",
        "rounding_prompt": "Fix rounding of the cart subtotal",
        "tests_prompt": "Add tests for an empty cart",
        "reading": "Reading the project…",
        "lumusi": "Understanding: Customers can enter a discount code at checkout, taken off after the subtotal.\nKind of work: a small feature in `checkout`, with a table of codes and a function that validates one.",
        "soren": "Codes carry a percentage and an expiry date. `checkout` asks `discount.apply(subtotal, code)` and stays small. An expired code changes nothing and the result says why.",
        "question": "What should checkout do when a code has expired?",
        "options": ["Charge full price and say the code was not applied", "Refuse the order"],
        "atlas": "1. `discount.py`: codes, validation, `apply`\n2. `checkout.py`: a new `checkout_with_code`\n3. Tests for a valid code, an unknown code and an expired one\n4. A line in the README",
        "kai": "Done. An expired or unknown code leaves the price as it was and the result says why, so the shop can tell the customer.\n\n- `discount.py` is new\n- `checkout.py` has a new `checkout_with_code`, which returns the amount and a note\n- four new tests, all passing",
        "quinn": "Checked the three paths. Rounding happens once, after the discount, so a 15% code on 9.99 charges 8.49 and not 8.50. Ready for you to review.",
        "summary": "Checkout now takes a discount code. An unknown or expired code leaves the price as it was, and the result says why.",
        "changes": [
            ("Customers can use a discount code at checkout", "Until now everyone paid full price.", ["checkout.py", "discount.py"]),
            ("A code that is unknown or has expired never stops an order", "The customer pays full price and is told why.", ["discount.py"]),
        ],
        "try": ["Order for $100 with the code `SPRING15`: it should charge $85.00."],
        "rounding_kai": "`subtotal` summed floats, so 0.1 + 0.2 came out as 0.30000000000000004. It now adds in cents and converts once at the end. Added a test with that exact case.",
        "tests_kai": "Writing the cases: an empty cart, a cart whose only line has quantity zero, and a missing `items` key.",
        "tests_more": "\n\nRunning them against the current code to see which already hold…",
        "brief": "shop-api is a small Python library for a shop's cart and checkout.\n\n- `cart.py`: `subtotal(items)` adds up the lines of a cart.\n- `checkout.py`: `checkout(cart)` returns the amount to charge.\n- Tests live in `tests/` and run with `pytest`.",
        "sections": {
            "150-250 words": "shop-api works out what a shop should charge for a cart. It has two modules: `cart.py` adds up the lines, and `checkout.py` turns a cart into the amount to charge.\n\nStart with `checkout.py`: it is ten lines and shows how the pieces fit.",
            "How to install it": "There is nothing to install beyond Python.\n\n```\npython -m pytest\n```\n\nThe project reads no environment variables.",
            "day to day": "- Tests are in `tests/`, one file per module, and run with `python -m pytest`.\n- Money is rounded once, at the end of `checkout`.\n- No linter or type check is configured.",
            "main modules": "| Module | Does |\n|---|---|\n| `cart.py` | `subtotal(items)`: price × quantity over every line |\n| `checkout.py` | `checkout(cart)`: the amount to charge |\n| `tests/test_checkout.py` | checks that checkout charges the subtotal |",
            "typical request": "1. The shop calls `checkout(cart)` in `checkout.py`.\n2. `checkout` asks `subtotal(cart[\"items\"])` in `cart.py`.\n3. The result is rounded to cents and returned.\n\nNothing is stored: every call works from the cart it is given.",
        },
        "diagrams": [
            "flowchart LR\n  shop[The shop] --> checkout[checkout.py]\n  checkout --> cart[cart.py]\n  checkout --> amount[Amount to charge]",
            "flowchart TD\n  tests[tests/test_checkout.py] --> checkout[checkout.py]\n  checkout --> cart[cart.py]",
        ],
        "suggested": [
            {"text": "Round money once, at the end of checkout, never inside cart.py.", "detail": "`checkout` rounds the subtotal; rounding earlier would lose cents.", "paths": [], "stages": [], "evidence": ["checkout.py", "cart.py"]},
            {"text": "Every module has a test file of the same name under tests/.", "detail": "", "paths": ["tests/**"], "stages": ["executor", "reviewer"], "evidence": ["tests/test_checkout.py"]},
        ],
        "talk_question": "Codes could be a fixed amount or a percentage. `checkout.py` rounds once at the end, so a percentage fits without touching `cart.py`. Should an expired code refuse the order, or charge full price and say so?",
        "talk_plan": "Then an expired code charges full price and the result says why. That keeps `checkout.py` small.",
        "plan_title": "Add discount codes to checkout",
        "plan_steps": ["`discount.py`: the codes, validation and `apply`", "`checkout.py`: a new `checkout_with_code`", "Tests for a valid, an unknown and an expired code"],
        "plan_convention": "An expired or unknown code never fails the order",
        "team": "**Soren:** a percentage with an expiry date covers every case the shop has today.\n\n**Vera:** the risk is rounding twice; keep it in one place.\n\n**Recommendation:** percentage codes, validated in a new `discount.py`, rounded once in `checkout`.",
        "meeting": {
            "title": "Refund rules", "summary": "The team settled how large refunds are handled and when the refund page ships. Whether shipping is refunded stayed open.",
            "decisions": [
                {"text": "A refund over 500 needs a person's approval before it is paid", "quote": "refunds over 500 have to be approved by a person", "who": "Ana", "standing": True},
                {"text": "The refund page ships before the winter sale", "quote": "the refund page has to be out before the winter sale", "standing": False},
                {"text": "Send customers a text message for each refund", "quote": "we text every customer", "standing": True}],
            "actions": [{"text": "Write the refund page", "quote": "I'll write the refund page by Friday", "who": "Ben", "due": "Friday"}],
            "questions": [{"text": "Is shipping refunded too?", "quote": "Do we refund shipping too?"}]},
        "chat": "This is the demo, so the answer is a prepared one. With a model connected, Atlas answers your question here directly. A chat belongs to no project: nothing is read and nothing is changed.",
    },
    "zh": {
        "discount_prompt": "给结算加上折扣码功能",
        "rounding_prompt": "修复购物车小计的舍入问题",
        "tests_prompt": "为空购物车补充测试",
        "reading": "正在阅读项目…",
        "lumusi": "Understanding: 顾客可以在结算时输入折扣码，在算出小计之后扣减。\nKind of work: `checkout` 里的一个小功能，外加一张折扣码表和一个校验函数。",
        "soren": "折扣码带一个百分比和一个过期日期。`checkout` 调用 `discount.apply(subtotal, code)`，自己保持简短。过期的码不改变价格，结果里会写明原因。",
        "question": "折扣码已过期时，结算应该怎么做？",
        "options": ["按原价结算，并说明折扣码没有生效", "拒绝这笔订单"],
        "atlas": "1. `discount.py`：折扣码、校验、`apply`\n2. `checkout.py`：新增 `checkout_with_code`\n3. 测试：有效的码、不存在的码、过期的码\n4. README 里加一行说明",
        "kai": "做完了。过期或不存在的折扣码不改变价格，结果里会写明原因，商店可以据此告诉顾客。\n\n- 新增 `discount.py`\n- `checkout.py` 新增 `checkout_with_code`，返回金额和一条说明\n- 新增四个测试，全部通过",
        "quinn": "三条路径都检查过了。舍入只在打完折之后做一次，所以 9.99 用 15% 的码收 8.49，而不是 8.50。可以交给你审了。",
        "summary": "结算现在支持折扣码。不存在或已过期的折扣码不改变价格，结果里会写明原因。",
        "changes": [
            ("结算时可以使用折扣码", "以前所有人都只能按原价付款。", ["checkout.py", "discount.py"]),
            ("折扣码不存在或已过期时，订单照常完成", "顾客按原价付款，并会看到原因。", ["discount.py"]),
        ],
        "try": ["下一笔 100 元的订单，用折扣码 `SPRING15`，应该收 85 元。"],
        "rounding_kai": "`subtotal` 直接把浮点数相加，所以 0.1 + 0.2 得到 0.30000000000000004。现在按「分」累加，最后只转换一次。并为这个例子加了测试。",
        "tests_kai": "正在写用例：空购物车、唯一一行数量为零的购物车、以及缺少 `items` 的情况。",
        "tests_more": "\n\n先对现有代码跑一遍，看哪些已经成立…",
        "brief": "shop-api 是一个小型 Python 库，负责商店的购物车和结算。\n\n- `cart.py`：`subtotal(items)` 把购物车每一行加起来。\n- `checkout.py`：`checkout(cart)` 返回应收金额。\n- 测试在 `tests/` 下，用 `pytest` 运行。",
        "sections": {
            "150-250 words": "shop-api 用来算出一个购物车应该收多少钱。它有两个模块：`cart.py` 负责把每一行加起来，`checkout.py` 把购物车变成应收金额。\n\n建议从 `checkout.py` 读起：只有十行，能看清各部分怎么配合。",
            "How to install it": "除了 Python 之外不需要安装任何东西。\n\n```\npython -m pytest\n```\n\n项目不读取任何环境变量。",
            "day to day": "- 测试在 `tests/` 下，每个模块一个文件，用 `python -m pytest` 运行。\n- 金额只在 `checkout` 的最后舍入一次。\n- 没有配置 linter 或类型检查。",
            "main modules": "| 模块 | 作用 |\n|---|---|\n| `cart.py` | `subtotal(items)`：每一行的单价 × 数量之和 |\n| `checkout.py` | `checkout(cart)`：应收金额 |\n| `tests/test_checkout.py` | 检查结算收取的是小计 |",
            "typical request": "1. 商店调用 `checkout.py` 里的 `checkout(cart)`。\n2. `checkout` 调用 `cart.py` 里的 `subtotal(cart[\"items\"])`。\n3. 结果舍入到分后返回。\n\n不保存任何状态：每次调用都只用传进来的购物车。",
        },
        "diagrams": [
            "flowchart LR\n  shop[商店] --> checkout[checkout.py]\n  checkout --> cart[cart.py]\n  checkout --> amount[应收金额]",
            "flowchart TD\n  tests[tests/test_checkout.py] --> checkout[checkout.py]\n  checkout --> cart[cart.py]",
        ],
        "suggested": [
            {"text": "金额只在 checkout 的最后舍入一次，不要在 cart.py 里舍入。", "detail": "`checkout` 对小计做舍入；提前舍入会丢分。", "paths": [], "stages": [], "evidence": ["checkout.py", "cart.py"]},
            {"text": "每个模块在 tests/ 下都有一个同名的测试文件。", "detail": "", "paths": ["tests/**"], "stages": ["executor", "reviewer"], "evidence": ["tests/test_checkout.py"]},
        ],
        "talk_question": "折扣码可以是固定金额，也可以是百分比。`checkout.py` 只在最后舍入一次，所以用百分比不需要改 `cart.py`。折扣码过期时，是拒绝订单，还是按原价结算并说明原因？",
        "talk_plan": "那就这样：过期的码按原价结算，结果里写明原因。这样 `checkout.py` 可以保持简短。",
        "plan_title": "给结算加上折扣码",
        "plan_steps": ["`discount.py`：折扣码、校验和 `apply`", "`checkout.py`：新增 `checkout_with_code`", "测试：有效的码、不存在的码、过期的码"],
        "plan_convention": "过期或不存在的折扣码不能让订单失败",
        "team": "**Soren：** 带过期日期的百分比折扣能覆盖商店现在的所有情况。\n\n**Vera：** 风险在于舍入两次，要只在一个地方做。\n\n**建议：** 用百分比折扣码，在新的 `discount.py` 里校验，在 `checkout` 里只舍入一次。",
        "meeting": {
            "title": "退款规则", "summary": "团队定下了大额退款怎么处理，以及退款页面的上线时间。运费退不退还没有定。",
            "decisions": [
                {"text": "退款超过 500 元，付款前必须由人工审核", "quote": "退款超过 500 元要人工审核", "who": "小安", "standing": True},
                {"text": "退款页面在年货节之前上线", "quote": "退款页面要赶在年货节之前上线", "standing": False},
                {"text": "每笔退款都给顾客发短信", "quote": "每个顾客都发短信", "standing": True}],
            "actions": [{"text": "写退款页面", "quote": "我周五前把退款页面写完", "who": "小本", "due": "周五"}],
            "questions": [{"text": "运费要不要一起退？", "quote": "运费退不退"}]},
        "chat": "这是演示模式，所以这里的回答是预置的。接上模型后，Atlas 会在这里直接回答你的问题。聊天不属于任何项目：不读任何文件，也不改任何东西。",
    },
}

DISCOUNT_PY = '''from datetime import date

CODES = {
    "SPRING15": {"percent": 15, "expires": date(2027, 6, 30)},
    "WELCOME10": {"percent": 10, "expires": date(2026, 1, 31)},
}


def apply(amount, code, today=None):
    """The amount after `code`, and a note saying what happened to the code."""
    if not code:
        return amount, ""
    entry = CODES.get(code.strip().upper())
    if entry is None:
        return amount, "unknown code"
    if (today or date.today()) > entry["expires"]:
        return amount, "code expired"
    return amount * (100 - entry["percent"]) / 100, f"{entry['percent']}% off"
'''
CHECKOUT_PY = '''from cart import subtotal
from discount import apply


def checkout(cart):
    """The amount to charge for a cart."""
    return round(subtotal(cart["items"]), 2)


def checkout_with_code(cart, code):
    """The amount to charge with a discount code, and a note about the code."""
    amount, note = apply(subtotal(cart["items"]), code)
    return round(amount, 2), note
'''
TEST_DISCOUNT_PY = '''from datetime import date

from discount import apply


def test_valid_code_takes_its_percentage():
    assert apply(100, "spring15", today=date(2027, 1, 1)) == (85.0, "15% off")


def test_unknown_code_changes_nothing():
    assert apply(100, "NOPE") == (100, "unknown code")


def test_expired_code_charges_full_price():
    assert apply(100, "WELCOME10", today=date(2026, 6, 1)) == (100, "code expired")
'''
TEST_CHECKOUT_PY = SEED_FILES["tests/test_checkout.py"] + '''

def test_a_code_is_rounded_once_after_the_discount():
    from checkout import checkout_with_code
    assert checkout_with_code({"items": [{"price": 9.99, "qty": 1}]}, "SPRING15") == (8.49, "15% off")
'''
CART_FIXED_PY = '''def subtotal(items):
    """Sum of price * quantity for every line in the cart, exact to the cent."""
    cents = sum(round(item["price"] * 100) * item["qty"] for item in items)
    return cents / 100
'''
TEST_CART_PY = '''from cart import subtotal


def test_subtotal_is_exact_to_the_cent():
    assert subtotal([{"price": 0.1, "qty": 1}, {"price": 0.2, "qty": 1}]) == 0.3
'''


def git(cwd: Path, *args: str) -> None:
    subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True)


def make_repo(root: Path) -> None:
    for name, content in SEED_FILES.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content)
    git(root, "init", "-q", "-b", "main")
    git(root, "config", "user.name", "Demo")
    git(root, "config", "user.email", "demo@example.com")
    git(root, "config", "commit.gpgsign", "false")
    git(root, "add", "-A")
    git(root, "commit", "-q", "-m", "Cart and checkout")


def build_pipeline(text: dict, speed: float):
    async def pause(seconds: float) -> None:
        await asyncio.sleep(seconds * speed)

    async def say(emitter, agent: str, content: str, *, cps: float = 55) -> None:
        name, color = AGENTS[agent]
        await emitter.emit("agent_start", {"agent": agent, "display_name": name, "color": color, "model": MODEL})
        # A few characters at a time, the way a model streams.
        for i in range(0, len(content), 3):
            await emitter.emit("token", {"agent": agent, "content": content[i:i + 3]})
            await pause(3 / cps)
        await emitter.emit("agent_done", {"agent": agent, "token_stats": {}})
        await pause(0.5)

    def write(task, files: dict) -> None:
        for name, content in files.items():
            target = Path(task.execution_path) / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content)

    async def rules_carried(emitter, task, agents) -> None:
        """Say which of the project's rules this task carried (the real ones, read by the real code)."""
        from agent_team.server import app as backend
        context = backend._projects.context_for_task(task) if backend._projects else None
        if context is None or not context.available:
            return
        for agent in agents:
            context.block(agent)
        await emitter.emit("project_context", context.report())

    def keep_plan(task) -> None:
        """The plan a task stopped at stays among its project's artifacts, as after a real run."""
        from agent_team.projects.types import ArtifactRecord
        from agent_team.server import app as backend
        if backend._projects and task.project_id:
            backend._projects.store.add_artifact(ArtifactRecord(
                id="", project_id=task.project_id, task_id=task.id, kind="plan", title=task.title,
                content=text["atlas"], created_at="", agent="Atlas"))

    async def may_test(emitter, task):
        """The project's answer about running its tests, asked for once, as the real pipeline does."""
        from agent_team.server import app as backend
        consent = backend._projects.test_consent(task) if backend._projects else None
        if consent is not None and not consent.get():
            ask = "May this project's tests be run before each review?"
            await emitter.emit("waiting_for_user", {
                "agent": "REV_QUINN", "about": "tests", "question": ask,
                "questions": [{"id": "q1", "text": ask, "multi": False, "options": ["Run them", "Don't run them"]}],
            })
            consent.set("yes" if (await emitter.receive()).get("content") == "Run them" else "no")
        return consent

    async def tested(emitter, task, consent) -> None:
        """Run the sample project's tests for real, and show how they went."""
        from agent_team.files.testrun import TestReport, TestRun, sandbox_works
        await emitter.emit("stage", {"stage": "reviewer"})
        if consent is None:
            return
        if not sandbox_works():
            report = TestReport("not_run", reason="no_sandbox")
        elif consent.get() != "yes":
            report = TestReport("not_run", reason="refused")
        else:
            await emitter.emit("tests", {"status": "running"})
            async with TestRun(task.execution_path, {}) as run:
                report = await run.run()
            await pause(0.8)
        await emitter.emit("tests", report.to_dict())

    async def report(emitter, task) -> None:
        """The change report: prepared words, with sizes and places counted by the real code."""
        from agent_team.files.change_report import locate, measure
        base = Path(task.execution_path)
        git(base, "add", "-A")
        names = subprocess.run(["git", "diff", "--cached", "--name-only"], cwd=base, capture_output=True, text=True).stdout.split()
        before = {}
        for name in names:
            old = subprocess.run(["git", "show", f"HEAD:{name}"], cwd=base, capture_output=True, text=True)
            before[base / name] = old.stdout if old.returncode == 0 else None
        facts = measure(base, before)
        await emitter.emit("change_report", {
            **facts, "affects": [], "try": text["try"],
            "changes": [{"what": what, "why": why, "places": locate("; ".join(where), facts["files"])}
                        for what, why, where in text["changes"]],
        })

    async def planned(emitter, task) -> None:
        """A task that builds the plan a discussion reached: no question, no planning."""
        await emitter.emit("status", {"message": text["reading"], "phase": "setup"})
        await pause(0.6)
        await emitter.emit("stages", {"stages": ["executor", "reviewer"]})
        write(task, {"discount.py": DISCOUNT_PY, "checkout.py": CHECKOUT_PY,
                     "tests/test_discount.py": TEST_DISCOUNT_PY, "tests/test_checkout.py": TEST_CHECKOUT_PY})
        consent = await may_test(emitter, task)
        await say(emitter, "EXEC_KAI", text["kai"])
        await tested(emitter, task, consent)
        await say(emitter, "REV_QUINN", text["quinn"])
        await emitter.emit("outcome", {"summary": text["summary"], "verdict": "approved"})
        await report(emitter, task)
        await rules_carried(emitter, task, ["EXEC_KAI", "REV_QUINN"])
        await emitter.emit("complete", {"model": MODEL, "token_summary": {"total": 9120}})

    async def discount(emitter, task) -> None:
        await emitter.emit("status", {"message": text["reading"], "phase": "setup"})
        await pause(1.0)
        await emitter.emit("stages", {"stages": ["orchestrator", "thinker", "planner", "executor", "reviewer"]})
        await say(emitter, "ORCH_LUMUSI", text["lumusi"])
        await emitter.emit("waiting_for_user", {
            "agent": "ORCH_LUMUSI",
            "question": text["question"],
            "questions": [{"id": "q1", "text": text["question"], "multi": False, "options": text["options"]}],
        })
        await emitter.receive()
        await pause(0.6)
        await say(emitter, "THINK_SOREN", text["soren"])
        await say(emitter, "PLAN_ATLAS", text["atlas"])
        while True:     # as the real pipeline does: nothing is built until the plan is accepted
            await emitter.emit("waiting_for_user", {
                "agent": "PLAN_ATLAS", "about": "plan", "question": "The plan is ready. Build it?",
                "questions": [{"id": "q1", "text": "The plan is ready. Build it?", "multi": False,
                               "options": ["Build it", "Keep the plan only"]}],
            })
            said = (await emitter.receive()).get("content")
            if said == "Keep the plan only":
                await emitter.emit("stages", {"stages": ["orchestrator", "thinker", "planner"]})
                keep_plan(task)
                await emitter.emit("complete", {"model": MODEL, "token_summary": {"total": 7310}})
                return
            if said == "Build it":
                break
            await say(emitter, "PLAN_ATLAS", text["atlas"])
        consent = await may_test(emitter, task)
        await emitter.emit("stage", {"stage": "executor"})
        write(task, {"discount.py": DISCOUNT_PY})
        await pause(0.8)
        write(task, {"checkout.py": CHECKOUT_PY, "tests/test_discount.py": TEST_DISCOUNT_PY})
        await say(emitter, "EXEC_KAI", text["kai"])
        write(task, {
            "tests/test_checkout.py": TEST_CHECKOUT_PY,
            "README.md": SEED_FILES["README.md"]
            + "\n`checkout_with_code(cart, code)` takes a discount code. An unknown or expired code\nleaves the price unchanged and the note says why.\n",
        })
        await tested(emitter, task, consent)
        await say(emitter, "REV_QUINN", text["quinn"])
        await emitter.emit("outcome", {"summary": text["summary"], "verdict": "approved"})
        await report(emitter, task)
        await rules_carried(emitter, task, ["PLAN_ATLAS", "EXEC_KAI", "REV_QUINN"])
        await emitter.emit("complete", {"model": MODEL, "token_summary": {"total": 18452}})

    async def rounding(emitter, task) -> None:
        write(task, {"cart.py": CART_FIXED_PY, "tests/test_cart.py": TEST_CART_PY})
        await say(emitter, "EXEC_KAI", text["rounding_kai"], cps=4000)
        await emitter.emit("complete", {"model": MODEL, "token_summary": {"total": 6210}})

    async def tests(emitter, task) -> None:
        # Still running while the recording is made.
        name, color = AGENTS["EXEC_KAI"]
        await emitter.emit("agent_start", {"agent": "EXEC_KAI", "display_name": name, "color": color, "model": MODEL})
        await emitter.emit("token", {"agent": "EXEC_KAI", "content": text["tests_kai"]})
        await asyncio.sleep(40)
        await emitter.emit("token", {"agent": "EXEC_KAI", "content": text["tests_more"]})
        await asyncio.sleep(3600)

    async def pipeline(emitter, task) -> None:
        if task.prior_plan:
            await planned(emitter, task)
        elif task.prompt == text["rounding_prompt"]:
            await rounding(emitter, task)
        elif task.prompt == text["tests_prompt"]:
            await tests(emitter, task)
        else:
            await discount(emitter, task)

    return pipeline


def build_project_model(text: dict, speed: float):
    """Prepared answers for what a project asks a model: its documents, and its discussions."""
    import json

    from agent_team.llm.base import TokenStats, note_usage

    async def model(system_prompt: str = "", messages: list | None = None, **_) -> str:
        await asyncio.sleep(0.5 * speed)
        asked = (messages or [{}])[-1].get("content", "").rsplit("---", 1)[-1]
        said = sum(1 for m in messages or [] if m["role"] == "user")
        note_usage(TokenStats(1400 + 900 * said, 1100 + 350 * said))      # as a real source would report
        if "belongs to no project" in system_prompt and said < 2:
            return text["chat"]
        if system_prompt.startswith("You are Atlas"):
            if said < 2:
                return text["talk_question"]
            steps = "\n".join(f"- {step}" for step in text["plan_steps"])
            return (f"{text['talk_plan']}\n\n<plan>\ntitle: {text['plan_title']}\nsteps:\n{steps}\n"
                    f"files:\n- discount.py\n- checkout.py\n- tests/test_discount.py\n"
                    f"conventions:\n- {text['plan_convention']}\n</plan>")
        if "notes or transcript of a team's meeting" in system_prompt:
            return json.dumps(text["meeting"], ensure_ascii=False)
        if "Mermaid" in system_prompt:
            return text["diagrams"][0 if "talk to each other" in asked else 1]
        if "JSON array" in system_prompt:
            return json.dumps(text["suggested"], ensure_ascii=False)
        for marker, written in text["sections"].items():
            if marker in asked:
                return written
        return text["brief"]

    async def team_round(request: str, folder: str, on_status) -> str:
        for agent in ("THINK_SOREN", "PLAN_ATLAS", "REV_QUINN"):
            on_status(AGENTS[agent][0])       # who is working; the interface words it
            await asyncio.sleep(0.8 * speed)
        note_usage(TokenStats(21400, 6900))
        return text["team"]

    return model, team_round


class DemoProvider:
    key_provider = None

    async def list_models(self):
        return [MODEL]

    def get_active_model(self):
        return MODEL

    async def health_check(self):
        return {"status": "ok"}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--home", type=Path, default=None, help="where to put the sample project and data")
    parser.add_argument("--lang", choices=sorted(TEXT), default="en")
    parser.add_argument("--speed", type=float, default=1.0, help="multiply every pause (0.2 is five times faster)")
    args = parser.parse_args()

    home = (args.home or Path(tempfile.mkdtemp(prefix="agent-team-demo-"))).resolve()
    repo = home / "shop-api"
    if not repo.exists():
        make_repo(repo)
    # Before importing the backend: it decides where to write when it loads.
    os.environ["AGENT_TEAM_DATA_HOME"] = str(home / "state")
    (home / "state").mkdir(parents=True, exist_ok=True)
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "src"))
    os.chdir(home)

    import uvicorn

    from agent_team.server import app as backend

    text = TEXT[args.lang]
    backend._run_task_pipeline = build_pipeline(text, args.speed)
    # Documents and discussions ask the model here, and a team round there.
    import agent_team.llm as llm
    llm.call_llm, backend._team_round = build_project_model(text, args.speed)
    backend.get_provider = lambda *_: DemoProvider()
    backend.get_active_provider_name = lambda: "demo"
    backend.get_active_model = lambda: MODEL
    backend.list_providers = lambda: ["demo"]

    started = backend.app.router.lifespan_context

    @asynccontextmanager
    async def with_seed_tasks(app):
        async with started(app):
            manager = app.state.task_manager
            if not manager.list_tasks():
                manager.create(text["rounding_prompt"], execution_path=str(repo))
                manager.create(text["tests_prompt"], execution_path=str(repo))
            yield

    backend.app.router.lifespan_context = with_seed_tasks

    print(f"Sample project: {repo}")
    print(f"Open http://127.0.0.1:{args.port}/app/ and start a task with: {text['discount_prompt']}")
    uvicorn.run(backend.app, host="127.0.0.1", port=args.port, log_level="warning")


if __name__ == "__main__":
    main()
