import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

/** One rendered screen at a time, found the way a person finds things: by the words on it. */
export async function show(node: ReactNode): Promise<void> {
  await clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(node));
}

export async function clear(): Promise<void> {
  if (root) await act(async () => root!.unmount());
  container?.remove();
  root = null;
  container = null;
}

export const text = (): string => document.body.textContent ?? "";
export const heading = (): string => document.body.querySelector("h2")?.textContent ?? "";
export const alertText = (): string => document.body.querySelector('[role="alert"]')?.textContent ?? "";
export const checkboxes = (): HTMLInputElement[] => [...document.body.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];

export function hasButton(label: string): boolean {
  return [...document.body.querySelectorAll("button")].some((item) => item.textContent?.trim() === label);
}

export async function click(target: string | HTMLElement): Promise<void> {
  const element = typeof target === "string"
    ? [...document.body.querySelectorAll("button")].find((item) => item.textContent?.trim() === target)
    : target;
  if (!element) throw new Error(`No "${String(target)}" button in: ${text()}`);
  await act(async () => element.click());
}

export function field(label: string): HTMLInputElement | HTMLSelectElement {
  const named = [...document.body.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")].find((item) =>
    item.getAttribute("aria-label") === label || item.closest("label")?.querySelector("span")?.textContent === label);
  if (!named) throw new Error(`No "${label}" field in: ${text()}`);
  return named;
}

export async function type(label: string, value: string): Promise<void> {
  const element = field(label);
  await act(async () => {
    if (element instanceof HTMLSelectElement) {
      element.value = value;
      element.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
}

export async function submit(): Promise<void> {
  await act(async () => {
    document.body.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
