import { timestampDate } from "@bufbuild/protobuf/wkt";
import { Button, Dialog, Field, Input } from "@usememos/ui";
import { CircleAlertIcon, SearchIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import MemoSnippet from "@/components/MemoSnippet";
import { memoServiceClient } from "@/connect";
import i18n from "@/i18n";
import { getErrorMessage } from "@/lib/error";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";
import PlaygroundSource from "./PlaygroundSource";

type Result = { status: "pending" } | { status: "done"; memos: Memo[] } | { status: "failed"; message: string };

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The saved provider and model, which every run uses. */
  source: string;
  /** The form on the page differs from what is saved. */
  unsaved: boolean;
  /** Indexing is still under way, so some memos cannot be found yet. */
  indexing: boolean;
}

/** How many memos a run shows: enough to judge the results, few enough to read at a glance. */
const RESULT_COUNT = 5;

/** A memo's first line of text, for a one-line result. */
const firstLine = (memo: Memo) =>
  memo.content
    .split("\n")
    .find((line) => line.trim())
    ?.trim() ?? "";

/** Runs SemanticSearchMemos, the call Quick Find makes, on a phrase the administrator writes. */
const SemanticSearchPlayground = ({ open, onOpenChange, source, unsaved, indexing }: Props) => {
  const t = useTranslate();
  const formId = useId();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<Result>();
  const request = useRef<AbortController | undefined>(undefined);
  const pending = result?.status === "pending";

  // Closing the dialog, or leaving the page, cancels the request in flight and
  // clears the results, which the next saved provider or model may not match.
  useEffect(() => {
    if (!open) return;
    return () => {
      request.current?.abort();
      setResult(undefined);
    };
  }, [open]);

  const run = async () => {
    const trimmed = query.trim();
    if (!trimmed || pending) return;
    const controller = new AbortController();
    request.current = controller;
    setResult({ status: "pending" });
    try {
      const { memos } = await memoServiceClient.semanticSearchMemos(
        { query: trimmed, pageSize: RESULT_COUNT },
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setResult({ status: "done", memos });
    } catch (error) {
      if (!controller.signal.aborted) setResult({ status: "failed", message: getErrorMessage(error) });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Popup closeLabel={t("common.close")} style={{ "--mu-dialog-width": "40rem" } as React.CSSProperties}>
        <Dialog.Title>{t("setting.ai.try-search-title")}</Dialog.Title>
        <Dialog.Description>{t("setting.ai.try-search-description")}</Dialog.Description>
        <form
          id={formId}
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <Field.Root>
            <Field.Label>{t("setting.ai.try-search-query")}</Field.Label>
            <Input value={query} maxLength={1024} onChange={(event) => setQuery(event.target.value)} />
          </Field.Root>
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <PlaygroundSource source={source} unsaved={unsaved} />
            <Button type="submit" variant="primary" loading={pending} disabled={!query.trim()}>
              {t("setting.ai.search-run")}
            </Button>
          </div>
        </form>
        <div
          role="status"
          aria-busy={pending}
          className="flex min-h-20 flex-col justify-center gap-2 rounded-mu-md border border-mu-line px-3 py-2.5"
        >
          {(!result || pending) && (
            <p className="flex items-center justify-center gap-1.5 mu-caption text-mu-text-secondary">
              <SearchIcon aria-hidden className="mu-icon-sm" />
              {t("setting.ai.try-search-empty")}
            </p>
          )}
          {result?.status === "failed" && (
            <p className="flex items-baseline gap-1.5 mu-caption text-mu-danger">
              <CircleAlertIcon aria-hidden className="mu-icon-sm shrink-0 translate-y-0.5" />
              <span className="min-w-0 wrap-anywhere">{result.message}</span>
            </p>
          )}
          {result?.status === "done" &&
            (result.memos.length ? (
              <ol className="flex flex-col gap-1.5">
                {result.memos.map((memo) => (
                  <li key={memo.name} className="flex min-w-0 items-baseline gap-3">
                    <span className="min-w-0 flex-1 truncate mu-body">
                      <MemoSnippet memo={memo}>{firstLine(memo)}</MemoSnippet>
                    </span>
                    {memo.createTime && (
                      <span className="shrink-0 mu-caption text-mu-text-secondary tabular-nums">
                        {timestampDate(memo.createTime).toLocaleDateString(i18n.language, {
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        })}
                      </span>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <p className="mu-caption text-mu-text-secondary">{t("setting.ai.try-search-none")}</p>
            ))}
          {indexing && result?.status === "done" && (
            <p className="mu-caption text-mu-text-secondary">{t("setting.ai.try-search-indexing")}</p>
          )}
        </div>
      </Dialog.Popup>
    </Dialog.Root>
  );
};

export default SemanticSearchPlayground;
