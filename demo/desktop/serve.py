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
        "atlas": "1. `discount.py`: codes, validation, `apply`\n2. `checkout.py`: take an optional `code`\n3. Tests for a valid code, an unknown code and an expired one\n4. A line in the README",
        "kai": "Done. An expired or unknown code leaves the price as it was and the result says why, so the shop can tell the customer.\n\n- `discount.py` is new\n- `checkout.py` now returns the amount and a note\n- three new tests, all passing",
        "quinn": "Checked the three paths. Rounding happens once, after the discount, so a 15% code on 9.99 charges 8.49 and not 8.50. Ready for you to review.",
        "summary": "Checkout now takes a discount code. An unknown or expired code leaves the price as it was, and the result says why.",
        "rounding_kai": "`subtotal` summed floats, so 0.1 + 0.2 came out as 0.30000000000000004. It now adds in cents and converts once at the end. Added a test with that exact case.",
        "tests_kai": "Writing the cases: an empty cart, a cart whose only line has quantity zero, and a missing `items` key.",
        "tests_more": "\n\nRunning them against the current code to see which already hold…",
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
        "atlas": "1. `discount.py`：折扣码、校验、`apply`\n2. `checkout.py`：接收可选的 `code`\n3. 测试：有效的码、不存在的码、过期的码\n4. README 里加一行说明",
        "kai": "做完了。过期或不存在的折扣码不改变价格，结果里会写明原因，商店可以据此告诉顾客。\n\n- 新增 `discount.py`\n- `checkout.py` 现在返回金额和一条说明\n- 新增三个测试，全部通过",
        "quinn": "三条路径都检查过了。舍入只在打完折之后做一次，所以 9.99 用 15% 的码收 8.49，而不是 8.50。可以交给你审了。",
        "summary": "结算现在支持折扣码。不存在或已过期的折扣码不改变价格，结果里会写明原因。",
        "rounding_kai": "`subtotal` 直接把浮点数相加，所以 0.1 + 0.2 得到 0.30000000000000004。现在按「分」累加，最后只转换一次。并为这个例子加了测试。",
        "tests_kai": "正在写用例：空购物车、唯一一行数量为零的购物车、以及缺少 `items` 的情况。",
        "tests_more": "\n\n先对现有代码跑一遍，看哪些已经成立…",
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


def checkout(cart, code=None):
    """The amount to charge for a cart, and a note about the discount code."""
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
TEST_CHECKOUT_PY = '''from checkout import checkout


def test_checkout_charges_the_subtotal():
    cart = {"items": [{"price": 4.5, "qty": 2}]}
    assert checkout(cart) == (9.0, "")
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
        write(task, {"discount.py": DISCOUNT_PY})
        await pause(0.8)
        write(task, {"checkout.py": CHECKOUT_PY, "tests/test_discount.py": TEST_DISCOUNT_PY})
        await say(emitter, "EXEC_KAI", text["kai"])
        write(task, {
            "tests/test_checkout.py": TEST_CHECKOUT_PY,
            "README.md": SEED_FILES["README.md"]
            + "\nPass a discount code as `checkout(cart, code)`. An unknown or expired code\nleaves the price unchanged and the note says why.\n",
        })
        await say(emitter, "REV_QUINN", text["quinn"])
        await emitter.emit("outcome", {"summary": text["summary"], "verdict": "approved"})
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
        if task.prompt == text["rounding_prompt"]:
            await rounding(emitter, task)
        elif task.prompt == text["tests_prompt"]:
            await tests(emitter, task)
        else:
            await discount(emitter, task)

    return pipeline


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
