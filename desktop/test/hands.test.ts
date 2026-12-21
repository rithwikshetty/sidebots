import { beforeEach, expect, test, vi } from "vitest";
import { hands, type Doing } from "../src/main/hands.ts";

// As much of a page as the script looks at, since no browser runs here.
type Made = { tag: string; text?: string; attributes?: Record<string, string>; form?: object; hidden?: boolean; [property: string]: unknown };
let elements: FakeElement[] = [];

class FakeElement {
  tagName: string;
  innerText: string;
  attributes: Record<string, string>;
  form: object | null;
  hidden: boolean;
  isConnected = true;
  isContentEditable = false;
  title = "";
  clicks = 0;
  events: string[] = [];
  [property: string]: unknown;
  constructor({ tag, text = "", attributes = {}, form, hidden = false, ...rest }: Made) {
    this.tagName = tag.toUpperCase();
    this.innerText = text;
    this.attributes = attributes;
    this.form = form ?? null;
    this.hidden = hidden;
    Object.assign(this, { name: attributes.name ?? "", id: attributes.id ?? "", type: attributes.type ?? "", value: attributes.value ?? "" }, rest);
  }
  getAttribute = (name: string) => this.attributes[name] ?? null;
  closest = () => this.form;
  querySelector = () => null;
  checkVisibility = () => !this.hidden;
  getClientRects = () => [{}];
  scrollIntoView = () => undefined;
  animate = () => undefined;
  focus = () => undefined;
  click = () => void (this.clicks += 1);
  dispatchEvent = (event: { type: string }) => void this.events.push(event.type);
}

beforeEach(() => {
  vi.unstubAllGlobals();
  elements = [];
  for (const kept of ["refs", "named"]) Reflect.deleteProperty(globalThis, kept);
  vi.stubGlobal("location", { href: "https://shop.example/basket" });
  vi.stubGlobal("document", {
    body: { innerText: "Your basket\n\n\n\nTwo things" },
    getElementById: () => null,
    querySelectorAll: () => elements,
  });
  vi.stubGlobal("InputEvent", class {
    type: string;
    constructor(type: string) {
      this.type = type;
    }
  });
});

const add = (made: Made) => {
  const element = new FakeElement(made);
  elements.push(element);
  return element;
};
// The script goes to the page as text, so it is run from its text here too, where nothing of its file is at hand.
const run = (doing: Doing) => (0, eval)(`(${hands})(${JSON.stringify(doing)})`) as ReturnType<typeof hands>;
const read = () => run({ do: "read", from: 0 }).page!;

test("a page reads as its words, and each thing that can be used with a ref that stays", () => {
  const link = add({ tag: "a", text: "Terms", attributes: { href: "/terms" }, href: "https://shop.example/terms", protocol: "https:" });
  add({ tag: "a", text: "Open menu", attributes: { href: "#" }, href: "https://shop.example/basket#", protocol: "https:" });
  add({ tag: "input", attributes: { type: "email", name: "email", "aria-label": "Your email", value: "a@b.example" } });
  add({ tag: "input", attributes: { type: "checkbox", "aria-label": "Gift wrap" }, checked: true });
  add({ tag: "select", attributes: { "aria-label": "Size" }, selectedOptions: [{ label: "M" }], options: [{ label: "S", value: "1" }, { label: "M", value: "2" }] });
  add({ tag: "button", text: "Not shown", hidden: true });
  const page = read();
  expect(page.text).toBe("Your basket\n\nTwo things");
  expect(page.elements).toEqual([
    { ref: "e1", role: "link", name: "Terms", to: "https://shop.example/terms" },
    { ref: "e2", role: "button", name: "Open menu" },
    { ref: "e3", role: "field", name: "Your email", value: "a@b.example" },
    { ref: "e4", role: "switch", name: "Gift wrap", value: "on" },
    { ref: "e5", role: "choice", name: "Size", value: "M", options: ["S", "M"] },
  ]);
  elements.reverse();
  expect(read().elements.find((element) => element.name === "Terms")!.ref).toBe("e1");
  expect(run({ do: "press", element: page.elements[0]! }).outcome).toBe("changed");
  expect(link.clicks).toBe(0);
});

test("what a private field holds is never read, and neither it nor its form's button can be used", () => {
  const form = {};
  const fields: Record<string, string>[] = [{ type: "password", name: "p" }, { type: "text", autocomplete: "one-time-code" }, { type: "text", autocomplete: "billing cc-number" }, { type: "text", name: "cvv" }, { type: "tel", id: "securityCode" }, { type: "text", "aria-label": "6-digit verification code" }, { type: "file", name: "photo" }];
  for (const attributes of fields) {
    add({ tag: "input", attributes: { ...attributes, value: "hunter2" }, form });
  }
  const button = add({ tag: "button", text: "Sign in", form });
  const search = add({ tag: "button", text: "Search", form: {} });
  const { elements: seen } = read();
  expect(JSON.stringify(seen)).not.toContain("hunter2");
  expect(seen.slice(0, 8).every((element) => element.private)).toBe(true);
  expect(seen[8]).toEqual({ ref: "e9", role: "button", name: "Search" });

  expect(run({ do: "press", element: seen[7]! }).outcome).toBe("private");
  expect(run({ do: "fill", fields: [{ element: seen[0]!, value: "guess" }], submit: false }).outcome).toBe("private");
  expect(button.clicks).toBe(0);
  expect(elements[0]!.value).toBe("hunter2");
  expect(run({ do: "press", element: seen[8]! }).outcome).toBe("done");
  expect(search.clicks).toBe(1);
});

test.each(["Pay now", "Confirm and pay", "Purchase"])("%s needs the person, including submission through another field", (text) => {
  const form = { requestSubmit: vi.fn() };
  add({ tag: "input", attributes: { type: "email" }, form });
  const button = add({ tag: "button", text, form });
  const { elements } = read();
  expect(elements[1]!.private).toBe(true);
  expect(run({ do: "press", element: elements[1]! }).outcome).toBe("private");
  expect(run({ do: "fill", fields: [{ element: elements[0]!, value: "me@example.com" }], submit: true }).outcome).toBe("private");
  expect(button.clicks).toBe(0);
  expect(form.requestSubmit).not.toHaveBeenCalled();
});

test("purchase history and order lookups are ordinary navigation and search", () => {
  const form = { requestSubmit: vi.fn() };
  add({ tag: "a", text: "Purchase history", href: "https://shop.example/orders", protocol: "https:" });
  add({ tag: "input", attributes: { type: "text", "aria-label": "Purchase order number" }, form });
  add({ tag: "button", text: "Find purchase", form });
  const { elements } = read();
  expect(elements[0]!.role).toBe("link");
  expect(run({ do: "fill", fields: [{ element: elements[1]!, value: "123" }], submit: true }).outcome).toBe("done");
  expect(form.requestSubmit).toHaveBeenCalledOnce();
});

test("a form with a private field in it isn't sent with what was filled in beside it", () => {
  const form = { requestSubmit: vi.fn() };
  const email = add({ tag: "input", attributes: { type: "email", "aria-label": "Email" }, form });
  add({ tag: "input", attributes: { type: "password" }, form });
  const fields = [{ element: read().elements[0]!, value: "me@example.com" }];
  expect(run({ do: "fill", fields, submit: true }).outcome).toBe("private");
  expect(email.value).toBe("");
  expect(run({ do: "fill", fields, submit: false }).outcome).toBe("done");
  expect(email.value).toBe("me@example.com");
  expect(email.events).toEqual(["input", "change"]);
  expect(form.requestSubmit).not.toHaveBeenCalled();
});

test("a thing that is no longer what the person was told it is isn't used", () => {
  const button = add({ tag: "button", text: "Save draft" });
  const told = read().elements[0]!;
  button.innerText = "Pay now";
  expect(run({ do: "press", element: told }).outcome).toBe("changed");
  button.innerText = "Save draft";
  button.isConnected = false;
  expect(run({ do: "press", element: told }).outcome).toBe("changed");
  expect(button.clicks).toBe(0);
});
