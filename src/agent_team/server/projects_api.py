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
from pydantic import BaseModel, ConfigDict

from agent_team.projects import (
    ProjectConflictError, ProjectInputError, ProjectNotFoundError, ProjectService,
)
from agent_team.security.validator import ValidationError, validate_plan_input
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

    source: Literal["local", "git"] = "local"
    path: str = ""          # local: the folder
    url: str = ""           # git: what to clone
    dest: str = ""          # git: the folder to clone into
    analyze: bool = False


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


class ImplementRequest(BaseModel):
    project_id: str | None = None      # required for a chat that belongs to no project


def _fail(exc: Exception) -> HTTPException:
    if isinstance(exc, ProjectNotFoundError):
        return HTTPException(status_code=404, detail="Not found")
    if isinstance(exc, (ProjectConflictError, TaskConflictError)):
        return HTTPException(status_code=409, detail=str(exc))
    return HTTPException(status_code=422, detail=str(exc))


_HANDLED = (ProjectNotFoundError, ProjectConflictError, ProjectInputError, TaskConflictError, TaskInputError)
_http = [Depends(require_token)]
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
    try:
        if body.source == "git":
            project, created = await projects.add_git(
                body.url, body.dest, analyze=body.analyze, language=language,
            )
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
async def delete_project(project_id: str, projects: ProjectService = Depends(get_projects)):
    try:
        projects.delete(project_id)
    except _HANDLED as exc:
        raise _fail(exc)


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
        return {"rules": [r.to_dict() for r in projects.rules(project_id)]}
    except _HANDLED as exc:
        raise _fail(exc)


@router.post("/{project_id}/rules", status_code=201)
async def add_rule(project_id: str, body: RuleRequest,
                   projects: ProjectService = Depends(get_projects)):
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


# ── discussions ─────────────────────────────────────────────────────────


def _checked(content: str) -> str:
    try:
        return validate_plan_input(content)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=str(exc))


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
