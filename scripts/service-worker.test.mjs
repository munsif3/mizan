// @vitest-environment node

import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fillWorker } from "./offline-files.mjs";

const ORIGIN = "https://mizan.test";
const source = await readFile(new URL("../public/sw.js", import.meta.url), "utf8");
const pathOf = (request) => new URL(typeof request === "string" ? request : request.url, ORIGIN).pathname;

/** The browser's cache store, kept between worker versions the way a browser keeps it. */
function makeCaches() {
  const stores = new Map();
  const open = async (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const files = stores.get(name);
    return {
      put: async (request, response) => { files.set(pathOf(request), { body: await response.text(), type: response.headers.get("content-type") }); },
      match: async (request, options) => respond(files.get(pathOf(request)), options),
    };
  };
  // Every stored answer here came with a Vary header, which a page's own request for a script does not satisfy.
  const respond = (file, options) => file && options?.ignoreVary && new Response(file.body, { headers: { "content-type": file.type } });
  return {
    stores, open,
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (request, options) => respond([...stores.values()].map((files) => files.get(pathOf(request))).find(Boolean), options),
  };
}

/** Hosting as Mizan uses it: any address it does not know gets the page. */
function site(version, extra = {}) {
  return {
    "/index.html": `<script src="/assets/index-${version}.js"></script>`,
    [`/assets/index-${version}.js`]: `main ${version}`,
    [`/assets/Settings-${version}.js`]: `settings ${version}`,
    "/assets/shared-1.js": "shared", "/fonts/sans.woff2": "font", ...extra,
  };
}

describe("opening Mizan without the internet", () => {
  let caches;
  let hosted;
  let online;
  let fetched;
  const fetchFile = async (request) => {
    const path = pathOf(request);
    fetched.push(path);
    if (online === "slow") return new Promise(() => undefined);
    if (!online) throw new Error("offline");
    const known = hosted[path === "/" ? "/index.html" : path];
    return new Response(known ?? hosted["/index.html"], { headers: { "content-type": known && !known.startsWith("<") ? "application/octet-stream" : "text/html" } });
  };

  function worker(version) {
    const handlers = {};
    runInNewContext(fillWorker(source, Object.keys(site(version)), version), {
      self: {
        location: { origin: ORIGIN }, clients: { claim: vi.fn() }, skipWaiting: vi.fn(),
        addEventListener: (type, handler) => { handlers[type] = handler; },
      },
      caches, fetch: fetchFile, URL, Response, Promise, setTimeout,
    });
    const run = async (type) => {
      let work;
      handlers[type]({ waitUntil: (promise) => { work = promise; } });
      await work;
    };
    return {
      install: async () => { await run("install"); await run("activate"); },
      get: (path, mode = "no-cors") => {
        let response;
        handlers.fetch({ request: { method: "GET", mode, url: ORIGIN + path }, respondWith: (value) => { response = value; } });
        return response?.then((answer) => answer.text());
      },
    };
  }

  beforeEach(() => {
    caches = makeCaches();
    hosted = site("one");
    online = true;
    fetched = [];
  });

  it("opens every screen offline, including ones never opened before", async () => {
    const one = worker("one");
    await one.install();
    online = false;
    expect(await one.get("/", "navigate")).toContain("index-one.js");
    expect(await one.get("/history", "navigate")).toContain("index-one.js");
    expect(await one.get("/assets/Settings-one.js")).toBe("settings one");
    expect(await one.get("/fonts/sans.woff2")).toBe("font");
  });

  it("shows the stored page when the connection is there but not moving", async () => {
    vi.useFakeTimers();
    try {
      const one = worker("one");
      await one.install();
      online = "slow";
      const opening = one.get("/", "navigate");
      await vi.advanceTimersByTimeAsync(4_100);
      expect(await opening).toContain("index-one.js");
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates by fetching only what changed, and keeps the version a tab may still be using", async () => {
    await worker("one").install();
    hosted = site("two");
    fetched = [];
    const two = worker("two");
    await two.install();
    expect(fetched).not.toContain("/assets/shared-1.js");
    expect(await two.get("/assets/Settings-one.js")).toBe("settings one");
    hosted = site("three");
    const three = worker("three");
    await three.install();
    expect([...caches.stores.keys()]).toEqual(["mizan-app-two", "mizan-app-three"]);
    online = false;
    expect(await three.get("/", "navigate")).toContain("index-three.js");
  });

  it("never stores the page under a script's name", async () => {
    const one = worker("one");
    delete hosted["/assets/Settings-one.js"];
    await expect(one.install()).rejects.toThrow(/Settings-one/);
    expect(await one.get("/assets/gone.js")).toContain("<script");
    await Promise.resolve();
    expect(await caches.match("/assets/gone.js", { ignoreVary: true })).toBeUndefined();
  });

  it("refuses to mix two versions when publishing happens halfway through", async () => {
    hosted = { ...site("one"), "/index.html": site("two")["/index.html"] };
    await expect(worker("one").install()).rejects.toThrow(/another version/);
  });

  it("leaves other addresses alone", () => {
    const one = worker("one");
    expect(one.get("/api/anything")).toBeUndefined();
  });
});
