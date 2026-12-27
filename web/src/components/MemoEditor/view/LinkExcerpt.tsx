import { Button, Dialog, Textarea } from "@usememos/ui";
import copy from "copy-to-clipboard";
import { useEffect, useRef, useState } from "react";
import { useLinkExcerpt } from "@/hooks/useLinkExcerpt";
import { showErrorToast, toast } from "@/lib/toast";
import { useTranslate } from "@/utils/i18n";

export function LinkExcerpt({ memo, url }: { memo: string; url: string }) {
  const t = useTranslate();
  const { available, lookup } = useLinkExcerpt(memo, url);
  const active = useRef<AbortController | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const close = () => {
    active.current?.abort();
    active.current = null;
    setOpen(false);
    setDraft(null);
    lookup.reset();
  };
  const confirm = () => {
    if (active.current || !available) return;
    const controller = new AbortController();
    active.current = controller;
    lookup.mutate(controller.signal, {
      onSuccess: (text) => {
        if (!controller.signal.aborted) setDraft(text);
      },
      onError: () => {
        if (!controller.signal.aborted) showErrorToast(t("common.error-occurred"));
      },
      onSettled: () => {
        if (active.current === controller) active.current = null;
      },
    });
  };
  if (!available && !open) return null;
  return (
    <Dialog.Root open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t("common.description")} · Context.dev
      </Button>
      <Dialog.Popup closeLabel={t("common.close")} onDoubleClick={(event) => event.stopPropagation()}>
        <Dialog.Title>{t("common.description")} · Context.dev</Dialog.Title>
        {draft === null && <p className="mu-body">{t("memo.context-confirm")}</p>}
        <p dir="ltr" className="mu-caption break-all text-mu-text-secondary">
          {url}
        </p>
        {draft !== null && (
          <Textarea aria-label={t("common.description")} rows={4} value={draft} onChange={(event) => setDraft(event.target.value)} />
        )}
        <Dialog.Footer>
          <Button variant="ghost" onClick={close}>
            {t(draft === null ? "common.cancel" : "common.close")}
          </Button>
          {draft === null ? (
            <Button variant="primary" disabled={!available || lookup.isPending} onClick={confirm}>
              {t("common.confirm")}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!draft.trim()}
              onClick={async () => {
                if (await copy(draft)) toast.add({ title: t("message.copied") });
                else showErrorToast(t("common.error-occurred"));
              }}
            >
              {t("common.copy")}
            </Button>
          )}
        </Dialog.Footer>
      </Dialog.Popup>
    </Dialog.Root>
  );
}
