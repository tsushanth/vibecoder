# Build quality and reporting

The current builder uses the stage events in worker/lib/buildStage.js and the existing progress and failure messages. Web and Android already understand this protocol. The API checks signed plan tokens before forwarding a reviewed plan. The worker uses refimage.js for model capability checks and image handling, checkloop.js for the optional requirements and repair pass, and selftest.js for the executed checks shown to creators. Their switches and cost limits are unchanged.

## Optional build notices

BUILD_REPORT_ENABLED defaults to off in code. Production enables it in backend/fly.toml and the worker environment. Set BUILD_REPORT_ENABLED=true on both services and restart the worker while idle. On the worker it lets the ready callback and the streamed result include an unused-picture reason in the existing check object. Only not_sent, image_unreadable and image_too_large are accepted. No image bytes, URLs, or provider error strings are stored in the report.

On the API it allows storage of that reason in projects.build_check and adds a notice to the existing unchecked field when a client requests build notes and BUILD_NOTES_ENABLED is on. A browser timeout or harness failure also produces a notice. Missing browser installations stay an operator concern. Existing builder notes and self-test results are preserved. The extra messages are in English. Review wording and translations before enabling them.

No additional database column is required. Disable BUILD_REPORT_ENABLED on the API to stop showing notices and on the worker to stop including picture reasons. This does not affect generation or billing.
