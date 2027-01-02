/**
 * The icons of the Resource Monitor. Its rows use the sidebar's avatars, the icons of terminal tabs,
 * the explorer's file icons and the favicons of browser tabs.
 */
import {
  ActivityIcon,
  BoxIcon,
  CpuIcon,
  FolderIcon,
  FolderTreeIcon,
  GlobeIcon,
  HardDriveIcon,
  HomeIcon,
  type LucideIcon,
  MemoryStickIcon,
  TerminalSquareIcon,
  UnlinkIcon,
  WrenchIcon,
} from "lucide-react";

import { Favicon } from "@/components/browser/Favicon";
import { ProjectIcon } from "@/components/projects/ProjectIcon";
import { ProgramLogo, TerminalProgramIcon } from "@/components/terminal/TerminalProgramIcon";
import { WorktreeIcon } from "@/components/worktrees/WorktreeIcon";
import { FileTypeIcon } from "@/lib/file-icons";
import type {
  Avatar,
  MonitorTab,
  Resource,
  ResourceNode,
  ResourceNodeKind,
} from "@/lib/resource-tree";
import { identifyProgram } from "@/lib/terminal-programs";
import { cn } from "@/lib/utils";
import { useRunningTerminals } from "@/queries/use-running-terminals";

/** Used wherever a resource is named: its column, the menus and the bars at the bottom. */
export const RESOURCE_ICONS: Record<Resource, LucideIcon> = {
  cpu: CpuIcon,
  memory: MemoryStickIcon,
  disk: HardDriveIcon,
};

const KIND_ICONS: Record<ResourceNodeKind, LucideIcon> = {
  project: FolderIcon,
  worktree: FolderTreeIcon,
  terminal: TerminalSquareIcon,
  languageServer: ActivityIcon,
  tool: WrenchIcon,
  tab: ActivityIcon,
  browserPage: GlobeIcon,
  sharedPageProcess: GlobeIcon,
  sharedPageProcesses: GlobeIcon,
  process: ActivityIcon,
  group: ActivityIcon,
  internals: BoxIcon,
  loxel: BoxIcon,
  detached: UnlinkIcon,
};

/** A file whose icon stands for each language server. */
const SERVER_FILES: Record<string, string> = {
  "astro-lsp": "a.astro",
  "biome-lsp": "biome.json",
  "checkstyle-lsp": "a.java",
  "clangd-lsp": "a.cpp",
  "csharp-lsp": "a.cs",
  "docker-lsp": "Dockerfile",
  "eslint-lsp": "eslint.config.js",
  "go-lsp": "a.go",
  "golangci-lint-lsp": "a.go",
  "java-lsp": "a.java",
  "kotlin-lint-lsp": "a.kt",
  "mypy-lsp": "a.py",
  "oxlint-lsp": "a.js",
  "python-lsp": "a.py",
  "ruff-lsp": "a.py",
  "rust-lsp": "a.rs",
  "terraform-lsp": "a.tf",
  "toml-lsp": "a.toml",
  "ts-lsp": "a.ts",
  "xml-lsp": "a.xml",
  "yaml-lsp": "a.yaml",
};

/** A file whose icon stands for each common program that `TERMINAL_PROGRAMS` lacks. */
const PROGRAM_FILES: Record<string, string> = {
  bash: "a.sh",
  java: "a.java",
  mypy: "a.py",
  prettier: ".prettierrc",
  ruff: "a.py",
  rustc: "a.rs",
  sh: "a.sh",
  tsc: "a.ts",
  zsh: "a.sh",
};

/** The file whose icon stands for the language server `name`, such as `ts-lsp`. */
export function serverIconFile(name: string): string {
  return SERVER_FILES[name] ?? name;
}

const isProgram = ({ kind, languageServer }: ResourceNode) =>
  !languageServer && (kind === "process" || kind === "group" || kind === "tool");

function iconFile(node: ResourceNode): string | undefined {
  const { kind, label, languageServer } = node;
  if (languageServer) return serverIconFile(languageServer.name);
  if (kind === "tab") return label;
  return isProgram(node) && Object.hasOwn(PROGRAM_FILES, label) ? PROGRAM_FILES[label] : undefined;
}

/** The same icon as the terminal's tab. */
function TerminalIcon({ terminalId }: { terminalId: string }) {
  const terminal = useRunningTerminals()?.find(({ id }) => id === terminalId);
  return (
    <TerminalProgramIcon
      program={terminal?.knownProgram}
      className="text-muted-foreground size-4"
    />
  );
}

export function ResourceAvatar({ avatar }: { avatar: Avatar }) {
  return avatar.kind === "project" ? (
    <ProjectIcon id={avatar.id} name={avatar.name} size="xs" />
  ) : (
    <WorktreeIcon name={avatar.name} size="2xs" />
  );
}

/** The favicon of a browser tab, or a globe if it has none. */
export function PageIcon({ tab, className }: { tab: MonitorTab; className?: string }) {
  return (
    <Favicon
      url={tab.faviconUrl}
      pageUrl={tab.url}
      className={cn("text-muted-foreground", className)}
    />
  );
}

export function ResourceIcon({ node }: { node: ResourceNode }) {
  if (node.avatar) return <ResourceAvatar avatar={node.avatar} />;
  if (node.kind === "browserPage" && node.tab) {
    return <PageIcon tab={node.tab} className="size-4" />;
  }
  if (node.kind === "terminal" && node.terminalId) {
    return <TerminalIcon terminalId={node.terminalId} />;
  }
  // A tool and a row of the history only have a name.
  const program = isProgram(node) ? (node.program ?? identifyProgram([node.label])) : undefined;
  if (program) return <ProgramLogo program={program} className="size-4 shrink-0" />;
  const filename = iconFile(node);
  if (filename) return <FileTypeIcon filename={filename} className="size-4 shrink-0" />;
  const Icon = node.id === "home" ? HomeIcon : KIND_ICONS[node.kind];
  return <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />;
}
