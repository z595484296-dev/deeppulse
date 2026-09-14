# Agent Note: Frozen chart explanation through Harness

Status: implemented

English | [中文](2026-09-14-deeppulse-frozen-chart-explanation.zh.md)

## Problem

Chart explanation needs the user's Harness model without importing ordinary chat history, live market context, or application tools. Selecting a background session only to load its history disrupts the user's current conversation.

## Decision

Create an empty session with the explicit `deeppulse-chan` preset. The client forwards that preset and offers `prepare(id)` for history loading without selection. The caller pins a user title before sending one versioned `deeppulse-chan-packet` JSON message containing the method identity and bounded frozen evidence, preventing automatic title generation. Each independent explanation uses a new session; responses must match the originating request and snapshot before backfill.

The preset packages one native Harness [skill](../../../../packages/preset/agent-presets/tests/fixtures/chan-presets/deeppulse-chan/skills/deeppulse-chan-analysis/SKILL.md) under `skills/deeppulse-chan-analysis/SKILL.md`. Its [manifest](../../../../packages/preset/agent-presets/tests/fixtures/chan-presets/deeppulse-chan/skill-manifest.json) fixes `name=deeppulse-chan-analysis`, `version=1.0.0`, the relative path, and the complete file's SHA-256. The preset verifies those fields and the file hash at mount, registers the parsed body in its `ctx.skills` layer, and retrieves that exact scoped definition through `ctx.skills.get()` during prompt assembly. The sole complete system section interpolates the loaded body alongside a short fixed isolation policy; `request/header.system` records the resulting text. The method therefore comes from the native skill registry, not from a long user prompt or a renamed static persona.

The packet's `skill` name, version, and hash must match the packaged method before provider dispatch. They identify the method version, not the authenticity of market evidence. The preset suppresses runtime context, keeps the model's tool list empty, and installs a final deny guard in the actual executor. It does not mount a model-facing skill loader: this fixed skill is host-loaded, and its invocation policy disables model and user invocation. Prompt prose alone and empty schema lists alone are not authorization controls.

## Alternatives considered

**Reuse or fork.** Reusing the current session imports unrelated history; forking imports its prefix.

**Direct provider request.** A direct provider call bypasses the user's Harness configuration.

**Temporary navigation.** Selecting a background session to load its history changes visible navigation.

**Global or model-invoked skill catalog.** A user-home skill would leak into unrelated sessions; exposing the `skill` tool would create an unnecessary tool path and allow unrelated catalog entries. Scoped registration and host loading keep the method specific to this preset.

## Consequences

The dedicated session remains visible for audit and uses the Harness model setting. The host must provide the `ctx.skills` registry; a missing registry or changed skill file fails preset mounting or prompt assembly before model dispatch. Preset discovery does not prove provider availability; actual creation proves composition, while generation errors remain explicit. Client `prepare` loads history without calling AI. Tool denial also applies to a subsequently registered scoped tool. The public method hash does not sign caller-supplied evidence, which remains untrusted data.

## Validation

Eight focused keyless tests load the actual preset YAML through the Harness Loader, verify scoped registry registration and `get()`, run the real agent loop with a scripted local adapter, reject obsolete or mismatched packets before provider dispatch, inspect the single-input request and logged skill body, and invoke the real executor with an unauthorized tool. Client tests verify preset forwarding, background history loading, current-selection preservation, and history failure propagation. One built-app keyless replay snapshot pins the complete loaded skill, compact JSON packet, manually pinned title, and returned explanation; its expected event changes are confined to two copies of the user input and `request/header.system`, leaving the prerecorded answer and event behavior unchanged. The runnable snapshot and execution-denial test load a user-trust preset. No external model is called by these tests.
