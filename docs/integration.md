# Using @pib/robot-view in a host application

The component is published as a tarball on a GitHub release, one per tag, built by
`.github/workflows/release.yml`:

```
https://github.com/pib-rocks/pib-3d/releases/download/v0.1.0/pib-robot-view-0.1.0.tgz
```

A plain git dependency does not work: the package lives in `packages/robot-view`, and
`npm install github:pib-rocks/pib-3d` installs the repository root, which has no
`package.json`.

## In Cerebra (or any Angular host)

```jsonc
// package.json
"dependencies": {
  "@pib/robot-view": "https://github.com/pib-rocks/pib-3d/releases/download/v0.1.0/pib-robot-view-0.1.0.tgz",
  "three": "^0.170.0"            // peer dependency, not bundled
}
```

The tarball contains `dist/` only — no model, no meshes, no mapping. Those are data and
come from the robot at runtime, so the viewer always shows the machine it is talking to.

```html
<pib-robot-view
  model-url="http://<robot>:5000/robot-model/model.json"
  mapping-url="http://<robot>:5000/robot-model/mapping.json">
</pib-robot-view>
```

Until the backend serves the model (PR-2148), the same element can point at the published
demo instead: `https://pib-rocks.github.io/pib-3d/model.json` and `mapping.json`.

The element is side-effect free until it is connected: import it once, then use it.

```ts
import '@pib/robot-view';               // registers <pib-robot-view>
```

## Live state and commands

- `setJointStateSample({ names, positions, stampMs })` accepts native `dof_*` names
  and joint radians from `/joint_states`. Legacy motor names use the motor mapping.
- `jointStates` / `setJointStates(map)` — URDF joint names in model radians.
- `setCommandedStates(map)` — targets from the host, drawn against the actual values.
- `mode` (`read` | `preview` | `command`) and `effectiveMode`: `command` falls back to
  `preview` while the mapping is not trustworthy, with `guardReason` explaining it.
- `dispose()` on `disconnectedCallback`; safe to call twice.

### Native pib 5 finger linkage

EDU and Advanced send up to 26 driven angles. Each finger's `_stretch` angle
drives its local middle and tip angles. Thumb flexion drives the thumb tip.
Thumb opposition stays independent. The viewer derives 18 passive angles for
display, including during slider edits and between live samples. Only the
driven joints belong in a command.

The [viewer](../packages/robot-view/src/joints/fingerLinkage.ts) solves the
two consecutive four-bars for each long finger and one for the thumb. In the
flexion plane, the hinge displacement and rod pin radius are in millimetres.

| Output | Local input | Hinge displacement | Pin radius |
|---|---|---|---|
| PIP | MCP | (36, 0.9) | 7 |
| DIP | PIP | (31, 0.9) | 7 |
| Thumb IP | Thumb MCP | (45, 1.8) | 7.4 |

The viewer tabulates local angles at 1° intervals and interpolates between
them. The [91 reference poses](../packages/robot-view/test/fixtures/pib5-finger-deg.csv)
come from the December 2026 planar linkage simulation. At 45° MCP, expect
34.798° PIP and 24.150° DIP. At 90° all three hinges reach 90°.

On each new model, the viewer checks the 44-joint layout, axes, stops, parent
links, local hinge offsets and original 16 mimic rules. Unrecognized models
keep their existing coupling rules. If the rod pins move in CAD without a
joint change, recheck the radii and reference poses separately. Run
`npm test -- fingerLinkage liveStateModel` in `packages/robot-view` to check
both generated URDFs. ROS consumers still see the linear URDF mimic ratios
and free thumb tips. Motor calibration, cable travel and contact forces are
outside this display model.

## Matching the model to the robot

After `model.json` and `mapping.json` load, the viewer fetches `manifest.json` from the same
directory as the model URL. A **404** means an older robot install without a manifest — that is
not an error; `manifest` stays `null` and other checks still run.

The host should pass the motor names the robot actually has (from Cerebra `/api/motor`) via
`setExpectedMotors(names)` or the `expectedMotors` property. The viewer compares:

1. **`manifest.integrity`** — `"mismatch"` means the installed model failed the backend
   integrity check (half-updated install).
2. **`manifest.motors`** vs driven motors in the loaded mapping.
3. **`expectedMotors`** vs driven motors in the mapping (when provided).

On any mismatch, `modelConsistency.ok` is `false`, `readOnly` is `true`, and `effectiveMode`
becomes `read` so joint sliders are disabled. A **`#consistency`** banner shows the reason; it
cannot be dismissed. Command mode is refused (`guardReason` carries the same message). The
hardware-verification gate in `canCommand()` is unchanged — consistency is enforced in addition
to it, not instead of it.

## Acknowledging a command

In `command` mode, approving sends a `commandrequest` event. The host may still refuse
synchronously with `preventDefault()` on that event (same as before). If it does not refuse,
the command stays **in flight**: the viewer keeps the pending pose until you answer.

Answer asynchronously with methods on the element:

```ts
view.confirmCommand(commandId);           // accepted — updates commanded state, emits commandaccepted
view.rejectCommand(commandId, reason);    // rejected — reverts to the actual pose, emits commandrejected
```

Do **not** call `preventDefault()` when you intend to execute the motion and acknowledge later
(for example after a ROS trajectory action returns). Only use `preventDefault()` for an
immediate refusal.

If neither method is called within `ackTimeoutMs` (default 3000), the viewer rejects the command
with reason `"no acknowledgement"`. While a command is in flight, further `approve()` calls have
no effect until it is accepted or rejected.

## The model archive

The backend installs the matching release asset for the hardware variant.

- `robot-model-<tag>-pib5edu.zip` and `robot-model-<tag>-pib5advanced.zip` contain
  `version.json`, `model.json` and the 45 optimized GLBs from the corresponding
  [model directory](../models/). The backend uses the joint catalogue.
- `robot-model-<tag>.zip` carries the 48-joint control model and `mapping.json`.

Each archive has a matching `.sha256` file for the backend installer. Users do
not need CAD files. See [Native bundles](../tools/README.md#native-bundles).

## Versioning

The tarball URL is immutable. To take a new viewer version, bump the URL to the new tag
and rebuild the host — the component is compiled in, not loaded at runtime.

## Hand drag (inverse kinematics)

`ik-url` points the element at the backend solver (`POST /kinematics/inverse`, pib-backend
PR-2180). With it set, a translucent handle appears at each palm: dragging one asks for joint
angles, and the answer is streamed through the same command path the sliders use - one request in
flight, the newest target wins, the model is clamped to 60 deg/s per joint.

The target is a **point**: the hand's orientation stays free (decided 2026-11-02). Answers keep
the arm inside the joint limits; a target outside the workspace still returns the boundary posture
and the distance that is left, which the status line shows.

Without `ik-url` - the published demo - the handles are inert and say that inverse kinematics
needs the robot backend.
