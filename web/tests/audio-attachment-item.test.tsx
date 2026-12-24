import { fireEvent, render, screen } from "@testing-library/react";
import { Tooltip } from "@usememos/ui";
import { describe, expect, it } from "vitest";
import AudioAttachmentItem from "@/components/MemoMetadata/Attachment/AudioAttachmentItem";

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
});
