/**
 * The icons of the Resource Monitor. Its rows use the sidebar's avatars, the explorer's file icons
 * and the favicons of browser tabs.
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
import { WorktreeIcon } from "@/components/worktrees/WorktreeIcon";
import { FileTypeIcon } from "@/lib/file-icons";
import type {
  Avatar,
  MonitorTab,
  Resource,
  ResourceNode,
  ResourceNodeKind,
} from "@/lib/resource-tree";
import { cn } from "@/lib/utils";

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

/** A file whose icon stands for each common program. */
const PROGRAM_FILES: Record<string, string> = {
  bash: "a.sh",
  bun: "bun.lock",
  cargo: "Cargo.toml",
  docker: "Dockerfile",
  git: ".gitignore",
  go: "a.go",
  java: "a.java",
  mypy: "a.py",
  node: ".nvmrc",
  prettier: ".prettierrc",
  python: "a.py",
  python3: "a.py",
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

function iconFile({ kind, label, languageServer }: ResourceNode): string | undefined {
  if (languageServer) return serverIconFile(languageServer.name);
  if (kind === "tab") return label;
  const isProgram = kind === "process" || kind === "group" || kind === "tool";
  return isProgram && Object.hasOwn(PROGRAM_FILES, label) ? PROGRAM_FILES[label] : undefined;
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
  const filename = iconFile(node);
  if (filename) return <FileTypeIcon filename={filename} className="size-4 shrink-0" />;
  const Icon = node.id === "home" ? HomeIcon : KIND_ICONS[node.kind];
  return <Icon className="text-muted-foreground size-4 shrink-0" aria-hidden />;
}
