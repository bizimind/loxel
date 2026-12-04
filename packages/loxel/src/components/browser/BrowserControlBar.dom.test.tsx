import { afterEach, describe, expect, jest, mock, test } from "bun:test";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

import type { BrowserControlPrompt } from "@/electron/browser-control-protocol";
import { OUTSIDE_LOXEL_LABEL } from "@/lib/browser-control-names";

import { BrowserControlBar } from "./BrowserControlBar";
import { ANSWER_GUARD_MS } from "./SitePermissionBar";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const GRANT: BrowserControlPrompt = {
  id: 1,
  webContentsId: 7,
  kind: "grant",
  terminalLabel: "pnpm dev",
  siteLabel: "localhost",
  canAlwaysAllow: true,
};

function renderBar(prompt: BrowserControlPrompt) {
  const onAnswer = mock();
  const view = render(<BrowserControlBar prompt={prompt} onAnswer={onAnswer} />);
  return {
    onAnswer,
    change: (next: BrowserControlPrompt) =>
      view.rerender(<BrowserControlBar prompt={next} onAnswer={onAnswer} />),
  };
}

const button = (name: string) => screen.getByRole("button", { name });
const elapse = (ms: number) => act(() => jest.advanceTimersByTime(ms));

describe("BrowserControlBar", () => {
  test("names the terminal and the site it asks about", () => {
    renderBar(GRANT);
    expect(screen.getByRole("alert").textContent).toBe(
      'Terminal "pnpm dev" wants to control this tab on localhost (it will act with your logins on this site)' +
        "DenyAllow",
    );
  });

  test("asks to keep control on a new site, and names a program outside Loxel as it is", () => {
    renderBar({
      ...GRANT,
      kind: "site",
      terminalLabel: OUTSIDE_LOXEL_LABEL,
      siteLabel: "example.com",
    });
    expect(screen.getByRole("alert").textContent).toStartWith(
      "A program outside Loxel wants to keep controlling this tab on example.com",
    );
  });

  test("answers Allow and Deny, once the request has been shown for a moment", () => {
    jest.useFakeTimers();
    const { onAnswer } = renderBar(GRANT);
    fireEvent.click(button("Allow"));
    fireEvent.click(button("Deny"));
    expect(button("Allow")).toBeDisabled();
    expect(button("More ways to allow")).toBeDisabled();
    expect(onAnswer).not.toHaveBeenCalled();

    elapse(ANSWER_GUARD_MS);
    fireEvent.click(button("Allow"));
    fireEvent.click(button("Deny"));
    expect(onAnswer.mock.calls).toEqual([["allow"], ["deny"]]);
  });

  test("a new request turns the buttons off again", () => {
    jest.useFakeTimers();
    const { onAnswer, change } = renderBar(GRANT);
    elapse(ANSWER_GUARD_MS);
    change({ ...GRANT, kind: "site", siteLabel: "example.com" });
    fireEvent.click(button("Allow"));
    expect(onAnswer).not.toHaveBeenCalled();
    elapse(ANSWER_GUARD_MS);
    fireEvent.click(button("Allow"));
    expect(onAnswer.mock.calls).toEqual([["allow"]]);
  });

  test("closing the bar denies, at once", () => {
    jest.useFakeTimers();
    const { onAnswer } = renderBar(GRANT);
    fireEvent.click(button("Close and deny"));
    expect(onAnswer.mock.calls).toEqual([["deny"]]);
  });

  test("offers Always allow on the site in Allow's menu", async () => {
    jest.useFakeTimers();
    const { onAnswer } = renderBar(GRANT);
    elapse(ANSWER_GUARD_MS);
    // The menu opens on its own schedule.
    jest.useRealTimers();
    fireEvent.click(button("More ways to allow"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Always allow on localhost" }));
    expect(onAnswer.mock.calls).toEqual([["always"]]);
  });

  test("offers no Always allow in an incognito tab", () => {
    renderBar({ ...GRANT, canAlwaysAllow: false });
    expect(screen.queryByRole("button", { name: "More ways to allow" })).toBeNull();
    expect(button("Allow")).toBeInTheDocument();
  });
});
