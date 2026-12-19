"use client";
/**
 * The start screens, one choice per screen. Nothing is saved until the last choice; then the draft is created with
 * the existing action (same checks as the full form) and the request opens on its first screen.
 */
import { useActionState, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Box, Briefcase, Building2, Car, IdCard, Receipt, Store, UserRound, Zap } from "lucide-react";
import { JourneyShell, type ShellCompanion, type ShellStep } from "@/components/journey/JourneyShell";
import shell from "@/components/journey/journey.module.css";
import s from "@/components/journey/screens.module.css";
import { createRetailDraftAction } from "../../../(app)/requests/retail-actions";

export interface StartProduct {
  code: string;
  slug: string;
  kind: "RETAIL" | "WAKEELBOOST";
  name: string;
  description: string;
  categories: string[];
  open: boolean;
  reason: string | null;
  roles: { value: string; label: string }[];
  defaultRole: string;
  profiles: { code: string; eligibleTypes: string[]; limits: string; structures: { code: string; label: string; rate: string; insurance: string; convention: string }[] }[];
}
type Attribution = { lastDaoCode: string | null; lastBranchCode: string | null };

// Business owners choose what the money is for; the products fall into two needs.
const NEEDS = [
  { code: "STOCK", title: "Stock and supplies", text: "Buy goods to sell. We pay the vendor or supplier directly.", products: ["VENDOR_FINANCING", "WAKEELBOOST"], icon: <Box />, tint: s.tb },
  { code: "ASSET", title: "An asset", text: "A vehicle, solar or power system the business will own.", products: ["ALT_DRIVE", "ALT_POWER"], icon: <Car />, tint: s.tl },
];
const PRODUCT_ICON: Record<string, [React.ReactNode, string]> = {
  VENDOR_FINANCING: [<Receipt key="i" />, s.tb],
  WAKEELBOOST: [<Store key="i" />, s.tp],
  ALT_DRIVE: [<Car key="i" />, s.ts],
  ALT_POWER: [<Zap key="i" />, s.tm],
};
const TYPES: Record<string, { t: string; d: string; tag: string; icon: React.ReactNode; tint: string }> = {
  ENTERPRISE: { t: "Enterprise (business name)", d: "Sole proprietor with a CAC business-name registration.", tag: "Proprietor's BVN · CAC certificate", icon: <IdCard />, tint: s.ts },
  LIMITED: { t: "Limited company", d: "Incorporated company with directors.", tag: "Every director's BVN · CAC documents", icon: <Building2 />, tint: s.tl },
  INDIVIDUAL: { t: "Individual", d: "A person in their own name, with no business registration.", tag: "The customer's BVN", icon: <UserRound />, tint: s.tm },
};
const BUSINESS_CHAPTERS = ["Customer", "Facility", "Details", "Credit check", "Amount", "Vendor", "Documents", "Affordability", "Proposal", "Submit"];
const SALARIED_CHAPTERS = ["Customer", "Product", "Structure", "Details", "Employment", "Credit check", "Asset", "Amount", "Documents", "Affordability", "Submit"];

/** "Up to ₦50m · up to 12 months · 23%": the limits line on a product card, from the product settings. */
function shortLimits(p: StartProduct["profiles"][number]) {
  const parts = p.limits.split(" · ");
  const amt = parts[0]?.replace(/₦([\d,]+)(\.\d+)?/, (_, n: string) => {
    const v = Number(n.replace(/,/g, ""));
    return v >= 1_000_000 ? `₦${(v / 1_000_000).toString().replace(/\.0+$/, "")}m` : v >= 1_000 ? `₦${Math.round(v / 1_000)}k` : `₦${v}`;
  });
  const rate = p.structures.length === 1 ? p.structures[0].rate : p.structures.length > 1 ? `${p.structures.length} structures` : null;
  return [amt, parts[1], rate].filter(Boolean).join(" · ");
}

type Step = "customer" | "need" | "product" | "type" | "structure";

function Opt({ on, icon, tint, title, text, tag, onClick, href, disabled }: { on?: boolean; icon: React.ReactNode; tint: string; title: string; text: string; tag?: string | null; onClick?: () => void; href?: string; disabled?: boolean }) {
  const inner = (
    <>
      <div className={`${s.ti} ${tint}`}>{icon}</div>
      <b>{title}</b>
      <span>{text}</span>
      {tag && <div className={s.tg}>{tag}</div>}
    </>
  );
  if (href)
    return (
      <Link href={href} className={s.opt}>
        {inner}
      </Link>
    );
  return (
    <button type="button" className={`${s.opt} ${on ? s.optOn : ""}`} onClick={onClick} aria-pressed={!!on} disabled={disabled} style={disabled ? { opacity: 0.55, cursor: "not-allowed" } : undefined}>
      {inner}
    </button>
  );
}

export function JourneyStart({ categories, products, attribution, companion, lines }: { categories: { code: string; slug: string; title: string }[]; products: StartProduct[]; attribution: Attribution; companion: ShellCompanion | null; lines: { customer: string; facility: string; product: string } | null }) {
  const [state, action, pending] = useActionState(createRetailDraftAction, {});
  const offered = categories.filter((c) => products.some((p) => p.categories.includes(c.code)));
  const [cat, setCat] = useState(offered[0]?.code ?? "");
  const salaried = cat === "SALARY_EARNER";
  const forCat = products.filter((p) => p.categories.includes(cat));
  const needs = NEEDS.map((n) => ({ ...n, list: forCat.filter((p) => n.products.includes(p.code)) })).filter((n) => n.list.length);
  const [need, setNeed] = useState("");
  const ORDER = ["VENDOR_FINANCING", "WAKEELBOOST", "ALT_DRIVE", "ALT_POWER"];
  const shown = (salaried || needs.length <= 1 ? forCat : (needs.find((n) => n.code === need)?.list ?? [])).slice().sort((x, y) => ORDER.indexOf(x.code) - ORDER.indexOf(y.code));
  const [code, setCode] = useState("");
  const product = products.find((p) => p.code === code);
  const profile = product?.profiles.find((x) => x.code === cat);
  const types = profile?.eligibleTypes ?? [];
  const [type, setType] = useState("");
  const structures = profile?.structures ?? [];
  const [structure, setStructure] = useState("");
  const [dao, setDao] = useState(attribution.lastDaoCode ?? "");
  const [branch, setBranch] = useState(attribution.lastBranchCode ?? "");

  // The screens this customer needs, in order.
  const flow: Step[] = ["customer", ...(!salaried && needs.length > 1 ? (["need"] as Step[]) : []), "product", ...(types.length > 1 ? (["type"] as Step[]) : []), ...(structures.length > 1 ? (["structure"] as Step[]) : [])];
  const [at, setAt] = useState<Step>("customer");
  const idx = Math.max(0, flow.indexOf(at));
  const last = idx === flow.length - 1 && !!product && product.kind === "RETAIL";
  const chosen: Record<Step, boolean> = { customer: !!cat, need: !!need, product: !!product && product.open, type: !!type || types.length === 1, structure: !!structure || structures.length <= 1 };
  const needAttribution = !attribution.lastDaoCode;

  // Chapters as agreed: the start screens first, then what follows once the draft exists.
  const chapters = salaried ? SALARIED_CHAPTERS.filter((c) => c !== "Structure" || structures.length > 1) : BUSINESS_CHAPTERS;
  const chapterOf: Record<Step, string> = { customer: "Customer", need: "Facility", product: salaried ? "Product" : "Facility", type: salaried ? "Product" : "Facility", structure: salaried ? "Structure" : "Facility" };
  const curChapter = chapterOf[at];
  const curIdx = chapters.indexOf(curChapter);
  const steps: ShellStep[] = chapters.map((c, n) => ({ id: c, label: c, href: "", state: n < curIdx ? "done" : n === curIdx ? "current" : "todo" }));

  const catTitle = categories.find((c) => c.code === cat)?.title ?? "";
  const needTitle = needs.find((n) => n.code === need)?.title ?? "";
  const story: Record<Step, [string, string]> = {
    customer: ["Let's start a new request.", "Every choice you make shapes the next screen. You'll only see what fits this customer."],
    need: ["A business owner, great.", "Now, what does the business need the money for?"],
    product: salaried ? ["A salaried customer.", "They're buying an asset they'll own. Which one?"] : [needTitle ? `${needTitle}.` : "Which product?", `${shown.length === 1 ? "One product fits" : `${shown.length} products fit`}. Limits and pricing come straight from the product settings.`],
    type: [`${product?.name ?? "The product"} it is.`, "How the business is registered decides which documents ARAF will ask for."],
    structure: [`${product?.name ?? "The product"}. How should it be structured?`, `${structures.length} structures. They differ in price and in who pays for insurance.`],
  };
  const [title, text] = story[at];
  const line = lines ? (at === "customer" ? lines.customer : at === "need" ? lines.facility : lines.product) : text;
  const trail = [catTitle && idx > 0 ? (salaried ? "Salaried" : "Business owner") : "", need && idx > flow.indexOf("need") && flow.includes("need") ? needTitle : "", product && idx > flow.indexOf("product") ? product.name : "", type && idx > flow.indexOf("type") && flow.includes("type") ? (TYPES[type]?.t ?? type) : ""].filter(Boolean);

  const next = () => setAt(flow[Math.min(flow.length - 1, idx + 1)]);
  const back = () => setAt(flow[Math.max(0, idx - 1)]);

  let body: React.ReactNode;
  if (at === "customer")
    body = (
      <>
        <div className={s.eye}>New financing request</div>
        <h1 className={s.q}>Who is the customer?</h1>
        <p className={s.qs}>Pick one to continue.</p>
        <div className={s.opts} style={{ gridTemplateColumns: "1fr 1fr" }}>
          {offered.map((c) => (
            <Opt
              key={c.code}
              on={cat === c.code}
              icon={c.code === "SALARY_EARNER" ? <Briefcase /> : <Store />}
              tint={c.code === "SALARY_EARNER" ? s.ts : s.tm}
              title={c.code === "SALARY_EARNER" ? "Salaried individual" : "Business owner"}
              text={c.code === "SALARY_EARNER" ? "Customers in paid employment, repaying from salary." : "Traders, vendors, merchants and entrepreneurs who earn from their business."}
              tag={products.filter((p) => p.categories.includes(c.code)).map((p) => p.name).join(" · ")}
              onClick={() => {
                setCat(c.code);
                setNeed("");
                setCode("");
                setType("");
                setStructure("");
              }}
            />
          ))}
        </div>
      </>
    );
  else if (at === "need")
    body = (
      <>
        <div className={s.eye}>Business owner</div>
        <h1 className={s.q}>What does the business need?</h1>
        <p className={s.qs}>Choose the kind of facility.</p>
        <div className={s.opts} style={{ gridTemplateColumns: "1fr 1fr" }}>
          {needs.map((n) => (
            <Opt
              key={n.code}
              on={need === n.code}
              icon={n.icon}
              tint={n.tint}
              title={n.title}
              text={n.text}
              tag={`${n.list.length} product${n.list.length === 1 ? "" : "s"}`}
              onClick={() => {
                setNeed(n.code);
                setCode("");
                setType("");
                setStructure("");
              }}
            />
          ))}
        </div>
      </>
    );
  else if (at === "product")
    body = (
      <>
        <div className={s.eye}>{[salaried ? "Salaried" : "Business owner", needTitle].filter(Boolean).join(" · ")}</div>
        <h1 className={s.q}>Which product?</h1>
        <p className={s.qs}>Pick the product that fits.</p>
        <div className={s.opts} style={{ gridTemplateColumns: "1fr 1fr" }}>
          {shown.map((p) => {
            const [icon, tint] = PRODUCT_ICON[p.code] ?? [<Box key="i" />, s.tb];
            const prof = p.profiles.find((x) => x.code === cat);
            if (p.kind === "WAKEELBOOST") return <Opt key={p.code} icon={icon} tint={tint} title={p.name} text={p.description} tag={p.open ? "Opens the WakeelBoost request" : p.reason} href={p.open ? `/requests/new/${p.slug}?customer=business` : undefined} disabled={!p.open} />;
            return (
              <Opt
                key={p.code}
                on={code === p.code}
                icon={icon}
                tint={tint}
                title={p.name}
                text={p.description}
                tag={p.open ? (prof ? shortLimits(prof) : null) : p.reason}
                disabled={!p.open}
                onClick={() => {
                  setCode(p.code);
                  const pr = p.profiles.find((x) => x.code === cat);
                  setType(pr && pr.eligibleTypes.length === 1 ? pr.eligibleTypes[0] : "");
                  setStructure(pr && pr.structures.length === 1 ? pr.structures[0].code : "");
                }}
              />
            );
          })}
        </div>
      </>
    );
  else if (at === "type")
    body = (
      <>
        <div className={s.eye}>{product?.name}</div>
        <h1 className={s.q}>How is the business registered?</h1>
        <p className={s.qs}>Pick the legal form.</p>
        <div className={s.opts} style={{ gridTemplateColumns: "1fr 1fr" }}>
          {types.map((t) => (
            <Opt key={t} on={type === t} icon={TYPES[t]?.icon ?? <IdCard />} tint={TYPES[t]?.tint ?? s.ts} title={TYPES[t]?.t ?? t} text={TYPES[t]?.d ?? ""} tag={TYPES[t]?.tag} onClick={() => setType(t)} />
          ))}
        </div>
      </>
    );
  else
    body = (
      <>
        <div className={s.eye}>{product?.name}</div>
        <h1 className={s.q}>Choose the structure</h1>
        <p className={s.qs}>You can see the rate and who pays for insurance on each.</p>
        <div className={s.opts} style={{ gridTemplateColumns: "1fr 1fr" }}>
          {structures.map((x) => (
            <Opt key={x.code} on={structure === x.code} icon={<Receipt />} tint={s.tb} title={`${x.label} · ${x.rate}`} text={x.insurance} tag={x.convention} onClick={() => setStructure(x.code)} />
          ))}
        </div>
      </>
    );

  const ready = chosen[at] && (!last || !needAttribution || dao.trim().length >= 2);
  return (
    <JourneyShell chapter={`Chapter ${curIdx + 1} · ${curChapter}`} title={title} steps={steps} closeHref="/requests" companion={companion} line={line} chips={trail}>
      <form action={action} style={{ display: "contents" }}>
        <div className={shell.pbody}>
          {body}
          {last && needAttribution && (
            <div className={s.fx} style={{ gridTemplateColumns: "1fr 1fr" }}>
              <div className={s.fl}>
                <label htmlFor="daoCode">Your DAO code</label>
                <input id="daoCode" name="daoCode" value={dao} onChange={(e) => setDao(e.target.value)} required minLength={2} maxLength={30} autoComplete="off" style={{ textTransform: "uppercase" }} />
              </div>
              <div className={s.fl}>
                <label htmlFor="branchCode">Your branch code</label>
                <input id="branchCode" name="branchCode" value={branch} onChange={(e) => setBranch(e.target.value)} maxLength={12} autoComplete="off" style={{ textTransform: "uppercase" }} />
              </div>
            </div>
          )}
          {last && !needAttribution && (
            <>
              <input type="hidden" name="daoCode" value={dao} />
              <input type="hidden" name="branchCode" value={branch} />
            </>
          )}
          {product && (
            <>
              <input type="hidden" name="productCode" value={product.code} />
              <input type="hidden" name="profile" value={cat} />
              <input type="hidden" name="applicantType" value={type || types[0] || ""} />
              <input type="hidden" name="structure" value={structure || structures[0]?.code || ""} />
              <input type="hidden" name="initiatorRole" value={product.defaultRole} />
            </>
          )}
          {state.error && (
            <p className={s.blockers} role="alert">
              {state.error}
            </p>
          )}
        </div>
        <div className={shell.foot}>
          <div className={shell.footLeft}>
            {idx > 0 && (
              <button type="button" className={shell.ghost} onClick={back}>
                <ArrowLeft className="icon" aria-hidden="true" /> Back
              </button>
            )}
          </div>
          {last ? (
            <button type="submit" className={shell.gold} disabled={!ready || pending}>
              {pending ? "Starting…" : "Continue"} <ArrowRight className="icon" aria-hidden="true" />
            </button>
          ) : (
            <button type="button" className={shell.gold} disabled={!ready} onClick={next}>
              Continue <ArrowRight className="icon" aria-hidden="true" />
            </button>
          )}
        </div>
      </form>
    </JourneyShell>
  );
}
