import type { GroupDto } from "@kitty/api-client";

/** Someone in a form: "You" for me, with the name their face is drawn from (the same face as everywhere else). */
export type FormPerson = { id: string; displayName: string; face: string };

export const formPeople = (group: GroupDto, meId: string): FormPerson[] =>
  group.members.map((m) => ({ id: m.id, displayName: m.id === meId ? "You" : m.displayName, face: m.displayName }));
