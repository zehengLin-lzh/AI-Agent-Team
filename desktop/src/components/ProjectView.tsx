import { useTranslation } from "react-i18next";
import { useStore } from "../state/store";
import type { ProjectPage } from "../state/views";
import { ArtifactsPage } from "./ArtifactsPage";
import { DocsPage } from "./DocsPage";
import { MeetingsPage } from "./MeetingsPage";
import { RulesPage } from "./RulesPage";

/** One of a project's four pages, in the centre where a task would be. */
export function ProjectView({ id, page }: { id: string; page: ProjectPage }) {
  const { t } = useTranslation();
  const project = useStore((s) => s.projects.find((p) => p.id === id));
  if (!project) return <p role="status" className="px-5 py-5 text-ink-soft">{t("model.loading")}</p>;
  if (page === "docs") return <DocsPage key={id} project={project} />;
  if (page === "artifacts") return <ArtifactsPage key={id} project={project} />;
  if (page === "meetings") return <MeetingsPage key={id} project={project} />;
  return <RulesPage key={id} project={project} />;
}
