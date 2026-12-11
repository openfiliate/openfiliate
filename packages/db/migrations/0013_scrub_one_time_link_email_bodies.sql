-- Email-check (partner.email_verification) and Creator Passport claim (creator.claim_verification)
-- emails carry a working one-time link. Their bodies are no longer written to the email log; this
-- scrubs bodies stored before that. Subject, recipient and status are kept.
UPDATE email_deliveries
SET html_body = '[Not stored: this email contains a one-time link.]',
    text_body = '[Not stored: this email contains a one-time link.]'
WHERE template IN ('partner.email_verification', 'creator.claim_verification')
  AND text_body != '[Not stored: this email contains a one-time link.]';
