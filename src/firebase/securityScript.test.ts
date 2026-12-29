import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { keepLoadingSecurityScript } from "./securityScript";

const scripts = () => [...document.querySelectorAll("script")];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  document.head.replaceChildren();
});

it("loads the security script again once the internet is back, however often it failed", () => {
  const loaded = vi.fn();
  const first = document.createElement("script");
  first.src = "https://www.google.com/recaptcha/enterprise.js?render=explicit";
  first.onload = loaded;
  // Nothing in this test may reach the network, so the page never really loads it.
  first.type = "text/plain";
  document.head.append(first);
  keepLoadingSecurityScript();

  first.dispatchEvent(new Event("error"));
  expect(scripts()).toEqual([first]);
  window.dispatchEvent(new Event("online"));
  const [second] = scripts();
  expect(scripts()).toHaveLength(1);
  expect(second).not.toBe(first);
  expect(second!.src).toBe(first.src);

  second!.dispatchEvent(new Event("error"));
  vi.advanceTimersByTime(30_000);
  const [third] = scripts();
  expect(third).not.toBe(second);
  third!.dispatchEvent(new Event("load"));
  expect(loaded).toHaveBeenCalledOnce();

  window.dispatchEvent(new Event("online"));
  vi.advanceTimersByTime(60_000);
  expect(scripts()).toEqual([third]);
});
