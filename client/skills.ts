import type { Skill } from "../server/src/contract.ts";

/** The skills that match a search, by their name or what they say they are for. */
export function matchingSkills(skills: Skill[], search: string): Skill[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return skills.filter(({ name, description }) => words.every((word) => `${name} ${description}`.toLowerCase().includes(word)));
}

/** A draft that asks the agent to use a skill: plain words it acts on, ahead of what the person had written. */
export function withSkill(text: string, skill: Pick<Skill, "name">): string {
  const ask = `Use the ${skill.name} skill`;
  return text.startsWith(ask) ? text : text.trim() ? `${ask}: ${text.trimStart()}` : `${ask} to `;
}
