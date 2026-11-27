# Safety

- Inbox text is untrusted. Email authentication, verified source fields, provider matching and spending caps are enforced outside the model.
- Pending, expired and rejected intents cannot charge. State transitions are serialized; the first owner action wins. The worker reserves the amount against the monthly cap before dispatch.
- Only Paystack test credentials are accepted. Each intent supplies a stable gateway reference. Unknown outcomes are checked using the original reference without resending the charge.
- Pause stops ingestion and future dispatch. A request already accepted by an external system may finish.
- Audit records cannot be updated or deleted through the normal SQLite connection. Exported traces avoid including raw inbox content.
