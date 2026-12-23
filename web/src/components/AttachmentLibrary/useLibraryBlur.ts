import { useMemoBlur } from "@/contexts/MemoBlurContext";
import { useNearViewport } from "@/hooks/useNearViewport";

/** A library can list thousands of attachments. Resolve only the ones approaching the viewport. */
export function useLibraryBlur(memo: string | undefined, item: string) {
  const { ref, isNearViewport } = useNearViewport<HTMLElement>();
  const blur = useMemoBlur(memo, { item, deferred: !isNearViewport });
  return { ref, blur };
}
