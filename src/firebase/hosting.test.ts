import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const config = JSON.parse(readFileSync("firebase.json", "utf8")) as {
  hosting: { headers: { headers: { key: string; value: string }[] }[] };
};
const policy = config.hosting.headers.flatMap((rule) => rule.headers).find((header) => header.key === "Content-Security-Policy")!.value;
const allowed = (directive: string) => policy.split(";").map((part) => part.trim().split(" ")).find(([name]) => name === directive) ?? [];

// The emulators and the dev server send no policy, so only this notices when it blocks something sign-in needs.
describe("published security policy", () => {
  it("lets Google sign-in load its script and open its window", () => {
    expect(allowed("script-src")).toContain("https://apis.google.com");
    expect(allowed("frame-src")).toEqual(expect.arrayContaining(["https://*.firebaseapp.com", "https://accounts.google.com"]));
  });

  it("lets the security check run", () => {
    expect(allowed("script-src")).toEqual(expect.arrayContaining(["https://www.google.com/recaptcha/", "https://www.gstatic.com/recaptcha/"]));
  });

  it("still refuses inline scripts and scripts from anywhere else", () => {
    expect(allowed("script-src")).not.toEqual(expect.arrayContaining(["'unsafe-inline'"]));
    expect(allowed("script-src").filter((source) => /^(\*|https:|https:\/\/\*.*|'unsafe-eval')$/.test(source))).toEqual([]);
  });
});
