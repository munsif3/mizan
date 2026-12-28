import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ImportModal, type ImportResult } from "./ImportModal";

function button(container: HTMLElement, label: string) {
  const match = [...container.querySelectorAll("button")].find((candidate) => candidate.textContent?.trim() === label);
  if (!match) throw new Error(`Could not find the ${label} button.`);
  return match;
}

describe("ImportModal retries", () => {
  let container: HTMLDivElement | null = null;

  beforeAll(() => {
    (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });

  afterEach(() => {
    container?.remove();
    container = null;
  });

  it("allows another attempt in the same modal after a password failure", async () => {
    const statement = new File(["statement"], "statement.pdf", { type: "application/pdf" });
    const failed: ImportResult = {
      imported: 0,
      duplicates: 0,
      needsReview: 0,
      failures: ["statement.pdf: Incorrect password."],
      failedFiles: [{ file: statement, name: "statement.pdf", message: "Incorrect password.", reason: "password" }],
    };
    const succeeded: ImportResult = { imported: 3, duplicates: 0, needsReview: 0, failures: [] };
    const onImport = vi.fn().mockResolvedValueOnce(failed).mockResolvedValueOnce(succeeded);
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ImportModal onImport={onImport} onCsv={() => {}} onMapStatement={() => {}} onReview={() => {}} onClose={() => {}} />,
      );
    });
    expect(button(container, "Cancel").disabled).toBe(false);

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [statement],
    });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => button(container!, "Import 1 statement").click());

    expect(container.textContent).toContain("Incorrect password");
    expect(button(container, "Retry import").disabled).toBe(false);
    expect(button(container, "Close").disabled).toBe(false);
    expect(container.textContent).not.toContain("Cancel");

    await act(async () => button(container!, "Retry import").click());

    expect(onImport).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain("Imported 3");
    expect(container.textContent).not.toContain("Retry import");
    expect(button(container, "Close").disabled).toBe(false);
    expect([...container.querySelectorAll("button")].filter((candidate) => candidate.textContent?.trim() === "Close")).toHaveLength(1);
    expect(container.textContent).not.toContain("Done");

    await act(async () => root.unmount());
  });

  it("offers manual column mapping for an unrecognized format but not a wrong password", async () => {
    const mystery = new File(["statement"], "mystery.pdf", { type: "application/pdf" });
    const unrecognized: ImportResult = {
      imported: 0,
      duplicates: 0,
      needsReview: 0,
      failures: ["mystery.pdf: Not a statement layout Mizan recognizes yet."],
      failedFiles: [{ file: mystery, name: "mystery.pdf", message: "Not a statement layout Mizan recognizes yet.", reason: "format" }],
    };
    const wrongPassword: ImportResult = {
      imported: 0,
      duplicates: 0,
      needsReview: 0,
      failures: ["mystery.pdf: Incorrect password."],
      failedFiles: [{ file: mystery, name: "mystery.pdf", message: "Incorrect password.", reason: "password" }],
    };
    const onMapStatement = vi.fn();
    const onImport = vi.fn().mockResolvedValueOnce(wrongPassword).mockResolvedValueOnce(unrecognized);
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(
        <ImportModal onImport={onImport} onCsv={() => {}} onMapStatement={onMapStatement} onReview={() => {}} onClose={() => {}} />,
      );
    });

    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [mystery],
    });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));

    // A wrong password is not a format problem: reading the table needs it too.
    await act(async () => button(container!, "Import 1 statement").click());
    expect(container.textContent).not.toContain("Map mystery.pdf myself");

    // An unrecognized layout is a dead end without manual mapping.
    await act(async () => button(container!, "Retry import").click());
    expect(container.textContent).toContain("No verified parser recognized");
    await act(async () => button(container!, "Map mystery.pdf myself").click());
    expect(onMapStatement).toHaveBeenCalledTimes(1);
    expect(onMapStatement.mock.calls[0]![0]).toMatchObject({ name: "mystery.pdf" });

    await act(async () => root.unmount());
  });

  it("passes the Catch up account scope through the import handler", async () => {
    const result: ImportResult = { imported: 1, duplicates: 0, needsReview: 0, failures: [] };
    const onImport = vi.fn().mockResolvedValue(result);
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);

    await act(async () => root.render(
      <ImportModal
        onImport={onImport}
        onCsv={() => {}}
        onMapStatement={() => {}}
        onReview={() => {}}
        onClose={() => {}}
        scopedAccountId="card"
        scopedAccountLabel="Sam card"
      />,
    ));
    expect(container.textContent).toContain("Importing statement activity for Sam card");
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", {
      configurable: true,
      value: [new File(["statement"], "statement.pdf", { type: "application/pdf" })],
    });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => button(container!, "Import 1 statement").click());
    expect(onImport.mock.calls[0]?.[0]).toMatchObject({ scopedAccountId: "card" });
    await act(async () => root.unmount());
  });

  it("takes a second password, retries only the locked file, and undoes the automatic dates", async () => {
    const files = ["a.html", "b.html"].map((name) => new File(["statement"], name, { type: "text/html" }));
    const confirmedCoverage = [{ accountId: "card", label: "Sample card", start: "2031-02-24", end: "2031-03-23" }];
    const first: ImportResult = {
      imported: 5, duplicates: 0, needsReview: 0, confirmedCoverage,
      failures: ["b.html: None of the 2 passwords opened this file."],
      failedFiles: [{ file: files[1]!, name: "b.html", message: "None of the 2 passwords opened this file.", reason: "password" }],
    };
    const onImport = vi.fn().mockResolvedValueOnce(first).mockResolvedValueOnce({ ...first, failures: [], failedFiles: [] });
    const onUndoCoverage = vi.fn(() => "Sample card went back.");
    container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => root.render(
      <ImportModal onImport={onImport} onCsv={() => {}} onMapStatement={() => {}} onReview={() => {}} onClose={() => {}} onUndoCoverage={onUndoCoverage} />,
    ));
    const fileInput = container.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(fileInput, "files", { configurable: true, value: files });
    await act(async () => fileInput.dispatchEvent(new Event("change", { bubbles: true })));
    await act(async () => button(container!, "A file uses a different DOB password").click());
    const fields = [...container.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    expect(fields).toHaveLength(2);
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
    for (const [index, field] of fields.entries()) {
      await act(async () => {
        setValue.call(field, `sample-${index}`);
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    await act(async () => button(container!, "Import 2 statements").click());
    expect(onImport.mock.calls[0]?.[0]).toMatchObject({ files, passwords: { "ntb-html": ["sample-0", "sample-1"] } });
    expect(container.textContent).toContain("Sample card24 Feb to 23 Mar");

    await act(async () => button(container!, "Retry 1 file").click());
    expect(onImport.mock.calls[1]?.[0]).toMatchObject({ files: [files[1]], earlier: first });

    await act(async () => button(container!, "Undo").click());
    expect(onUndoCoverage).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("Sample card went back.");
    expect(container.textContent).not.toContain("24 Feb to 23 Mar");
    await act(async () => root.unmount());
  });
});
