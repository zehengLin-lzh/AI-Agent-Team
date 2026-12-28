"""REST API for projects: their rules, documents, artifacts and discussions.

    POST   /projects                         add a folder, or clone a repository
    GET    /projects                         list
    GET    /projects/{id}                    one project (poll while it is analysed)
    DELETE /projects/{id}                    forget it (files on disk stay)
    POST   /projects/{id}/analysis           write its documents and suggest rules
    GET    /projects/{id}/docs               the documents
    GET    /projects/{id}/rules              its rules
    POST   /projects/{id}/rules              add one
    PATCH  /projects/{id}/rules/{rule}       accept, ignore, switch, edit
    DELETE /projects/{id}/rules/{rule}
    POST   /projects/{id}/rules/accept-all
    POST   /projects/{id}/rules/export       write them into the repository as a rule file
    GET    /projects/{id}/artifacts          what its tasks produced
    GET    /projects/{id}/artifacts/{a}
    POST   /projects/{id}/artifacts/{a}/build   build a plan a task stopped at, in a new task
    POST   /projects/{id}/meetings           keep a meeting's notes, and have them read
    GET    /projects/{id}/meetings           list
    GET    /projects/{id}/meetings/{m}       one (poll while its notes are read)
    PATCH  /projects/{id}/meetings/{m}/items/{i}   say yes or no to an item, or reword it
    POST   /projects/{id}/meetings/{m}/retry       read the notes again after a failure
    POST   /projects/{id}/meetings/{m}/approve     keep it: an artifact, and rules
    DELETE /projects/{id}/meetings/{m}
    POST   /projects/{id}/discussions        start a discussion
    POST   /discussions                      start a chat that belongs to no project
    GET    /discussions                      every discussion and chat
    GET    /discussions/{id}                 one (poll while a reply is written)
    POST   /discussions/{id}/messages        say something; team=true asks the whole team
    POST   /discussions/{id}/implement       build its plan in a coding task (a chat names the project)
    POST   /discussions/{id}/save-plan       keep its plan as an artifact
    DELETE /discussions/{id}
"""
import asyncio
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, ConfigDict, StrictBool

from agent_team.projects import (
    ProjectConflictError, ProjectInputError, ProjectNotFoundError, ProjectService, UnsavedChangesError,
)
from agent_team.projects.messages import LANGUAGE, say as worded
from agent_team.config import MAX_INPUT_LENGTH
from agent_team.security.validator import sanitize_text
from agent_team.server.auth import require_token
from agent_team.tasks import TaskConflictError, TaskInputError


def get_projects(request: Request) -> ProjectService:
    return request.app.state.projects


def language_of(request: Request) -> str:
    """The language to write documents in: the one the client's interface asks for."""
    wanted = (request.headers.get("accept-language") or "").strip().lower()
    return "zh" if wanted.startswith("zh") else "en"


class AddProjectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source: Literal["local", "git", "new"] = "local"
    path: str = ""          # local: the folder; new: the folder to make
    url: str = ""           # git: what to clone
    dest: str = ""          # git: the folder to clone into
    analyze: bool = False


class ProjectChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    run_tests: StrictBool       # may its tests be run before a review


class RuleRequest(BaseModel):
    text: str
    paths: list[str] = []
    detail: str = ""


class RuleChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["active", "proposed", "off", "ignored"] | None = None
    text: str | None = None
    paths: list[str] | None = None
    detail: str | None = None


class AcceptAllRequest(BaseModel):
    discussion_id: str | None = None


class MessageRequest(BaseModel):
    content: str = ""
    team: bool = False


class MeetingRequest(BaseModel):
    notes: str = ""
    title: str = ""


class ItemChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: Literal["proposed", "accepted", "rejected"] | None = None
    standing: StrictBool | None = None
    text: str | None = None
    who: str | None = None
    due: str | None = None


class ImplementRequest(BaseModel):
    project_id: str | None = None      # required for a chat that belongs to no project


def _fail(exc: Exception) -> HTTPException:
    """The response for an error the routes expect, said in the request's language."""
    if isinstance(exc, ProjectNotFoundError):
        return HTTPException(status_code=404, detail=worded("Not found"))
    detail = exc.worded() if hasattr(exc, "worded") else str(exc)
    if isinstance(exc, UnsavedChangesError):
        detail = {"code": "unsaved_changes", "message": detail, "files": exc.titles}
    if isinstance(exc, (ProjectConflictError, TaskConflictError)):
        return HTTPException(status_code=409, detail=detail)
    return HTTPException(status_code=422, detail=detail)


async def _speak(request: Request) -> None:
    # Async on purpose: it must run in the request's own context for the routes to see it.
    LANGUAGE.set(language_of(request))


def _sound(*values) -> None:
    """Refuse text that cannot be stored or handed to git: a NUL, or half of a surrogate pair."""
    for value in values:
        for text in (value if isinstance(value, (list, tuple)) else [value]):
            if isinstance(text, str) and ("\x00" in text or any(0xD800 <= ord(c) <= 0xDFFF for c in text)):
                raise HTTPException(status_code=422,
                                    detail=worded("That text has characters that cannot be stored."))


MAX_RULE_CHARS = 12_000     # one rule is carried to the agents whole: no longer than a rule file may be


def _rule_sized(*values) -> None:
    """Refuse a rule too long to hand to every agent that works under it."""
    if any(isinstance(text, str) and len(text) > MAX_RULE_CHARS for text in values):
        raise HTTPException(status_code=422, detail=worded(
            "That rule is too long (at most {limit} characters).", limit=MAX_RULE_CHARS))


_HANDLED = (ProjectNotFoundError, ProjectConflictError, ProjectInputError, TaskConflictError, TaskInputError)
_http = [Depends(require_token), Depends(_speak)]
router = APIRouter(prefix="/projects", tags=["projects"], dependencies=_http)
discussions_router = APIRouter(prefix="/discussions", tags=["projects"], dependencies=_http)


async def _described(projects: ProjectService, project) -> dict:
    # Git says where the repository stands, off the event loop; the store is read on it.
    return projects.describe(project, await asyncio.to_thread(projects.head_of, project))


# ── projects ────────────────────────────────────────────────────────────


@router.get("")
async def list_projects(projects: ProjectService = Depends(get_projects)):
    return {"projects": [await _described(projects, p) for p in projects.list()]}


@router.post("", status_code=201)
async def add_project(body: AddProjectRequest, request: Request, response: Response,
                      projects: ProjectService = Depends(get_projects)):
    language = language_of(request)
    _sound(body.path, body.url, body.dest)
    try:
        if body.source == "git":
            project, created = await projects.add_git(
                body.url, body.dest, analyze=body.analyze, language=language,
            )
        elif body.source == "new":
            project, created = await projects.add_new(body.path, language=language)
        else:
            project, created = await projects.add_local(
                body.path, analyze=body.analyze, language=language,
            )
    except _HANDLED as exc:
        raise _fail(exc)
    if not created:
        response.status_code = 200
    return await _described(projects, project)


@router.get("/{project_id}")
async def get_project(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return await _described(projects, projects.get(project_id))
    except _HANDLED as exc:
        raise _fail(exc)


@router.delete("/{project_id}", status_code=204)
async def delete_project(project_id: str, discard: bool = False,
                         projects: ProjectService = Depends(get_projects)):
    try:
        await projects.delete(project_id, discard)
    except _HANDLED as exc:
        raise _fail(exc)


@router.patch("/{project_id}")
async def change_project(project_id: str, body: ProjectChange,
                         projects: ProjectService = Depends(get_projects)):
    try:
        return await _described(projects, projects.set_run_tests(project_id, body.run_tests))
    except _HANDLED as exc:
        raise _fail(exc) from None


@router.post("/{project_id}/analysis", status_code=202)
async def start_analysis(project_id: str, request: Request,
                         projects: ProjectService = Depends(get_projects)):
    try:
        return await _described(projects, projects.start_analysis(project_id, language_of(request)))
    except _HANDLED as exc:
        raise _fail(exc)


@router.get("/{project_id}/docs")
async def get_docs(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        project = projects.get(project_id)
        return projects.docs(project_id, await asyncio.to_thread(projects.head_of, project))
    except _HANDLED as exc:
        raise _fail(exc)


# ── rules ───────────────────────────────────────────────────────────────


@router.get("/{project_id}/rules")
async def list_rules(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        # What the project's own files say is read again first: it is cheap, and
        # a rule read from a Makefile has to follow the Makefile.
        await projects.refresh(project_id)
        return {"rules": [r.to_dict() for r in projects.rules(project_id)]}
    except _HANDLED as exc:
        raise _fail(exc)


@router.post("/{project_id}/rules", status_code=201)
async def add_rule(project_id: str, body: RuleRequest,
                   projects: ProjectService = Depends(get_projects)):
    _sound(body.text, body.paths, body.detail)
    _rule_sized(body.text, body.detail)
    try:
        return projects.add_rule(project_id, body.text, body.paths, body.detail).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


# Declared before the routes that take a rule id, which would otherwise claim these names.
@router.post("/{project_id}/rules/accept-all")
async def accept_all_rules(project_id: str, body: AcceptAllRequest | None = None,
                           projects: ProjectService = Depends(get_projects)):
    try:
        rules = projects.accept_all(project_id, body.discussion_id if body else None)
    except _HANDLED as exc:
        raise _fail(exc)
    return {"rules": [r.to_dict() for r in rules]}


@router.post("/{project_id}/rules/export")
async def export_rules(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        path, count = projects.export_rules(project_id)
    except _HANDLED as exc:
        raise _fail(exc)
    except OSError as exc:
        raise HTTPException(status_code=422, detail=f"Could not write the rule file: {exc}")
    return {"path": path, "rules": count}


@router.patch("/{project_id}/rules/{rule_id:path}")
async def change_rule(project_id: str, rule_id: str, body: RuleChange,
                      projects: ProjectService = Depends(get_projects)):
    _sound(body.text, body.paths, body.detail)
    _rule_sized(body.text, body.detail)
    try:
        return projects.update_rule(
            project_id, rule_id, status=body.status, text=body.text, paths=body.paths,
            detail=body.detail,
        ).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.delete("/{project_id}/rules/{rule_id:path}", status_code=204)
async def delete_rule(project_id: str, rule_id: str,
                      projects: ProjectService = Depends(get_projects)):
    try:
        projects.delete_rule(project_id, rule_id)
    except _HANDLED as exc:
        raise _fail(exc)


# ── artifacts ───────────────────────────────────────────────────────────


@router.post("/{project_id}/artifacts/{artifact_id}/build", status_code=201)
async def build_plan(project_id: str, artifact_id: str,
                     projects: ProjectService = Depends(get_projects)):
    try:
        return projects.build_plan(project_id, artifact_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.get("/{project_id}/artifacts")
async def list_artifacts(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return {"artifacts": [a.summary() for a in projects.artifacts(project_id)]}
    except _HANDLED as exc:
        raise _fail(exc)


@router.get("/{project_id}/artifacts/{artifact_id}")
async def get_artifact(project_id: str, artifact_id: str,
                       projects: ProjectService = Depends(get_projects)):
    try:
        return projects.artifact(project_id, artifact_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


# ── meetings ────────────────────────────────────────────────────────────


@router.post("/{project_id}/meetings", status_code=201)
async def add_meeting(project_id: str, body: MeetingRequest,
                      projects: ProjectService = Depends(get_projects)):
    if len(body.notes) > MAX_INPUT_LENGTH:
        raise HTTPException(status_code=422, detail=worded(
            "That is too long (at most {limit} characters).", limit=MAX_INPUT_LENGTH))
    notes, title = sanitize_text(body.notes), sanitize_text(body.title)
    _sound(notes, title)
    try:
        return projects.meetings.add(project_id, notes, title).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.get("/{project_id}/meetings")
async def list_meetings(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return {"meetings": [m.overview() for m in projects.meetings.list(project_id)]}
    except _HANDLED as exc:
        raise _fail(exc)


@router.get("/{project_id}/meetings/{meeting_id}")
async def get_meeting(project_id: str, meeting_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return projects.meetings.get(project_id, meeting_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.patch("/{project_id}/meetings/{meeting_id}/items/{item_id}")
async def change_meeting_item(project_id: str, meeting_id: str, item_id: str, body: ItemChange,
                              projects: ProjectService = Depends(get_projects)):
    _sound(body.text, body.who, body.due)
    try:
        return projects.meetings.change_item(project_id, meeting_id, item_id, **body.model_dump()).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.post("/{project_id}/meetings/{meeting_id}/retry", status_code=202)
async def read_meeting_again(project_id: str, meeting_id: str,
                             projects: ProjectService = Depends(get_projects)):
    try:
        return projects.meetings.read_again(project_id, meeting_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.post("/{project_id}/meetings/{meeting_id}/approve")
async def approve_meeting(project_id: str, meeting_id: str,
                          projects: ProjectService = Depends(get_projects)):
    try:
        return projects.meetings.approve(project_id, meeting_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@router.delete("/{project_id}/meetings/{meeting_id}", status_code=204)
async def delete_meeting(project_id: str, meeting_id: str,
                         projects: ProjectService = Depends(get_projects)):
    try:
        projects.meetings.delete(project_id, meeting_id)
    except _HANDLED as exc:
        raise _fail(exc)


# ── discussions ─────────────────────────────────────────────────────────


def _checked(content: str) -> str:
    """A message as it may be kept: sound, and within the size a plan may have."""
    if len(content or "") > MAX_INPUT_LENGTH:
        raise HTTPException(status_code=422, detail=worded(
            "That message is too long (at most {limit} characters).", limit=MAX_INPUT_LENGTH))
    content = sanitize_text(content or "").strip()
    _sound(content)
    return content


@router.post("/{project_id}/discussions", status_code=201)
async def start_discussion(project_id: str, body: MessageRequest,
                           projects: ProjectService = Depends(get_projects)):
    try:
        return projects.start_discussion(project_id, _checked(body.content)).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@discussions_router.post("", status_code=201)
async def start_chat(body: MessageRequest, projects: ProjectService = Depends(get_projects)):
    try:
        return projects.start_chat(_checked(body.content)).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@discussions_router.get("")
async def list_discussions(projects: ProjectService = Depends(get_projects)):
    return {"discussions": [d.summary() for d in projects.discussions()]}


@discussions_router.get("/{discussion_id}")
async def get_discussion(discussion_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return projects.discussion(discussion_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@discussions_router.post("/{discussion_id}/messages", status_code=202)
async def say(discussion_id: str, body: MessageRequest,
              projects: ProjectService = Depends(get_projects)):
    content = _checked(body.content) if body.content.strip() else ""
    try:
        return projects.say(discussion_id, content, team=body.team).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@discussions_router.post("/{discussion_id}/implement")
async def implement(discussion_id: str, body: ImplementRequest | None = None,
                    projects: ProjectService = Depends(get_projects)):
    try:
        task, discussion = projects.implement(discussion_id, body.project_id if body else None)
    except _HANDLED as exc:
        raise _fail(exc)
    return {"task": task.to_dict(), "discussion": discussion.to_dict()}


@discussions_router.post("/{discussion_id}/save-plan")
async def save_plan(discussion_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        return projects.save_plan(discussion_id).to_dict()
    except _HANDLED as exc:
        raise _fail(exc)


@discussions_router.delete("/{discussion_id}", status_code=204)
async def delete_discussion(discussion_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        projects.delete_discussion(discussion_id)
    except _HANDLED as exc:
        raise _fail(exc)
