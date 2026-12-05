import { LoaderCircleIcon, MessageCircleIcon, ReplyIcon } from "lucide-react";
import { type ComponentType, forwardRef, useCallback, useImperativeHandle, useRef, useState } from "react";
import { loadMemoEditor } from "@/components/MemoEditor/loader";
import type { MemoEditorProps } from "@/components/MemoEditor/types";
import MemoView from "@/components/MemoView";
import { Button } from "@/components/ui/button";
import useCurrentUser from "@/hooks/useCurrentUser";
import { MEMO_COMMENTS_ANCHOR_ID } from "@/lib/memo-comments";
import { extractMemoIdFromName } from "@/lib/resource-names";
import { State } from "@/types/proto/api/common_pb";
import type { Memo } from "@/types/proto/api/memo_service_pb";
import { useTranslate } from "@/utils/i18n";

interface Props {
  memo: Memo;
  comments: Memo[];
  commentCount?: number;
  parentPage?: string;
  hasMoreComments?: boolean;
  isFetchingMoreComments?: boolean;
  onLoadMoreComments?: () => void;
}

export interface MemoCommentSectionHandle {
  openEditor: () => Promise<void>;
  scrollIntoView: () => void;
}

const MemoCommentSection = forwardRef<MemoCommentSectionHandle, Props>(
  ({ memo, comments, commentCount = comments.length, parentPage, hasMoreComments, isFetchingMoreComments, onLoadMoreComments }, ref) => {
    const t = useTranslate();
    const currentUser = useCurrentUser();
    const [showEditor, setShowEditor] = useState(false);
    const [isEditorLoading, setIsEditorLoading] = useState(false);
    const [EditorComponent, setEditorComponent] = useState<ComponentType<MemoEditorProps>>();
    // Name of the comment a reply is being composed for, or null when replying to the memo itself.
    const [replyingTo, setReplyingTo] = useState<string | null>(null);
    const sectionRef = useRef<HTMLDivElement>(null);

    const canCreateComment = !!currentUser && memo.state === State.NORMAL;
    const showCreateButton = canCreateComment && !showEditor;

    const handleCommentCreated = async (_memoCommentName: string) => {
      setShowEditor(false);
    };

    const handleReplyCreated = async (_memoCommentName: string) => {
      setReplyingTo(null);
    };

    const ensureEditor = useCallback(async () => {
      if (EditorComponent) {
        return true;
      }
      if (isEditorLoading) {
        return false;
      }

      setIsEditorLoading(true);
      try {
        const { default: MemoEditor } = await loadMemoEditor();
        setEditorComponent(() => MemoEditor);
        return true;
      } catch {
        // Chunk failures are handled by loadWithReload; keep the current UI mounted.
        return false;
      } finally {
        setIsEditorLoading(false);
      }
    }, [EditorComponent, isEditorLoading]);

    const preloadEditor = useCallback(() => {
      void loadMemoEditor().catch(() => undefined);
    }, []);

    const focusMountedEditor = useCallback(() => {
      const codeMirrorContent = sectionRef.current?.querySelector<HTMLElement>('.cm-content[contenteditable="true"]');
      const fallbackInput = sectionRef.current?.querySelector<HTMLElement>("textarea, input");
      (codeMirrorContent ?? fallbackInput)?.focus();
    }, []);

    const openEditor = useCallback(async () => {
      if (!canCreateComment || isEditorLoading) {
        return;
      }
      if (showEditor && EditorComponent) {
        focusMountedEditor();
        return;
      }

      if (await ensureEditor()) {
        setReplyingTo(null);
        setShowEditor(true);
      }
    }, [EditorComponent, canCreateComment, ensureEditor, focusMountedEditor, isEditorLoading, showEditor]);

    const handleReplyClick = useCallback(
      async (commentName: string) => {
        if (!canCreateComment || isEditorLoading || replyingTo === commentName) {
          return;
        }

        if (await ensureEditor()) {
          setShowEditor(false);
          setReplyingTo(commentName);
        }
      },
      [canCreateComment, ensureEditor, isEditorLoading, replyingTo],
    );

    const scrollIntoView = useCallback(() => {
      sectionRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, []);

    useImperativeHandle(ref, () => ({ openEditor, scrollIntoView }), [openEditor, scrollIntoView]);

    return (
      <div ref={sectionRef} className="pt-8 pb-16 w-full" data-memo-comments-section>
        <h2 id={MEMO_COMMENTS_ANCHOR_ID} className="sr-only">
          {t("memo.comment.self")}
        </h2>
        <div className="relative mx-auto grow w-full min-h-full flex flex-col justify-start items-start gap-y-1">
          {comments.length === 0 ? (
            showCreateButton && (
              <div className="w-full flex flex-row justify-center items-center py-6">
                <Button
                  variant="ghost"
                  onPointerEnter={preloadEditor}
                  onFocus={preloadEditor}
                  onClick={openEditor}
                  disabled={isEditorLoading}
                >
                  <span className="text-muted-foreground">{t("memo.comment.write-a-comment")}</span>
                  {isEditorLoading ? (
                    <LoaderCircleIcon className="ml-2 h-5 w-5 animate-spin text-muted-foreground" />
                  ) : (
                    <MessageCircleIcon className="ml-2 w-5 h-auto text-muted-foreground" />
                  )}
                </Button>
              </div>
            )
          ) : (
            <div className="w-full flex flex-row justify-between items-center h-8 pl-3 mb-2">
              <div className="flex flex-row justify-start items-center">
                <MessageCircleIcon className="w-5 h-auto text-muted-foreground mr-1" />
                <span className="text-muted-foreground text-sm">{t("memo.comment.self")}</span>
                <span className="text-muted-foreground text-sm ml-1">({commentCount})</span>
              </div>
              {showCreateButton && (
                <Button
                  variant="ghost"
                  className="text-muted-foreground"
                  onPointerEnter={preloadEditor}
                  onFocus={preloadEditor}
                  onClick={openEditor}
                  disabled={isEditorLoading}
                >
                  {isEditorLoading && <LoaderCircleIcon className="h-4 w-4 animate-spin" />}
                  {t("memo.comment.write-a-comment")}
                </Button>
              )}
            </div>
          )}
          {showEditor && EditorComponent && (
            <div className="w-full mb-2">
              <EditorComponent
                cacheKey={`${memo.name}-comment`}
                placeholder={t("editor.add-your-comment-here")}
                parentMemoName={memo.name}
                autoFocus
                onConfirm={handleCommentCreated}
                onCancel={() => setShowEditor(false)}
              />
            </div>
          )}
          {comments.map((comment) => (
            <div className="w-full" key={comment.name} id={extractMemoIdFromName(comment.name)}>
              <MemoView memo={comment} parentPage={parentPage} showCreator showSpace compact />
              {canCreateComment && replyingTo !== comment.name && (
                <div className="flex w-full justify-end">
                  <Button
                    variant="quiet"
                    size="sm"
                    onPointerEnter={preloadEditor}
                    onFocus={preloadEditor}
                    onClick={() => void handleReplyClick(comment.name)}
                    disabled={isEditorLoading}
                  >
                    <ReplyIcon />
                    {t("memo.comment.reply")}
                  </Button>
                </div>
              )}
              {replyingTo === comment.name && EditorComponent && (
                <div className="w-full mb-2">
                  <EditorComponent
                    cacheKey={`${comment.name}-comment`}
                    placeholder={t("editor.add-your-comment-here")}
                    parentMemoName={comment.name}
                    autoFocus
                    onConfirm={handleReplyCreated}
                    onCancel={() => setReplyingTo(null)}
                  />
                </div>
              )}
            </div>
          ))}
          {hasMoreComments && (
            <div className="w-full mt-4 flex justify-center">
              <Button variant="outline" className="rounded-full px-4" onClick={onLoadMoreComments} disabled={isFetchingMoreComments}>
                {isFetchingMoreComments && <LoaderCircleIcon className="h-4 w-4 animate-spin" />}
                {t(isFetchingMoreComments ? "resource.fetching-data" : "memo.load-more")}
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  },
);

MemoCommentSection.displayName = "MemoCommentSection";

export default MemoCommentSection;
