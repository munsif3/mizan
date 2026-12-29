import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthState } from "./auth/authStore";
import { addMonths, isoDateOf, monthLabel } from "./domain/dates";
import type { Account, AppData, Transaction } from "./domain/types";
import type { HouseholdMeta, UserProfile } from "./household/types";
import type { AppPresentationModel } from "./app/AppPresentation";
import { makeImportedTransaction } from "./import/importedTransaction";
import { StatementPasswordError } from "./import/types";
import { emptyData } from "./storage/schema";
import type { ImportResult } from "./ui/ImportModal";

const bootstrap = vi.hoisted(() => ({
  authState: { status: "signed-out", user: null, error: "" } as unknown,
  loadUserProfile: vi.fn(),
  saveUserProfile: vi.fn(),
  loadUserHouseholds: vi.fn(),
  loadHouseholdMeta: vi.fn(),
  repositoryLoad: vi.fn(),
  repositorySave: vi.fn(),
  repositorySubscribe: vi.fn(),
  present: vi.fn(),
  parse: vi.fn(),
  deviceCheckRefused: vi.fn(),
  reloadPage: vi.fn(),
  signOutUser: vi.fn(),
  copy: {
    /** What opens the copy on this device, or null when there is none. */
    lock: null as string | null,
    unlock: vi.fn(), forget: vi.fn(), write: vi.fn(), close: vi.fn(), erase: vi.fn(),
  },
}));

vi.mock("./auth/authStore", async () => {
  const actual = await vi.importActual<typeof import("./auth/authStore")>("./auth/authStore");
  return { ...actual, useAuthState: () => bootstrap.authState as AuthState, signOutUser: bootstrap.signOutUser };
});

vi.mock("./storage/deviceCopy", () => ({
  DeviceCopy: {
    find: () => Promise.resolve(bootstrap.copy.lock),
    unlock: bootstrap.copy.unlock,
    forget: bootstrap.copy.forget,
  },
}));

vi.mock("./firebase/client", async () => {
  const actual = await vi.importActual<typeof import("./firebase/client")>("./firebase/client");
  return {
    ...actual,
    getFirebaseServices: () => ({ app: {}, auth: {}, db: {} }),
    deviceCheckRefused: bootstrap.deviceCheckRefused,
  };
});

vi.mock("./platform/reload", () => ({ reloadPage: bootstrap.reloadPage }));

vi.mock("./household/firestoreRepository", async () => {
  const actual = await vi.importActual<typeof import("./household/firestoreRepository")>("./household/firestoreRepository");
  return {
    ...actual,
    loadUserProfile: bootstrap.loadUserProfile,
    saveUserProfile: bootstrap.saveUserProfile,
    loadUserHouseholds: bootstrap.loadUserHouseholds,
    loadHouseholdMeta: bootstrap.loadHouseholdMeta,
    FirestoreHouseholdRepository: class {
      readonly mode = "cloud" as const;
      load = bootstrap.repositoryLoad;
      save = bootstrap.repositorySave;
      subscribe = bootstrap.repositorySubscribe;
      restore = (base: { data: AppData }) => base.data;
      stateOf = (data: AppData) => ({ data });
      combine = (mine: AppData, basis: AppData) => ({ ours: mine, theirs: mine, clashes: [], basis });
      loadMonthlyCloses = () => Promise.resolve([]);
    },
  };
});

vi.mock("./app/AppPresentation", async () => {
  const actual = await vi.importActual<typeof import("./app/AppPresentation")>("./app/AppPresentation");
  return {
    ...actual,
    AppPresentation: ({ model }: { model: AppPresentationModel }) => {
      bootstrap.present(model);
      return <actual.AppPresentation model={model} />;
    },
  };
});

vi.mock("./import/registry", () => ({
  parsersFor: () => [{
    id: "test-statement", label: "Test statement", passwordLabel: "Password",
    passwordPlaceholder: "Password", canHandle: () => true, parse: bootstrap.parse,
  }],
}));

import App from "./App";

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

const signedIn: AuthState = {
  status: "signed-in",
  user: { uid: "user-1", displayName: "Ana", email: "ana@example.com", photoURL: "" },
  error: "",
};

const profile: UserProfile = {
  activeHouseholdId: "household-1",
  privacy: false,
  theme: "light",
  lastView: "home",
  lastMonth: "",
  categoryFilter: "all",
  beneficiaryFilter: "all",
  payerFilter: "all",
  updatedAt: "2026-07-12T00:00:00.000Z",
};

const meta: HouseholdMeta = {
  id: "household-1",
  name: "Ana household",
  ownerUid: "user-1",
  membersByUid: {
    "user-1": { role: "owner", displayName: "Ana", email: "ana@example.com", joinedAt: "2026-07-01T00:00:00.000Z" },
  },
  inviteCode: "invite",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-12T00:00:00.000Z",
};

function householdData(): AppData {
  const data = emptyData();
  data.settings.currency = "LKR";
  data.settings.locale = "en-LK";
  data.settings.members = [{ id: "ana", name: "Ana", color: "#123456", portions: [] }];
  return data;
}

function button(container: HTMLElement, label: string) {
  const match = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Could not find the ${label} button.`);
  return match;
}

describe("signed-in startup bootstrap", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    vi.clearAllMocks();
    bootstrap.parse.mockReset();
    window.history.replaceState(null, "", "/");
    localStorage.clear();
    bootstrap.authState = signedIn;
    bootstrap.deviceCheckRefused.mockResolvedValue(false);
    bootstrap.saveUserProfile.mockResolvedValue(undefined);
    bootstrap.repositorySave.mockReset().mockResolvedValue(undefined);
    bootstrap.signOutUser.mockResolvedValue(undefined);
    bootstrap.copy.lock = null;
    for (const name of ["forget", "write", "erase"] as const) bootstrap.copy[name].mockResolvedValue(undefined);
    bootstrap.repositorySubscribe.mockReturnValue(() => undefined);
    vi.spyOn(console, "table").mockImplementation(() => undefined);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  function currentModel(): AppPresentationModel {
    return bootstrap.present.mock.lastCall![0] as AppPresentationModel;
  }

  async function renderHousehold(data: AppData) {
    bootstrap.loadUserProfile.mockResolvedValue(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(data);
    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(currentModel().session.data.settings.members[0]?.id).toBe("ana"));
  }

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    window.history.replaceState(null, "", "/");
    vi.restoreAllMocks();
  });

  it("loads the household without waiting for the household list or flashing create controls", async () => {
    const profileRequest = deferred<UserProfile>();
    const listRequest = deferred<never[]>();
    const metaRequest = deferred<HouseholdMeta>();
    const dataRequest = deferred<AppData>();
    bootstrap.loadUserProfile.mockReturnValue(profileRequest.promise);
    bootstrap.loadUserHouseholds.mockReturnValue(listRequest.promise);
    bootstrap.loadHouseholdMeta.mockReturnValue(metaRequest.promise);
    bootstrap.repositoryLoad.mockReturnValue(dataRequest.promise);

    await act(async () => root.render(<App />));
    expect(bootstrap.loadUserProfile).toHaveBeenCalledTimes(1);
    expect(bootstrap.loadUserHouseholds).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Loading cloud profile");
    expect(container.textContent).not.toContain("Create household");

    await act(async () => profileRequest.resolve(profile));
    expect(bootstrap.loadHouseholdMeta).toHaveBeenCalledTimes(1);
    expect(bootstrap.repositoryLoad).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Loading household data");
    expect(container.textContent).not.toContain("Create household");

    await act(async () => {
      metaRequest.resolve(meta);
      dataRequest.resolve(householdData());
    });
    expect(button(container, "Balance").getAttribute("aria-current")).toBe("page");
    expect(bootstrap.saveUserProfile).not.toHaveBeenCalled();
    expect(bootstrap.repositorySubscribe).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), expect.objectContaining({ skipInitial: true }));
  });

  it("pushes into The Books and returns cleanly through primary navigation", async () => {
    const data = householdData();
    data.settings.members[0]!.portions = [{
      id: "salary",
      label: "Monthly income",
      amount: 100_000,
      currency: "LKR",
      taxRate: 0,
      taxWithheld: true,
      window: null,
      schedule: { frequency: "monthly" },
      budgetTreatment: "ordinary",
    }];
    bootstrap.loadUserProfile.mockResolvedValue(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(data);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));

    await act(async () => button(container, "Open the books").click());
    expect(container.querySelector(".app-shell")?.classList.contains("books-open")).toBe(true);
    expect(container.textContent).toContain("The Books");

    await act(async () => button(container, "Ledger").click());
    expect(container.querySelector(".app-shell")?.classList.contains("books-open")).toBe(false);
    expect(button(container, "Ledger").getAttribute("aria-current")).toBe("page");

    await act(async () => button(container, "Balance").click());
    expect(container.textContent).toContain("Open the books");
    expect(container.querySelector(".books-view")).toBeNull();
  });

  it("keeps a monthly-close deep link open while the saved view preference loads", async () => {
    window.history.replaceState(null, "", "/#monthly-close");
    bootstrap.loadUserProfile.mockResolvedValue({ ...profile, lastView: "trend" });
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(householdData());

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(container.querySelector(".monthly-close-view")).not.toBeNull());
    expect(container.querySelector(".monthly-close-progress")).not.toBeNull();
    expect(window.location.hash).toBe("#monthly-close");
  });

  it("offers a retry and completes startup after a transient profile failure", async () => {
    bootstrap.loadUserProfile
      .mockRejectedValueOnce(new Error("the profile was not readable"))
      .mockResolvedValueOnce(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(householdData());

    await act(async () => root.render(<App />));
    expect(container.textContent).toContain("We couldn’t open this household");
    expect(container.textContent).toContain("the profile was not readable");

    await act(async () => button(container, "Retry household load").click());
    await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));
    expect(bootstrap.loadUserProfile).toHaveBeenCalledTimes(2);
  });

  it("reloads, rather than asking again in vain, when the security check refused the device", async () => {
    bootstrap.deviceCheckRefused.mockResolvedValue(true);
    bootstrap.loadUserProfile.mockRejectedValue(new Error("Missing or insufficient permissions."));
    bootstrap.loadUserHouseholds.mockResolvedValue([]);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(container.textContent).toContain("The security check did not accept this device."));
    expect(container.textContent).not.toContain("Missing or insufficient permissions.");

    await act(async () => button(container, "Reload Mizan").click());
    expect(bootstrap.reloadPage).toHaveBeenCalledTimes(1);
    expect(bootstrap.loadUserProfile).toHaveBeenCalledTimes(1);
  });

  it("still names a refusal by the household itself and retries it in place", async () => {
    bootstrap.loadUserProfile.mockRejectedValue(new Error("Missing or insufficient permissions."));
    bootstrap.loadUserHouseholds.mockResolvedValue([]);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(container.textContent).toContain("Firestore blocked the household request."));
    await act(async () => button(container, "Retry household load").click());
    expect(bootstrap.loadUserProfile).toHaveBeenCalledTimes(2);
    expect(bootstrap.reloadPage).not.toHaveBeenCalled();
  });

  it("keeps the household on screen and says so when the device is refused while Mizan is open", async () => {
    await renderHousehold(householdData());
    bootstrap.deviceCheckRefused.mockResolvedValue(true);
    const onError = bootstrap.repositorySubscribe.mock.lastCall![1] as (message: string) => void;

    await act(async () => onError("Missing or insufficient permissions."));

    expect(container.textContent).toContain("so new changes are not being saved.");
    expect(container.textContent).not.toContain("access to this household was removed");
    expect(button(container, "Balance").getAttribute("aria-current")).toBe("page");
    await act(async () => button(container, "Reload Mizan").click());
    expect(bootstrap.reloadPage).toHaveBeenCalledTimes(1);
  });

  it("preserves an older saved month until authoritative household data extends the range", async () => {
    const oldMonth = addMonths(isoDateOf(new Date()).slice(0, 7), -36);
    const oldProfile = { ...profile, lastMonth: oldMonth };
    const data = householdData();
    data.transactions = [{
      id: "old-row",
      date: `${oldMonth}-10`,
      description: "OLD PURCHASE",
      amount: 1_000,
      category: "food",
      beneficiary: { type: "household" },
      account: "Cash",
      note: "",
      source: "imported",
      direction: "debit",
      kind: "expense",
    }];
    const dataRequest = deferred<AppData>();
    bootstrap.loadUserProfile.mockResolvedValue(oldProfile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockReturnValue(dataRequest.promise);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(bootstrap.repositoryLoad).toHaveBeenCalledTimes(1));
    expect(bootstrap.saveUserProfile).not.toHaveBeenCalled();

    await act(async () => dataRequest.resolve(data));
    await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));

    expect(container.querySelector(".month-trigger")?.textContent).toContain(monthLabel(oldMonth));
    expect(bootstrap.saveUserProfile).not.toHaveBeenCalled();
  });

  it("keeps an empty calendar month global without adding it to Trend", async () => {
    const data = householdData();
    data.settings.members[0]!.portions = [{
      id: "salary",
      label: "Monthly income",
      amount: 100_000,
      currency: "LKR",
      taxRate: 0,
      taxWithheld: true,
      window: null,
      schedule: { frequency: "monthly" },
      budgetTreatment: "ordinary",
    }];
    bootstrap.loadUserProfile.mockResolvedValue(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(data);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));

    const todayMonth = isoDateOf(new Date()).slice(0, 7);
    const previousMonth = addMonths(todayMonth, -1);
    const previousLabel = monthLabel(previousMonth);
    await act(async () => container.querySelector<HTMLButtonElement>(".month-trigger")?.click());
    await act(async () => container.querySelector<HTMLButtonElement>(`button[aria-label="${previousLabel}"]`)?.click());

    expect(container.querySelector(".month-trigger")?.textContent).toContain(previousLabel);
    expect(container.textContent).toContain(previousLabel);

    await act(async () => button(container, "Ledger").click());
    expect(container.querySelector(".month-trigger")?.textContent).toContain(previousLabel);
    expect(container.textContent).toContain(`No activity in ${previousLabel}`);
    expect(container.querySelector(".ledger-table")).toBeNull();

    await act(async () => button(container, "Trend").click());
    // Trend is lazy-loaded, so wait for its chunk to resolve and render.
    await vi.waitFor(() => expect(container.textContent).toContain(`No recorded data for ${previousLabel}.`));
    expect(container.querySelector(".month-trigger")?.textContent).toContain(previousLabel);
  });

  it("ignores an in-flight household result after sign-out", async () => {
    const metaRequest = deferred<HouseholdMeta>();
    const dataRequest = deferred<AppData>();
    bootstrap.loadUserProfile.mockResolvedValue(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockReturnValue(metaRequest.promise);
    bootstrap.repositoryLoad.mockReturnValue(dataRequest.promise);

    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(bootstrap.repositoryLoad).toHaveBeenCalledTimes(1));
    bootstrap.authState = { status: "signed-out", user: null, error: "" } satisfies AuthState;
    await act(async () => root.render(<App />));
    await act(async () => {
      metaRequest.resolve(meta);
      dataRequest.resolve(householdData());
    });

    expect(container.textContent).toContain("Sign in to continue");
    expect(container.textContent).not.toContain("Balance");
    expect(bootstrap.repositorySubscribe).not.toHaveBeenCalled();
  });

  it("preserves repeated purchases through the shared import tail and re-imports safely", async () => {
    await renderHousehold(householdData());
    const row = makeImportedTransaction({
      date: "2026-09-15", description: "PICKME RIDE", amount: 850,
      account: "Test Card", direction: "debit",
    });
    let result!: ImportResult;
    await act(async () => {
      result = currentModel().actions.ledger.ingestTransactions([row, { ...row }]);
    });
    expect(result).toMatchObject({ imported: 2, duplicates: 0 });
    const recorded = currentModel().session.data.transactions;
    expect(recorded.map((txn) => txn.id)).toEqual([row.id, `${row.id}_1`]);
    expect(recorded.reduce((sum, txn) => sum + txn.amount, 0)).toBe(1700);
    await act(async () => {
      result = currentModel().actions.ledger.ingestTransactions([row, { ...row }]);
    });
    expect(result).toMatchObject({ imported: 0, duplicates: 2 });
    expect(currentModel().session.data.transactions).toEqual(recorded);
  });

  it("merges overlapping statement files without inflating their occurrence counts", async () => {
    await renderHousehold(householdData());
    const row = makeImportedTransaction({
      date: "2026-09-15", description: "PICKME RIDE", amount: 850,
      account: "Test Card", direction: "debit",
    });
    const files = [new File(["fixture"], "first.html"), new File(["fixture"], "overlap.html")];
    bootstrap.parse.mockImplementation(async (file: File) => ({
      transactions: Array.from({ length: file.name === "first.html" ? 2 : 3 }, () => ({ ...row })),
      sections: [],
    }));
    let result!: ImportResult;
    await act(async () => {
      result = await currentModel().actions.ledger.importStatements({ files, passwords: {}, onProgress: () => undefined });
    });
    expect(result).toMatchObject({ imported: 3, duplicates: 2, failures: [] });
    expect(new Set(currentModel().session.data.transactions.map((txn) => txn.id)).size).toBe(3);
    expect(currentModel().session.notice).toContain("Imported 3 transactions; skipped 2 duplicates.");
    await act(async () => {
      result = await currentModel().actions.ledger.importStatements({ files: [...files].reverse(), passwords: {}, onProgress: () => undefined });
    });
    expect(result).toMatchObject({ imported: 0, duplicates: 5, failures: [] });
    expect(currentModel().session.data.transactions).toHaveLength(3);
  });

  describe("statement periods", () => {
    const registered = (id: string, match: string): Account => ({
      id, label: `${id} account`, owner: "ana", beneficiaryDefault: "owner", match: [match],
    });
    const row = (account: string, date: string, extra: Partial<Transaction> = {}) => ({
      ...makeImportedTransaction({ date, description: `SHOP ${account}`, amount: 40, account, direction: "debit" }), ...extra,
    });
    const file = (name: string) => new File(["fixture"], name);
    const request = (files: File[], passwords: Record<string, string[]> = {}, earlier?: ImportResult) =>
      ({ files, passwords, onProgress: () => undefined, ...(earlier ? { earlier } : {}) });
    const coverage = () => Object.fromEntries(currentModel().session.data.accounts.map((item) => [item.id, item.coverage?.throughDate]));

    async function run(input: Parameters<ReturnType<typeof currentModel>["actions"]["ledger"]["importStatements"]>[0]) {
      let result!: ImportResult;
      await act(async () => { result = await currentModel().actions.ledger.importStatements(input); });
      return result;
    }

    async function household() {
      const data = householdData();
      data.accounts = [registered("card", "CARD-1"), registered("joint", "JOINT-1"), registered("dollar", "DOLLAR-1")];
      await renderHousehold(data);
    }

    it("opens one batch with two people's passwords and names only the file that stays locked", async () => {
      await household();
      const files = [file("may.html"), file("may.html"), file("may.html")];
      const passwordFor = new Map([[files[0], "one"], [files[1], "two"], [files[2], "three"]]);
      bootstrap.parse.mockImplementation(async (candidate: File, password: string) => {
        if (passwordFor.get(candidate) !== password) throw new StatementPasswordError("Wrong password.");
        return { transactions: [row("JOINT-1", "2026-05-04"), ...(password === "two" ? [row("CARD-1", "2026-05-05")] : [])], sections: [] };
      });
      const first = await run(request(files, { "test-statement": ["one", "two"] }));
      expect(first).toMatchObject({ imported: 2, duplicates: 1, failedFiles: [{ name: "may (3).html", reason: "password" }] });
      expect(first.failedFiles![0]!.file).toBe(files[2]);

      const second = await run(request([files[2]!], { "test-statement": ["one", "two", "three"] }, first));
      expect(second).toMatchObject({ imported: 2, duplicates: 2, failures: [] });
      // The receipt and the visible notice never carry a password.
      expect(JSON.stringify([second, currentModel().session.notice, currentModel().session.data])).not.toMatch(/"(one|two|three)"/);
    });

    it("marks accounts up to date from the stated period, and undo changes nothing else", async () => {
      await household();
      bootstrap.parse.mockResolvedValue({
        transactions: [row("CARD-1", "2026-05-02")],
        sections: [
          { account: "CARD-1", start: "2026-04-24", end: "2026-05-23" },
          { account: "JOINT-1", start: "2026-05-01", end: "2026-05-31" },
        ],
      });
      const result = await run(request([file("card.html")]));
      expect(result.confirmedCoverage).toMatchObject([{ accountId: "card", end: "2026-05-23" }, { accountId: "joint", end: "2026-05-31" }]);
      expect(result.coverageCandidates).toEqual([]);
      expect(coverage()).toEqual({ card: "2026-05-23", joint: "2026-05-31", dollar: undefined });
      expect(currentModel().ui.coverageUndoNotice).toBe(currentModel().session.notice);

      const transactions = currentModel().session.data.transactions;
      await act(async () => { currentModel().actions.ledger.undoImportedCoverage(); });
      expect(coverage()).toEqual({ card: undefined, joint: undefined, dollar: undefined });
      expect(currentModel().session.data.transactions).toBe(transactions);
      expect(currentModel().ui.coverageUndoNotice).toBe("");

      // Importing the same file again adds no rows but can still bring the account up to date.
      expect(await run(request([file("card.html")]))).toMatchObject({ imported: 0, duplicates: 1 });
      expect(coverage().card).toBe("2026-05-23");
    });

    it("closes a gap when the missing statement opens on a retry, and undoes the whole sitting", async () => {
      await household();
      bootstrap.parse.mockImplementation(async (candidate: File, password: string) => {
        const month = candidate.name.slice(0, 2);
        if (month === "05" && password !== "right") throw new StatementPasswordError("Wrong password.");
        return { transactions: [row("JOINT-1", `2026-${month}-03`)], sections: [{ account: "JOINT-1", start: `2026-${month}-01`, end: `2026-${month}-${month === "05" ? "31" : "30"}` }] };
      });
      const files = [file("04.html"), file("05.html"), file("06.html")];
      const first = await run(request(files, { "test-statement": ["wrong"] }));
      expect(first).toMatchObject({ coverageReview: [{ accountId: "joint", reason: "gap", confirmedThrough: "2026-04-30" }] });
      expect(coverage().joint).toBe("2026-04-30");

      const second = await run(request([files[1]!], { "test-statement": ["right"] }, first));
      expect(second).toMatchObject({ coverageReview: [], confirmedCoverage: [{ accountId: "joint", start: "2026-04-01", end: "2026-06-30" }] });
      expect(coverage().joint).toBe("2026-06-30");
      await act(async () => { currentModel().actions.ledger.undoImportedCoverage(); });
      expect(coverage().joint).toBeUndefined();
    });

    it("keeps each section of a consolidated file on its own account when one account started the import", async () => {
      await household();
      bootstrap.parse.mockResolvedValue({
        transactions: [row("JOINT-1", "2026-05-02"), row("UNKNOWN-9", "2026-05-02")],
        sections: [
          { account: "JOINT-1", start: "2026-05-01", end: "2026-05-31" },
          { account: "UNKNOWN-9", start: "2026-05-01", end: "2026-05-31" },
        ],
      });
      const result = await run({ ...request([file("all.html")]), scopedAccountId: "card" });
      expect(coverage()).toEqual({ card: undefined, joint: "2026-05-31", dollar: undefined });
      expect(currentModel().session.data.transactions.map((txn) => txn.accountId)).toEqual(["joint", undefined]);
      expect(result.unlinkedAccounts).toEqual(["UNKNOWN-9"]);
    });

    it("holds dollar rows until a rate is given, then counts them and the period", async () => {
      await household();
      bootstrap.parse.mockResolvedValue({
        transactions: [row("DOLLAR-1", "2026-05-02")],
        sections: [{ account: "DOLLAR-1", start: "2026-05-01", end: "2026-05-31", currency: "USD" }],
      });
      const held = await run(request([file("dollars.html")]));
      expect(held).toMatchObject({ imported: 0, confirmedCoverage: [], coverageCandidates: [], held: [{ currency: "USD" }] });
      expect(currentModel().session.data.transactions).toEqual([]);
      expect(coverage().dollar).toBeUndefined();

      let added!: ImportResult;
      await act(async () => { added = currentModel().actions.ledger.importHeldRows(held.held![0]!, 300, held); });
      expect(added).toMatchObject({ imported: 1, held: [], confirmedCoverage: [{ accountId: "dollar", end: "2026-05-31" }] });
      expect(currentModel().session.data.transactions).toMatchObject([{ amount: 12_000, accountId: "dollar" }]);
      // The same file later is a duplicate, not another question.
      expect(await run(request([file("dollars.html")]))).toMatchObject({ imported: 0, duplicates: 1, held: [] });
    });
  });

  describe("with a protected copy on this device", () => {
    const { copy } = bootstrap;

    /** Mizan opened from its copy, with an edit the cloud has not seen when `mine` is given. */
    async function open(mine: AppData | null = null) {
      copy.lock = "hello";
      bootstrap.loadUserHouseholds.mockResolvedValue([]);
      bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
      copy.unlock.mockResolvedValue({ copy, household: {
        meta: { ...meta, inviteCode: "" }, monthlyCloses: [], profile, base: { data: householdData() }, mine, asOf: "2026-12-29T14:00:00.000Z",
      } });
      await act(async () => root.render(<App />));
      await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));
    }
    const edited = () => {
      const data = householdData();
      data.settings.members[0]!.name = "Ana edited away from the internet";
      return data;
    };

    it("shows nothing and asks the cloud for nothing until it is unlocked", async () => {
      copy.lock = "hello";
      copy.unlock.mockRejectedValue(new Error("Mizan was not unlocked."));
      await act(async () => root.render(<App />));
      await vi.waitFor(() => expect(container.textContent).toContain("Mizan was not unlocked."));
      expect(container.textContent).toContain("Mizan is locked");
      expect(container.querySelector("nav")).toBeNull();
      expect(bootstrap.loadUserProfile).not.toHaveBeenCalled();
      expect(bootstrap.repositoryLoad).not.toHaveBeenCalled();
      expect(bootstrap.repositorySubscribe).not.toHaveBeenCalled();
    });

    it("opens with the edits that never reached the cloud, and sends them", async () => {
      await open(edited());
      expect(currentModel().session.data.settings.members[0]!.name).toBe("Ana edited away from the internet");
      expect(bootstrap.repositoryLoad).not.toHaveBeenCalled();
      await vi.waitFor(() => expect(bootstrap.repositorySave).toHaveBeenCalledTimes(1), { timeout: 2_000 });
    });

    it("erases the copy when signing out", async () => {
      await open();
      await act(async () => currentModel().session.handleSignOut());
      expect(copy.erase).toHaveBeenCalledTimes(1);
      expect(copy.erase.mock.invocationCallOrder[0]!).toBeLessThan(bootstrap.signOutUser.mock.invocationCallOrder[0]!);
    });

    it("refuses to sign out while an edit exists only here", async () => {
      bootstrap.repositorySave.mockRejectedValue(Object.assign(new Error("Connection failed."), { code: "unavailable" }));
      await open(edited());
      await act(async () => currentModel().session.handleSignOut());
      expect(container.textContent).toContain("Could not sign out because the latest household edit was not saved");
      expect(copy.erase).not.toHaveBeenCalled();
      expect(bootstrap.signOutUser).not.toHaveBeenCalled();
    });

    it("erases the copy when someone's access to the household is removed", async () => {
      await open();
      const onError = bootstrap.repositorySubscribe.mock.lastCall![1] as (message: string) => void;
      await act(async () => onError("Missing or insufficient permissions."));
      await vi.waitFor(() => expect(copy.erase).toHaveBeenCalledTimes(1));
      expect(container.textContent).not.toContain("Ana household");
    });

    it("keeps the copy, locked, when Google signs the person out by itself", async () => {
      await open(edited());
      bootstrap.authState = { status: "signed-out", user: null, error: "" };
      await act(async () => root.render(<App key="signed-out" />));
      expect(copy.erase).not.toHaveBeenCalled();
      expect(container.textContent).not.toContain("Ana edited");
    });

    it("locks after ten minutes unused, storing the page first", async () => {
      await open();
      const stored = copy.write.mock.calls.length;
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 9 * 60_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        expect(bootstrap.reloadPage).not.toHaveBeenCalled();
        vi.setSystemTime(Date.now() + 2 * 60_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        await vi.waitFor(() => expect(bootstrap.reloadPage).toHaveBeenCalledTimes(1));
        expect(copy.write.mock.calls.length).toBeGreaterThan(stored);
      } finally {
        vi.useRealTimers();
      }
    });

    it("stays open past ten minutes when the only copy of an edit could not be stored", async () => {
      bootstrap.repositorySave.mockRejectedValue(Object.assign(new Error("Connection failed."), { code: "unavailable" }));
      await open(edited());
      copy.write.mockRejectedValue(new Error("The disk is full."));
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(Date.now() + 11 * 60_000);
        await act(async () => document.dispatchEvent(new Event("visibilitychange")));
        expect(bootstrap.reloadPage).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });

    it("removes a copy nobody can open and signs out, without going round the lock", async () => {
      copy.lock = "words";
      await act(async () => root.render(<App />));
      await vi.waitFor(() => expect(container.textContent).toContain("Mizan is locked"));
      await act(async () => button(container, "Can’t unlock?").click());
      await act(async () => button(document.body, "Remove and sign out").click());
      expect(copy.forget).toHaveBeenCalledWith("user-1");
      expect(bootstrap.signOutUser).toHaveBeenCalledTimes(1);
      expect(bootstrap.repositoryLoad).not.toHaveBeenCalled();
    });
  });

  it("says there is no internet without a copy, and opens by itself once it is back", async () => {
    bootstrap.loadUserProfile.mockResolvedValue(profile);
    bootstrap.loadUserHouseholds.mockResolvedValue([]);
    bootstrap.loadHouseholdMeta.mockResolvedValue(meta);
    bootstrap.repositoryLoad.mockResolvedValue(householdData());
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    await act(async () => root.render(<App />));
    await vi.waitFor(() => expect(container.textContent).toContain("No internet connection."));
    online.mockReturnValue(true);
    await act(async () => window.dispatchEvent(new Event("online")));
    await vi.waitFor(() => expect(button(container, "Balance").getAttribute("aria-current")).toBe("page"));
  });
});
