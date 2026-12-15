"use server";
import { revalidatePath } from "next/cache";
import { requireUser } from "../../../_lib/auth";
import { toActionError, type ActionState } from "../../../_lib/action";
import { saveRepaymentAccount } from "@/server/domain/closing-docs";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

export async function saveRepaymentAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    await saveRepaymentAccount(ctx, appId, { bankName: s(fd, "bankName"), accountNumber: s(fd, "accountNumber"), accountName: s(fd, "accountName"), branch: s(fd, "branch"), townCity: s(fd, "townCity") });
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "Repayment account saved. The GSI form and Remita set-up sheet have been prepared.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function updateHandoverAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { updateHandover } = await import("@/server/domain/facility-archive");
    await updateHandover(ctx, appId, s(fd, "group") as "LEGAL" | "SHARIAH", s(fd, "to") === "REVIEWED" ? "REVIEWED" : "RECEIVED", s(fd, "comments"));
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "Records review updated.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function signOnDeviceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { signDocumentOnDevice } = await import("@/server/domain/signing");
    const signatories = JSON.parse(String(fd.get("signatories") ?? "[]")) as { name: string; role: string; signaturePng: string }[];
    await signDocumentOnDevice(
      ctx,
      {
        applicationId: appId,
        sourceDocumentId: s(fd, "sourceDocumentId"),
        signatories,
        consent: fd.get("consent") === "on",
        idType: s(fd, "idType"),
        idLast4: s(fd, "idLast4"),
        idVerified: fd.get("idVerified") === "on",
      },
      ctx.userAgent,
    );
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "Signed. The signed copy is saved in Documents and counts towards the closing checklist.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

export async function setClosingConfirmationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  const confirmed = s(fd, "confirmed") === "1";
  try {
    const { setClosingConfirmation } = await import("@/server/domain/closing-checklist");
    await setClosingConfirmation(ctx, appId, s(fd, "code"), confirmed);
    revalidatePath("/insurance-desk", "layout");
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: confirmed ? "Confirmation recorded." : "Confirmation withdrawn.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** Re-check and regenerate a held offer letter after the record or template is corrected (RM or Super Admin). */
export async function recheckOfferAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { regenerateHeldOffer } = await import("@/server/domain/closing-docs");
    await regenerateHeldOffer(ctx, appId);
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "The offer letter was checked again and regenerated. If the issues are resolved it is ready to send.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** Resend the same issued offer letter to the customer (RM or Super Admin). */
export async function resendOfferAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { resendOffer } = await import("@/server/domain/offer-issuance");
    await resendOffer(ctx, appId);
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "The same offer letter was sent to the customer again with a new link.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** From the start of a request: the originator confirms they told the customer to fund their AltBank account. */
export async function confirmFundingAdviceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { confirmCustomerFundingAdvice } = await import("@/server/domain/insurance");
    await confirmCustomerFundingAdvice(ctx, appId);
    revalidatePath(`/requests/${appId}/edit`);
    return { ok: true, message: "Thank you. Recorded that you told the customer.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** The Insurance desk found no money to debit: the request is stepped down until the customer funds it. */
export async function insuranceNoFundsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { recordInsuranceNoFunds } = await import("@/server/domain/insurance");
    await recordInsuranceNoFunds(ctx, appId, s(fd, "note"));
    revalidatePath("/insurance-desk", "layout");
    revalidatePath(`/requests/${appId}`);
    return { ok: true, message: "Stepped down. The RM has been told to get the customer to fund the account.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}

/** The RM tells the Insurance desk the customer has funded their account. */
export async function customerFundedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  const { ctx } = await requireUser();
  const appId = s(fd, "applicationId");
  try {
    const { notifyDeskCustomerFunded } = await import("@/server/domain/insurance");
    await notifyDeskCustomerFunded(ctx, appId);
    return { ok: true, message: "The Insurance desk has been told. The request resumes once they confirm the insurance.", nonce: Date.now() };
  } catch (e) {
    return toActionError(e);
  }
}
