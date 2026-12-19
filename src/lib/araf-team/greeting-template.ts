/**
 * Welcome message templates. A message may use these placeholders, which ARAF fills from the person's own
 * verified data. A message is only shown when every placeholder it uses has a real value; counts must be above
 * zero. Nothing is ever made up to fill a gap.
 */

export const GREETING_FIELDS = {
  firstName: "Employee's first name",
  companionName: "Companion's first name",
  roleLabel: "Role, e.g. Relationship Manager",
  greeting: "Good morning / Good afternoon / Good evening",
  timeOfDay: "morning / afternoon / evening",
  weekday: "Day of the week, e.g. Monday",
  returnedCount: "Requests returned to them",
  outstandingCount: "Items awaiting their action",
  draftCount: "Unfinished drafts",
  completedCount: "Items they completed today",
  occasionName: "The special occasion, e.g. Eid al-Fitr",
} as const;
export type GreetingField = keyof typeof GREETING_FIELDS;
export type GreetingValues = Partial<Record<GreetingField, string | number | null>>;

export const GREETING_CATEGORIES = ["FIRST_LOGIN", "OCCASION", "RETURNED", "URGENT", "UNFINISHED", "COMPLETED", "ROLE", "WEEKLY", "MONTHLY", "TIME", "GENERAL"] as const;
export type GreetingCategory = (typeof GREETING_CATEGORIES)[number];
export const CATEGORY_LABEL: Record<GreetingCategory, string> = {
  FIRST_LOGIN: "First-ever sign-in",
  OCCASION: "Special occasion",
  RETURNED: "Returned requests",
  URGENT: "Outstanding responsibilities",
  UNFINISHED: "Unfinished work",
  COMPLETED: "Completed work",
  ROLE: "Role-specific",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  TIME: "Time of day",
  GENERAL: "General returning",
};
/** Situations a message can be limited to, per category (an occasion code also counts for OCCASION). */
export const CATEGORY_SITUATIONS: Partial<Record<GreetingCategory, string[]>> = {
  WEEKLY: ["MONDAY", "FRIDAY"],
  MONTHLY: ["MONTH_START", "MONTH_END"],
  TIME: ["MORNING", "AFTERNOON", "EVENING"],
};

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g;
const COUNT_FIELDS: GreetingField[] = ["returnedCount", "outstandingCount", "draftCount", "completedCount"];

export function fieldsIn(content: string): string[] {
  return [...new Set([...content.matchAll(PLACEHOLDER)].map((m) => m[1]))];
}

/** Problems with a message's wording, against the ARAF communication standards. Empty when it is fine. */
export function contentProblems(content: string): string[] {
  const out: string[] = [];
  const t = content.trim();
  if (t.length < 5) out.push("Write the message.");
  if (t.length > 400) out.push("Keep it under 400 characters.");
  if (/[\u2013\u2014]/.test(t) || /\s-\s/.test(t)) out.push("Use full stops or commas instead of dashes.");
  const unknown = fieldsIn(t).filter((f) => !(f in GREETING_FIELDS));
  if (unknown.length) out.push(`Unknown placeholder: ${unknown.map((u) => `{${u}}`).join(", ")}.`);
  if (/\{[^}]*$|^[^{]*\}/.test(t)) out.push("A placeholder is not closed.");
  return out;
}

/** Fill a message. Returns null when any placeholder it needs has no real value (or a count is zero). */
export function renderGreeting(content: string, v: GreetingValues): string | null {
  let ok = true;
  const text = content.replace(PLACEHOLDER, (_m, name: string) => {
    const val = v[name as GreetingField];
    if (val === null || val === undefined || val === "") ok = false;
    else if (COUNT_FIELDS.includes(name as GreetingField) && !(Number(val) > 0)) ok = false;
    return String(val ?? "");
  });
  return ok ? text.replace(/\s+/g, " ").trim() : null;
}
