import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { AttachmentSchema, MediaMetadataSchema, PhotoMetadataSchema, VideoMetadataSchema } from "@/types/proto/api/attachment_service_pb";
import { buildMediaMetadataDisplay, formatExposureTime, formatMediaDuration } from "@/utils/media-metadata";

describe("media metadata display formatting", () => {
  it("uses conventional media duration and shutter-speed notation", () => {
    expect(formatMediaDuration(65.4)).toBe("1:05");
    expect(formatMediaDuration(3661)).toBe("1:01:01");
    expect(formatExposureTime(1 / 120, "en")).toBe("1/120 s");
  });

  it("formats video metadata without requiring photo details", () => {
    const attachment = create(AttachmentSchema, {
      filename: "clip.mp4",
      type: "video/mp4",
      size: 1_048_576n,
      mediaMetadata: create(MediaMetadataSchema, {
        width: 1920,
        height: 1080,
        details: {
          case: "video",
          value: create(VideoMetadataSchema, { durationSeconds: 12.5 }),
        },
      }),
    });

    expect(buildMediaMetadataDisplay([attachment], "en")).toMatchObject({
      file: "MP4 · 1.0 MB",
      dimensions: "1920 × 1080 px",
      duration: "0:13",
      hasSavedMetadata: true,
    });
  });

  it.each([
    ["Canon", "Canon EOS R5", "Canon EOS R5"],
    [" Canon", " EOS R5", " Canon  EOS R5"],
    ["NIKON CORPORATION", "NIKON D850", "NIKON D850"],
    ["PENTAX Corporation", "Pentax K-1", "Pentax K-1"],
    ["Apple", "iPhone 15 Pro", "Apple iPhone 15 Pro"],
    ["SONY", "ILCE-7M4", "SONY ILCE-7M4"],
    ["OM Digital Solutions", "OM-1", "OM Digital Solutions OM-1"],
    ["Canon", "", "Canon"],
    ["", "Canon EOS R5", "Canon EOS R5"],
    ["", "", undefined],
  ])("names a camera with make %j and model %j as %j", (cameraMake, cameraModel, camera) => {
    const attachment = create(AttachmentSchema, {
      filename: "photo.jpg",
      type: "image/jpeg",
      mediaMetadata: create(MediaMetadataSchema, {
        details: { case: "photo", value: create(PhotoMetadataSchema, { cameraMake, cameraModel }) },
      }),
    });

    expect(buildMediaMetadataDisplay([attachment], "en").camera).toBe(camera);
  });
});
