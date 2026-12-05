import { describe, expect, test } from "bun:test";

import { formatPageId, pageCommandUrl, parsePageId } from "./browser-page-id";

describe("page ids", () => {
  const address = { port: 54_321, secret: "Yk9QmZ3x_7d-aB0cDeFgHiJk" };

  test("round-trip a port and secret", () => {
    const id = formatPageId(address);
    expect(id).toMatch(/^lxp_[0-9a-z]+_/);
    expect(parsePageId(id)).toEqual(address);
    expect(pageCommandUrl(address)).toBe(`http://127.0.0.1:54321/page/${address.secret}/command`);
  });

  test("reject what isn't one", () => {
    expect(parsePageId("http://localhost:5173")).toBeNull();
    expect(parsePageId("lxp_")).toBeNull();
    expect(parsePageId("lxp_zzzzzzzz_Yk9QmZ3x_7d-aB0cDeFgHiJk")).toBeNull();
    expect(parsePageId("lxp_15xt_short")).toBeNull();
    expect(parsePageId("lxp_15xt_has/slash/in/it/0123456789")).toBeNull();
  });
});
