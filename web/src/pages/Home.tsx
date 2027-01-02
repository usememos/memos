import { useMemo, useRef } from "react";
import { MemoEditor } from "@/components/MemoEditor";
import { deriveDefaultCreateTimeFromFilters } from "@/components/MemoEditor/edit/utils/deriveDefaultCreateTime";
import MemoView from "@/components/MemoView";
import PagedMemoList, { EmptyLine, getMemoKey } from "@/components/PagedMemoList";
import { useWelcomeGuide, WelcomeGuideDialog } from "@/components/WelcomeGuide";
import { useAuth } from "@/contexts/AuthContext";
import { useGlobalMemoEditor } from "@/contexts/GlobalMemoEditorContext";
import { useMemoFilterContext } from "@/contexts/MemoFilterContext";
import { NewMemoProvider } from "@/contexts/NewMemoContext";
import { useSpaceContext } from "@/contexts/SpaceContext";
import { useMemoFilters, useMemoSorting } from "@/hooks";
import useCurrentUser from "@/hooks/useCurrentUser";
import { useMemoSuggestions } from "@/hooks/useMemoSuggestions";
import { State } from "@/types/proto/api/common_pb";
import { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";

const Home = () => {
  const user = useCurrentUser();
  const suggestions = useMemoSuggestions();
  const t = useTranslate();
  const { isUserSettingsInitialized } = useAuth();
  const { claimHomeAutoFocus } = useGlobalMemoEditor();
  const { filters } = useMemoFilterContext();
  const { memoFilter: contextFilter, hiddenSpaceNames, selectedSpaceName, creatorUsername } = useSpaceContext();
  const defaultCreateTime = useMemo(() => deriveDefaultCreateTimeFromFilters(filters), [filters]);

  const memoFilter = useMemoFilters({
    includeMemoViews: true,
    includePinned: true,
  });
  const canComposeInScope = Boolean(user && (!creatorUsername || creatorUsername === user.username));
  // The welcome guide belongs to the account's own timeline, not to Explore, a space or
  // another member's page.
  const onOwnHome = Boolean(user && creatorUsername === user.username);
  const welcomeGuide = useWelcomeGuide(onOwnHome);
  const rootRef = useRef<HTMLDivElement>(null);
  // Where the guide's last button puts the caret. The guide only opens on its own while the
  // timeline is empty, so the first editable surface on the page is the composer.
  const findComposer = () => rootRef.current?.querySelector<HTMLElement>("[contenteditable='true'], textarea") ?? null;
  // Pinning is the owner's arrangement of their own memos, so it only shapes a single
  // creator's feed; a mixed-author feed like Explore or a Space stays purely chronological.
  const honorPinned = Boolean(creatorUsername);

  const { listSort, orderBy } = useMemoSorting({
    pinnedFirst: honorPinned,
    state: State.NORMAL,
  });

  return (
    <div ref={rootRef} className="w-full min-h-full bg-mu-canvas text-mu-text">
      <WelcomeGuideDialog
        open={welcomeGuide.open}
        onOpenChange={welcomeGuide.onOpenChange}
        composer={canComposeInScope ? findComposer : undefined}
      />
      <NewMemoProvider>
        <PagedMemoList
          renderer={(memo: Memo, { compact }) => (
            <MemoView
              key={getMemoKey(memo)}
              memo={memo}
              showCreator={!creatorUsername}
              showVisibility
              showPinned={honorPinned}
              showSpace={!selectedSpaceName}
              compact={compact}
            />
          )}
          listSort={listSort}
          orderBy={orderBy}
          filter={memoFilter}
          contextFilter={contextFilter}
          showPending={canComposeInScope}
          pendingSpace={selectedSpaceName}
          pendingHiddenSpaces={hiddenSpaceNames}
          emptyState={
            <EmptyLine
              message={t("memo.no-memos-yet")}
              action={onOwnHome ? t("welcome.reopen") : undefined}
              onAction={onOwnHome ? welcomeGuide.show : undefined}
            />
          }
          renderLeading={({ useGrid }) => {
            if (!isUserSettingsInitialized || !canComposeInScope) return null;

            return (
              <MemoEditor
                // Each Space keeps its own timeline draft; the editor restarts when the Space changes.
                draft={{ scope: "home", space: selectedSpaceName, createTime: defaultCreateTime }}
                autoFocus={claimHomeAutoFocus}
                className={useGrid ? undefined : "mb-2"}
                placeholder={t("editor.any-thoughts")}
                suggestions={suggestions}
              />
            );
          }}
        />
      </NewMemoProvider>
    </div>
  );
};

export default Home;
