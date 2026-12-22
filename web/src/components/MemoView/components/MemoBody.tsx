import { useMemo } from "react";
import ClampedSection from "@/components/ClampedSection";
import { MemoEditor } from "@/components/MemoEditor/MemoEditor";
import { AttachmentGallery, MemoMetadataRows } from "@/components/MemoMetadata";
import { separateAttachments } from "@/components/MemoMetadata/Attachment/attachmentHelpers";
import { filterInlineManagedAttachments } from "@/utils/managed-attachment";
import { isCreatorOrInstanceAdmin } from "@/utils/user";
import { MemoReactionListView } from "../../MemoReactionListView";
import { useMemoHandlers } from "../hooks";
import { useMemoViewContext } from "../MemoViewContext";
import type { MemoBodyProps } from "../types";
import { CreatorDisplay } from "./MemoHeader";
import SpoilerOverlay from "./SpoilerOverlay";
import "./MemoBody.css";

const MemoBody: React.FC<MemoBodyProps> = ({ compact, showCreator, editorOpen }) => {
  const { memo, creator, isEditing, closeEditor, onEditorFocusModeChange } = useMemoViewContext();

  return (
    <>
      {!isEditing && <ReadingBody compact={compact} />}
      {editorOpen && (
        <div data-slot="memo-body" className="w-full empty:hidden">
          <MemoEditor
            mode="edit"
            name={memo.name}
            frameless
            timestampLead={showCreator && creator ? <CreatorDisplay creator={creator} /> : undefined}
            autoFocus
            onConfirm={closeEditor}
            onCancel={closeEditor}
            onFocusModeChange={onEditorFocusModeChange}
          />
        </div>
      )}
    </>
  );
};

const ReadingBody = ({ compact }: { compact?: boolean }) => {
  const { memo, currentUser, parentPage, blur, readonly, isArchived, openEditor, openPreview } = useMemoViewContext();

  // An archived memo is read-only until it is restored, even for its creator or an instance admin.
  const bodyReadonly = readonly || isArchived;

  const { handleMemoContentClick, handleMemoContentDoubleClick } = useMemoHandlers({
    readonly: bodyReadonly,
    openEditor,
    openPreview,
  });

  const hasText = memo.content.trim() !== "";
  // Memoized so AttachmentListView's own useMemo chain keeps its cache across body renders.
  const attachmentOnlyItems = useMemo(
    () => filterInlineManagedAttachments(memo.content, memo.attachments),
    [memo.content, memo.attachments],
  );
  const { visual, audio, docs } = useMemo(() => separateAttachments(attachmentOnlyItems), [attachmentOnlyItems]);

  return (
    <div data-slot="memo-stack" className="w-full flex flex-col items-start gap-2">
      <div data-slot="memo-body" inert={blur.hidden} className="w-full flex flex-col justify-start items-start gap-2">
        {/* Compact bounds the whole body — attachments included — behind one Show more.
              Reactions stay outside so they never hide under the fade. */}
        <ClampedSection enabled={Boolean(compact)}>
          {/* A memo of attachments alone has no text: an empty editor would still take a line and a gap. */}
          {hasText && (
            <MemoEditor
              name={memo.name}
              parentPage={parentPage}
              compact={Boolean(compact)}
              onClick={handleMemoContentClick}
              onDoubleClick={handleMemoContentDoubleClick}
            />
          )}
          <AttachmentGallery
            visual={visual}
            onImagePreview={openPreview}
            drawings={{ memo, canEdit: !bodyReadonly && isCreatorOrInstanceAdmin(memo, currentUser) }}
          />
          <MemoMetadataRows
            audio={audio}
            docs={docs}
            relations={memo.relations}
            currentMemoName={memo.name}
            parentPage={parentPage}
            location={memo.location}
          />
          {blur.hidden && <SpoilerOverlay />}
        </ClampedSection>
      </div>

      {memo.reactions.length > 0 && <MemoReactionListView memo={memo} />}
    </div>
  );
};

export default MemoBody;
