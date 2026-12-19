import { requireUser } from "../_lib/auth";
import { config } from "@/server/config";
import { db } from "@/server/db";
import { isEnabled } from "@/server/domain/switches";
import { ensureCompanion } from "@/server/domain/araf-team";
import { IdleWatcher } from "@/components/IdleWatcher";
import "../(app)/araf-theme.css";

/**
 * The request journey, full screen as agreed: no side navigation, only the logo, the step bar and Save and close.
 * Same sign-in and idle rules as the rest of ARAF. The person's ARAF companion is assigned here as it is in the
 * workspace, so the journey shows the same companion.
 */
export default async function JourneyLayout({ children }: { children: React.ReactNode }) {
  const { session, ctx } = await requireUser();
  if (await isEnabled(db, "ARAF_TEAM")) await ensureCompanion(ctx);
  return (
    <>
      <main id="main">{children}</main>
      <IdleWatcher idleSeconds={config.sessionIdleSeconds} expiresAt={session.idleExpiresAt.toISOString()} />
    </>
  );
}
