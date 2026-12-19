import { redirect } from "next/navigation";
import { requireUser } from "../../../_lib/auth";
import { db } from "@/server/db";
import { ROLE_LABELS } from "@/server/domain/roles";
import { isEnabled } from "@/server/domain/switches";
import { companionFor } from "@/server/domain/araf-team";
import { staffAttribution } from "@/server/domain/booking-directory";
import { stepLine } from "@/lib/araf-team/voices";
import { CUSTOMER_CATEGORIES } from "@/lib/customer-types";
import { availability, categoriesOffered, initiatorRolesFor, originationSettings, retailCatalogue, visibleProducts } from "../../../(app)/requests/new/catalogue";
import { JourneyStart, type StartProduct } from "./JourneyStart";

export const metadata = { title: "New request" };

/**
 * The start of a request, as agreed (j01 to j04 for a business owner, j101 to j103 for a salaried customer): who the
 * customer is, what they need, the product, then the legal form (and the structure when there is a choice). Each
 * choice shows only what fits. The draft is created with the same action as the full form.
 */
export default async function NewJourney() {
  const { roles, session } = await requireUser();
  if (!(await isEnabled(db, "ARAF_JOURNEY"))) redirect("/requests/new");
  if (session.activeRole === "DELIGHT_OFFICER" || session.activeRole === "SMILE_ASSOCIATE") redirect("/altphones");
  const settings = await originationSettings(db);
  const all = visibleProducts(roles, settings);
  if (!all.length) redirect("/forbidden");
  const now = new Date();
  const products: StartProduct[] = [];
  for (const p of all) {
    const a = await availability(db, p, roles, now);
    const mine = initiatorRolesFor(p, roles, settings[p.code]);
    const cat = p.kind === "RETAIL" ? await retailCatalogue(db, p.code, now) : null;
    products.push({
      code: p.code,
      slug: p.slug,
      kind: p.kind,
      name: p.name,
      description: p.description,
      categories: await categoriesOffered(db, p, now),
      open: a.status === "OPEN",
      reason: a.status === "UNAVAILABLE" ? a.reason : a.status === "NOT_PERMITTED" ? "You do not hold a role that can start this product." : null,
      roles: mine.map((r) => ({ value: r, label: ROLE_LABELS[r] })),
      defaultRole: mine.includes(session.activeRole as never) ? session.activeRole! : (mine[0] ?? ""),
      profiles: cat?.profiles.map((x) => ({ code: x.code, eligibleTypes: x.eligibleTypes, limits: x.limits, structures: x.structures.map((s) => ({ code: s.code, label: s.label, rate: s.rate, insurance: s.insurance, convention: s.convention })) })) ?? [],
    });
  }
  const companion = (await isEnabled(db, "ARAF_TEAM")) ? await companionFor(db, session.staffId) : null;
  const lines = companion ? { customer: stepLine(companion.voice, "customer"), facility: stepLine(companion.voice, "facility"), product: stepLine(companion.voice, "product") } : null;
  return (
    <JourneyStart
      categories={CUSTOMER_CATEGORIES.map((c) => ({ code: c.code, slug: c.slug, title: c.title }))}
      products={products}
      attribution={await staffAttribution(db, session.staffId)}
      companion={companion ? { name: companion.display_name, designation: companion.designation, portrait: companion.portrait_path, avatar: companion.avatar_path } : null}
      lines={lines}
    />
  );
}
