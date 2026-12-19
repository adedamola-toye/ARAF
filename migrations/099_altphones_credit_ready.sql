-- Altphones credit sales (product owner, 19 Dec 2026): fill the two settings that were never configured, so
-- credit sales can complete with the original pricing (N145,000 price, N29,000 down, markup on the full price:
-- 3 months 8.97%, 6 months 15.1%, 12 months 23.45%) and score bands, which stay as they are.
--   * Repayment dates: a due date on a weekend or public holiday moves to the next business day; in a month without
--     the repayment day it falls on the last day of that month.
--   * Contract: ARAF's plain-language agreement (a sale at an agreed markup, no interest), approved for use by the
--     product owner pending Legal and Shariah review, with the draft notices removed. Legal can replace it from
--     Altphones settings -> Contract; contracts already accepted keep their exact text.
-- Values someone has already configured are kept. A new settings version is recorded only when something is missing.
INSERT INTO altphones_settings (version, outright_price_kobo, down_payment_kobo, tenures, markup_rates, markup_basis, score_pass_min, score_fair_min,
                                weekend_rule, short_month_rule, contract_template, unit_head_staff_id, team_email, reason, created_by, created_at)
SELECT version + 1, outright_price_kobo, down_payment_kobo, tenures, markup_rates, markup_basis, score_pass_min, score_fair_min,
       coalesce(weekend_rule, 'NEXT_BUSINESS_DAY'), coalesce(short_month_rule, 'LAST_DAY_OF_MONTH'),
       coalesce(nullif(btrim(contract_template), ''), $contract$ALTPHONE FINANCING AGREEMENT
The Alternative Bank · Altphones


Reference: {{ref}}
Date: {{date}}


1. WHO THIS AGREEMENT IS BETWEEN

This agreement is between The Alternative Bank ("we", "us") and {{customer_name}} ("you").
Email: {{customer_email}} · Phone: {{customer_phone}}

Please read it carefully. It explains what you are buying, what you will pay and when.


2. WHAT YOU ARE BUYING

You are buying this phone from us: {{phone_model}}.

We buy the phone and sell it to you at its price plus an agreed markup, which you pay in monthly instalments. This is a sale, not a loan: there is no interest, and the amount you pay is fixed today and will not change.

The phone becomes yours when it is handed to you.


3. WHAT YOU PAY

  Phone price ........................... {{price}}
  Markup ({{markup_rate}} of the price) .. {{markup_amount}}
  Price with markup ..................... {{sale_price}}
  Down payment (already received) ....... {{down_payment}}
  Total of your instalments ............. {{total_repayment}}

  Number of instalments ................. {{tenure_months}} monthly instalments
  Each instalment ....................... {{monthly_instalment}}
  Final instalment ...................... {{final_instalment}}

The final instalment may differ by a few kobo so that the total is exact.


4. WHEN YOU PAY

Your instalments are due on day {{repayment_day}} of each month, from {{first_repayment_date}} to {{final_repayment_date}}.

Your schedule:
{{schedule}}

The dates shown are provisional until the phone is handed to you. On handover we fix the schedule from that date and email you the final dates; the amounts do not change. If a due date falls on a weekend or public holiday, or in a month without that day, it moves as shown in your final schedule.


5. HOW YOUR INSTALMENTS ARE COLLECTED

You have authorised two ways for us to collect each instalment:

  a) A direct debit on your {{external_bank}} account {{external_account}} (Paystack mandate {{dd_reference}}); and
  b) A debit on your Alternative Bank account {{ab_account}}.

Please keep enough money in these accounts on each due date. We will not collect more than the instalment due.


6. IF A PAYMENT IS MISSED

If an instalment is not paid on time, we will contact you and continue to try to collect it through your mandates.


7. PAYING EARLY

You may pay off the remaining balance at any time. Contact us for the amount due.


8. THE PHONE

The phone comes with the manufacturer's warranty and its standard accessories. Keep your receipt and this agreement.


9. CANCELLING BEFORE HANDOVER

If this purchase is cancelled or not approved before the phone is handed to you, your down payment will be refunded under the bank's refund process.


10. YOUR INFORMATION

You agreed to a credit check using your BVN. We use your information only to provide this financing and to meet our legal obligations, in line with the Nigeria Data Protection Act.


11. QUESTIONS AND COMPLAINTS

Email {{support_email}}, quoting {{ref}}.


12. ACCEPTING THIS AGREEMENT

By giving the one-time code sent to {{customer_email}} to our officer, you confirm that you have read and understood this agreement and accept it. We keep a record of the exact text you accepted and when.$contract$),
       unit_head_staff_id, team_email,
       'Credit sales enabled (product owner, 19 Dec 2026): repayment dates move to the next business day and use the last day of short months; ARAF''s plain-language contract in force pending Legal and Shariah review.',
       NULL, now()
  FROM (SELECT * FROM altphones_settings ORDER BY version DESC LIMIT 1) s
 WHERE s.weekend_rule IS NULL OR s.short_month_rule IS NULL OR nullif(btrim(s.contract_template), '') IS NULL;
