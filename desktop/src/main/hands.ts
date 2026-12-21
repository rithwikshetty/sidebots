// What runs inside a page in the shared browser: it reads the page for an
// agent, and presses or fills in what the agent was allowed to. It runs in a
// world of its own, where the page's scripts can't see or change it, and is
// sent there as text, so `hands` uses nothing from outside itself.

import type { BrowserElement, BrowserPage } from "../../../server/src/contract.ts";

export type Doing =
  | { do: "read"; from: number }
  | { do: "press"; element: BrowserElement }
  | { do: "fill"; fields: { element: BrowserElement; value: string }[]; submit: boolean };
export type Did = { outcome: "done" | "private" | "changed"; page?: Omit<BrowserPage, "url" | "title" | "revision"> };

export function hands(doing: Doing): Did {
  const TEXT = 20_000;
  const ELEMENTS = 200;
  const WORDS = 120;
  const OPTIONS = 40;
  const SECRET = /pass(word|code|phrase)|\bpwd\b|\bpin\b|\botp\b|one.?time|verification.?code|security.?(code|question|answer)|two.?factor|\b2fa\b|\bcv[cv]2?\b|card.?(number|no\b)|credit.?card|\biban\b|sort.?code|routing.?number|account.?number|social.?security|\bssn\b|tax.?file/i;
  const SECRET_FILL = /^(current-password|new-password|one-time-code|cc-.+)$/;

  // The refs given out for this page, which stay the same from one read to the next.
  const kept = globalThis as unknown as { refs?: Map<string, WeakRef<HTMLElement>>; named?: WeakMap<HTMLElement, string> };
  const refs = (kept.refs ??= new Map());
  const named = (kept.named ??= new WeakMap());

  const short = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().slice(0, WORDS);
  const shown = (el: Element) => el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && el.getClientRects().length > 0;
  const isInput = (el: Element): el is HTMLInputElement => el.tagName === "INPUT";
  const isSelect = (el: Element): el is HTMLSelectElement => el.tagName === "SELECT";
  const isArea = (el: Element): el is HTMLTextAreaElement => el.tagName === "TEXTAREA";
  const formOf = (el: Element) => (el as HTMLInputElement).form ?? el.closest("form");

  const nameOf = (el: HTMLElement): string => {
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => (id ? document.getElementById(id)?.innerText : "")).join(" ");
    const label = (el as HTMLInputElement).labels?.[0]?.innerText;
    const own = isInput(el) && ["submit", "button", "reset", "image"].includes(el.type) ? el.value || el.alt : isInput(el) || isSelect(el) || isArea(el) ? "" : el.innerText;
    const picture = el.querySelector("img[alt], svg[aria-label]");
    return [by, el.getAttribute("aria-label"), label, own, el.getAttribute("placeholder"), el.title, picture?.getAttribute("alt") ?? picture?.getAttribute("aria-label"), el.getAttribute("name")].map(short).find(Boolean) ?? "";
  };
  const isSecret = (el: HTMLElement): boolean => {
    if (!isInput(el) && !isArea(el) && !isSelect(el)) return false;
    if (el.type === "password") return true;
    if ((el.getAttribute("autocomplete") ?? "").toLowerCase().split(/\s+/).some((token) => SECRET_FILL.test(token))) return true;
    return [el.name, el.id, nameOf(el), el.getAttribute("placeholder") ?? ""].some((words) => SECRET.test(words.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")));
  };
  const payment = (el: HTMLElement) => /^(?:(?:confirm|agree|accept|continue) (?:and|&) )?(?:pay\b|purchase(?: now)?$|buy now\b|place (?:my |your )?order\b|(?:submit|confirm|complete|make) (?:a )?(?:payment|purchase|order)\b)/i.test(nameOf(el));
  const secrets = [...document.querySelectorAll<HTMLElement>("input, textarea, select, button, [role=button]")].filter((el) => shown(el) && (isSecret(el) || (formOf(el) && (!isInput(el) || el.type === "submit" || el.type === "button") && payment(el))));
  // What a form with a secret in it sends is the person's to send. Outside a form, any secret on the page that is outside one too counts.
  const sendsSecret = (el: HTMLElement) => secrets.some((secret) => formOf(secret) === formOf(el));

  const describe = (el: HTMLElement): Omit<BrowserElement, "ref"> => {
    const name = nameOf(el);
    const role = el.getAttribute("role");
    if (isInput(el) && (el.type === "checkbox" || el.type === "radio")) return { role: "switch", name, value: el.checked ? "on" : "off", ...(isSecret(el) ? { private: true } : {}) };
    const presses = isInput(el) && ["submit", "button", "reset", "image"].includes(el.type);
    if (!presses && (isInput(el) || isArea(el) || isSelect(el) || el.isContentEditable)) {
      if (isSecret(el) || (isInput(el) && el.type === "file")) return { role: "field", name, private: true };
      if (isSelect(el)) return { role: "choice", name, value: short(el.selectedOptions[0]?.label), options: [...el.options].slice(0, OPTIONS).map((option) => short(option.label)) };
      return { role: "field", name, value: short(isInput(el) || isArea(el) ? el.value : el.innerText) };
    }
    if (payment(el)) return { role: "button", name, private: true };
    if (el.tagName === "A" && (role === null || role === "link")) {
      const { href, protocol } = el as HTMLAnchorElement;
      // A link that goes nowhere is a button by another name.
      if ((protocol === "https:" || protocol === "http:") && href.split("#")[0] !== location.href.split("#")[0]) return { role: "link", name, to: href };
    }
    return { role: "button", name, ...(sendsSecret(el) ? { private: true } : {}) };
  };
  const refOf = (el: HTMLElement): string => {
    let ref = named.get(el);
    if (!ref) {
      ref = `e${refs.size + 1}`;
      named.set(el, ref);
      refs.set(ref, new WeakRef(el));
    }
    return ref;
  };
  /** The element a ref is for, when it is still there and still what the person was told it is. */
  const same = (told: BrowserElement): HTMLElement | undefined => {
    const el = refs.get(told.ref)?.deref();
    if (!el?.isConnected || !shown(el)) return undefined;
    const now = describe(el);
    return now.role === told.role && now.name === told.name && now.to === told.to ? el : undefined;
  };
  const point = (el: HTMLElement) => {
    el.scrollIntoView({ block: "center", inline: "nearest" });
    el.animate([{ outline: "3px solid #7c5cff", outlineOffset: "3px" }, { outline: "3px solid transparent", outlineOffset: "3px" }], { duration: 900, easing: "ease-out" });
  };

  if (doing.do === "press") {
    const el = same(doing.element);
    if (!el || doing.element.role === "link") return { outcome: "changed" };
    if (describe(el).private) return { outcome: "private" };
    point(el);
    el.click();
    return { outcome: "done" };
  }

  if (doing.do === "fill") {
    const fields = doing.fields.map(({ element, value }) => ({ el: same(element), value }));
    if (fields.some(({ el }) => !el)) return { outcome: "changed" };
    const found = fields as { el: HTMLElement; value: string }[];
    if (found.some(({ el }) => describe(el).private || (doing.submit && sendsSecret(el)))) return { outcome: "private" };
    for (const { el, value } of found) {
      point(el);
      if (isInput(el) && (el.type === "checkbox" || el.type === "radio")) {
        if (el.checked !== /^(on|true|yes)$/i.test(value.trim())) el.click();
        continue;
      }
      if (isSelect(el)) {
        const option = [...el.options].find((each) => short(each.label) === short(value) || each.value === value);
        if (!option) return { outcome: "changed" };
        el.value = option.value;
      } else if (isInput(el) || isArea(el)) {
        el.focus();
        el.value = value;
      } else {
        el.focus();
        el.textContent = value;
      }
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: value, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (doing.submit) formOf(found.at(-1)!.el)?.requestSubmit();
    return { outcome: "done" };
  }

  const text = (document.body?.innerText ?? "").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  const end = doing.from + TEXT;
  const usable = document.querySelectorAll<HTMLElement>('a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="option"], [contenteditable=""], [contenteditable="true"]');
  const elements = [...usable]
    .filter((el) => shown(el) && !(el as HTMLInputElement).disabled)
    .slice(0, ELEMENTS)
    .map((el) => ({ ref: refOf(el), ...describe(el) }));
  return { outcome: "done", page: { text: text.slice(doing.from, end), ...(text.length > end ? { more: end } : {}), elements } };
}
