import {
  ActivityIcon,
  BookIcon,
  CalendarIcon,
  ChartColumnIcon,
  CircleDotIcon,
  GitPullRequestIcon,
  ListIcon,
  type LucideIcon,
  PuzzleIcon,
} from "lucide-react";

import type { PluginIcon } from "@/plugins/manifest";

const ICONS: Record<PluginIcon, LucideIcon> = {
  puzzle: PuzzleIcon,
  "git-pull-request": GitPullRequestIcon,
  "circle-dot": CircleDotIcon,
  list: ListIcon,
  chart: ChartColumnIcon,
  activity: ActivityIcon,
  calendar: CalendarIcon,
  book: BookIcon,
};

/** The icon of a plugin's panel; a puzzle piece for one whose plugin was removed. */
export function pluginIcon(icon: PluginIcon | undefined): LucideIcon {
  return ICONS[icon ?? "puzzle"];
}
