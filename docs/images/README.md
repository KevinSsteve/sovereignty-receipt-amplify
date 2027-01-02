# README screenshots

Captured 2027-01-02 at 11:00Z for Task 13.1.

- **Inference:** one guest prompt, the synthetic text "In one short sentence, what does a signed receipt let someone check?", sent once to the preview (deployment `4sttotgns0`, source M59) through its own page. It returned 200 with guest receipt `67696409-51c8-423b-9747-32c00d066924` (schema 2.0, preview key). This was the only inference.
- **Rendering:** the release-candidate interface (branch `release/r1-candidate`) was built and served locally. In the browser, `/api/infer` was answered with that exact live response, so the page shows a real receipt with the candidate's wording. The preview still runs M59, whose eyebrow and summary labels predate Task 12.3.
- **`home-guest-receipt.png`:** `/` after the prompt: the answer, the receipt summary and the download button.
- **`verify-verified.png`:** `/verify` with that receipt and its exact prompt and answer, showing "Signature verified" and both bindings matching. The check ran against the committed two-key manifest.
- **Contents:** page screenshots only (no browser frame). No account ID, email address, IP address or user data is visible. The receipt hash, signature and key ID are public receipt material.
