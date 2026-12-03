# Master brief: current-state map (Dec 2026)

> **Decision (Dec 2026): do not change the user interface.** The redesign in the master brief is not to be built: no
> landing page, workspace, People directory, tour or timeline visual changes. The preview stays for reference only. New
> rules work behind the current screens.
>
> Decided since: the cutoff is 4:00 pm Lagos; CRMS readiness is evidence that the code was logged; no transaction above
> ₦50,000,000 is processed; Staff Salary Advance is removed for everyone.

Read-only map taken before the redesign and the facility/disbursement handoff work. Paths are relative to the repository.

## Gaps against the brief
- **Role landing:** every role lands on `/overview` (`src/app/sign-in/actions.ts:62-77`, `src/server/auth/session.ts:29`). There is no role-specific landing view. Queues are `/queue`, `/disbursements` (DO1/DO2), `/bouquets` (Divisional Head), `/admin/exceptions` (Super Admin).
- **People directory:** "Staff & roles" (`src/app/(app)/admin/staff/page.tsx`) and "Bank directory" (`src/app/(app)/admin/directory/page.tsx`) are tables. There is no People page with card layout, filters, a result count or Clear all.
- **Workspace search** covers requests only (ref or customer name; permission-filtered by `caseAccess`; `src/server/domain/search.ts`).
- **Customer contact at origination:**
  - Retail: phone is required (11 digits); email is optional, regex only.
  - WakeelBoost: phone is required with no format check.
  - There is no confirmation pop-up, re-confirmation, verification flag or Super Admin escalation.
- **Deal number:** no "Core Banking Deal Number" exists.
  - WakeelBoost records `disbursements.transaction_ref`.
  - Retail records `facilities.booking_ref` and `payment_events.payment_ref`.
- **Facility Timeline** (`src/server/domain/facility-timeline.ts`): already shows the current stage, owner, next action, service time and delay reasons. Missing:
  - Ready for Disbursement → Vendor Paid and Vendor Paid → Facility Booked tracked separately.
  - A wait-time breakdown by assignment, initiation, authorisation and payment.
- **Cutoff time:** not found (to be made configurable in Lagos time).
- **CRMS:** an attestation flag plus a `CRMS_EVIDENCE` document (retail); no CRMS code field.
- **Tour:** a per-role tour exists (`src/lib/onboarding/tours.ts`, `src/components/Onboarding.tsx`, `onboarding_states`), with replay from Help. There is no weaverbird guide, and no explicit reduced-motion handling has been checked.
- **Landing page:** `src/app/page.tsx` stays frozen until its preview is approved.

## Post-approval stages
- **WakeelBoost:**
  1. OFFER_PREPARATION (initiator)
  2. CO3_PACK_REVIEW (CO3)
  3. DISBURSEMENT_CHECK (DO1)
  4. DISBURSEMENT_BOOKING (DO2, `transactionRef`)
  5. COMPLETION (CO3)
  6. VENDOR_CONFIRMATION (initiator)
  7. CLOSED
- **Retail:**
  1. OFFER_PREPARATION
  2. CO3_PACK_REVIEW
  3. DISBURSEMENT_CHECK (DO1, CRMS evidence)
  4. DISBURSEMENT_BOOKING (DO2, `booking_ref`)
  5. PAYMENT_RECONCILIATION (DO1, `payment_ref`)
  6. COMPLETION (CO3)
  7. FULFILMENT (initiator)
  8. COMPLETED

## Decisions still open (from the brief)
- **Cutoff time:** 3:00 pm (diagram) or 4:00 pm (written rules). It will be configurable either way. Also to confirm: the changeover treatment for unsubmitted branch cases and documentation returns.
- **CRMS readiness:** a generated CRMS code, or evidence of logging, per product.
- **Invoice confirmation route above ₦50 million**, and the designated pilot officers.
- **Payment or final-booking references:** add separate fields only if Operations confirms they are needed.
- **Two-business-hour target** for clean cases: a proposed pilot target until Operations confirms it.

## Team Lead coverage (Dec 2026)

Super Admin → Configuration → **Team Lead coverage** (`/admin/team-leads`). This is a card page:
- **Make someone a Team Lead:** pick a person, add one or more states, and optionally add teams. With no team, the Team Lead covers every RM in those states.
- **Team Lead cards:** each shows the states, the teams, the RMs covered and the open reviews, with Edit coverage and Remove.
- **RMs with no Team Lead:** one step ("Cover") extends a chosen Team Lead to the RM's state.

**Routing:**
- A Team Lead named for the RM's exact team is chosen before a state-wide one.
- Saving coverage assigns any Team Lead reviews already waiting in the exception queue.
- Migration 079 adds `role_assignments.teams`.
- Granting TEAM_LEAD no longer requires a team; RMs still do.
