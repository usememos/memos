import type { ReactNode } from "react";
import { useMemoBlur } from "@/contexts/MemoBlurContext";
import type { BlurSource } from "@/lib/memo-blur";

/** Keep the surrounding link and its label usable while the quoted text is concealed. */
export default function MemoSnippet({ memo, children }: { memo: BlurSource | string; children: ReactNode }) {
  const { hidden } = useMemoBlur(memo);
  return hidden ? (
    <span inert className="blur-sm">
      {children}
    </span>
  ) : (
    children
  );
}
