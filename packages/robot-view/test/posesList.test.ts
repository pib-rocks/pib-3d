import { describe, expect, it, vi, beforeAll } from 'vitest';
import { PibRobotView, registerPibRobotView } from '../src/element/PibRobotView.js';
import type { JointCatalogue } from '../src/joints/catalogue.js';
import type { RobotModel } from '../src/types.js';

interface PoseViewInternals {
  _posesUrl: string;
  _mapping: unknown;
  _catalogue: JointCatalogue | null;
  _model: RobotModel | null;
  _jointStates: Record<string, number>;
  loadPosesList: () => Promise<void>;
  applyNamedPose: (name: string, poseId?: string) => Promise<void>;
}

function internal(el: PibRobotView): PoseViewInternals {
  return el as unknown as PoseViewInternals;
}

async function withFetch<T>(
  mock: ReturnType<typeof vi.fn>,
  fn: () => Promise<T>,
): Promise<T> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mock as unknown as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
}

const poseFetch = (body: unknown, ok = true) =>
  vi.fn(async () => ({ ok, json: async () => body }));

describe('loadPosesList', () => {
  beforeAll(() => {
    registerPibRobotView();
  });

  it('fills the pose select from the poses API', async () => {
    const el = new PibRobotView();
    internal(el)._posesUrl = '/api/pose';

    const fetchMock = poseFetch({
      poses: [{ name: 'Wave' }, { name: 'Point' }],
    });
    await withFetch(fetchMock, () => internal(el).loadPosesList());

    const select = el.shadowRoot!.querySelector('#pose-select') as HTMLSelectElement;
    const labels = [...select.options].map((o) => o.textContent);
    expect(labels).toContain('Wave');
    expect(labels).toContain('Point');
    expect(fetchMock).toHaveBeenCalledWith('/api/pose', expect.objectContaining({
      headers: { Accept: 'application/json' },
    }));
  });

  it('builds the options as text, so a pose name cannot become markup', async () => {
    const el = new PibRobotView();
    internal(el)._posesUrl = '/api/pose';

    const evil = '<script>alert("x")</script>';
    const quote = 'Say "hello" & <b>bye</b>';
    const fetchMock = poseFetch({
      poses: [{ name: evil }, { name: quote }],
    });
    await withFetch(fetchMock, () => internal(el).loadPosesList());

    const select = el.shadowRoot!.querySelector('#pose-select') as HTMLSelectElement;
    const options = [...select.options].filter((o) => o.value !== '');
    expect(options.map((o) => o.textContent)).toEqual([evil, quote]);
    expect(options.map((o) => o.value)).toEqual([evil, quote]);
    // No element was parsed out of the name: the option holds text, nothing else.
    expect(select.querySelector('script')).toBeNull();
    expect(select.querySelector('b')).toBeNull();
    expect(options[0]!.children).toHaveLength(0);
  });

  it('carries the poseId in the option value and in dataset', async () => {
    const el = new PibRobotView();
    internal(el)._posesUrl = '/api/pose';

    const fetchMock = poseFetch({
      poses: [{ poseId: 'pose-42', name: 'Greeting' }, { name: 'Wave' }],
    });
    await withFetch(fetchMock, () => internal(el).loadPosesList());

    const select = el.shadowRoot!.querySelector('#pose-select') as HTMLSelectElement;
    const withId = [...select.options].find((o) => o.textContent === 'Greeting')!;
    expect(withId.value).toBe('pose-42');
    expect(withId.dataset.poseId).toBe('pose-42');

    // Without an id the name is both the value and the label, and no poseId dataset exists.
    const withoutId = [...select.options].find((o) => o.textContent === 'Wave')!;
    expect(withoutId.value).toBe('Wave');
    expect(withoutId.dataset.poseId).toBeUndefined();
  });

  it('resets the select to its placeholder when the API fails', async () => {
    const el = new PibRobotView();
    internal(el)._posesUrl = '/api/pose';

    await withFetch(poseFetch({ poses: [{ name: 'Wave' }] }, false), () =>
      internal(el).loadPosesList(),
    );

    const select = el.shadowRoot!.querySelector('#pose-select') as HTMLSelectElement;
    expect([...select.options]).toHaveLength(1);
    expect(select.options[0]!.textContent).toBe('Pose wählen …');
  });

  it('applies the chosen pose by its poseId on a native model', async () => {
    const el = new PibRobotView();
    const internals = internal(el);
    internals._posesUrl = '/api/pose';
    internals._mapping = null;
    internals._catalogue = { schemaVersion: 1, variant: 'test', joints: [], followers: [] };
    internals._jointStates = {};

    const fetchMock = poseFetch({
      poses: [{ poseId: 'pose-42', name: 'Greeting' }],
      joints: [{ urdfJoint: 'dof_elbow_right', rad: 0.25 }],
    });
    await withFetch(fetchMock, async () => {
      // The toolbar owns the select: wiring it is what a connected element does on load.
      (el as unknown as { wireToolbar: () => void }).wireToolbar();
      const select = el.shadowRoot!.querySelector('#pose-select') as HTMLSelectElement;
      await vi.waitFor(() => expect(select.options).toHaveLength(2));

      const option = [...select.options].find((o) => o.dataset.poseId === 'pose-42')!;
      select.value = option.value;
      select.dispatchEvent(new Event('change'));
      // The change handler applies the pose asynchronously; let its fetch and body settle.
      await vi.waitFor(() =>
        expect(internals._jointStates.dof_elbow_right).toBeCloseTo(0.25, 9),
      );
      expect(select.value).toBe('');
    });

    expect(fetchMock.mock.calls.map((call) => call[0])).toEqual([
      '/api/pose',
      '/api/pose/pose-42/joints',
    ]);
  });
});
