import { Popover } from "@base-ui/react/popover";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Tabs } from "@base-ui/react/tabs";
import { Check, ChevronDown, Gauge, Zap } from "lucide-react";
import { useState, type RefObject } from "react";
import { PROVIDERS, catalogFor, effortMoved, runsFast, selectionWords, type AgentWithLatest, type Logo, type Offered, type Provider } from "@server/contract.ts";
import { cn } from "../lib/cn.ts";
import { useActiveName } from "../lib/computers.ts";
import { loadUsage, useCatalogs, useUsage, type AgentChanges } from "../lib/store.ts";
import { BrandLogo } from "../ui/BrandLogo.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { Tooltip } from "../ui/Tooltip.tsx";

const SPEEDS = {
  standard: (
    <>
      <Gauge aria-hidden className="size-3.5 shrink-0" />
      Standard
    </>
  ),
  fast: (
    <>
      <Zap aria-hidden className="size-3.5 shrink-0" />
      Fast
    </>
  ),
};

/**
 * What the agent answers with, in the message field: a button with its
 * provider's logo and model. Its tooltip adds the effort and speed.
 * In the panel, the provider tabs choose which models to list.
 * A provider the person hasn't set up is
 * faded, and says where to set it up in place of its models. Beside the
 * models are the efforts the agent's own provider has, and across the foot
 * is its speed, which only a model with a fast mode can change, and which
 * says while it is fast that fast uses more of the plan. A check marks what
 * is in effect. A choice takes effect from the agent's next turn and leaves
 * the panel open for another, and a model of another provider moves the
 * agent there, with its effort when that provider has it. Closed, the panel
 * leaves the person at `returnTo`, where they write.
 */
export function ModelPicker({ agent, onSet, returnTo }: { agent: AgentWithLatest; onSet: (changes: AgentChanges) => void; returnTo: RefObject<HTMLElement | null> }) {
  const computer = useActiveName();
  const catalogs = useCatalogs();
  const own: Offered = { ...PROVIDERS[agent.provider], ...catalogs[agent.provider] };
  const [modelName, effortName] = selectionWords(agent, undefined, catalogs);
  const fast = runsFast(agent, catalogs);
  // The providers the person has set up, which the computer lists once the panel has opened. Until it has, every provider counts.
  const usage = useUsage();
  const setUp = (provider: Provider) => usage === null || usage.accounts.some((account) => account.provider === provider);
  // The provider whose models the panel lists, which starts as the agent's own each time it opens.
  const [listed, setListed] = useState(agent.provider);
  const label = [modelName, `${effortName} effort`, ...(fast ? ["Fast"] : [])].join(" · ");

  const pick = (provider: Provider, model: AgentChanges["model"]) =>
    onSet(provider === agent.provider ? { model } : { provider, model, effort: effortMoved(provider, agent.effort) });

  return (
    <Popover.Root
      onOpenChange={(open) => {
        if (!open) return;
        setListed(agent.provider);
        loadUsage().catch(() => {});
      }}
    >
      <Tooltip label={label} side="top">
        <Popover.Trigger
          aria-label={`Model: ${label}`}
          className="ml-auto flex h-8 min-w-0 items-center gap-2 rounded-md px-1.5 text-xs text-ink2 transition-colors hover:bg-hover hover:text-ink data-[popup-open]:bg-press"
          data-testid="model"
        >
          <BrandLogo logo={own.logo} size={18} />
          <span className="truncate">{modelName.replace(/^Claude /, "")}</span>
          <ChevronDown aria-hidden className="size-3.5 shrink-0" />
        </Popover.Trigger>
      </Tooltip>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-50 outline-none">
          <Popover.Popup
            data-floating
            aria-label="Model"
            finalFocus={returnTo}
            className="w-[29rem] max-w-[calc(100vw-2rem)] origin-(--transform-origin) overflow-hidden rounded-composer bg-raised p-3 text-ink shadow-menu outline-none transition-[opacity,scale] duration-150 ease-out data-ending-style:scale-[0.97] data-ending-style:opacity-0 data-starting-style:scale-[0.97] data-starting-style:opacity-0"
            data-testid="model-picker"
          >
            <div className="flex max-h-[min(19rem,calc(100vh-11rem))] gap-3">
              <Tabs.Root value={listed} onValueChange={(provider) => setListed(provider as Provider)} className="flex min-w-0 flex-1 flex-col">
                <Tabs.List aria-label="Providers" className="relative mx-2.5 flex h-10 shrink-0 items-center gap-5">
                  {(Object.keys(PROVIDERS) as Provider[]).map((provider) => (
                    <Tabs.Tab
                      key={provider}
                      value={provider}
                      aria-label={PROVIDERS[provider].name}
                      title={PROVIDERS[provider].name}
                      className={cn("flex h-full items-center text-sm text-ink2 transition-colors hover:text-ink aria-selected:font-semibold aria-selected:text-ink", !setUp(provider) && "opacity-45")}
                      data-testid={`provider-${provider}`}
                    >
                      {PROVIDERS[provider].name}
                    </Tabs.Tab>
                  ))}
                  <Tabs.Indicator className="absolute bottom-0 left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-full bg-tint-ink transition-[left,width] duration-200 ease-out" />
                </Tabs.List>
                {(Object.keys(PROVIDERS) as Provider[]).map((provider) => {
                  const { name } = PROVIDERS[provider];
                  const { models } = catalogFor(provider, catalogs);
                  return (
                    <Tabs.Panel key={provider} value={provider} className="flex min-h-0 flex-1 flex-col outline-none">
                      {setUp(provider) ? (
                        <Options label={`${name} models`} options={models} value={provider === agent.provider ? agent.model : undefined} onPick={(model) => pick(provider, model)} logo={PROVIDERS[provider].logo} />
                      ) : (
                        <p className="px-2.5 pt-3 text-sm text-ink2" data-testid="not-set-up">
                          {`${name} isn't set up on ${computer}. Set it up ${computer === "this computer" ? "from Sidebots in the menu bar" : "there"}.`}
                        </p>
                      )}
                    </Tabs.Panel>
                  );
                })}
              </Tabs.Root>
              <div className="flex w-44 shrink-0 flex-col">
                <div className="mx-2.5 flex h-10 shrink-0 items-center gap-2 text-sm">
                  <span className="font-semibold">Effort</span>
                  <span className="ml-auto truncate text-xs text-ink2">{modelName}</span>
                </div>
                <Options label="Effort" options={own.efforts} value={agent.effort} onPick={(effort) => onSet({ effort })} />
              </div>
            </div>
            <div className="flex items-center gap-3 px-2.5 pt-2 pb-1" title={own.fast.includes(agent.model) ? undefined : `${modelName} has no fast mode`}>
              <Segmented label="Speed" options={SPEEDS} value={fast ? "fast" : "standard"} onChange={(speed) => onSet({ fast: speed === "fast" })} disabled={!own.fast.includes(agent.model)} className="h-7 w-48 shrink-0" />
              {fast ? <p className="ml-auto min-w-0 truncate text-xs text-ink2">Fast uses more of your plan</p> : null}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** A column of choices where one may be in effect, which wears a check. Models wear their maker's `logo`. */
function Options<Id extends string>({ label, options, value, onPick, logo }: { label: string; options: Partial<Record<Id, string>>; value: Id | undefined; onPick: (id: Id) => void; logo?: Logo }) {
  return (
    <RadioGroup value={value ?? null} onValueChange={(id) => onPick(id as Id)} aria-label={label} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto py-2">
      {(Object.keys(options) as Id[]).map((id) => (
        <Radio.Root key={id} value={id} className="flex h-8 shrink-0 items-center gap-2.5 rounded-md px-2.5 text-left text-sm outline-none select-none hover:bg-hover focus-visible:bg-hover active:bg-press">
          {logo ? <BrandLogo logo={logo} size={16} /> : null}
          <span className="min-w-0 flex-1 truncate" title={options[id]}>{options[id]}</span>
          {id === value ? <Check aria-hidden className="size-3.5 shrink-0 text-tint-ink" strokeWidth={2.5} /> : null}
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
