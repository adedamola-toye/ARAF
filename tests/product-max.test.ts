import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { resetDb } from "./helpers";
import { applyConfig, createRetailCase, syntheticConfig } from "@/server/demo/retail-scenario";
import { effectiveConfig, INITIAL_PRODUCT_CONFIGS, platformCapErrors } from "@/server/domain/products";
import { retailReadiness } from "@/server/domain/retail";
import { PRODUCT_MAX_KOBO } from "@/lib/limits";

const N = (n: number) => n * 100;

describe("Product maximums: Vendor Financing ₦20m, WakeelBoost ₦50m", () => {
  beforeEach(resetDb);

  it("the caps are as the bank set them", () => {
    expect(PRODUCT_MAX_KOBO.VENDOR_FINANCING.kobo).toBe(N(20_000_000));
    expect(PRODUCT_MAX_KOBO.WAKEELBOOST.kobo).toBe(N(50_000_000));
    expect(INITIAL_PRODUCT_CONFIGS.VENDOR_FINANCING.profiles.BUSINESS_OWNER?.maxAmountKobo).toBe(N(20_000_000));
  });

  it("a Vendor Financing setting above ₦20m cannot be proposed or published", () => {
    expect(platformCapErrors({ profiles: { BUSINESS_OWNER: { maxAmountKobo: N(25_000_000) } } }, "VENDOR_FINANCING")).toEqual({ "profiles.BUSINESS_OWNER.maxAmountKobo": "The maximum for Vendor Financing is ₦20,000,000.00." });
    expect(platformCapErrors({ profiles: { BUSINESS_OWNER: { maxAmountKobo: N(20_000_000) } } }, "VENDOR_FINANCING")).toEqual({});
  });

  it("an older published setting above ₦20m is read as ₦20m, and a request above it cannot be submitted", async () => {
    await applyConfig("VENDOR_FINANCING", syntheticConfig("VENDOR_FINANCING"));
    // An older version published before the ₦20m maximum.
    await db.query(
      `INSERT INTO product_configs (product_code, version, status, config, effective_from, reason)
       SELECT product_code, version + 1, 'APPROVED', jsonb_set(config, '{profiles,BUSINESS_OWNER,maxAmountKobo}', to_jsonb($1::bigint)), effective_from, 'Published before the maximum'
         FROM product_configs WHERE product_code = 'VENDOR_FINANCING' AND status = 'APPROVED' ORDER BY version DESC LIMIT 1`,
      [N(50_000_000)],
    );
    expect((await effectiveConfig(db, "VENDOR_FINANCING", new Date()))?.config.profiles.BUSINESS_OWNER?.maxAmountKobo).toBe(N(20_000_000));
    const id = await createRetailCase({ channel: "RM", product: "VENDOR_FINANCING", profile: "BUSINESS_OWNER", amountKobo: N(25_000_000), tenorMonths: 12, submit: false });
    const r = await retailReadiness(db, id, new Date());
    expect(r.fieldErrors.requestedAmountKobo).toMatch(/₦20,000,000\.00/);
    expect(r.ready).toBe(false);
  });
});
