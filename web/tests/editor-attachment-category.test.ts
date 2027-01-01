import { create } from "@bufbuild/protobuf";
import { describe, expect, it } from "vitest";
import { type LocalFile, toAttachmentItems } from "@/components/MemoEditor/edit/types/attachment";
import { AttachmentSchema } from "@/types/proto/api/attachment_service_pb";

const attachment = (filename: string, type: string) =>
  create(AttachmentSchema, { name: `attachments/${filename}`, filename, type, size: 10n });

const localFile = (filename: string, type: string): LocalFile => ({
  file: new File(["sample"], filename, { type }),
  previewUrl: `blob:${filename}`,
});

const categories = (items: ReturnType<typeof toAttachmentItems>) => items.map((item) => [item.filename, item.category]);

describe("toAttachmentItems", () => {
  it("keeps the categories of files the browser can show or play", () => {
    const items = toAttachmentItems([
      attachment("picture.png", "image/png"),
      attachment("clip.mp4", "video/mp4"),
      attachment("song.mp3", "audio/mpeg"),
      attachment("report.pdf", "application/pdf"),
    ]);

    expect(categories(items)).toEqual([
      ["picture.png", "image"],
      ["clip.mp4", "video"],
      ["song.mp3", "audio"],
      ["report.pdf", "document"],
    ]);
  });

  it.each([["image/vnd.adobe.photoshop"], ["image/x-photoshop"], ["image/photoshop"]])(
    "lists a saved Photoshop document (%s) as a document",
    (type) => {
      expect(categories(toAttachmentItems([attachment("design.psd", type)]))).toEqual([["design.psd", "document"]]);
    },
  );

  it("lists a saved TIFF as a document", () => {
    expect(categories(toAttachmentItems([attachment("scan.tif", "image/tiff")]))).toEqual([["scan.tif", "document"]]);
  });

  it.each([["audio/midi"], ["audio/mid"], ["audio/x-midi"]])("lists a saved MIDI file (%s) as a document", (type) => {
    expect(categories(toAttachmentItems([attachment("song.mid", type)]))).toEqual([["song.mid", "document"]]);
  });

  it("lists Photoshop and MIDI files that are still local as documents", () => {
    const items = toAttachmentItems([], [localFile("design.psd", "image/vnd.adobe.photoshop"), localFile("song.mid", "audio/midi")]);

    expect(categories(items)).toEqual([
      ["design.psd", "document"],
      ["song.mid", "document"],
    ]);
  });
});
