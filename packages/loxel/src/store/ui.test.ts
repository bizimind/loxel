import { expect, test } from "bun:test";

import { useUIStore } from "./ui";

/** The groups the user chose, after loading `persisted`. */
function groupsFrom(persisted: unknown) {
  const { merge } = useUIStore.persist.getOptions();
  return merge!(persisted, useUIStore.getInitialState()).resourceMonitorGroups;
}

test("the Resource Monitor's hidden groups of older versions keep what the user chose", () => {
  // The defaults then, which hid browser pages.
  expect(groupsFrom({ resourceMonitorHidden: ["editors", "browserPages", "diffs"] })).toEqual({});
  expect(groupsFrom({ resourceMonitorHidden: ["browserPages", "diffs", "detached"] })).toEqual({
    editors: true,
    detached: false,
  });
  const some = ["editors", "browserPages", "diffs", "languageServers", "loxel"];
  expect(groupsFrom({ resourceMonitorHidden: some })).toEqual({
    languageServers: false,
    loxel: false,
  });
  // Only Terminals.
  const others = ["languageServers", "editors", "browserPages", "diffs", "detached", "loxel"];
  expect(groupsFrom({ resourceMonitorHidden: others })).toEqual({
    languageServers: false,
    tools: false,
    browserPages: false,
    detached: false,
    loxel: false,
  });
  expect(groupsFrom({ resourceMonitorGroups: { diffs: true } })).toEqual({ diffs: true });
  expect(groupsFrom(undefined)).toEqual({});
});
