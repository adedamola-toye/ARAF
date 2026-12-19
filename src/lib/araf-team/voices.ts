/**
 * What the ARAF Team says, in each companion's personality. The personality changes how a line is said, never
 * the facts: every line is built from ARAF's own rules and the person's own data passed in. All four companions
 * share the same intelligence and capabilities.
 *
 * Communication standards: British English; full stops and commas, never em or en dashes as separators; warm,
 * refined and professional; no invented customer information, employee activity or responsibilities; never a
 * promised outcome; no supplier names. No staff names appear here; the companion's name comes from the database.
 */

export type Voice = "CLARITY" | "PRECISION" | "WARMTH" | "ENERGY";
export const VOICES: readonly Voice[] = ["CLARITY", "PRECISION", "WARMTH", "ENERGY"];
export const VOICE_LABEL: Record<Voice, string> = {
  CLARITY: "Clear and confident",
  PRECISION: "Precise and practical",
  WARMTH: "Warm and reassuring",
  ENERGY: "Friendly and organised",
};

const s = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** First welcome: who the companion is and how they will help. */
export function welcomeLine(v: Voice, companionFirstName: string): string {
  switch (v) {
    case "CLARITY":
      return `I'm ${companionFirstName}, your ARAF companion. I'll help you find your way, complete your responsibilities and resolve anything that slows you down.`;
    case "PRECISION":
      return `I'm ${companionFirstName}, your ARAF companion. I'll show you exactly where everything is and what each step needs, so nothing holds you up.`;
    case "WARMTH":
      return `I'm ${companionFirstName}, your ARAF companion. There's no rush. I'll walk with you through each responsibility until it feels familiar.`;
    case "ENERGY":
      return `I'm ${companionFirstName}, your ARAF companion. I'll keep your work organised and point you to what needs you first, every time you sign in.`;
  }
}

/** The opening line of the daily briefing. `action` counts things that need the person. */
export function briefingLine(v: Voice, f: { action: number; returned?: number; oldestDays: number | null }): string {
  const old = f.oldestDays && f.oldestDays > 0 ? s(f.oldestDays, "day", "days") : null;
  const ret = f.returned && f.returned > 0 ? `, including ${s(f.returned, "returned request", "returned requests")}` : "";
  if (f.action === 0) {
    switch (v) {
      case "CLARITY":
        return "You're all caught up. Nothing is waiting for you.";
      case "PRECISION":
        return "Nothing is waiting for you. New items will appear at the top.";
      case "WARMTH":
        return "Nothing needs you at the moment. I'll let you know when something arrives.";
      case "ENERGY":
        return "All clear. Your queue is empty, so you're free to plan ahead.";
    }
  }
  switch (v) {
    case "CLARITY":
      return `You have ${s(f.action, "item", "items")} awaiting your attention${ret}. I can guide you through them.`;
    case "PRECISION":
      return `${s(f.action, "item needs", "items need")} you${ret}.${old ? ` The oldest has waited ${old}.` : ""} Start at the top.`;
    case "WARMTH":
      return `You have ${s(f.action, "item", "items")} waiting${ret}. We'll take them one at a time, and I'm here if anything is unclear.`;
    case "ENERGY":
      return `${s(f.action, "item is", "items are")} ready for you${ret}.${old ? ` The oldest has waited ${old}, so let's start there.` : " Let's get them moving."}`;
  }
}

/** A short second line under each briefing item (the same in every voice: it states a fact). */
export const ITEM_HINT: Record<string, string> = {
  returned: "Make the changes requested, then resubmit.",
  review: "Oldest first in your queue.",
  exceptions: "Your decision is needed.",
  wakeelboost: "In your WakeelBoost queue.",
  altphones: "In your Altphones queue.",
  drafts: "Pick up where you stopped.",
  elsewhere: "Nothing needed from you.",
};

export const MODE_HINT = {
  ASK: "I stay out of the way until you ask.",
  SHOW: "I point things out when it helps.",
  GUIDE: "Step by step, I highlight each thing to do next. You always take the final step.",
} as const;

// ---- The request journey ----

export type JourneyStep = "customer" | "facility" | "product" | "credit-check" | "work" | "amount" | "vendor" | "repayment" | "documents" | "affordability" | "proposal" | "origination" | "submit";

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
// Lower-case the first letter for use mid-sentence, but never an acronym (CAC, AFS, BVN).
const lower = (x: string) => (/^[A-Z][a-z]/.test(x) ? x.charAt(0).toLowerCase() + x.slice(1) : x);

export function stepLine(v: Voice, step: JourneyStep, f: StepFacts = {}): string {
  const who = f.customerName ?? "the customer";
  const Who = f.customerName ?? "The customer";
  switch (step) {
    case "customer":
      return {
        CLARITY: "Start with who the customer is. Every screen after this asks only what applies to them.",
        PRECISION: "First, the customer type. It decides every field and document ARAF will ask for.",
        WARMTH: "Let's begin with who you're helping. ARAF will then ask only what applies to them.",
        ENERGY: "Pick who the customer is and we're off. Each screen after this is shaped around them.",
      }[v];
    case "facility":
      return {
        CLARITY: "Choose what the financing is for. ARAF will narrow the products for you.",
        PRECISION: "Select the purpose of the financing. Only matching products appear on the next screen.",
        WARMTH: `What does ${who} need the financing for? Choose that, and only the products that fit will follow.`,
        ENERGY: "Tell me what the financing is for and I'll line up the products that fit.",
      }[v];
    case "product":
      return {
        CLARITY: "Choose the product. Limits, tenor and pricing come from the product settings.",
        PRECISION: "Each card shows the product's limit, tenor and pricing from its settings. You can change it until you submit.",
        WARMTH: "Take your time choosing. You can change the product at any point before you submit.",
        ENERGY: "Pick the product that fits how the customer will repay. You can switch until you submit.",
      }[v];
    case "credit-check": {
      const r = f.creditResult;
      if (r && r.pass)
        return {
          CLARITY: `It's a Pass at ${r.score}, valid for ${r.validDays} days. This step is complete.`,
          PRECISION: `Pass at ${r.score}. The result is saved with the request and stays valid for ${r.validDays} days.`,
          WARMTH: `Good news for ${who}. It's a Pass at ${r.score}, and it stays valid for ${r.validDays} days.`,
          ENERGY: `A Pass at ${r.score}. That's valid for ${r.validDays} days, so no need to run it again in that time.`,
        }[v];
      if (r)
        return {
          CLARITY: `The result is ${r.score}, below the pass mark. Reviewers will see it, so explain it in the proposal.`,
          PRECISION: `The result is ${r.score}, below the pass mark. Record your explanation in the proposal.`,
          WARMTH: `The result is ${r.score}, below the pass mark. Share what you know about ${who} in the proposal.`,
          ENERGY: `The result is ${r.score}, below the pass mark. Note the reasons in the proposal and carry on.`,
        }[v];
      if (!f.customerName)
        return {
          CLARITY: "Add the customer's name, BVN and phone on the Customer step first. ARAF carries them across to this check.",
          PRECISION: "This check needs the customer's name, BVN and phone. Enter them on the Customer step, then come back.",
          WARMTH: "Start on the Customer step with the name, BVN and phone, and they'll be waiting for you here.",
          ENERGY: "Pop the customer's name, BVN and phone in on the Customer step first, then run the check here.",
        }[v];
      return {
        CLARITY: "Name, BVN and phone are already filled in. Add the date of birth and the customer's consent, then run the check.",
        PRECISION: "Two things remain: the date of birth and the customer's consent. The rest is already filled in.",
        WARMTH: "Please confirm the customer has agreed to the credit check, then add their date of birth and run it.",
        ENERGY: "Nearly there. Add the date of birth, tick the customer's consent and run the check.",
      }[v];
    }
    case "work":
      return {
        CLARITY: "Tell ARAF about the customer's work. Use what you verified, not what you were told.",
        PRECISION: "Employment or business details next. Each figure should match the evidence you will upload.",
        WARMTH: `A little about how ${who} earns a living. Enter what you have seen for yourself.`,
        ENERGY: "Now the work side: where the money comes from. Keep it to what you've verified.",
      }[v];
    case "repayment":
      return {
        CLARITY: "Add the account repayments will come from. It is used for the direct-debit mandate later.",
        PRECISION: "The customer's repayment account: bank, number and name, exactly as on the account.",
        WARMTH: "Which account will repayments come from? If you don't have it yet, you can add it before the offer is prepared.",
        ENERGY: "Repayment account next. Add it now and the offer pack is quicker later.",
      }[v];
    case "origination":
      return {
        CLARITY: "Choose the location you are originating from. It is used for reporting and doesn't change the route.",
        PRECISION: "Select your originating location and record any customer permissions this product needs.",
        WARMTH: "Nearly done. Just tell ARAF where you're originating from.",
        ENERGY: "One quick one: your location, then on to the final check.",
      }[v];
    case "amount":
      return {
        CLARITY: "Enter the amount and tenor. The monthly repayment updates as you type.",
        PRECISION: "Amount and tenor. The repayment, total and Takaful are calculated from the product settings.",
        WARMTH: `Agree the amount with ${who}. The monthly repayment updates as you type, so you can share it straight away.`,
        ENERGY: "Type the amount and watch the repayment update. You can show the customer right away.",
      }[v];
    case "vendor":
      return {
        CLARITY: "Choose the vendor. Payment goes directly to their approved account.",
        PRECISION: "Only approved vendors are listed. Payment goes to the vendor's approved account, never to the customer.",
        WARMTH: "Choose the vendor the customer is buying from. ARAF pays them directly, so the customer has nothing to arrange.",
        ENERGY: "Pick the vendor from the approved list. ARAF sends payment straight to them.",
      }[v];
    case "documents": {
      const left = f.docsLeft ?? [];
      const skip = f.notNeeded?.length ? ` Not needed${f.amountLabel ? ` at ${f.amountLabel}` : " here"}: ${list(f.notNeeded.map(lower))}.` : "";
      if (!left.length)
        return {
          CLARITY: "Every required document is in. You can move on.",
          PRECISION: "All required documents are uploaded. Continue when ready.",
          WARMTH: "That's every document. Well done.",
          ENERGY: `Every document is in. ${Who} is one step closer.`,
        }[v];
      return {
        CLARITY: `${s(left.length, "document", "documents")} left. Start with ${lower(left[0])}.${skip}`,
        PRECISION: `${s(left.length, "card", "cards")} left: ${list(left.map(lower))}.${skip}`,
        WARMTH: `Just ${s(left.length, "document", "documents")} to go. Each card explains what's needed.${skip}`,
        ENERGY: `${s(left.length, "more document", "more documents")} and this goes to your Team Lead. Photos can come straight from your phone.`,
      }[v];
    }
    case "affordability":
      return f.dsrReady
        ? {
            CLARITY: "ARAF has worked out the DSR from the statement and the credit check. Review it, then continue.",
            PRECISION: "Income and existing obligations come from the statement and the credit check. Add other verified income only with evidence.",
            WARMTH: "These figures come from the customer's own statement and credit check, so you don't need to enter them.",
            ENERGY: "The DSR is ready. Have a look and continue when you're happy.",
          }[v]
        : {
            CLARITY: "ARAF works out the DSR from the bank statements when you submit. You don't enter these figures.",
            PRECISION: "Income and existing obligations will come from the bank statements, read when you submit. Add other verified income only with evidence.",
            WARMTH: "You don't need to work these out. ARAF reads the customer's statements when you submit and shows you the DSR.",
            ENERGY: "Nothing to calculate here. ARAF reads the statements the moment you submit.",
          }[v];
    case "proposal":
      return {
        CLARITY: "Review the sections ARAF drafted from your answers, then complete the rest.",
        PRECISION: "Every section needs an answer before you submit. Drafted sections still need your check.",
        WARMTH: "Tell the customer's story as you would in person. Reviewers rely on what you write here.",
        ENERGY: "Check the drafted sections, fill in the rest, and you're nearly done.",
      }[v];
    case "submit":
      return {
        CLARITY: "Take a final look. When you submit, ARAF analyses the statements, then it goes to your Team Lead.",
        PRECISION: "Check each card once more. On submit, ARAF analyses the statements and writes the credit memo before it goes to your Team Lead.",
        WARMTH: `Read it the way your Team Lead will. A clear story helps ${who} receive an answer sooner. Nothing is sent without you.`,
        ENERGY: "Last look, then submit when you're comfortable. ARAF reads the statements and passes it to your Team Lead.",
      }[v];
  }
}
