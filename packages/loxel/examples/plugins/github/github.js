// @ts-check
/// <reference path="../../../src/plugins/loxel-plugin.d.ts" />
/** What the plugin reads from GitHub, through the user's own `gh`. Nothing here writes. */

/** Run gh and parse what it prints. @param {...string} args */
async function gh(...args) {
  const { exitCode, stdout, stderr } = await loxel.run("gh", args);
  if (exitCode !== 0) throw new Error(stderr.trim().split("\n")[0] || `gh failed (${exitCode})`);
  return JSON.parse(stdout);
}

const PULL_FIELDS =
  "number,title,author,headRefName,isDraft,reviewDecision,statusCheckRollup,updatedAt";
const PULL_DETAILS =
  "number,title,url,state,isDraft,author,body,headRefName,baseRefName,additions,deletions,files,reviewDecision,statusCheckRollup,comments,createdAt";
const ISSUE_DETAILS = "number,title,url,state,author,body,labels,comments,createdAt";

export const openPulls = () => gh("pr", "list", "--limit", "30", "--json", PULL_FIELDS);
export const openIssues = () =>
  gh("issue", "list", "--limit", "50", "--json", "number,title,author,labels,updatedAt");

/** @param {number} number */
export const pull = (number) => gh("pr", "view", String(number), "--json", PULL_DETAILS);
/** @param {number} number */
export const issue = (number) => gh("issue", "view", String(number), "--json", ISSUE_DETAILS);
