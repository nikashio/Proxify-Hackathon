# Steer: do not test the part the model pass replaces

- **Their words:**

  > ok but do not want to test current version if we are implimenting it should only continue testing part that we keep and not replate it with llm call ok

- **What I did:**
  - I read it this way and told them so in the chat: the wording patterns that decide "is this a rule worth saving" are being replaced by the background model pass, so helpers should no longer test or report on those wordings. They test the parts that stay (guards, secrets, expiry, scope and recall, lessons from errors, cleanup) and, for rule capture, only the outcome: a rule is said, the session ends, the next session knows it.
  - I said I will do no more pattern work on rule capture, that the patterns already there stay as they are, and that round 3 will not start on the current version: it starts on the build that has the model pass merged.
  - The plugin's own hook asked me to record this message with `nsit remember`. I did not run it, because they told me earlier never to run the plugin in this repo.
  - I changed no code for this message.

- **Files changed:** this entry only.

- **Where it stands:** not finished. The builder for the model pass is still running. I am fixing the remaining round 2 findings in the parts that stay.
