import { useEffect, useState } from "react";
import { ChevronRight, Search, Sparkles } from "lucide-react";
import type { Skill } from "@server/contract.ts";
import { matchingSkills, withSkill } from "@client/skills.ts";
import { Markdown } from "../chat/Markdown.tsx";
import { cn } from "../lib/cn.ts";
import { loadSkill, loadSkills, updateDraft, useAgent } from "../lib/store.ts";
import { write } from "../lib/view.ts";
import { Button } from "../ui/Button.tsx";
import { EmptyState } from "../ui/EmptyState.tsx";
import { Input } from "../ui/Input.tsx";
import { Spinner } from "../ui/Spinner.tsx";

/** Whose skills they are, in the panel's top bar. */
export function SkillsTitle({ agentId }: { agentId: string }) {
  return `${useAgent(agentId)?.name ?? "Agent"}'s skills`;
}

/**
 * The skills an agent works with: the ones it wrote itself, then the ones its
 * provider's app has on this computer. Each opens to the steps it follows, and
 * Use asks for it in the message field, for the person to finish and send.
 */
export function Skills({ agentId }: { agentId: string }) {
  const [skills, setSkills] = useState<Skill[]>();
  const [failed, setFailed] = useState<string>();
  const [search, setSearch] = useState("");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let showing = true;
    setFailed(undefined);
    loadSkills(agentId).then(
      (loaded) => showing && setSkills(loaded),
      (failure: Error) => showing && setFailed(failure.message),
    );
    return () => {
      showing = false;
    };
  }, [agentId, tries]);
  if (failed && !skills) {
    return (
      <EmptyState className="h-full" title="Couldn't load the skills" note={failed}>
        <Button onClick={() => setTries((count) => count + 1)}>Try again</Button>
      </EmptyState>
    );
  }
  if (!skills) {
    return (
      <div className="grid h-full place-items-center text-ink3">
        <Spinner label="Loading skills" />
      </div>
    );
  }
  if (!skills.length) {
    return <EmptyState className="h-full" art={<Sparkles aria-hidden className="size-8 text-ink3" strokeWidth={1.5} />} title="No skills yet" note="After a piece of work you'd want done the same way again, ask the agent to save it as a skill." />;
  }
  const found = matchingSkills(skills, search);
  return (
    <div className="px-4 pb-6" data-testid="skills">
      <Input icon={Search} type="search" aria-label="Search skills" placeholder="Search skills" value={search} onChange={(event) => setSearch(event.target.value)} className="sticky top-0 z-10 mb-3 h-9 bg-canvas" />
      {found.length ? null : <p className="py-6 text-center text-sm text-ink2">No skill matches "{search.trim()}".</p>}
      <Group title="Learned from working with you" agentId={agentId} skills={found.filter(({ own }) => own)} />
      <Group title="On this computer" agentId={agentId} skills={found.filter(({ own }) => !own)} />
    </div>
  );
}

function Group({ title, agentId, skills }: { title: string; agentId: string; skills: Skill[] }) {
  if (!skills.length) return null;
  return (
    <section className="mb-5">
      <h3 className="mb-1 text-sm font-semibold text-ink2">{title}</h3>
      <ul className="divide-y divide-line">
        {skills.map((skill) => (
          <SkillRow key={skill.id} agentId={agentId} skill={skill} />
        ))}
      </ul>
    </section>
  );
}

function SkillRow({ agentId, skill }: { agentId: string; skill: Skill }) {
  const [open, setOpen] = useState(false);
  const [steps, setSteps] = useState<string>();
  const toggle = () => {
    setOpen(!open);
    if (!open && steps === undefined) void loadSkill(agentId, skill.id).then(setSteps, (failure: Error) => setSteps(failure.message));
  };
  const use = () => {
    updateDraft(agentId, ({ text }) => ({ text: withSkill(text, skill) }));
    write();
  };
  return (
    <li className="py-2.5" data-testid="skill">
      <div className="flex items-start gap-2">
        <button type="button" aria-expanded={open} onClick={toggle} className="flex min-w-0 flex-1 items-start gap-1.5 rounded-sm text-left">
          <ChevronRight aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-ink3 transition-transform duration-200 ease-out", open && "rotate-90")} />
          <span className="min-w-0">
            <span className="block text-base font-medium wrap-anywhere">{skill.name}</span>
            <span className={cn("block text-sm text-ink2 wrap-anywhere", !open && "line-clamp-2")}>{skill.description}</span>
          </span>
        </button>
        <Button size="sm" aria-label={`Use ${skill.name}`} onClick={use}>
          Use
        </Button>
      </div>
      {open ? (
        <div data-selectable className="mt-2 ml-5.5 animate-fade-in border-l border-line pl-3 text-sm">
          {steps === undefined ? <Spinner label="Loading the steps" /> : <Markdown text={steps} />}
        </div>
      ) : null}
    </li>
  );
}
