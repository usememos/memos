import type { Format, FormatStyle } from "@github/relative-time-element";
import { useTranslation } from "react-i18next";

interface RelativeTimeProps {
  date?: Date;
  format?: Format;
  /** `narrow` shortens the units ("5m ago") for a tight column. */
  formatStyle?: FormatStyle;
}

const RelativeTime = ({ date, format, formatStyle }: RelativeTimeProps) => {
  // Read the language through the hook, so the time is rewritten when the language changes.
  const { i18n } = useTranslation();
  return (
    <relative-time
      datetime={date?.toISOString()}
      lang={i18n.language}
      format={format}
      format-style={formatStyle}
      no-title=""
    ></relative-time>
  );
};

export default RelativeTime;
