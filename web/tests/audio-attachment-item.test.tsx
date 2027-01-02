import { fireEvent, render, screen } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import { afterEach, describe, expect, it, vi } from "vitest";
import AudioAttachmentItem from "@/components/MemoMetadata/Attachment/AudioAttachmentItem";
import i18n from "@/i18n";

describe("<AudioAttachmentItem>", () => {
  it("shows keyboard focus on the seek bar", () => {
    render(
      <Tooltip.Provider>
        <AudioAttachmentItem filename="interview.wav" sourceUrl="/file/interview.wav" mimeType="audio/wav" />
      </Tooltip.Provider>,
    );
    fireEvent.click(screen.getByTitle("interview.wav"));

    const seekBar = screen.getByRole("slider");
    expect(seekBar).toHaveClass("mu-focus", "border");
    expect(seekBar).not.toHaveClass("outline-none");
  });

  it("keeps a speed chosen before the first play", () => {
    // Setting a new source resets the rate to the default one, which jsdom leaves out.
    vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(async function (this: HTMLMediaElement) {
      this.playbackRate = this.defaultPlaybackRate;
    });
    const { container } = render(
      <Tooltip.Provider>
        <AudioAttachmentItem filename="interview.wav" sourceUrl="/file/interview.wav" mimeType="audio/wav" />
      </Tooltip.Provider>,
    );
    fireEvent.click(screen.getByTitle("interview.wav"));

    fireEvent.click(screen.getByRole("button", { name: "Playback speed 1x" }));
    fireEvent.click(screen.getByRole("button", { name: "Play interview.wav" }));

    expect(screen.getByRole("button", { name: "Playback speed 1.5x" })).toBeInTheDocument();
    expect(container.querySelector("audio")?.playbackRate).toBe(1.5);
  });

  it("disables skip controls until audio duration is known", () => {
    const { container } = render(
      <Tooltip.Provider>
        <AudioAttachmentItem filename="interview.wav" sourceUrl="/file/interview.wav" mimeType="audio/wav" />
      </Tooltip.Provider>,
    );
    fireEvent.click(screen.getByTitle("interview.wav"));

    const backButton = screen.getByRole("button", { name: "Back 10 seconds" });
    const forwardButton = screen.getByRole("button", { name: "Forward 10 seconds" });
    expect(backButton).toBeDisabled();
    expect(forwardButton).toBeDisabled();

    fireEvent.click(forwardButton);
    expect(container.querySelector("audio")?.currentTime).toBe(0);
    expect(screen.getByText("0:00")).toBeInTheDocument();

    const audio = container.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", { configurable: true, value: 30 });
    fireEvent.loadedMetadata(audio);

    expect(backButton).not.toBeDisabled();
    expect(forwardButton).not.toBeDisabled();
    fireEvent.click(forwardButton);
    expect(audio.currentTime).toBe(10);
    expect(screen.getByText("0:10")).toBeInTheDocument();
  });

  it("resets the audio element playhead when playback ends", () => {
    const { container } = render(
      <Tooltip.Provider>
        <AudioAttachmentItem filename="interview.wav" sourceUrl="/file/interview.wav" mimeType="audio/wav" />
      </Tooltip.Provider>,
    );
    const audio = container.querySelector("audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", { configurable: true, value: 30 });
    fireEvent.loadedMetadata(audio);
    audio.currentTime = 30;
    fireEvent.ended(audio);

    expect(audio.currentTime).toBe(0);
    fireEvent.click(screen.getByTitle("interview.wav"));
    expect(screen.getByText("0:00")).toBeInTheDocument();
  });

  afterEach(async () => {
    await i18n.changeLanguage("en");
  });

  it("labels the play control in the selected language without a pressed state", async () => {
    await i18n.changeLanguage("zh-Hant");
    const { container } = render(
      <Tooltip.Provider>
        <AudioAttachmentItem filename="interview.wav" sourceUrl="/file/interview.wav" mimeType="audio/wav" />
      </Tooltip.Provider>,
    );

    const playButton = screen.getByRole("button", { name: "播放 interview.wav" });
    expect(playButton).not.toHaveAttribute("aria-pressed");

    const audio = container.querySelector("audio");
    expect(audio).not.toBeNull();
    fireEvent.play(audio as HTMLAudioElement);

    const pauseButton = screen.getByRole("button", { name: "暫停 interview.wav" });
    expect(pauseButton).not.toHaveAttribute("aria-pressed");
  });
});
