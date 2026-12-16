import { describe, expect, it } from "vitest";
import { getFileTypeLabel } from "@/utils/format";

describe("getFileTypeLabel", () => {
  it.each([
    ["application/pdf", "PDF"],
    ["text/plain", "TXT"],
    ["image/jpeg", "JPEG"],
    ["image/svg+xml", "SVG"],
    ["video/quicktime", "MOV"],
    ["audio/mpeg", "MP3"],
    ["text/csv", "CSV"],
    ["image/heic", "HEIC"],
  ])("keeps the label for %s", (mimeType, label) => {
    expect(getFileTypeLabel(mimeType)).toBe(label);
  });

  it.each([
    ["application/msword", "DOC"],
    ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "DOCX"],
    ["application/vnd.ms-excel", "XLS"],
    ["application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "XLSX"],
    ["application/vnd.ms-powerpoint", "PPT"],
    ["application/vnd.openxmlformats-officedocument.presentationml.presentation", "PPTX"],
    ["application/vnd.oasis.opendocument.text", "ODT"],
    ["application/vnd.oasis.opendocument.spreadsheet", "ODS"],
    ["application/vnd.oasis.opendocument.presentation", "ODP"],
  ])("names the office document %s by its extension", (mimeType, label) => {
    expect(getFileTypeLabel(mimeType)).toBe(label);
  });

  it.each([
    ["application/x-7z-compressed", "7Z"],
    ["application/vnd.rar", "RAR"],
    ["application/x-rar-compressed", "RAR"],
    ["image/x-icon", "ICO"],
    ["image/vnd.microsoft.icon", "ICO"],
    ["video/x-msvideo", "AVI"],
    ["video/x-matroska", "MKV"],
  ])("names %s by its common extension", (mimeType, label) => {
    expect(getFileTypeLabel(mimeType)).toBe(label);
  });

  it.each([
    ["audio/x-m4a", "M4A"],
    ["audio/x-flac", "FLAC"],
    ["application/x-tar", "TAR"],
    ["application/epub+zip", "EPUB"],
  ])("drops the x- prefix and the syntax suffix from %s", (mimeType, label) => {
    expect(getFileTypeLabel(mimeType)).toBe(label);
  });

  it.each([["application/octet-stream"], ["application/vnd.apple.pages"], ["image/vnd.adobe.photoshop"], [""]])(
    "falls back to a generic label for %j",
    (mimeType) => {
      expect(getFileTypeLabel(mimeType)).toBe("File");
    },
  );

  it("ignores case and parameters", () => {
    expect(getFileTypeLabel("Application/VND.MS-EXCEL; charset=binary")).toBe("XLS");
  });
});
