/**
 * What the ARAF Team says, in each voice. The voice changes how a line is said, never the facts: every line is
 * built from ARAF's own rules and the person's own data passed in. Lines are short, say the next thing to do,
 * never promise an outcome and never name a supplier. No staff names appear here; the companion's name comes
 * from the database.
 */

export type Voice = "SHORTCUTS" | "ONE_STEP" | "NOTHING_MISSED" | "CUSTOMER_SIDE";
export const VOICES: readonly Voice[] = ["SHORTCUTS", "ONE_STEP", "NOTHING_MISSED", "CUSTOMER_SIDE"];
export const VOICE_LABEL: Record<Voice, string> = {
  SHORTCUTS: "Shortcuts",
  ONE_STEP: "One step at a time",
  NOTHING_MISSED: "Nothing missed",
  CUSTOMER_SIDE: "The customer's side",
};

const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** First welcome: why this companion is here. */
export function welcomeLine(v: Voice): string {
  switch (v) {
    case "SHORTCUTS":
      return "I'll show you the quickest way through ARAF. Each morning you'll see what's waiting, and I'll point out the shortcuts as you go.";
    case "ONE_STEP":
      return "We'll take ARAF one step at a time. Each morning you'll see what's waiting, and on every screen I'll tell you the one thing to do next.";
    case "NOTHING_MISSED":
      return "I'll make sure nothing slips. Each morning you'll see what's waiting, and on every screen I'll tell you exactly what's still needed.";
    case "CUSTOMER_SIDE":
      return "Every day a request waits is a day a customer waits. I'll show you what's waiting each morning and walk you through anything new.";
  }
}

/** The opening line of the daily briefing. `action` counts things that need the person. */
export function briefingLine(v: Voice, f: { action: number; oldestDays: number | null }): string {
  const old = f.oldestDays && f.oldestDays > 0 ? s(f.oldestDays, "day", "days") : null;
  if (f.action === 0) {
    switch (v) {
      case "SHORTCUTS":
        return "All clear. Nothing's waiting on you.";
      case "ONE_STEP":
        return "Nothing needs you right now. When something does, it'll be at the top.";
      case "NOTHING_MISSED":
        return "Checked: nothing is waiting for you.";
      case "CUSTOMER_SIDE":
        return "Nothing's waiting on you, so no customer is waiting on you either.";
    }
  }
  switch (v) {
    case "SHORTCUTS":
      return `Quick one: ${s(f.action, "thing needs", "things need")} you.${old ? ` Start with the oldest; it's waited ${old}.` : ""}`;
    case "ONE_STEP":
      return `${s(f.action, "thing needs", "things need")} you. Take them one at a time${old ? `, oldest first (${old})` : ""}.`;
    case "NOTHING_MISSED":
      return `${s(f.action, "item needs", "items need")} you today${old ? `; the oldest has waited ${old}` : ""}. Here's the list.`;
    case "CUSTOMER_SIDE":
      return `${s(f.action, "request is", "requests are")} waiting on you, and a customer behind each one.${old ? ` The oldest has waited ${old}.` : ""}`;
  }
}

/** A short second line under each briefing item (same in every voice: it states a fact). */
export const ITEM_HINT: Record<string, string> = {
  returned: "Fix what the reviewer asked for, then send it back.",
  review: "Oldest first in your queue.",
  exceptions: "Your decision is needed.",
  wakeelboost: "In your WakeelBoost queue.",
  altphones: "In your Altphones queue.",
  drafts: "Pick up where you stopped.",
  elsewhere: "Nothing needed from you.",
};

/** Help-mode hints, in the person's own words of choice. */
export const MODE_HINT = {
  ASK: "I stay out of the way until you ask.",
  SHOW: "I point things out when it helps.",
  GUIDE: "Step by step, I highlight each thing to do next. You always do the final step.",
} as const;

// ---- The one-step request journey ----

export type JourneyStep = "customer" | "facility" | "product" | "credit-check" | "amount" | "vendor" | "documents" | "affordability" | "proposal" | "submit";

export interface StepFacts {
  customerName?: string;
  /** Documents still needed, by label, in screen order. */
  docsLeft?: string[];
  /** Documents the product does not ask for at this amount, by label. */
  notNeeded?: string[];
  amountLabel?: string;
  creditResult?: { score: number; validDays: number; pass: boolean } | null;
  dsrReady?: boolean;
}

const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const lower = (x: string) => x.charAt(0).toLowerCase() + x.slice(1);

export function stepLine(v: Voice, step: JourneyStep, f: StepFacts = {}): string {
  const who = f.customerName ?? "the customer";
  switch (step) {
    case "customer":
      return {
        SHORTCUTS: "Quick one: pick who the customer is. Every screen after this skips anything that doesn't apply to them.",
        ONE_STEP: "One decision per screen. Tell me who the customer is, and every screen after this asks only what applies to them.",
        NOTHING_MISSED: "First, who the customer is. That decides every field and document ARAF will ask for, so nothing extra and nothing missing.",
        CUSTOMER_SIDE: "Start with who you're helping. ARAF then asks only what applies to them, so you're not asking the customer for things they don't need.",
      }[v];
    case "facility":
      return {
        SHORTCUTS: "What's the money for? Choose that and ARAF narrows the products for you.",
        ONE_STEP: "Next, what the money is for. That narrows the products on the next screen.",
        NOTHING_MISSED: "Pick what the money is for. Only the products that fit will show on the next screen.",
        CUSTOMER_SIDE: `What does ${who} need the money for? Choose that and only the products that fit will show.`,
      }[v];
    case "product":
      return {
        SHORTCUTS: "Limits and pricing come straight from the product settings, so there's nothing to look up.",
        ONE_STEP: "Choose the product. You can change it until you submit.",
        NOTHING_MISSED: "Each card shows the product's limit, tenor and pricing from its settings. You can change it until you submit.",
        CUSTOMER_SIDE: "Pick the product that fits how the customer will repay. You can change it until you submit.",
      }[v];
    case "credit-check": {
      const r = f.creditResult;
      if (r && r.pass)
        return {
          SHORTCUTS: `Quick one: it's a Pass at ${r.score}, valid for ${r.validDays} days, so you won't need to run it again for ${who} in that time.`,
          ONE_STEP: `It's a Pass at ${r.score}. That's this step done. It stays valid for ${r.validDays} days.`,
          NOTHING_MISSED: `Pass at ${r.score}, valid for ${r.validDays} days. The result is saved with the request for every reviewer.`,
          CUSTOMER_SIDE: `Good news to share with ${who}: it's a Pass at ${r.score}. It stays valid for ${r.validDays} days.`,
        }[v];
      if (r)
        return {
          SHORTCUTS: `The result is ${r.score}, below the pass mark. Reviewers will see it; you'll need to explain it in the proposal.`,
          ONE_STEP: `The result is ${r.score}, below the pass mark. Carry on; you'll explain it in the proposal.`,
          NOTHING_MISSED: `The result is ${r.score}, below the pass mark. Note why in the proposal so reviewers have the full picture.`,
          CUSTOMER_SIDE: `The result is ${r.score}, below the pass mark. Tell reviewers what you know about ${who} in the proposal.`,
        }[v];
      return {
        SHORTCUTS: "Quick one: name, BVN and phone came across from the last screen. Add the date of birth and the customer's consent, then run it.",
        ONE_STEP: "Add the date of birth and the customer's consent, then run the check. The rest is already filled in.",
        NOTHING_MISSED: "Two things left: date of birth and the customer's consent. Name, BVN and phone are already filled in.",
        CUSTOMER_SIDE: "Make sure the customer has agreed to the credit check, then add their date of birth and run it.",
      }[v];
    }
    case "amount":
      return {
        SHORTCUTS: "Type the amount. The monthly repayment and total update as you type.",
        ONE_STEP: "Enter the amount and tenor. ARAF works out the repayment as you type.",
        NOTHING_MISSED: "Amount and tenor. The repayment, total and Takaful are calculated from the product settings.",
        CUSTOMER_SIDE: `Agree the amount with ${who}. The monthly repayment updates as you type, so you can show them straight away.`,
      }[v];
    case "vendor":
      return {
        SHORTCUTS: "Pick the vendor. The money goes straight to their approved account, so there's no account number to type.",
        ONE_STEP: "Choose who gets paid. Only approved vendors are listed.",
        NOTHING_MISSED: "Only approved vendors are listed. The money goes to the vendor's approved account, never to the customer.",
        CUSTOMER_SIDE: "Choose the vendor the customer is buying from. The money goes straight to them.",
      }[v];
    case "documents": {
      const left = f.docsLeft ?? [];
      const skip = f.notNeeded?.length ? ` Not needed${f.amountLabel ? ` at ${f.amountLabel}` : " here"}: ${list(f.notNeeded.map(lower))}.` : "";
      if (!left.length)
        return {
          SHORTCUTS: "All documents are in. On to the next step.",
          ONE_STEP: "That's every document. Continue when you're ready.",
          NOTHING_MISSED: "Checked: every required document is in.",
          CUSTOMER_SIDE: `Every document is in. ${who === "the customer" ? "The customer is" : `${who} is`} one step closer.`,
        }[v];
      return {
        SHORTCUTS: `Quick one: ${s(left.length, "card", "cards")} left. Photos can come straight from your phone's camera.${skip}`,
        ONE_STEP: `One card at a time. Start with ${lower(left[0])}. Continue opens when ${left.length === 1 ? "it's" : `all ${left.length} are`} in.`,
        NOTHING_MISSED: `${s(left.length, "card", "cards")} left: ${list(left.map(lower))}.${skip}`,
        CUSTOMER_SIDE: `${s(left.length, "more document", "more documents")} and this goes to your Team Lead. ${who === "the customer" ? "The customer is" : `${who} is`} waiting.`,
      }[v];
    }
    case "affordability":
      return f.dsrReady
        ? {
            SHORTCUTS: "You don't type these. ARAF read them from the statement and the credit check. Continue when you've looked.",
            ONE_STEP: "ARAF has worked out the DSR from the statement and the credit check. Check it, then continue.",
            NOTHING_MISSED: "Income and existing loans come from the statement and the credit check. Add other verified income only with its evidence.",
            CUSTOMER_SIDE: "This is what the customer can afford, worked out from their own statement and credit check.",
          }[v]
        : {
            SHORTCUTS: "You don't type these. ARAF is reading the statement now. Submit opens when the DSR is ready.",
            ONE_STEP: "ARAF is working out the DSR from the statement. You can carry on; submit opens when it's ready.",
            NOTHING_MISSED: "The DSR is still being worked out from the statement. Submit stays closed until it's ready.",
            CUSTOMER_SIDE: "ARAF is reading the customer's statement to see what they can afford. Submit opens when that's done.",
          }[v];
    case "proposal":
      return {
        SHORTCUTS: "ARAF drafted what it could from your answers. Check those sections and fill in the rest.",
        ONE_STEP: "One question at a time. Check the sections ARAF drafted, then answer the rest.",
        NOTHING_MISSED: "Every section needs an answer before you submit. The drafted ones still need your check.",
        CUSTOMER_SIDE: "Tell the customer's story the way you'd tell it in person. Reviewers decide from what you write here.",
      }[v];
    case "submit":
      return {
        SHORTCUTS: "Last look. Tap any card to change it, then submit. It goes to your Team Lead.",
        ONE_STEP: "Take a last look. Submitting sends it to your Team Lead.",
        NOTHING_MISSED: "Check each card once more. Submitting sends it to your Team Lead.",
        CUSTOMER_SIDE: `Read it the way your Team Lead will. A clear story gets ${who} an answer sooner. Nothing goes out without you.`,
      }[v];
  }
}
