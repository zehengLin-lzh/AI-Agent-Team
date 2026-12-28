"""The words the project code says to the user, in the user's language.

Errors and the short notes kept on a rule are written by the backend, so
they are worded here rather than in the interface. The English sentence is
the key; a sentence with no translation is said in English.
"""
from __future__ import annotations

from contextvars import ContextVar

# The language of the request being served. The routes set it; a job started
# by a request (an analysis, a reply) keeps the language it was started in.
LANGUAGE: ContextVar[str] = ContextVar("agent_team_language", default="en")

ZH = {
    # errors
    "Not found": "找不到",
    "Choose a folder.": "请选择一个文件夹。",
    "Folder not found: {path}": "找不到文件夹：{path}",
    "Not a folder: {path}": "这不是文件夹：{path}",
    "That is not a git address.": "这不是一个 git 地址。",
    "Choose where to clone it.": "请选择克隆到哪里。",
    "Choose where to put the new project: a full path.": "请写明新项目放在哪里：要完整的路径。",
    "{path} is inside the Git repository {root}. Choose a place outside it.":
        "{path} 在 Git 仓库 {root} 里面。请换一个仓库外面的位置。",
    "Could not make the folder {path}.": "没能新建文件夹 {path}。",
    "{path} already exists and is not empty.": "{path} 已经存在，而且不是空的。",
    "Could not run git: {reason}": "无法运行 git：{reason}",
    "Git is not installed on this computer. Install it first (on a Mac: xcode-select --install).":
        "这台电脑上没有安装 Git。请先安装（Mac 上在「终端」里运行 xcode-select --install）。",
    "The clone took too long and was stopped.": "克隆用时太长，已停止。",
    "git clone failed: {reason}": "git clone 失败：{reason}",
    "A task of this project is still running.": "这个项目还有任务在运行。",
    "Some changes could not be saved to the project's repository. Removing the project deletes them.":
        "有些改动没法存到项目的仓库里。移除项目会把这些改动删掉。",
    "Rule files are changed in the repository, not here.": "规则文件要在仓库里改，不能在这里改。",
    "A rule needs some text.": "规则不能为空。",
    "That is already one of this project's rules.": "这个项目已经有这条规则了。",
    "Unknown rule status: {status}": "未知的规则状态：{status}",
    "Only a suggestion can wait to be accepted.": "只有建议规则才能处于“待接受”。",
    "This rule is read from the project's files. Switch it off instead.":
        "这条规则是从项目文件里读出来的，不能删除，可以把它关掉。",
    "There are no active rules to export.": "没有生效的规则可以导出。",
    "The project is already being analysed.": "这个项目正在分析中。",
    "Say what you want to discuss.": "请先说说想讨论什么。",
    "Say what you want to talk about.": "请先说说想聊什么。",
    "Say something first.": "请先输入内容。",
    "That message is too long (at most {limit} characters).": "这条消息太长了（最多 {limit} 个字符）。",
    "That rule is too long (at most {limit} characters).": "这条规则太长了（最多 {limit} 个字符）。",
    "A reply is still being written.": "上一条回复还没写完。",
    "The team is not available here.": "这里没有可用的团队。",
    "This discussion has no plan yet.": "这个讨论还没有计划。",
    "This chat belongs to no project, so there is nowhere to keep its plan.":
        "这个聊天不属于任何项目，计划没有地方可存。",
    "Tasks are not available here.": "这里不能创建任务。",
    "Choose the project to build this in.": "请选择在哪个项目里实现。",
    "The task this plan started is still running.": "这份计划启动的任务还在运行。",
    "Only a plan can be built.": "只有计划才能实现。",
    "This plan has been built already, or belongs to a discussion.": "这份计划已经实现过了，或者属于一个讨论。",
    # meetings
    "Paste the notes of the meeting first.": "请先贴上会议记录。",
    "These notes have been read already.": "这份会议记录已经读过了。",
    "Reading the notes was stopped.": "读取会议记录被中断了。",
    "The AI's answer could not be read. Try again, or pick a stronger model.":
        "没能读懂 AI 的回答。请重试，或换一个更强的模型。",
    "This meeting is approved and can no longer be changed.": "这次会议已经批准，不能再改了。",
    "The notes of this meeting have not been read yet.": "这次会议的记录还没有读完。",
    "This cannot be empty.": "这里不能为空。",
    "That is too long (at most {limit} characters).": "太长了（最多 {limit} 个字符）。",
    "Only a decision can become a rule.": "只有决定才能成为规则。",
    "Say yes or no to every decision first.": "请先对每条决定选择同意或不同意。",
    "Nothing is left to keep from this meeting.": "这次会议没有留下要保存的内容。",
    "Decided in the meeting “{title}”": "在会议“{title}”里定下的",
    # the request of a task that builds a kept plan
    "Build the plan: {title}": "实现计划：{title}",
    "The plan below is accepted: build it now and write the files. "
    "It was made for this request, and a wish there for only a plan is done:":
        "计划已经确认，现在按计划实现，把文件写出来。计划是为下面这个请求做的；其中「只出计划」的部分已经完成：",
    "That text has characters that cannot be stored.": "这段文字里有无法保存的字符。",
    # notes kept on rules
    "Exported from the rules below, for other tools. Agents here are given the rules themselves, not this copy.":
        "由下面的规则导出，给其他工具读。这里的 agent 拿到的是规则本身，不是这份副本。",
    "Agreed in the discussion “{title}”": "在讨论“{title}”里定下的",
    "Agreed in the chat “{title}”": "在聊天“{title}”里定下的",
    "The project has no files to read.": "这个项目没有可读的文件。",
}


def say(template: str, language: str | None = None, **params) -> str:
    """One sentence in the language asked for, or in the request's."""
    language = (language or LANGUAGE.get() or "en").lower()
    if language.startswith("zh"):
        template = ZH.get(template, template)
    return template.format(**params) if params else template
