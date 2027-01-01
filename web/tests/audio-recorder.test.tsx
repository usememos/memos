import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAudioRecorder } from "@/components/MemoEditor/edit/hooks/useAudioRecorder";

vi.mock("@/utils/i18n", () => ({ useTranslate: () => (key: string) => key }));

const recorders: FakeMediaRecorder[] = [];

class FakeMediaRecorder extends EventTarget {
  static isTypeSupported = () => true;
  state = "inactive";

  constructor(readonly stream: MediaStream) {
    super();
    recorders.push(this);
  }

  start() {
    this.state = "recording";
  }
}

const createStream = () => {
  const track = { stop: vi.fn() };
  return { track, stream: { getTracks: () => [track] } as unknown as MediaStream };
};

describe("useAudioRecorder", () => {
  let allowMicrophone: (stream: MediaStream) => void;

  beforeEach(() => {
    recorders.length = 0;
    const getUserMedia = () => new Promise<MediaStream>((resolve) => (allowMicrophone = resolve));
    vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "mediaDevices");
  });

  it("records once the microphone is allowed", async () => {
    const { result } = renderHook(() => useAudioRecorder({ onRecordingComplete: vi.fn() }));
    const { stream, track } = createStream();

    await act(async () => {
      const started = result.current.startRecording();
      allowMicrophone(stream);
      await started;
    });

    expect(result.current.status).toBe("recording");
    expect(recorders).toHaveLength(1);
    expect(track.stop).not.toHaveBeenCalled();
  });

  it("releases the microphone if the recorder cannot be constructed", async () => {
    vi.stubGlobal(
      "MediaRecorder",
      class {
        static isTypeSupported = () => true;
        constructor() {
          throw new DOMException("Recorder unavailable", "NotSupportedError");
        }
      },
    );
    const { result } = renderHook(() => useAudioRecorder({ onRecordingComplete: vi.fn() }));
    const { stream, track } = createStream();

    await act(async () => {
      const started = result.current.startRecording();
      allowMicrophone(stream);
      await started;
    });

    expect(result.current.status).toBe("error");
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("turns the microphone off when it is allowed after the editor closed", async () => {
    const { result, unmount } = renderHook(() => useAudioRecorder({ onRecordingComplete: vi.fn() }));
    const { stream, track } = createStream();

    let started: Promise<void> | undefined;
    act(() => {
      started = result.current.startRecording();
    });
    unmount();
    allowMicrophone(stream);
    await started;

    expect(track.stop).toHaveBeenCalledOnce();
    expect(recorders).toHaveLength(0);
  });
});
