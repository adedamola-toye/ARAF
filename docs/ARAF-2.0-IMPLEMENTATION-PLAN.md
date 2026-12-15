# ARAF 2.0 — The Intelligent Financing Factory

**Assessment and implementation plan (section 34 of the master prompt)**
Status: for approval. No application code has been changed for ARAF 2.0. Dated 28 November 2026.

This plan is built from a read-only inspection of the repository: 64 migrations (latest `063_return_prompts.sql`), 72 test files (703 tests passing), the workflow engine, product configuration, integrations, worker, documents, reporting and every role. File references are given so each statement can be checked.

---

## 1. Summary

ARAF already has most of the hard parts of ARAF 2.0. The gap is mainly the shape of the process, not missing infrastructure.

**What already exists:**
- A versioned workflow engine. Each product's configuration and approval workflow is pinned to the application at submission.
- Idempotent task actions and segregation of duties.
- Material-change detection that invalidates approvals.
- SeedFi credit checks and Periculum statement analysis, with a deterministic DSR engine and maximum-eligible-amount search.
- A graded Credit Risk Report.
- Automatic offer, GSI and Remita generation, plus tablet and paper signing.
- Invoice confirmation, a verified vendor registry and DO1/DO2 booking records.
- Payment reconciliation, fulfilment evidence and the Legal and Shariah archive hand-off.
- SLA reminders and escalations, and a durable email outbox.
- An append-only audit trail and drill-down reporting.

**What is different in ARAF 2.0:**
- **Routing.** Today every application goes through people in a fixed order: Team Lead → business review → credit officers → Unit Head → Divisional Head → offer → CO3 → DO1 → DO2. ARAF 2.0 lets the system do the assessment, sends only exceptions to people, and moves invoice and supplier verification *before* the financing decision.
- **Records ARAF does not have yet:** invoices as structured records, a customer contribution, a Customer Acceptance link, a conditions-precedent engine, a booking instruction for Operations, independent payment confirmation, and a general automation engine.

**Recommended approach:**
- Introduce ARAF 2.0 as a **new approval policy (`ARAF2_V1`) pinned per product**, alongside today's `STANDARD` and `RETAIL_CX_V1`.
- Products move to it one at a time, by a Super Admin publish in Product Settings.
- In-flight applications keep the policy they were submitted under.
- Nothing that works today is removed while it is still in use.

**Before build starts, the Bank must confirm several policy points (section 12):**
- whether clean applications may bypass the Team Lead and credit analysts;
- the delegated authority matrix;
- DSCR rules;
- the Shariah contract sequence;
- the Core Banking booking template;
- digital acceptance and authentication;
- whether an AI provider may be used for invoice extraction and Copilot.

Where a confirmation is missing, the system keeps today's control in place rather than inventing a rule.

---

## 2. Existing architecture

| Layer | What is there | Where |
|---|---|---|
| Web | Next.js App Router, server actions, role workspaces under `src/app/(app)` | `src/app` |
| Data | PostgreSQL with raw SQL, numbered migrations, immutable config rows, append-only audit trigger | `migrations/`, `src/server/db.ts` |
| Auth | Email OTP (HMAC-hashed), server sessions, 15-minute idle limit, 12-hour absolute limit; `requireUser`, `requireRole`, `requireSuperAdmin`, `holdsRole`, `caseAccess` | `src/server/auth/*`, `src/app/_lib/auth.ts`, `src/server/domain/access.ts` |
| Workflow | `performTaskAction` → `retailDispatch` → generic dispatch. Idempotency keys, row locks, lock_version, allowed actions per stage, verification checklists | `src/server/domain/workflow.ts:566-747`, `retail.ts:899-1068`, `stages.ts` |
| Routing | `planRoute` and credit bands; Approval Workflows editor with simulation, versioning, Super Admin publish and pinning (`workflow_version_id`) | `src/lib/approval-workflow.ts`, `src/server/domain/approval-workflows.ts`, `admin/workflows` |
| Product rules | Versioned `product_configs` (limits, tenor, markup per structure, DSR, documents, statement analysis, approval policy, contract sequence), pinned per application | `src/server/domain/products.ts:105-198`, `product-settings.ts` |
| Background | One polling worker, ~25 jobs. Outbox with `SKIP LOCKED`, backoff and DEAD state; advisory locks for schedules | `src/server/jobs/worker.ts:51-81`, `jobs/outbox.ts` |
| Integrations | SeedFi (score bands), Periculum (statements, webhook, fixture mode clearly labelled), optional Periculum blacklist, Paystack (AltPhones only), SharePoint (staff only, inactive) | `src/server/credit/seedfi.ts`, `integrations/periculum/*`, `altphones/integrations.ts` |
| Core Banking | Boundary file only: `coreBankingAdapter()` returns null, status NOT_CONNECTED. No transfers, payouts or postings anywhere | `src/server/integrations/cbs.ts` |
| Documents | Versioned slots, sha256, quarantine scan state, signed links, view/download audit, encrypted blobs, completion ZIP | `migrations/001:289-314`, `domain/documents.ts`, `facility-archive.ts` |
| Security | AES-256-GCM field encryption (BVN), HMAC identity hash, masked audit details | `src/server/crypto.ts`, `mask.ts` |

---

## 3. Functionality inventory against ARAF 2.0

Legend: ✅ exists and can be reused, 🟡 partial, ❌ missing, ⚠️ conflicts with the spec.

| Spec area | State | Notes |
|---|---|---|
| Four RM products, both customer types | ✅ | WakeelBoost, Vendor Financing, AltDrive, AltPower; salaried documents for AltDrive and AltPower |
| BVN and phone validation (11 digits) | ✅ | `retail-data.ts:15-26` |
| Date of birth on the request | 🟡 | Captured only for SeedFi (`credit_checks.date_of_birth`), not on the application |
| Customer account number | ✅ | Repayment account (NUBAN) at `applications.repayment_account` |
| Authorised signatories | 🟡 | Directors (with BVN) only; no signatory mandate |
| DAO Code | ⚠️ | Typed by the RM at the start (`NewRetailForm.tsx:60`). The spec wants it from the staff profile. No DAO on `staff` |
| Branch Code, branch, region, originator email | ❌/🟡 | No branch-code directory; `locations` has no code. Region, team and unit come from the role assignment |
| Originator preserved on reassignment | ✅ | `initiator_id` is never rewritten |
| Invoice at origination | 🟡 | Invoices are document categories; confirmation runs after approval at OFFER_PREPARATION |
| Agency agreement at origination | ❌ | Not modelled |
| Invoice extraction | ❌ | No OCR or extraction; no AI SDK in the codebase |
| Duplicate invoice or request detection | ❌ | Only customer dedupe (BVN/RC hash) and statement-file dedupe |
| SeedFi Pass / Fair / Fail | 🟡 | Bands exist (thresholds in AltPhones settings). Retail blocks submission without Pass/Fair or a covered Fail. No "Fair → enhanced review" route |
| Automatic Periculum on valid statements | 🟡 | Analysis is a manual credit-reviewer action today; everything after it is automatic |
| DSR 30%, maximum eligible amount | ✅ | `affordability.ts`, `credit-recommendation.ts` (binary search, REDUCED_AMOUNT outcome) |
| DSCR | ❌ | Not computed; product rules needed |
| Drafts excluded from DSR/exposure | 🟡 | Reports exclude drafts; exposure across a customer's other facilities is not calculated |
| Consolidated Intelligence report | 🟡 | Credit Risk Report covers the financial side; no invoice, credit-check or exception sections |
| CLEAN / EXCEPTION / BLOCKED | ❌ | No classification; every application goes to people |
| Team Lead exception workspace | ❌ | The Team Lead certifies every RM application (`TEAM_LEAD_REVIEW`) |
| Reduced amount options A–D | 🟡 | A material change restarts approvals inside the same facility (no relog). No contribution record, invoice versioning or structured withdrawal decision |
| Financing Terms Established | ❌ | |
| Independent Control | 🟡 | Invoice Confirmation Officer (after approval) and Vendor Manager account verification (maker-checker, manual evidence). No combined control workspace or validity period |
| Delegated-authority routing | 🟡 | Credit bands by amount, with authority checks. Not by risk or exposure; no single routine decision |
| Unit Head bulk approval | ❌ | Not found in the code. The spec says to "preserve" it |
| Divisional Head bouquet | ✅ | Built, switched OFF, no products eligible until configured |
| Customer Acceptance, digital | ❌ | No customer link or portal for retail (AltPhones has a customer OTP pattern to reuse) |
| RM-assisted acceptance | ✅ | Offer, GSI and Remita are generated; tablet signing or paper upload; customer email pack |
| Signed-document validation | ❌ | Only checklist presence |
| Conditions precedent engine | 🟡 | `preDisbursementChecklist` and the closing checklist per product |
| Shariah sequencing | 🟡 | `contractSequence` list confirmed by an officer. No agency or promise-to-purchase concepts |
| Transaction Factory, booking instruction | ❌ | DO2 records the core banking reference; there is no instruction package |
| Operations workspace | 🟡 | DO1/DO2 queues and CAD holds |
| Independent payment confirmation | 🟡 | Reconciliation checks payments against the principal; no separate confirmer |
| Duplicate transaction reference | 🟡 | A CAD duplicate-disbursement check exists; references are not unique across facilities |
| Document Centre | 🟡 | Versioned documents and completion ZIP. No folder structure, ad-hoc "download all" or inline viewer for every type |
| Facility Timeline | 🟡 | Milestone bar plus audit feed. No "next action / responsible / reason for delay" model |
| Legal and Shariah | ✅ | Archive + `SENT_TO_LEGAL_SHARIAH` with per-group handover |
| Workflow Studio | 🟡 | Business stages and credit bands per policy with versioning. Not a visual builder of all stages, conditions precedent or exception triggers |
| Notifications | ✅ | In-app + email outbox, SLA reminders, weekly and DH reports |
| Automation monitoring | 🟡 | Incidents, outbox admin, Periculum monitoring. No job-level automation view |
| Management Intelligence | 🟡 | 15-dimension drill-down and DAO filter. No branch code. Repayments are manual (correctly) |
| Copilot | ❌ | No AI provider in the codebase |
| Tamper-evident audit | 🟡 | Append-only by trigger; no hash chain |
| Malware protection | 🟡 | Scan pipeline exists; no real antivirus engine (`SCANNER_DRIVER` dev/none/defer) |
| Large uploads | ✅ | Chunked (3.5 MB pieces) through the app server |
| Core Banking boundary | ✅ | Nothing connects. `cbs.ts` mentions possible repayment sync; under ARAF 2.0 it should stay null permanently |
| Pay with ARAF | ⚠️ | **Does not exist in this repository.** The spec says to preserve it |
| Staff Salary Advance | ✅ | Retired by migration 058, hard-gated; it will not be reintroduced |
| Exception and Escalation Centre | 🟡 | Exists as `/exceptions` (policy and credit exceptions) and `admin/exceptions` (unassigned tasks), not under that name |
| AltPhones, CRM | ✅ | Self-contained; ARAF 2.0 does not change them |

---

## 4. Proposed architecture

### 4.1 Principle

ARAF 2.0 is a **new pinned approval policy plus a set of system-run stages**, not a second application. The engine already pins `product_config_id`, `approval_policy` and `workflow_version_id` at submission, so in-flight facilities cannot change underneath their users.

### 4.2 ARAF Autopilot (background orchestration)

This builds on the existing worker; no new runtime is added.

- **`facility_events`.** Written in the same transaction as every state change (transactional outbox), with fields `event`, `facility`, `payload` and `dedupe_key`.
- **`autopilot_jobs`.** Fields: kind, facility, `idempotency_key` UNIQUE, status (PENDING / RUNNING / SUCCEEDED / FAILED / DEAD / CANCELLED), attempts, `next_run_at`, `last_error`, `result_json`, `lease_until`.
  - Jobs are claimed with `FOR UPDATE SKIP LOCKED`, the same pattern as `jobs/outbox.ts`.
  - A lease expires if a worker dies, and the job is retried with exponential backoff up to a per-kind limit.
  - After the limit, the job becomes DEAD and an **exception task** is created for the responsible officer.
- **Handlers are idempotent by construction.** Each writes its outcome under the job's idempotency key. A retry therefore can never create a second approval, offer letter, transaction package or facility.
- **Every job writes a recorded outcome** (`autopilot_job_outcomes`) and an audit event.
- **Stall detector.** Any facility without an open task *and* without a pending job is flagged and routed. This guarantees "no facility in an unidentified state".

Planned job kinds:

| Group | Job kinds |
|---|---|
| Assessment | `RUN_CREDIT_CHECK`, `RUN_STATEMENT_ANALYSIS`, `EXTRACT_INVOICE`, `DETECT_DUPLICATES`, `ASSESS_FACILITY`, `CLASSIFY` |
| Terms and decision | `ESTABLISH_TERMS`, `ROUTE_DECISION`, `GENERATE_DOCUMENTS`, `SEND_ACCEPTANCE_LINK` |
| Readiness and execution | `VALIDATE_SIGNED_DOCS`, `EVALUATE_CONDITIONS`, `BUILD_TRANSACTION_PACKAGE` |
| Housekeeping | `SLA_CHECK`, `BUILD_LEGAL_PACKAGE`, `NOTIFY` |

### 4.3 Assessment model

- **`assessments`.** One row per run, versioned, linked to the inputs it used: statement-set hash, invoice version, credit check, and config version.
- **`assessment_checks`.** One row per rule, with fields `code`, `status` (PASS / EXCEPTION / BLOCKED / PENDING / ERROR), `waivable`, `owner_role`, `evidence_json`, `explanation`.
  - The outcome is a pure function of the checks: any BLOCKED makes the assessment **BLOCKED**, otherwise any EXCEPTION makes it **EXCEPTION**, otherwise it is **CLEAN**.
  - Rules are deterministic code, configured per product. AI never sets a status.
- **Reassessment** re-runs only the checks whose inputs changed and keeps every run.

### 4.4 Structured commercial records

- **`invoices`** and **`invoice_lines`.** Fields: supplier, number, date, goods, quantities, unit prices, total, bank, account, `status` (EXTRACTED / RM_CONFIRMED / SUPERSEDED), `document_id` (the original file is kept) and `version`.
  - Extracted values and RM corrections are stored separately.
  - Duplicate detection uses a normalised fingerprint of supplier, number, amount and date, across all facilities.
- **`facility_terms`.** Requested and recommended amount and tenor, markup, profit, sale price, contribution, final invoice id, `status` (PROPOSED / ESTABLISHED / LOCKED) and version.
- **`customer_contributions`.** Amount, agreement evidence, verification state.

### 4.5 Control, decision, acceptance, readiness, execution

| Area | New records |
|---|---|
| Independent Control | `control_verifications` (checklist items, findings, evidence, outcome CLEARED / QUERY / REJECTED / ESCALATED) and `supplier_verifications`, with a validity period and an input digest so a material change invalidates them automatically |
| Approval authority | `authority_rules`, versioned like `approval_workflows`, by product, amount, risk grade, exposure and role. They are validated against the existing `CREDIT_AUTHORITY` limits |
| Customer Acceptance | `acceptance_sessions`: channel DIGITAL or ASSISTED, `token_hash`, expiry, bound email, OTP challenge, consent records, executed document versions with sha256, and channel switches |
| Conditions precedent | `cp_definitions` per product and stage, and `facility_conditions` (COMPLETED / OUTSTANDING / FAILED / NOT_APPLICABLE, evidence, validator SYSTEM or role) |
| Transaction Factory | `transaction_packages` (version, `locked_at`, content hash, generated files) and `transaction_records` (booking reference, transaction reference with UNIQUE across facilities, status READY / INITIATED / AWAITING_AUTHORISATION / REPORTED / CONFIRMED / FAILED / REVERSED, `recorded_by`, `confirmed_by` ≠ `recorded_by`) |
| Directories | `branches` (code TEXT, so leading zeros are kept), `staff.dao_code` TEXT, `staff_branch_access`, with validated CSV import through the existing CSV engine |
| Audit | `audit_events.prev_hash` and `row_hash` (SHA-256 chain), plus a nightly verifier job |

### 4.6 AI usage (optional, gated)

AI is limited to extraction, classification, summaries and explanations. Every AI output is stored as a *suggestion*, which the RM or officer confirms. The provider, data-handling terms and whether customer documents may leave the Bank's environment are open decisions (D-15).

Until AI is approved:
- digital PDF invoices are read deterministically from their text layer;
- scanned invoices fall back to RM entry with the original attached;
- Copilot is not built.

### 4.7 Core Banking boundary

This boundary is enforced, not just documented:
- `cbs.ts` is reduced to a constant `NOT_CONNECTED`.
- A test fails the build if any module imports an HTTP client for a host on a deny-list, or if transaction statuses are set to CONFIRMED by anything other than a recorded human action with evidence.

---

## 5. Required database migrations (planned, in order)

1. `064_directories`: branches, `staff.dao_code`, staff_branch_access, originator attribution snapshot on applications (DAO, branch code, branch, email, region, unit).
2. `065_autopilot`: facility_events, autopilot_jobs, autopilot_job_outcomes.
3. `066_audit_chain`: hash-chain columns and backfill.
4. `067_invoices`: invoices, invoice_lines, invoice fingerprints, agency-agreement document category.
5. `068_assessments`: assessments, assessment_checks, `applications.assessment_outcome`.
6. `069_exceptions_v2`: exception cases (trigger, owner, resolution option A–D, remarks, evidence), customer_contributions, facility_terms.
7. `070_control`: control_verifications, supplier_verifications.
8. `071_authority`: authority_rules (versioned), new stages and the `ARAF2_V1` policy value.
9. `072_acceptance`: acceptance_sessions, consents, signed-document validations.
10. `073_conditions`: cp_definitions, facility_conditions.
11. `074_transactions`: transaction_packages, transaction_records (unique transaction reference).
12. `075_operations_roles`: CONTROL_OFFICER, OPERATIONS_OFFICER, PAYMENT_CONFIRMATION_OFFICER (subject to D-10 and D-11).

Every migration is additive. Existing columns, tables and statuses stay as they are.

---

## 6. Workflow transition matrix (`ARAF2_V1`)

| # | Stage | Held by | Entered when | Leaves to |
|---|---|---|---|---|
| 1 | `DRAFT` | RM (originator) | Created | `ASSESSMENT` on submit; `WITHDRAWN` |
| 2 | `ASSESSMENT` (system) | Autopilot | Submitted, or reassessment requested | CLEAN → `TERMS_ESTABLISHED`; EXCEPTION → `EXCEPTION_REVIEW`; BLOCKED → `BLOCKED` |
| 3 | `EXCEPTION_REVIEW` | Team Lead for the originator's team | EXCEPTION outcome, or mandatory TL participation by policy | Endorse → `TERMS_ESTABLISHED` (if every exception is resolved); correction → `RM_CORRECTION`; more evidence → `RM_CORRECTION`; reassess → `ASSESSMENT`; escalate → `SPECIALIST_CREDIT_REVIEW`; recommend decline → `FINANCING_DECISION` (decline path) |
| 3a | `RM_CORRECTION` | RM | TL request | Resubmit → `ASSESSMENT` (only the affected checks re-run); same facility and reference |
| 3b | `SPECIALIST_CREDIT_REVIEW` | Credit Officer (existing bands) | TL escalation, or policy | → `EXCEPTION_REVIEW` with a recommendation, or `BLOCKED` |
| 4 | `TERMS_ESTABLISHED` (system milestone) | Autopilot | Terms established, exceptions resolved, customer agreement recorded where terms changed, final invoice present, contribution arranged | → `CONTROL_VERIFICATION` |
| 5 | `CONTROL_VERIFICATION` | Control Officer | Milestone reached; reuses valid supplier verification | Clear → `FINANCING_DECISION`; query → `RM_CORRECTION` (control query); reject or escalate → `BLOCKED` / escalation |
| 6 | `FINANCING_DECISION` | Authority from `authority_rules` (one routine decision where permitted; otherwise the configured chain, e.g. UH → DH, with bouquet where enabled) | Control cleared | Approve → `CUSTOMER_ACCEPTANCE` (terms LOCKED); query → `EXCEPTION_REVIEW`; decline → `DECLINED` |
| 7 | `CUSTOMER_ACCEPTANCE` | Customer (digital) or RM (assisted) | Documents generated by Autopilot | Executed → `CONDITIONS_PRECEDENT`; channel switch stays in the stage |
| 8 | `CONDITIONS_PRECEDENT` (system plus owners) | Autopilot; each outstanding item routed to its owner | Acceptance executed | All mandatory complete → `READY_FOR_EXECUTION` |
| 9 | `READY_FOR_EXECUTION` | Operations | Transaction package built and locked | Record initiation → `TRANSACTION_INITIATED` |
| 10 | `TRANSACTION_INITIATED` / `AWAITING_AUTHORISATION` / `PAYMENT_REPORTED` | Operations | Manual entries with references and evidence | → `PAYMENT_CONFIRMATION`; failed or reversed → `READY_FOR_EXECUTION` with the reason |
| 11 | `PAYMENT_CONFIRMATION` | Independent confirmer (≠ recorder) | Payment reported | Confirmed → `ASSET_FULFILMENT`; disputed → Operations |
| 12 | `ASSET_FULFILMENT` | RM / Operations per product | Payment confirmed | Ownership, possession and sale steps in the approved order → `SENT_TO_LEGAL_SHARIAH` |
| 13 | `SENT_TO_LEGAL_SHARIAH` | Legal and Shariah | Package built | Reviewed → `COMPLETED` (origination complete, not repayment) |
| — | `BLOCKED`, `DECLINED`, `WITHDRAWN` | — | Terminal or escalation | Withdrawal keeps the full history |

**Rules across all stages:**
- **Material change.** A material change to amount, tenor, markup, supplier, beneficiary or invoice after `TERMS_ESTABLISHED` reuses today's `invalidateRetailApprovals`. Affected control verifications, decisions, acceptance and the transaction package become void, and the facility returns to the earliest affected stage.
- **Stage mapping.** `TEAM_LEAD_REVIEW` maps to `EXCEPTION_REVIEW`. The credit bands become `SPECIALIST_CREDIT_REVIEW`. `UNIT_HEAD_REVIEW`/`DIVISIONAL_HEAD_REVIEW` become `FINANCING_DECISION`. `OFFER_PREPARATION`/`CO3_PACK_REVIEW` become acceptance and conditions. DO1/DO2 become Operations. `PAYMENT_RECONCILIATION` becomes payment confirmation. `FULFILMENT` becomes asset fulfilment.
- **Gated bypasses.** Until the Bank approves bypasses (D-1, D-2), `ARAF2_V1` keeps a mandatory `EXCEPTION_REVIEW` for every application and a credit stage. The routing becomes exception-driven only when those switches are published.

---

## 7. Role and permission matrix

| Capability | RM | Team Lead | Credit Officer | Control Officer | Approver (UH/DH per authority) | Operations | Payment confirmer | Legal / Shariah | Super Admin |
|---|---|---|---|---|---|---|---|---|---|
| Originate, upload, correct | ✅ own | — | — | — | — | — | — | — | — |
| Resolve exceptions (A–D) | records customer decision | ✅ team | — | — | — | — | — | — | — |
| Override non-waivable checks | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ | ❌ |
| Specialist credit review | — | escalates | ✅ | — | — | — | — | — | — |
| Supplier, invoice and beneficiary verification | — | — | — | ✅ (cannot edit terms) | — | — | — | — | — |
| Financing decision | — | — | — | — | ✅ within authority | — | — | — | — |
| Customer Acceptance | assisted only, no e-signing for the customer | — | — | — | — | — | — | — | — |
| Record transaction | — | — | — | — | — | ✅ | — | — | — |
| Confirm payment | — | — | — | — | — | ❌ same person | ✅ | — | — |
| Review package | — | — | — | — | — | — | — | ✅ | — |
| Configure workflow, rules, directories, reassign | — | — | — | — | — | — | — | — | ✅ (configuration, not policy) |

Segregation of duties carries over from `assignment.ts` (originator and prior deciders are excluded), and adds two rules:
- the Control Officer ≠ the originator or the TL who endorsed;
- the payment confirmer ≠ the transaction recorder.

---

## 8. Screen-by-screen plan

The visual language follows the approved redesign preview (`design/araf-redesign.html`): ARAF identity, Manrope/Inter, #FFC928, task-first. Each workspace is a queue plus the facility page with a role-specific action panel.

1. **RM Intelligent Origination** (`/requests/new`, rebuilt as six steps).
   - Originator attribution arrives prefilled from the directory, with a branch dropdown if the RM covers several branches.
   - Then customer, product, invoice upload with an extracted-fields review, statements, KYC, review and submit.
   - Live duplicate warnings. Draft autosave stays.
2. **ARAF Intelligence**: a facility tab replacing "Financial intelligence".
   - It shows checks by status, recommended against requested terms, DSR/DSCR, credit check, evidence links and the consolidated report PDF.
3. **Team Lead Exception Management** (`/exceptions`).
   - Each case card shows the original request, the ARAF recommendation, the reason, the financial impact, the recommended resolution, the RM, the queue time and the SLA.
   - Actions are A–D, reassess, escalate and recommend decline, each with required remarks and evidence.
4. **Independent Control** (`/control`): queue plus the facility panel with the checklist, findings, evidence and the four outcomes. A supplier registry page shows validity.
5. **Financing Decision**: one consolidated decision panel (the request page's action rail). Unit Head bulk approval is new (D-12). The bouquet is reused.
6. **Customer Acceptance**.
   - Customer page `/accept/[token]`: email OTP, terms, offer, e-execution, downloads, resume.
   - The RM panel provides a "download pack" ZIP and signed uploads.
7. **Conditions Precedent**: a facility tab with a Completed / Outstanding / Failed / N/A list and owners.
8. **ARAF Transaction Factory**: generated package files, a booking instruction with copy buttons on each field, and a ZIP.
9. **Operations Execution** (`/operations`): queue by readiness and age, with record-reference, upload-evidence and report-failure actions.
10. **Document Centre**: a facility tab with 13 folders, inline viewer, versions, original download and an authorised ZIP.
11. **Facility Timeline**: the top of every facility page, showing state, next action, responsible officer, reason for delay, SLA and history.
12. **Legal and Shariah Review**: the existing handover page, fed by the new package.
13. **Workflow Studio**: extends `admin/workflows` into connected stage cards (add, remove, reorder where the policy permits). It includes rule panels for exception triggers, hard stops, conditions precedent, authority, SLAs and templates. Publishing needs a justification, and every change is versioned and pinned.
14. **Automation Monitoring** (`admin/automation`): job success rate, failures, retries, integration health, stalled facilities and recovery actions.
15. **Management Intelligence**: the existing performance report, with DAO code, branch code, branch and authority dimensions plus the ARAF 2.0 measures.
16. **Copilot**: a side panel answering only from the facility data the user may see, with sources. Built last and only if D-15 is approved.

---

## 9. Automation event and dependency map

```
submit ──► RUN_CREDIT_CHECK ─┐
       ├─► EXTRACT_INVOICE ──┼─► DETECT_DUPLICATES ─┐
       └─► RUN_STATEMENT_ANALYSIS (when statements valid) ─┴─► ASSESS_FACILITY ─► CLASSIFY
CLASSIFY: CLEAN ─► ESTABLISH_TERMS ─► (milestone) ─► control task
          EXCEPTION ─► TL task (SLA_CHECK armed)
          BLOCKED ─► escalation task
control cleared ─► ROUTE_DECISION ─► approver task
approved ─► GENERATE_DOCUMENTS ─► SEND_ACCEPTANCE_LINK (digital) | RM pack (assisted)
signed upload / e-execution ─► VALIDATE_SIGNED_DOCS ─► EVALUATE_CONDITIONS
all CPs complete ─► BUILD_TRANSACTION_PACKAGE (locked) ─► Operations task
payment confirmed ─► fulfilment tasks ─► BUILD_LEGAL_PACKAGE ─► Legal and Shariah
material change at any point ─► invalidate dependants ─► re-run from earliest affected job
```

How the map behaves:
- The three assessment jobs run in parallel.
- `ASSESS_FACILITY` waits for all of its inputs, or for a recorded ERROR, which becomes an exception and never a silent pass.
- Every arrow is a `facility_events` row and an idempotent job.

---

## 10. Regression testing strategy

- **Existing suite.**
  - All 703 tests stay green on every commit.
  - In-flight `STANDARD`/`RETAIL_CX_V1` facilities are untouched because the policy is pinned.
  - AltPhones, CRM and retired Staff Salary Advance tests stay as they are.
- **New domain tests** (vitest, real Postgres) for every scenario in section 33, positive and negative, including:
  - clean bypass;
  - options A–D;
  - SeedFi Pass, Fair and Fail;
  - DSR above 30% and DSCR;
  - Periculum failure and recovery;
  - duplicate invoice;
  - control query;
  - changed beneficiary;
  - authority breach;
  - digital and assisted acceptance;
  - altered documents;
  - mandate outstanding;
  - conditions failure;
  - package generation;
  - duplicate transaction reference;
  - failed or reversed payment;
  - independent confirmation;
  - Shariah sequencing;
  - document and workflow versioning;
  - unauthorised access;
  - interrupted-worker recovery (kill mid-job, resume, assert no duplicates).
- **Property tests** for idempotency: replay every job N times and assert a single outcome.
- **Boundary test**: no Core Banking client and no automatic CONFIRMED status.
- **Browser checks** with the preinstalled Playwright: a smoke journey per role at desktop and phone widths in both themes, run before each merge to staging.
- **Rule of done**: a feature counts as complete only when its domain test and browser journey pass, not when the screen exists.

---

## 11. Phased delivery (separate branch `araf-2.0`, merged to staging per phase)

| Phase | Scope | Depends on |
|---|---|---|
| 0 Foundations | Directories (DAO, branch, CSV), originator attribution, Autopilot jobs and events, automation monitoring, audit hash chain, Core Banking boundary test, Document Centre folders and ZIP, Facility Timeline model | D-9 (directory files) |
| 1 Intelligent origination | Invoice-first capture, deterministic extraction, duplicates, automatic SeedFi and Periculum, assessment engine, CLEAN/EXCEPTION/BLOCKED, Intelligence report v3 | D-3, D-4, D-5, D-15 for AI extraction |
| 2 Exceptions and terms | TL workspace, options A–D, contribution, invoice versioning, reassessment, Terms Established | D-1, D-6 |
| 3 Independent Control | Control workspace, supplier registry validity, invalidation | D-10, D-14 |
| 4 Financing Decision | Authority rules, consolidated decision, UH bulk approval, bouquet, term locking | D-2, D-7, D-12 |
| 5 Acceptance and conditions | Digital link, assisted pack, document validation, conditions engine, Shariah sequence | D-8, D-13, D-16 |
| 6 Transaction Factory and Operations | Package, booking template, Operations workspace, payment confirmation, fulfilment, Legal and Shariah package | D-11, D-17 |
| 7 Studio, notifications, intelligence | Workflow Studio cards and rules, notification rules, management dimensions and targets | — |
| 8 Copilot and UI polish | Copilot (if approved), apply the redesign across all workspaces | D-15 |

Each phase ships behind the product's policy switch, so nothing changes for users until a Super Admin publishes `ARAF2_V1` for a product.

---

## 12. Policy and operational dependencies needing confirmation

| ID | Decision needed | Default until confirmed |
|---|---|---|
| D-1 | May CLEAN applications skip the Team Lead? Which products? | Team Lead review stays mandatory |
| D-2 | May CLEAN applications skip credit analysts, and may one designated authority decide? Delegated authority matrix by product, amount, risk grade and exposure | Today's credit bands and UH → DH chain |
| D-3 | SeedFi band thresholds for retail (today they are AltPhones settings) and the meaning of "enhanced review" for Fair | Current submission gate |
| D-4 | DSCR: which products, formula, threshold | Not applied; report shows "not applicable" |
| D-5 | Exception trigger definitions: "significant unexplained transaction", "irregular cash flow", "insufficient evidence", exposure limits | Only DSR, SeedFi, amount and tenor differences, documents and integrations trigger |
| D-6 | Customer contribution: allowed for which structures; acceptable evidence; when it must be verified | Option A disabled |
| D-7 | Unit Head bulk approval: rules and limits (feature does not exist today) | Not built |
| D-8 | Digital acceptance: legal acceptability of e-execution, authentication (email OTP / phone OTP / BVN match), link expiry | RM-assisted only |
| D-9 | Decided 28 Nov 2026: each originator enters the DAO Code and Branch Code on the request (pre-filled with their last ones); no directory files | — |
| D-10 | Who is the Control Officer: a new role, or the Invoice Confirmation Officer and Vendor Manager merged? | Existing roles keep their duties |
| D-11 | Operations roles: DO1/DO2 as initiator and recorder, and who independently confirms payment | DO1/DO2 as today |
| D-12 | Single routine decision: which products and limits | Existing chain |
| D-13 | Shariah contract sequence per product: agency agreement, promise to purchase, acquisition, possession evidence, sale execution, document wording | Existing `contractSequence`, officer-confirmed |
| D-14 | Supplier verification validity period and what counts as a material change | Verify every transaction |
| D-15 | AI provider for extraction and Copilot: approval, data residency, retention | Deterministic extraction only; no Copilot |
| D-16 | Mandate registration (GSI/Remita): what evidence proves activation | Execution only, activation outstanding |
| D-17 | Core Banking booking template: exact fields, formats, repayment schedule conventions | Template from the fields in section 18 of the prompt, marked draft |
| D-18 | "Pay with ARAF": it is not in this repository. Where does it live, and what must be preserved? | No change |
| D-19 | Antivirus engine for uploads in production | Existing scan pipeline |
| D-20 | Risk-grade thresholds (pending with Credit Risk Management) and live Periculum credentials | Indicative and test data, labelled |

---

## 13. Performance objectives and how they will be measured

| Target | Measure | Source |
|---|---|---|
| ≥90% automation of routine assessment | Automated checks completed without a human ÷ all assessment checks | `assessment_checks`, `autopilot_job_outcomes` |
| Minimal manual work on clean applications | Human tasks per CLEAN facility before the decision | `tasks` by facility and outcome |
| One routine decision where permitted | Decision tasks per approved facility | `decisions` |
| 1–2 hour disbursement from readiness | `READY_FOR_EXECUTION` → `PAYMENT_REPORTED`, median and p90 | `transaction_records`, stage times |
| Complete traceability | Facilities whose audit chain verifies and where every document has a version history | Nightly hash-chain verifier |
| Zero relogging | New facility for the same customer and invoice fingerprint within 60 days of a withdrawal or decline | `invoices`, `applications` |
| Zero Core Banking integrations | Boundary test result | CI |

These are design targets, shown on the Automation Monitoring and Management Intelligence pages. They are not claims about current performance.

---

## 14. What will not change

- The public landing page.
- AltPhones workflow, pricing, outlets and stock.
- CRM and complaints.
- DO/SA access restrictions.
- Historical facilities and audit records.
- Existing reports.
- Retired Staff Salary Advance stays retired.
- No Core Banking connection anywhere.
- No production deployment without explicit authorisation.

---

## 15. Delivery log

### Phase 0: Foundations (delivered on branch `araf-2.0`)

| Item | What was built | Migration | Tests |
|---|---|---|---|
| Booking attribution | DAO Code and Branch Code entered by the originator on each request (text, leading zeros kept), pre-filled with their last ones, correctable on the draft; Branch Code required at submission; originator attribution snapshot frozen at submission | 064, 067, 068 | `booking-directory.test.ts` |
| ARAF Autopilot | Facility events in the same transaction, durable idempotent jobs, leases, backoff, DEAD + alert, interrupted-worker recovery, stall and unassigned sweep, Super Admin restart/cancel/resolve | 065 | `autopilot.test.ts` |
| Automation monitoring | `/admin/automation`: tasks, success rate, retries, needs-a-person, manual intervention rate, SLA breaches, integration health, bottlenecks | — | via Autopilot tests |
| Tamper-evident audit | Hash chain with one-time sealing, daily verification job, Verify now, integrity panel | 066 | `audit-chain.test.ts` |
| Core Banking boundary | Adapter removed, status fixed to NOT_CONNECTED, manual-only payments, build-failing boundary test | — | `core-banking-boundary.test.ts` |
| Document Centre | 13 folders, versions, audited ZIP (with or without earlier versions). Disbursement officers: bulk ZIP of up to 25 facilities from the Disbursements page (a folder per facility; access checked and audited per facility) and a per-row download | — | `document-centre.test.ts` |
| Facility Timeline | Now / with / next / service time / reasons for delay / time per stage / counts / references | — | `facility-timeline.test.ts` |

Behaviour for users is unchanged until a Super Admin loads the directory files and turns the attribution switch on. Facilities keep their current routes; ARAF 2.0 routing starts in Phase 1 behind a per-product policy.

### ARAF document reader (added on request, 28 Nov 2026; shown to staff as "ARAF document reading")

- ARAF reads every current, virus-checked document on an open facility one after the other, in Document Centre folder order, then checks the documents against each other and against the request (migration 069, `src/server/domain/document-reader.ts`, Autopilot job `READ_DOCUMENTS`).
- The model is Anthropic Claude through the official SDK (`src/server/ai/document-reader-model.ts`, the only module allowed to import it; enforced by `tests/core-banking-boundary.test.ts`). Answers use structured outputs; refusals and cut-off answers are recorded as failures, and rate limits and overloads are retried by the job.
- Readings are suggestions only. They never verify, approve, reject or block anything.
- Account numbers and BVNs: the reading shows the last 4 digits. The full numbers are stored encrypted (migration 071), and any officer on the facility can reveal them with one click to check them before disbursement. Each reveal, and each refused attempt, is audited (`SENSITIVE_REVEAL`), as with the request's own BVN.
- Off by default (Super Admin switch `AI_DOCUMENT_READER`). It also needs `ANTHROPIC_API_KEY` in the server environment, which is never shown in the admin screen. **Turning it on sends customer documents to Anthropic, so the switch itself records the Bank's approval (D-15): to turn it ON the Super Admin confirms the approval and enters its reference (e.g. the memo number), which are audited and shown in the switch's change history. Turning it OFF needs only a reason.**
- PDF and images are read. Word and Excel files, and files over 20 MB, are listed as "not read automatically".
