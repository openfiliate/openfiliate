-- payout_requests.destination_summary used to hold the partner's full payout destination (PayPal
-- email, wallet, bank details) in plain text. New rows store a masked summary only ("PayPal j•••@gmail.com",
-- "Bank •••• 1234", "USDC …ab34"); the full destination stays encrypted on the affiliate row.
-- This masks rows written before that, in place. Already-masked and redacted rows are left alone.
UPDATE payout_requests
SET destination_summary = CASE
    WHEN instr(destination_summary, '@') > 1 THEN
      (CASE payout_rail WHEN 'paypal' THEN 'PayPal ' WHEN 'wise' THEN 'Wise ' ELSE 'Email ' END)
      || substr(destination_summary, 1, 1) || '•••' || substr(destination_summary, instr(destination_summary, '@'))
    WHEN length(destination_summary) <= 6 THEN '••••'
    WHEN payout_rail = 'crypto_usdc' THEN 'USDC …' || substr(destination_summary, -4)
    WHEN payout_rail IN ('ach', 'wire') THEN 'Bank •••• ' || substr(destination_summary, -4)
    WHEN payout_rail = 'stripe_customer_credit' THEN 'Stripe credit •••• ' || substr(destination_summary, -4)
    WHEN payout_rail = 'stripe_connect' THEN 'Stripe •••• ' || substr(destination_summary, -4)
    WHEN payout_rail = 'wise' THEN 'Wise •••• ' || substr(destination_summary, -4)
    ELSE 'Account •••• ' || substr(destination_summary, -4)
  END
WHERE destination_summary IS NOT NULL
  AND destination_summary != ''
  AND destination_summary != '[Redacted]'
  AND instr(destination_summary, '•') = 0
  AND instr(destination_summary, '…') = 0;
