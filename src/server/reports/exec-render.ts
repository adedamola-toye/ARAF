/**
 * Executive Management Report and sales-line reports: the email (cover note + the one-page report, in tables and
 * inline styles so Gmail and Outlook show it as designed) and the A4 PDF attachment (pdf-lib, standard fonts; the
 * naira sign and arrows are drawn, since the standard fonts have no glyph for them).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type RGB } from "pdf-lib";
import { bullets, dur, headline, LINE_LABELS, short, type ExecFigures, type Share } from "./exec-report";

const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function reportName(f: Pick<ExecFigures, "scope">) {
  return f.scope.kind === "BANK" ? "Executive Management Report" : `${LINE_LABELS[f.scope.line]} Report`;
}
const unitWord = (f: ExecFigures) => (f.period.kind === "WEEKLY" ? "week" : "day");

export function execSubject(f: ExecFigures): string {
  const who = f.scope.kind === "BANK" ? "Retail Asset Factory" : `Retail Asset Factory · ${LINE_LABELS[f.scope.line]}`;
  const ch = f.disbursed.changePct;
  const chTxt = ch === null ? "" : ` (${ch >= 0 ? "+" : "−"}${Math.abs(Math.round(ch))}%)`;
  const pace = f.month.onPace === null ? "" : f.month.onPace ? `, on track for ${f.period.monthName}` : `, behind pace for ${f.period.monthName}`;
  return `${who} · ${f.period.tag} · ${short(f.disbursed.kobo)} disbursed${chTxt}${pace}`;
}

/** The cover note's opening sentence. */
export function leadSentence(f: ExecFigures): string {
  const who = f.scope.kind === "BANK" ? "Retail financing" : LINE_LABELS[f.scope.line];
  const adj = headline(f).replace(/^A /, "").split(/[ ,.]/)[0]; // strong / steady / slower / quiet
  const base = `${who} had a ${adj} ${unitWord(f)}`;
  if (f.month.onPace === null) return `${base}.`;
  return f.month.onPace ? `${base} and remains on track for the ${f.period.monthName} target.` : `${base} and is behind pace for the ${f.period.monthName} target.`;
}

// ─────────────────────────── tile values (shared by email and PDF) ───────────────────────────

type Tone = "good" | "bad" | "flat";
interface Tile {
  key: string;
  label: string;
  value: string;
  delta: string;
  tone: Tone;
  proof: string;
}
const pts = (d: number) => `${Math.abs(d).toFixed(1)} pts`;
export function tiles(f: ExecFigures): Tile[] {
  const a = f.approvals;
  const ar = a.ratePct;
  const ad = ar !== null && a.prevRatePct !== null ? ar - a.prevRatePct : null;
  const t = f.timeToLog;
  const td = t.avgHours !== null && t.prevAvgHours !== null ? t.avgHours - t.prevAvgHours : null;
  const c = f.collections;
  const cd = c.ratePct !== null && c.prevRatePct !== null ? c.ratePct - c.prevRatePct : null;
  const b = f.book;
  const bd = b.overduePct !== null && b.prevOverduePct !== null ? b.overduePct - b.prevOverduePct : null;
  const arrow = (d: number) => (d >= 0 ? "▲" : "▼");
  return [
    {
      key: "mint",
      label: "Approval rate",
      value: ar === null ? "—" : `${ar.toFixed(1)}%`,
      delta: ad === null ? "no comparison" : `${arrow(ad)} ${pts(ad)}`,
      tone: ad === null || Math.abs(ad) < 0.05 ? "flat" : ad > 0 ? "good" : "bad",
      proof: a.approved + a.declined ? `${a.approved} approved of ${a.approved + a.declined} decided` : "No final decisions in the period",
    },
    {
      key: "sky",
      label: "Time to log",
      value: dur(t.avgHours),
      delta: td === null ? "no comparison" : Math.abs(td) < 1 / 60 ? "no change" : `${td <= 0 ? "▼" : "▲"} ${dur(Math.abs(td))} ${td <= 0 ? "faster" : "slower"}`,
      tone: td === null || Math.abs(td) < 1 / 60 ? "flat" : td < 0 ? "good" : "bad",
      proof: t.count ? `average of ${t.count} logged transaction${t.count === 1 ? "" : "s"}` : "No transactions logged in the period",
    },
    {
      key: "butter",
      label: "Collection rate",
      value: c.ratePct === null ? "—" : `${c.ratePct.toFixed(1)}%`,
      delta: cd === null ? "no comparison" : `${arrow(cd)} ${pts(cd)}`,
      tone: cd === null || Math.abs(cd) < 0.05 ? "flat" : cd > 0 ? "good" : "bad",
      proof: c.dueKobo ? `${short(c.collectedKobo)} collected of ${short(c.dueKobo)} due` : "No repayments fell due in the period",
    },
    {
      key: "blush",
      label: "Overdue",
      value: b.overduePct === null ? "—" : `${b.overduePct.toFixed(2)}%`,
      delta: bd === null ? "no comparison" : `${arrow(bd)} ${Math.abs(bd).toFixed(2)} pts`,
      tone: bd === null || Math.abs(bd) < 0.005 ? "flat" : bd < 0 ? "good" : "bad",
      proof: b.facilities ? `${short(b.overdueKobo)} of ${short(b.outstandingKobo)} outstanding` : "No active facilities",
    },
  ];
}

const C = {
  ink: "#0F1013",
  ink2: "#41434A",
  muted: "#7A7C84",
  line: "#EEEBE3",
  cream: "#FAF8F3",
  page: "#EFECE4",
  navy: "#17161A",
  gold: "#C9A227",
  goldB: "#FFC928",
  green: "#16794A",
  red: "#B42318",
  tiles: {
    mint: { bg: "#EAF7F0", fg: "#16794A" },
    sky: { bg: "#ECF2FE", fg: "#2459C9" },
    butter: { bg: "#FFF6DE", fg: "#8A6400" },
    blush: { bg: "#FDEEEC", fg: "#B42318" },
  } as Record<string, { bg: string; fg: string }>,
};
const toneColor = (t: Tone, base: string) => (t === "good" ? C.green : t === "bad" ? C.red : base);

function areaTitle(f: ExecFigures) {
  return f.scope.kind === "BANK" ? "Sales lines" : "States";
}
function areaRows(f: ExecFigures): Share[] {
  return f.areas.filter((a) => a.kobo > 0 || a.changePct !== null).slice(0, f.scope.kind === "BANK" ? 5 : 4);
}
function definitions(f: ExecFigures) {
  return `Every figure comes from ARAF's records for this period and can be checked on the Reports page in ARAF. Disbursed: approved by Disbursement Officer 2. Time to log: submission to the Core Banking deal number recorded in ARAF. Collections and overdue: retail facilities, as recorded in ARAF.${f.month.targetKobo ? ` Target: one twelfth of the ${f.period.year} target.` : ""} No customer names or identifiers.`;
}

// ─────────────────────────── email ───────────────────────────

const FONT = "Manrope,Inter,Segoe UI,Arial,Helvetica,sans-serif";
const BODY = "Inter,Segoe UI,Arial,Helvetica,sans-serif";

function trendBarsHtml(trend: number[]) {
  const max = Math.max(...trend, 1);
  return `<table role="presentation" cellspacing="0" cellpadding="0" width="100%"><tr>${trend
    .map((v, i) => {
      const h = Math.max(3, Math.round((v / max) * 52));
      const last = i === trend.length - 1;
      return `<td valign="bottom" style="padding:0 3px;height:56px"><div style="height:${h}px;background:${last ? C.goldB : "#4A463C"};border-radius:4px 4px 0 0;font-size:0;line-height:0">&nbsp;</div></td>`;
    })
    .join("")}</tr></table>`;
}

function barHtml(pct: number, color = C.gold, track = "#F1EEE6", h = 5) {
  const w = Math.max(0, Math.min(100, Math.round(pct)));
  return `<table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="margin-top:6px"><tr>${w ? `<td width="${w}%" style="height:${h}px;background:${color};border-radius:3px;font-size:0;line-height:0">&nbsp;</td>` : ""}${w < 100 ? `<td style="height:${h}px;background:${track};border-radius:3px;font-size:0;line-height:0">&nbsp;</td>` : ""}</tr></table>`;
}

function listHtml(title: string, sub: string, rows: { name: string; value: string; side: string; sideColor: string; pct: number }[], foot: string) {
  return `<td class="col" valign="top" width="50%" style="padding:6px"><table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="background:#fff;border-radius:18px"><tr><td style="padding:16px 18px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td style="font:800 15px ${FONT};color:${C.ink}">${esc(title)}</td><td align="right" style="font:500 11px ${BODY};color:${C.muted}">${esc(sub)}</td></tr></table>
${
  rows.length
    ? rows
        .map(
          (r, i) => `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:10px${i ? `;border-top:1px solid #F2F0EA;padding-top:8px` : ""}"><tr><td style="font:500 13px ${BODY};color:${C.ink}">${esc(r.name)}</td><td align="right" style="padding-left:10px;font:800 14px ${FONT};color:${C.ink};white-space:nowrap">${esc(r.value)}</td><td align="right" width="52" style="font:700 11px ${BODY};color:${r.sideColor};white-space:nowrap">${esc(r.side)}</td></tr></table>${barHtml(r.pct)}`,
        )
        .join("")
    : `<p style="margin:12px 0 0;font:13px ${BODY};color:${C.muted}">Nothing disbursed in the period.</p>`
}
<p style="margin:10px 0 0;font:11px ${BODY};color:${C.muted}">${esc(foot)}</p></td></tr></table></td>`;
}

export function execEmail(f: ExecFigures, logoUrl: string): { html: string; text: string } {
  const p = f.period;
  const ts = tiles(f);
  const ch = f.disbursed.changePct;
  const unit = unitWord(f);
  const disbLabel = p.kind === "WEEKLY" ? "Disbursed this week" : p.label.includes("–") ? "Disbursed since the last report" : "Disbursed yesterday";
  const vs = p.kind === "WEEKLY" ? "vs last week" : "vs same day last week";
  const month = f.month.targetKobo
    ? `<p style="margin:14px 0 0;font:12px ${BODY};color:#B6B3A8">${esc(p.monthName)} so far <b style="color:#fff">${esc(short(f.month.kobo))}</b> of the ${esc(short(f.month.targetKobo))} target · ${Math.round(f.month.pct!)}% · ${Math.round(f.month.businessDaysPct)}% of business days gone</p>${barHtml(f.month.pct!, C.goldB, "#34322C", 8)}`
    : `<p style="margin:14px 0 0;font:12px ${BODY};color:#B6B3A8">${esc(p.monthName)} so far <b style="color:#fff">${esc(short(f.month.kobo))}</b> · no target set for ${p.year}</p>`;
  const areas = areaRows(f).map((a) => ({
    name: a.name,
    value: short(a.kobo),
    side: a.changePct === null ? "new" : `${a.changePct >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(a.changePct))}%`,
    sideColor: a.changePct === null ? C.muted : a.changePct >= 0 ? C.green : C.red,
    pct: a.sharePct,
  }));
  const products = f.products
    .filter((x) => x.kobo > 0)
    .slice(0, 4)
    .map((x) => ({ name: x.name, value: short(x.kobo), side: `${Math.round(x.sharePct)}%`, sideColor: C.muted, pct: x.sharePct }));
  const areaFoot = f.scope.kind === "BANK" ? (f.topState ? `Top state: ${f.topState.name}, ${short(f.topState.kobo)}` : "No disbursements by state yet") : `${LINE_LABELS[f.scope.line]} only`;
  const att = f.attention.length
    ? f.attention
        .map(
          (a) => `<tr><td style="padding:5px 0;font:13px ${BODY};color:${C.ink2}"><b style="color:${C.ink}">${esc(a.title)}</b> ${esc(a.detail)}</td><td align="right" style="padding:5px 0 5px 12px;white-space:nowrap"><span style="font:700 11px ${BODY};color:${C.red};background:#FDEEEC;border-radius:999px;padding:3px 9px">${esc(a.figure)}</span></td></tr>`,
        )
        .join("")
    : `<tr><td style="padding:5px 0;font:13px ${BODY};color:${C.ink2}">Nothing needs attention this ${unit}.</td></tr>`;
  const bl = bullets(f);

  const report = `<table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="max-width:720px;background:${C.cream};border-radius:28px"><tr><td style="padding:24px 22px 22px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td><img src="${esc(logoUrl)}" alt="The Alternative Bank" width="104" style="display:block;border:0;width:104px;height:auto"></td><td align="right"><span style="display:inline-block;background:#fff;border:1px solid ${C.line};border-radius:999px;padding:7px 14px;font:600 11.5px ${BODY};color:${C.ink2}">${esc(reportName(f))} · ${p.kind === "WEEKLY" ? "Weekly" : "Daily"}</span></td></tr></table>
<p style="margin:20px 2px 4px;font:700 11px ${BODY};letter-spacing:.08em;text-transform:uppercase;color:${C.muted}">Retail Asset Factory${f.scope.kind === "LINE" ? ` · ${esc(LINE_LABELS[f.scope.line])}` : ""} · ${esc(p.label)}</p>
<h1 style="margin:0 2px 16px;font:800 26px/1.15 ${FONT};letter-spacing:-.02em;color:${C.ink}">${esc(headline(f))}</h1>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${C.navy};border-radius:24px"><tr><td style="padding:22px 24px">
<p style="margin:0;font:500 12.5px ${BODY};color:#B6B3A8"><span style="color:${C.goldB}">●</span>&nbsp; ${esc(disbLabel)}</p>
<p class="big" style="margin:6px 0 10px;font:800 46px/1 ${FONT};letter-spacing:-.03em;color:#fff">${esc(short(f.disbursed.kobo))}</p>
<span style="display:inline-block;font:700 12px ${BODY};padding:5px 11px;border-radius:999px;background:#1F3A2B;color:#6EE2A0">${ch === null ? "first comparable period" : `${ch >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(ch))}% ${vs}`}</span><span style="font:12px ${BODY};color:#B6B3A8">&nbsp;&nbsp;${f.disbursed.count} facilit${f.disbursed.count === 1 ? "y" : "ies"}</span>
<p style="margin:16px 0 4px;font:10.5px ${BODY};color:#8E8B80">Last 8 ${unit}s</p>${trendBarsHtml(f.disbursed.trend)}
${month}
</td></tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px"><tr>${ts
    .map((t) => {
      const c = C.tiles[t.key];
      return `<td class="tile" valign="top" width="25%" style="padding:6px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:${c.bg};border-radius:20px"><tr><td style="padding:14px 14px 13px">
<p style="margin:0;font:600 12px ${BODY};color:${c.fg}">${esc(t.label)}</p>
<p style="margin:4px 0 6px;font:800 25px/1.1 ${FONT};letter-spacing:-.02em;color:${C.ink}">${esc(t.value)}</p>
<p style="margin:0;font:700 11.5px ${BODY};color:${toneColor(t.tone, c.fg)}">${esc(t.delta)}</p>
<p style="margin:10px 0 0;padding-top:8px;border-top:1px dashed rgba(0,0,0,.14);font:11px/1.45 ${BODY};color:${C.ink2}">${esc(t.proof)}</p></td></tr></table></td>`;
    })
    .join("")}</tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:2px"><tr>${listHtml(areaTitle(f), "disbursed · vs last period", areas, areaFoot)}${listHtml("Products", "disbursed · share", products, `Total ${short(f.disbursed.kobo)} across ${f.disbursed.count} facilit${f.disbursed.count === 1 ? "y" : "ies"}`)}</tr></table>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:8px;background:#fff;border-radius:20px;border-left:4px solid ${f.attention.length ? C.red : C.green}"><tr><td style="padding:14px 18px">
<p style="margin:0 0 6px;font:800 14.5px ${FONT};color:${C.ink}">${f.attention.length ? "Needs attention" : "All clear"}</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${att}</table></td></tr></table>
<p style="margin:18px 4px 0;font:800 13.5px ${FONT};color:${C.ink}">From the Altbank Retail Asset Factory team</p>
<p style="margin:4px 4px 0;font:10.8px/1.6 ${BODY};color:${C.muted}">${esc(definitions(f))}</p>
</td></tr></table>`;

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>@media only screen and (max-width:620px){.wrap{padding:12px 6px !important}.tile{display:inline-block !important;width:50% !important;box-sizing:border-box}.col{display:block !important;width:100% !important;box-sizing:border-box}.big{font-size:38px !important}}</style></head>
<body style="margin:0;padding:0;background:#ffffff"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td class="wrap" style="padding:20px 12px">
<table role="presentation" cellspacing="0" cellpadding="0" width="100%" style="max-width:720px"><tr><td style="font:14px/1.65 ${BODY};color:#2B2F35;padding:0 4px 16px">
<p style="margin:0">Dear Leaders,</p>
<p style="margin:10px 0 0">${esc(leadSentence(f))}</p>
<ul style="margin:12px 0 12px;padding-left:18px">${bl.map((b) => `<li style="margin-bottom:6px"><b>${esc(b.label)}</b> ${esc(b.text)}</li>`).join("")}</ul>
<p style="margin:0">The one-page report follows and is attached for your records.</p></td></tr>
<tr><td>${report}</td></tr>
<tr><td style="font:14px/1.6 ${BODY};color:#1F2328;padding:18px 4px 0">Cheers,<br><b>Retail Asset Factory</b><br><span style="font-size:11.5px;color:#7A7F88">Figures are drawn from ARAF for ${esc(p.label)} (${esc(p.span)}). Strictly confidential; for the named recipients at The Alternative Bank only.</span></td></tr>
</table></td></tr></table></body></html>`;

  const text = [
    "Dear Leaders,",
    "",
    leadSentence(f),
    "",
    ...bl.map((b) => `- ${b.label} ${b.text}`),
    "",
    `${headline(f)} (${p.label})`,
    `${disbLabel}: ${short(f.disbursed.kobo)}${ch === null ? "" : ` (${ch >= 0 ? "+" : "-"}${Math.abs(Math.round(ch))}% ${vs})`}, ${f.disbursed.count} facilities.`,
    ...ts.map((t) => `${t.label}: ${t.value} (${t.delta}); ${t.proof}.`),
    `${areaTitle(f)}: ${areaRows(f).map((a) => `${a.name} ${short(a.kobo)}`).join(", ") || "none"}.`,
    `Products: ${f.products.filter((x) => x.kobo > 0).map((x) => `${x.name} ${short(x.kobo)}`).join(", ") || "none"}.`,
    f.attention.length ? `Needs attention: ${f.attention.map((a) => `${a.title} ${a.detail} (${a.figure})`).join(" ")}` : `Nothing needs attention this ${unit}.`,
    "",
    "The one-page report is attached.",
    "",
    "Cheers,",
    "Retail Asset Factory",
    "",
    definitions(f),
  ].join("\n");
  return { html, text };
}

// ─────────────────────────── PDF ───────────────────────────

const hex = (h: string): RGB => rgb(parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255);

interface Ctx2 {
  page: PDFPage;
  reg: PDFFont;
  bold: PDFFont;
  H: number;
}

/** Width of text including drawn glyphs (₦ ▲ ▼ ● −). */
function tw(c: Ctx2, s: string, size: number, font: PDFFont) {
  let w = 0;
  for (const part of s.split(/([₦▲▼●−])/)) {
    if (!part) continue;
    if (part === "₦") w += font.widthOfTextAtSize("N", size) + size * 0.08;
    else if (part === "▲" || part === "▼" || part === "●") w += size * 0.75;
    else if (part === "−") w += font.widthOfTextAtSize("-", size);
    else w += font.widthOfTextAtSize(part, size);
  }
  return w;
}
/** Draw text at (x, top-based y), drawing the glyphs the standard fonts lack. Returns the width drawn. */
function T(c: Ctx2, s: string, x: number, yTop: number, size: number, font: PDFFont, color: string, align: "left" | "right" = "left") {
  const col = hex(color);
  let cx = align === "right" ? x - tw(c, s, size, font) : x;
  const base = c.H - yTop - size * 0.78;
  for (const part of s.split(/([₦▲▼●−])/)) {
    if (!part) continue;
    if (part === "₦") {
      const w = font.widthOfTextAtSize("N", size);
      cx += size * 0.08;
      c.page.drawText("N", { x: cx, y: base, size, font, color: col });
      const th = Math.max(0.5, size * 0.07);
      for (const k of [0.3, 0.5]) c.page.drawRectangle({ x: cx - size * 0.06, y: base + size * 0.72 * k, width: w + size * 0.12, height: th, color: col });
      cx += w;
    } else if (part === "▲" || part === "▼") {
      const s2 = size * 0.62;
      const y0 = base + size * 0.05;
      const path = part === "▲" ? `M 0 0 L ${s2} 0 L ${s2 / 2} ${-s2 * 0.9} Z` : `M 0 ${-s2 * 0.9} L ${s2} ${-s2 * 0.9} L ${s2 / 2} 0 Z`;
      c.page.drawSvgPath(path, { x: cx, y: y0, color: col });
      cx += size * 0.75;
    } else if (part === "●") {
      c.page.drawCircle({ x: cx + size * 0.3, y: base + size * 0.33, size: size * 0.27, color: col });
      cx += size * 0.75;
    } else {
      const t = part === "−" ? "-" : part;
      c.page.drawText(t, { x: cx, y: base, size, font, color: col });
      cx += font.widthOfTextAtSize(t, size);
    }
  }
  return cx - x;
}
/** Wrap text to a width; returns lines. */
function wrap(c: Ctx2, s: string, size: number, font: PDFFont, width: number) {
  const out: string[] = [];
  let line = "";
  for (const w of s.split(" ")) {
    const next = line ? `${line} ${w}` : w;
    if (tw(c, next, size, font) > width && line) {
      out.push(line);
      line = w;
    } else line = next;
  }
  if (line) out.push(line);
  return out;
}
function rr(c: Ctx2, x: number, yTop: number, w: number, h: number, r: number, fill: string, border?: string) {
  const p = `M ${r} 0 L ${w - r} 0 Q ${w} 0 ${w} ${r} L ${w} ${h - r} Q ${w} ${h} ${w - r} ${h} L ${r} ${h} Q 0 ${h} 0 ${h - r} L 0 ${r} Q 0 0 ${r} 0 Z`;
  c.page.drawSvgPath(p, { x, y: c.H - yTop, color: hex(fill), ...(border ? { borderColor: hex(border), borderWidth: 0.8 } : {}) });
}

export async function execPdf(f: ExecFigures, logoPng?: Uint8Array): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${reportName(f)} – ${f.period.label}`);
  pdf.setAuthor("Altbank Retail Asset Factory");
  pdf.setSubject("Strictly confidential");
  const page = pdf.addPage([595.28, 841.89]);
  const c: Ctx2 = { page, reg: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold), H: 841.89 };
  const logoBytes = logoPng ?? (await readFile(path.join(process.cwd(), "public", "email", "alternative-bank-logo.png")).catch(() => null));
  const logo: PDFImage | null = logoBytes ? await pdf.embedPng(logoBytes) : null;
  const p = f.period;
  const L = 32;
  const W = 595.28 - 2 * L;
  page.drawRectangle({ x: 0, y: 0, width: 595.28, height: 841.89, color: hex(C.cream) });

  // Header
  if (logo) page.drawImage(logo, { x: L - 4, y: c.H - 30 - 38, width: 76, height: 38 });
  const chip = `${reportName(f)} · ${p.kind === "WEEKLY" ? "Weekly" : "Daily"}`;
  const cw = tw(c, chip, 8.5, c.bold) + 22;
  rr(c, L + W - cw, 34, cw, 22, 11, "#FFFFFF", C.line);
  T(c, chip, L + W - cw + 11, 40.5, 8.5, c.bold, C.ink2);
  let y = 86;
  T(c, `RETAIL ASSET FACTORY${f.scope.kind === "LINE" ? ` · ${LINE_LABELS[f.scope.line].toUpperCase()}` : ""} · ${p.label.toUpperCase()}`, L, y, 7.5, c.bold, C.muted);
  y += 13;
  T(c, headline(f), L, y, 19, c.bold, C.ink);
  T(c, p.span, L + W, y + 6, 7.5, c.reg, C.muted, "right");
  y += 34;

  // Hero
  const heroH = 168;
  rr(c, L, y, W, heroH, 18, C.navy);
  const hx = L + 20;
  const disbLabel = p.kind === "WEEKLY" ? "Disbursed this week" : p.label.includes("–") ? "Disbursed since the last report" : "Disbursed yesterday";
  T(c, `●  ${disbLabel}`, hx, y + 18, 9, c.reg, "#B6B3A8");
  page.drawCircle({ x: hx + 3.4, y: c.H - (y + 21.6), size: 2.6, color: hex(C.goldB) });
  T(c, short(f.disbursed.kobo), hx, y + 34, 38, c.bold, "#FFFFFF");
  const ch = f.disbursed.changePct;
  const pill = ch === null ? "first comparable period" : `${ch >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(ch))}% ${p.kind === "WEEKLY" ? "vs last week" : "vs same day last week"}`;
  const pw = tw(c, pill, 8.5, c.bold) + 16;
  rr(c, hx, y + 80, pw, 17, 8.5, "#1F3A2B");
  T(c, pill, hx + 8, y + 84.5, 8.5, c.bold, "#6EE2A0");
  T(c, `${f.disbursed.count} facilit${f.disbursed.count === 1 ? "y" : "ies"}`, hx + pw + 8, y + 84.5, 8.5, c.reg, "#B6B3A8");
  // Trend line through the real values
  const tr = f.disbursed.trend;
  const tmax = Math.max(...tr, 1);
  const tmin = Math.min(...tr);
  const gx = hx;
  const gw = W - 40 - 150;
  const gy = y + 108;
  const gh = 38;
  const pts2 = tr.map((v, i) => [gx + (i * gw) / (tr.length - 1), gy + gh - ((v - tmin) / (tmax - tmin || 1)) * gh] as const);
  const area = `M ${pts2[0][0] - gx} ${gh + 6} ` + pts2.map(([px, py]) => `L ${px - gx} ${py - gy}`).join(" ") + ` L ${pts2[pts2.length - 1][0] - gx} ${gh + 6} Z`;
  page.drawSvgPath(area, { x: gx, y: c.H - gy, color: hex(C.goldB), opacity: 0.16 });
  page.drawSvgPath(pts2.map(([px, py], i) => `${i ? "L" : "M"} ${px - gx} ${py - gy}`).join(" "), { x: gx, y: c.H - gy, borderColor: hex(C.goldB), borderWidth: 1.8 });
  for (const [px, py] of pts2.slice(0, -1)) page.drawCircle({ x: px, y: c.H - py, size: 1.5, color: hex(C.goldB), opacity: 0.7 });
  const [lx, ly] = pts2[pts2.length - 1];
  page.drawCircle({ x: lx, y: c.H - ly, size: 3.2, color: hex(C.goldB), borderColor: hex(C.navy), borderWidth: 1.4 });
  T(c, `8 ${unitWord(f)}s ago · ${short(tr[0])}`, gx, gy + gh + 9, 7, c.reg, "#8E8B80");
  T(c, `this ${unitWord(f)} · ${short(tr[tr.length - 1])}`, gx + gw, gy + gh + 9, 7, c.reg, "#8E8B80", "right");
  // Ring (month against target) or month to date
  const rx = L + W - 82;
  const ry = y + 66;
  if (f.month.targetKobo) {
    const r = 40;
    page.drawCircle({ x: rx, y: c.H - ry, size: r, borderColor: hex("#34322C"), borderWidth: 8 });
    const frac = Math.max(0, Math.min(0.9999, f.month.pct! / 100));
    if (frac > 0) {
      const a = frac * 2 * Math.PI;
      const ex = r * Math.sin(a);
      const ey = -r * Math.cos(a);
      page.drawSvgPath(`M 0 ${-r} A ${r} ${r} 0 ${frac > 0.5 ? 1 : 0} 1 ${ex} ${ey}`, { x: rx, y: c.H - ry, borderColor: hex(C.goldB), borderWidth: 8 });
    }
    const pctTxt = `${Math.round(f.month.pct!)}%`;
    T(c, pctTxt, rx - tw(c, pctTxt, 17, c.bold) / 2, ry - 11, 17, c.bold, "#FFFFFF");
    T(c, "of target", rx - tw(c, "of target", 7, c.reg) / 2, ry + 9, 7, c.reg, "#B6B3A8");
    T(c, `${p.monthName} ${short(f.month.kobo)}`, rx - tw(c, `${p.monthName} ${short(f.month.kobo)}`, 8, c.bold) / 2, ry + 52, 8, c.bold, "#FFFFFF");
    T(c, `of ${short(f.month.targetKobo)}`, rx - tw(c, `of ${short(f.month.targetKobo)}`, 7.5, c.reg) / 2, ry + 64, 7.5, c.reg, "#B6B3A8");
  } else {
    T(c, `${p.monthName} so far`, rx, ry - 6, 8, c.reg, "#B6B3A8");
    T(c, short(f.month.kobo), rx, ry + 6, 16, c.bold, "#FFFFFF");
    T(c, `no target set for ${p.year}`, rx, ry + 26, 7, c.reg, "#8E8B80");
  }
  y += heroH + 10;

  // Tiles
  const ts = tiles(f);
  const tg = 8;
  const twid = (W - 3 * tg) / 4;
  const th = 112;
  ts.forEach((t, i) => {
    const col = C.tiles[t.key];
    const x = L + i * (twid + tg);
    rr(c, x, y, twid, th, 14, col.bg);
    T(c, t.label, x + 12, y + 14, 8.5, c.bold, col.fg);
    T(c, t.value, x + 12, y + 28, 21, c.bold, C.ink);
    T(c, t.delta, x + 12, y + 56, 8.5, c.bold, toneColor(t.tone, col.fg));
    page.drawLine({ start: { x: x + 12, y: c.H - (y + 72) }, end: { x: x + twid - 12, y: c.H - (y + 72) }, thickness: 0.5, color: hex("#000000"), opacity: 0.15, dashArray: [2, 2] });
    wrap(c, t.proof, 7.8, c.reg, twid - 24)
      .slice(0, 3)
      .forEach((ln, k) => T(c, ln, x + 12, y + 79 + k * 10, 7.8, c.reg, C.ink2));
  });
  y += th + 10;

  // Lists
  const lw = (W - 10) / 2;
  const listCard = (x: number, title: string, sub: string, rows: { name: string; value: string; side: string; sideColor: string; pct: number }[], foot: string, rowsN: number) => {
    const h = 30 + rowsN * 30 + 22;
    rr(c, x, y, lw, h, 14, "#FFFFFF");
    T(c, title, x + 14, y + 14, 11, c.bold, C.ink);
    T(c, sub, x + lw - 14, y + 16, 7.5, c.reg, C.muted, "right");
    let ry2 = y + 34;
    if (!rows.length) T(c, "Nothing disbursed in the period.", x + 14, ry2, 8.5, c.reg, C.muted);
    for (const r of rows) {
      T(c, r.name, x + 14, ry2, 9, c.reg, C.ink);
      T(c, r.value, x + lw - 54, ry2 - 0.5, 9.5, c.bold, C.ink, "right");
      T(c, r.side, x + lw - 14, ry2 + 0.5, 7.5, c.bold, r.sideColor, "right");
      const bw = lw - 28;
      rr(c, x + 14, ry2 + 15, bw, 3.6, 1.8, "#F1EEE6");
      const fw = Math.max(0, Math.min(bw, (bw * r.pct) / 100));
      if (fw > 2) rr(c, x + 14, ry2 + 15, fw, 3.6, 1.8, C.gold);
      ry2 += 30;
    }
    T(c, foot, x + 14, y + h - 18, 7.5, c.reg, C.muted);
    return h;
  };
  const areas = areaRows(f).map((a) => ({ name: a.name, value: short(a.kobo), side: a.changePct === null ? "new" : `${a.changePct >= 0 ? "▲" : "▼"} ${Math.abs(Math.round(a.changePct))}%`, sideColor: a.changePct === null ? C.muted : a.changePct >= 0 ? C.green : C.red, pct: a.sharePct }));
  const products = f.products.filter((x) => x.kobo > 0).slice(0, 4).map((x) => ({ name: x.name, value: short(x.kobo), side: `${Math.round(x.sharePct)}%`, sideColor: C.muted, pct: x.sharePct }));
  const areaFoot = f.scope.kind === "BANK" ? (f.topState ? `Top state: ${f.topState.name}, ${short(f.topState.kobo)}` : "No disbursements by state yet") : `${LINE_LABELS[f.scope.line]} only`;
  const rowsN = Math.max(areas.length, products.length, 1);
  listCard(L, areaTitle(f), "disbursed · vs last period", areas, areaFoot, rowsN);
  const h1 = listCard(L + lw + 10, "Products", "disbursed · share", products, `Total ${short(f.disbursed.kobo)} across ${f.disbursed.count} facilit${f.disbursed.count === 1 ? "y" : "ies"}`, rowsN);
  y += h1 + 10;

  // Needs attention
  const items = f.attention;
  const ah = 34 + Math.max(1, items.length) * 18;
  rr(c, L, y, W, ah, 14, "#FFFFFF");
  rr(c, L + 8, y + 10, 3, ah - 20, 1.5, items.length ? C.red : C.green);
  T(c, items.length ? "Needs attention" : "All clear", L + 18, y + 13, 11, c.bold, C.ink);
  if (!items.length) T(c, `Nothing needs attention this ${unitWord(f)}.`, L + 18, y + 32, 9, c.reg, C.ink2);
  items.forEach((a, i) => {
    const yy = y + 32 + i * 18;
    const w1 = T(c, a.title, L + 18, yy, 9, c.bold, C.ink);
    T(c, ` ${a.detail}`, L + 18 + w1, yy, 9, c.reg, C.ink2);
    const fw = tw(c, a.figure, 8, c.bold) + 14;
    rr(c, L + W - 14 - fw, yy - 3, fw, 14, 7, "#FDEEEC");
    T(c, a.figure, L + W - 14 - fw + 7, yy - 0.5, 8, c.bold, C.red);
  });
  y += ah + 16;

  // Sign-off
  T(c, "From the Altbank Retail Asset Factory team", L + 2, y, 10, c.bold, C.ink);
  wrap(c, definitions(f), 7.2, c.reg, W - 100).forEach((ln, k) => T(c, ln, L + 2, y + 15 + k * 10, 7.2, c.reg, C.muted));
  if (logo) page.drawImage(logo, { x: L + W - 64, y: c.H - (y + 34), width: 60, height: 30 });
  T(c, "ARAF · Strictly confidential · page 1 of 1", 595.28 / 2 - tw(c, "ARAF · Strictly confidential · page 1 of 1", 7, c.reg) / 2, 841.89 - 22, 7, c.reg, C.muted);
  return pdf.save();
}
