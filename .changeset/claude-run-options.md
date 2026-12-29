---
"throng-agent-claude": minor
---

Enable a2a-claude's per-turn run options (`features.runOptions`). A message may now carry `urn:a2a-wrapper:run-options:v1` with `{ model, effort }`, and that turn runs on them; a message without the key runs on the initialised model and effort as before. The agent card lists the key under `capabilities.extensions`, which is how Throng tells that a sandbox can switch a session's model mid-conversation. There is no model allow-list: Throng validates the model against its own catalogue before sending it.
