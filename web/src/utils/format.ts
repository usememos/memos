export function formatFileSize(bytes: number): string {
  if (bytes === 0) return "0 B";
  if (bytes < 0) return "Invalid size";

  const units = ["B", "KB", "MB", "GB", "TB"];
  const k = 1024;
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  const size = bytes / Math.pow(k, i);
  const formatted = i === 0 ? size.toString() : size.toFixed(1);

  return `${formatted} ${units[i]}`;
}

const GENERIC_FILE_TYPE_LABEL = "File";

// A subtype with no label of its own, minus the parts of it that are not the format's name: the
// unregistered `x-` prefix and the structured syntax suffix (`epub+zip`). A vendor tree subtype
// (`vnd.apple.pages`) names a product in a way that cannot be shortened by rule, and
// `octet-stream` only says the type is unknown, so both get the generic label.
function getSubtypeLabel(subtype: string): string {
  const name = subtype.replace(/^x-/, "").replace(/\+.*$/, "");
  if (!name || name === "octet-stream" || name.startsWith("vnd.")) return GENERIC_FILE_TYPE_LABEL;
  return name.toUpperCase();
}

export function getFileTypeLabel(mimeType: string): string {
  if (!mimeType) return GENERIC_FILE_TYPE_LABEL;

  const normalizedMimeType = mimeType.toLowerCase().split(";")[0].trim();
  const [category = "", subtype = ""] = normalizedMimeType.split("/");

  const specialCases: Record<string, string> = {
    "application/pdf": "PDF",
    "application/zip": "ZIP",
    "application/x-zip-compressed": "ZIP",
    "application/json": "JSON",
    "application/xml": "XML",
    "text/plain": "TXT",
    "text/html": "HTML",
    "text/css": "CSS",
    "text/javascript": "JS",
    "application/javascript": "JS",
    "application/msword": "DOC",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
    "application/vnd.ms-excel": "XLS",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
    "application/vnd.ms-powerpoint": "PPT",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation": "PPTX",
    "application/vnd.oasis.opendocument.text": "ODT",
    "application/vnd.oasis.opendocument.spreadsheet": "ODS",
    "application/vnd.oasis.opendocument.presentation": "ODP",
    "application/x-7z-compressed": "7Z",
    "application/vnd.rar": "RAR",
    "application/x-rar-compressed": "RAR",
  };

  if (specialCases[normalizedMimeType]) {
    return specialCases[normalizedMimeType];
  }

  if (category === "image") {
    const imageTypes: Record<string, string> = {
      jpeg: "JPEG",
      jpg: "JPEG",
      png: "PNG",
      gif: "GIF",
      webp: "WebP",
      svg: "SVG",
      "svg+xml": "SVG",
      bmp: "BMP",
      ico: "ICO",
      "x-icon": "ICO",
      "vnd.microsoft.icon": "ICO",
    };
    return imageTypes[subtype] || getSubtypeLabel(subtype);
  }

  if (category === "video") {
    const videoTypes: Record<string, string> = {
      mp4: "MP4",
      webm: "WEBM",
      ogg: "OGG",
      avi: "AVI",
      mov: "MOV",
      quicktime: "MOV",
      "x-msvideo": "AVI",
      "x-matroska": "MKV",
    };
    return videoTypes[subtype] || getSubtypeLabel(subtype);
  }

  if (category === "audio") {
    const audioTypes: Record<string, string> = {
      mp3: "MP3",
      mpeg: "MP3",
      wav: "WAV",
      ogg: "OGG",
      webm: "WEBM",
    };
    return audioTypes[subtype] || getSubtypeLabel(subtype);
  }

  return subtype ? getSubtypeLabel(subtype) : category.toUpperCase();
}
