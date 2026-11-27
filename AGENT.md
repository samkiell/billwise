# Agent

The worker polls Gmail, builds structured facts with Groq JSON mode, applies deterministic policy, and creates an approval or logs a flag. Its model has no tool access. SQLite persists decisions across restarts. The owner may approve through the dashboard or a signed Telegram button. The worker claims the approved intent before invoking Paystack test mode. Fixture payments are entirely simulated.

The proposed model is Groq llama-3.3-70b-versatile. Fixture mode supplies deterministic facts so judges can run the policy without credentials.
